// Live viewer for experiment runs (served by tools/serve.mjs at /experiments/viewer.html).
// Reads experiments/logs/<run>.log every few seconds and plots it; replays the run's latest
// checkpoint (experiments/checkpoints/<run>.json) on track with the app's own code.

import {LineChart} from '/js/chart.js';
import {TrackView, TrackFx} from '/js/render.js';
import {setCircuits, withTum, getTrack, defaultPool} from '/js/tracks.js';
import {Race} from '/js/race.js';
import {raceConfig, TEAMS} from '/js/config.js';
import {observe, OBS_SIZE, N_ACT, OBS_LABELS, PREVIEW, SIDE_PREVIEW, CORNER_WINDOWS} from '/js/brain.js';
import {PPO} from '/js/rl/ppo.js';
import {DriveEnv} from '/js/rl/env.js';
import {PackEnv, rivalAction} from '/js/rl/pack.js';
import {init as initBrain} from '/js/tabs/brain.js';
import {Rng} from '/js/rng.js';
import {N_GENES, IDX, randomGenes} from '/js/setup.js';
import {SLOTS, diverging} from '/js/tabs/colors.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[ch]);
const fmtLap = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
const lapSec = t => { const [m, s] = t.split(':'); return 60 * +m + +s; };
let circuits, run = null, parsed = null;

// ---------------------------------------------------------------- the log
function parse(text) {
  const out = {args: null, its: [], evals: [], done: false};
  for (const line of text.split('\n')) {
    if (line.startsWith('# ') && line.includes(': {')) { try { out.args = JSON.parse(line.slice(line.indexOf(': {') + 2)); } catch {} continue; }
    if (line.startsWith('# done')) { out.done = true; continue; }
    let m = line.match(/^it\s+(\d+)\s+([\d.]+)M decisions\s+episodes\s+(\d+)\s+dist\s+(-?[\d.]+) m\s+stuck\s+(\d+)%\s+wall\s+([\d.]+).*?std ([\d.]+)\/([\d.]+)/);
    if (m) { out.its.push({it: +m[1], M: +m[2], episodes: +m[3], dist: +m[4], stuck: +m[5], wall: +m[6], s0: +m[7], s1: +m[8]}); continue; }
    m = line.match(/timed run \([^)]*\): (.*?)\s+·\s+([\d.]+) min/);
    if (m) {
      const tracks = m[1].split(' | ').map(seg => {
        const key = seg.split(' ')[0], wall = +(seg.match(/wall ([\d.]+)/)?.[1] ?? 0);
        const laps = [...seg.matchAll(/(\d+:\d+\.\d+)/g)].map(x => lapSec(x[1]));
        const km = seg.match(/([\d.]+) km/);
        return {key, laps, dist: km ? +km[1] : null, stopped: /stopped/.test(seg), retired: /retired/.test(seg), wall};
      });
      out.evals.push({it: out.its.at(-1)?.it ?? 0, min: +m[2], tracks});
    }
  }
  return out;
}

const charts = {};
function makeCharts(evalKeys) {
  // timed runs come every N updates: join them (xInteger would treat the skipped updates as gaps)
  charts.eval = new LineChart($('evalChart'), {title: 'Timed run: share of a lap covered', xName: 'Update', xInteger: false, xFmt: v => Math.round(v), fmt: v => (100 * v).toFixed(0) + '%', yMin: 0, yMax: 2,
    note: 'Distance before stopping, as a share of the track\'s lap length, from the start line without noise: 100% = one full lap, 200% = both laps of the timed run completed. '
      + 'Runs logged before this was fixed (18 December) show a car that stopped in its second lap at 100%: their logs give only the completed lap. '
      + 'Smoothed, each point is the median of that timed run and the 8 before it, so one-off spikes and drops are hidden.',
    series: trackSeries(evalKeys), empty: 'Appears at the first timed run'});
  charts.lap = new LineChart($('lapChart'), {title: 'Timed run: first lap, seconds slower than this run\'s best', xName: 'Update', xInteger: false, xFmt: v => Math.round(v),
    fmt: v => '+' + v.toFixed(1) + ' s', yMin: 0, yMax: 30,
    note: 'Once a driver completes laps, whether it still gets faster: each track\'s first lap from the standing start, minus the fastest first lap of this run on that track (in the legend). '
      + 'Falling: still improving; flat near 0: a plateau. Timed runs without a lap are skipped; laps more than 30 s slower are drawn at the top edge.',
    series: trackSeries(evalKeys), empty: 'Appears at the first completed lap'});
  charts.ep = new LineChart($('epChart'), {title: 'Practice: distance per episode', xName: 'Update', fmt: v => v.toFixed(0) + ' m', yMin: 0,
    note: 'Average over the episodes that ended in this update (with exploration noise, from random points).', series: [{key: 'dist', name: 'Distance', color: SLOTS[0]}]});
  charts.stuck = new LineChart($('stuckChart'), {title: 'Practice: episodes that ended stuck or crashed', xName: 'Update', fmt: v => v.toFixed(0) + '%', yMin: 0, yMax: 100,
    note: 'The rest were cut off at the time limit while still going.', series: [{key: 'stuck', name: 'Stuck', color: SLOTS[1]}]});
  charts.std = new LineChart($('stdChart'), {title: 'Exploration noise', xName: 'Update', fmt: v => v.toFixed(2), yMin: 0,
    note: 'Standard deviation of the random variation added to steering and pedal while practising.',
    series: [{key: 's0', name: 'Steering', color: SLOTS[0]}, {key: 's1', name: 'Pedal', color: SLOTS[1]}]});
}

// one series per timed track: the 4 chart colours, then the same colours dashed
const trackSeries = keys => keys.map((k, i) => ({key: k, name: trackName(k), color: SLOTS[i % SLOTS.length], dash: i >= SLOTS.length}));

const trackName = key => {
  const [kind, id] = key.split(':');
  return kind === 'real' ? (circuits.circuits.find(c => c.id === id)?.name ?? id) : `Generated #${id}`;
};

// Each row's values replaced by the median of that row and the n - 1 before it (fewer at the start).
function trailingMedian(rows, keys, n) {
  return rows.map((r, i) => {
    const out = {x: r.x}, win = rows.slice(Math.max(0, i - n + 1), i + 1);
    for (const k of keys) {
      const v = win.map(w => w[k]).filter(Number.isFinite).sort((a, b) => a - b);
      if (v.length) out[k] = v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
    }
    return out;
  });
}

let runState = null;
async function refresh() {
  const runs = await (await fetch('/experiments/runs', {cache: 'no-store'})).json();
  const sel = $('run'), keep = sel.value;
  // grouped: running first, then finished, then stopped before the end; newest first in each
  sel.innerHTML = [['running', 'Running'], ['finished', 'Finished'], ['stopped', 'Stopped before the end']].map(([st, label]) => {
    const g = runs.filter(r => r.state === st);
    return g.length ? `<optgroup label="${label}">${g.map(r => `<option value="${esc(r.name)}">${esc(r.name)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  const newest = (runs.find(r => r.state === 'running') ?? runs[0])?.name;
  const want = $('follow').checked && runs.length ? newest : (runs.some(r => r.name === keep) ? keep : newest);
  runState = runs.find(r => r.name === want)?.state;
  if (!want) { $('progress').textContent = 'No runs yet in experiments/logs: start one with node experiments/ppo-drive.mjs (see docs/status.md).'; return; }
  sel.value = want;
  const text = await (await fetch(`/experiments/logs/${encodeURIComponent(want)}.log`, {cache: 'no-store'})).text();
  const p = parse(text);
  const keys = p.evals.at(-1)?.tracks.map(t => t.key) ?? [];
  if (want !== run || !charts.eval || charts.keys !== keys.join()) {
    if (want !== run) replay.stop();
    run = want; makeCharts(keys); charts.keys = keys.join();
    // the replay can drive any track: the timed ones first, then the rest of the run's training tracks
    const pool = (p.args?.tracks || []).flatMap(k => k === 'all' ? defaultPool() : [k]), rest = pool.filter(k => !keys.includes(k));
    $('trackPick').innerHTML = `<optgroup label="Timed in this run">${keys.map(k => `<option value="${k}">${esc(trackName(k))}</option>`).join('')}</optgroup>`
      + (rest.length ? `<optgroup label="Also trained on">${rest.map(k => `<option value="${k}">${esc(trackName(k))}</option>`).join('')}</optgroup>` : '');
  }
  parsed = p;
  const last = p.its.at(-1), total = p.args?.iterations;
  $('progress').textContent = last ? `update ${last.it}${total ? ' of ' + total : ''} · ${last.M.toFixed(2)} M decisions${p.evals.length ? ` · ${p.evals.at(-1).min} min` : ''}${p.done ? ' · finished' : runState === 'stopped' ? ' · stopped before the end' : ' · running'}` : 'starting…';
  $('raceBtn').hidden = !p.args?.pack;
  if (!p.args?.pack && replay.mode === 'race') setMode('line');
  $('meta').textContent = p.args ? `Settings: ${JSON.stringify({tracks: p.args.tracks, seed: p.args.seed, env: p.args.env, ppo: p.args.ppo})}` : '';
  const lapsCovered = p.evals.map(e => Object.fromEntries([['x', e.it], ...e.tracks.map(t => {
    const L = getTrack(t.key).length;
    // the distance covered when the log has it (always without laps; after a lap, since 18 December);
    // older logs only gave the completed laps for a car that stopped in its second lap
    return [t.key, t.dist != null ? Math.max(t.laps.length, t.dist * 1000 / L) : t.laps.length];
  })]));
  charts.eval.update($('smoothEval').checked ? trailingMedian(lapsCovered, keys, 9) : lapsCovered);
  // first lap of each timed run against the run's fastest first lap on that track
  const best = Object.fromEntries(keys.map(k => [k, Math.min(...p.evals.map(e => e.tracks.find(t => t.key === k)?.laps[0] ?? Infinity))]));
  const lapGap = p.evals.map(e => Object.fromEntries([['x', e.it], ...e.tracks.filter(t => t.laps.length).map(t => [t.key, t.laps[0] - best[t.key]])]));
  charts.lap.series.forEach(s => { s.name = trackName(s.key) + (Number.isFinite(best[s.key]) ? ` (best ${fmtLap(best[s.key])})` : ''); });
  charts.lap.renderLegend();
  charts.lap.update($('smoothEval').checked ? trailingMedian(lapGap, keys, 9) : lapGap);
  charts.ep.update(p.its.map(r => ({x: r.it, dist: r.dist})));
  charts.stuck.update(p.its.map(r => ({x: r.it, stuck: r.stuck})));
  charts.std.update(p.its.map(r => ({x: r.it, s0: r.s0, s1: r.s1})));
  const ev = p.evals.at(-1);
  $('latest').innerHTML = ev ? `<thead><tr><th>Track</th><th class="num">Result</th><th class="num">Wall</th></tr></thead><tbody>${ev.tracks.map(t =>
    `<tr><td>${esc(trackName(t.key))}</td><td class="num">${[t.laps.length ? t.laps.map(fmtLap).join(' / ') : '', t.dist != null ? `${t.dist.toFixed(2)} km${t.retired ? ', retired' : t.stopped ? ', stopped' : ''}` : t.retired ? 'retired' : ''].filter(Boolean).join(', then ')}</td><td class="num">${t.wall.toFixed(0)}</td></tr>`).join('')}</tbody>`
    : '<tbody><tr><td class="muted">No timed run yet.</td></tr></tbody>';
  if (!replay.race && keys.length) replay.start();
}

// ---------------------------------------------------------------- the replay
const STEP = 0.05;
// The car a saved run trained with: neutral, or with "randomSetup" the random setup ppo-drive.mjs draws
// from the seed (a driver trained on one setup can fail on another).
function carOf(args) {
  const g = new Float32Array(N_GENES).fill(0.5);
  if (args?.randomSetup) { g.set(randomGenes(new Rng((args.seed ?? 1) + 13))); g[IDX.tyre1] = 0.5; }
  return g;
}
// Rivals of a practice-race run ("pack": {"rivals": [...]}): saved drivers, loaded as the run loads them
// (their weights for inputs they never saw cleared, so they ignore other cars). Cached by name.
const rivalCache = {};
async function loadRivals(names) {
  return Promise.all(names.map(async k => rivalCache[k] ??= (async () => {
    const r = await (await fetch(`/experiments/checkpoints/${encodeURIComponent(k)}.resume.json`, {cache: 'no-store'})).json();
    const ppo = PPO.fromState(r.ppo); ppo.clearUnseenInputs();
    return {name: k, ppo, genes: carOf(r.args)};
  })()));
}
const shortName = k => k.replace(/^base-/, '');
// What the app's Brain tab reads (its ctx.show): the replay's race, every car's network and observations.
const brainShow = {race: null, key: '', teams: [], ppos: [], obs: new Float32Array(0)};
const brainCtx = {show: brainShow, trackName: k => trackName(k), frameHooks: [], brainPick: -1};
const replay = {
  view: null, race: null, ppo: null, speed: 1, acc: 0, last: 0, tick: 0, doneAt: 0, repeat: 2, obs: new Float32Array(OBS_SIZE), out: new Float32Array(N_ACT),
  mode: 'line', env: null,          // 'line': the timed run; 'practice': training episodes, one after another; 'race': a practice race
  drivers: null,                    // the other cars' networks, by car index (null for car 0, the run's driver)
  raceFrom: 'last',                 // practice race: the run's driver starts from 'pole' or 'last', in turn
  stop() { this.race = null; },
  async start() {
    const key = $('trackPick').value;
    if (!run || !key) return;
    let st;
    try { st = await (await fetch(`/experiments/checkpoints/${encodeURIComponent(run)}.json`, {cache: 'no-store'})).json(); } catch { this.race = null; return; }
    if (st.obsSize !== OBS_SIZE || st.actSize !== N_ACT) {      // made before the driver's inputs changed: it cannot drive with today's code
      this.race = null;
      $('sight').innerHTML = `<tr><td colspan="4">This run's driver has ${st.obsSize} inputs and ${st.actSize} outputs; today's code has ${OBS_SIZE} and ${N_ACT}, so it cannot be replayed.</td></tr>`;
      return;
    }
    this.ppo = PPO.fromState(st);
    const env = parsed?.args?.env || {};
    this.repeat = env.repeat || 1;
    // damage as the run had it: its timed runs' (evalDamage), or in practice its damage at this checkpoint
    const a0 = parsed?.args || {}, itNow = parsed?.its.at(-1)?.it ?? 0, ramp = a0.damageRamp;
    const practiceDamage = ramp ? (ramp[2] ?? 1) * Math.min(1, Math.max(0, (itNow - ramp[0]) / (ramp[1] - ramp[0]))) : env.damage ?? 0;
    const tr = getTrack(key), rc = raceConfig({mode: 'laps', nLaps: 2, timeLimit: 300, collisions: false, dirtyAir: false, tyreWear: 0, fuelKg: 0,
      pitstops: false, damageScale: a0.evalDamage ?? 0, stuckTimeout: env.stuckTimeout ?? 6});
    // the car the run trained and was timed with: neutral, or with "randomSetup" the random setup
    // ppo-drive.mjs draws from the seed (a driver trained on one setup can fail on another)
    const args = parsed?.args || {}, genes = carOf(args), pack = args.pack;
    // self-play runs: every rival drives this checkpoint's network, on its own car
    const rivals = (pack ? await loadRivals(pack.rivals ?? []).catch(() => []) : []).map(r => pack.selfPlay ? {...r, ppo: this.ppo} : r);
    this.env = null; this.drivers = null;
    if (this.mode === 'race' && rivals.length) {
      // as the run measures it: a standing start on the real grid, 2 laps, no noise, collisions and damage
      this.raceFrom = this.raceFrom === 'pole' ? 'last' : 'pole';
      const n = Math.min(pack.cars ?? 5, 1 + rivals.length), field = rivals.slice(0, n - 1);
      const order = this.raceFrom === 'pole' ? [null, ...field] : [...field, null];
      const rrc = raceConfig({mode: 'laps', nLaps: 2, timeLimit: 300, collisions: true, dirtyAir: true, stewards: false, tyreWear: 0, fuelKg: 0,
        pitstops: false, damageScale: a0.evalDamage ?? 1, stuckTimeout: env.stuckTimeout ?? 6});
      // car 0 is always the run's driver; the grid slot puts it on pole or last
      const cars = [null, ...field], slots = cars.map(d => order.indexOf(d));
      this.race = new Race(tr, n, n, rrc, {genes: cars.map(d => d ? d.genes : genes), seed: 1, grid: slots,
        names: cars.map(d => d ? shortName(d.name) : 'this driver'), timing: true});
      this.drivers = cars;
    } else if (this.mode === 'practice' && rivals.length && Math.random() < (pack.envShare ?? 0.5)) {
      // a practice race episode, started as in training (grid or scattered), the run's driver with its noise
      this.env = new PackEnv([tr], new Rng(Math.floor(Math.random() * 1e9)), {...env, ...pack}, genes, rivals);
      this.env.rc.damageScale = practiceDamage;
      this.env.reset();
      this.race = this.env.race;
      this.drivers = [null, ...this.env.lineup.map(k => rivals[k])];
      this.race.names = ['this driver', ...this.env.lineup.map(k => shortName(rivals[k].name))];
    } else if (this.mode === 'practice') {
      // a training episode on this track, started exactly as in training (start line, rolling, corner or
      // own-stopping-place starts, with the run's shares), driven with the training noise
      let own = [];
      if (env.ownShare > 0) {
        try { own = (await (await fetch(`/experiments/checkpoints/${encodeURIComponent(run)}.resume.json`, {cache: 'no-store'})).json()).own || []; } catch {}
      }
      this.env = new DriveEnv([tr], new Rng(Math.floor(Math.random() * 1e9)), env, genes);
      this.env.ownPoints = own.filter(p => p.key === key).map(p => ({tr, s: p.s}));
      this.env.rc.damageScale = practiceDamage;
      this.env.reset();
      this.race = this.env.race;
    } else this.race = new Race(tr, 1, 1, rc, {genes: [genes], seed: 1, names: ['driver'], timing: true});
    this.acts = new Float32Array(this.race.n * N_ACT);
    this.prevAll = null;
    Object.assign(brainShow, {race: this.race, key, repeat: this.repeat, teams: [...Array(this.race.n).keys()],
      ppos: [this.ppo, ...(this.drivers ?? []).slice(1).map(d => d.ppo)], obs: new Float32Array(this.race.n * OBS_SIZE)});
    observe(this.race, brainShow.obs);
    Object.assign(this, {acc: 0, tick: 0, doneAt: 0, prev: null, updates: st.updates, hits: [], carHits: [], trail: [], accel: 0, learnerStuck: false});
    observe(this.race, this.seenNow); this.seenBefore.set(this.seenNow);
    this.view.setTrack(tr);
    this.view.fx?.clear();   // skid marks, smoke and spray (render.js) start afresh with each run
  },
  // the overlay's inputs after the last step and the one before, blended for drawing between steps
  seenNow: new Float32Array(OBS_SIZE), seenBefore: new Float32Array(OBS_SIZE),
  step() {
    const r = this.race, c = r.c, n = r.n;
    this.prev = {x: c.x[0], y: c.y[0], yaw: c.yaw[0], s: c.s[0]};
    this.prevAll = Array.from({length: n}, (_, i) => ({x: c.x[i], y: c.y[i], yaw: c.yaw[i]}));
    this.seenBefore.set(this.seenNow);
    if (this.tick++ % this.repeat === 0) {
      if (n > 1) {
        // every car decides on the same moment's observations; the rivals without noise
        const all = this.obsAll?.length === n * OBS_SIZE ? this.obsAll : (this.obsAll = new Float32Array(n * OBS_SIZE));
        observe(r, all); this.obs.set(all.subarray(0, OBS_SIZE));
        for (let i = 1; i < n; i++) rivalAction(this.drivers[i].ppo, all, i * OBS_SIZE, this.acts, i * N_ACT);
      } else observe(r, this.obs);
      const d = this.ppo.act(this.obs, 0, null, 0, this.mode !== 'practice');
      for (let j = 0; j < N_ACT; j++) this.out[j] = Math.max(-1, Math.min(1, d.a[j]));
      this.acts.set(this.out, 0);
    }
    const before = c.wallImpact[0], contactBefore = r.contact[0], faultBefore = r.atFault[0];
    r.step(this.acts);
    // a practice race episode ends as in training: the run's driver stuck (its own, shorter rule) or out
    if (this.env && n > 1 && (c.dnf[0] || (c.active[0] && r.t - r.bestProgressT[0] > r.cfg.stuckTimeout))) { r.done = true; this.learnerStuck = !c.dnf[0]; }
    // a wall hit: the simulation adds up impact speed above 2.5 m/s (walls() in physics.js)
    if (c.wallImpact[0] > before) this.hits.push({x: c.x[0], y: c.y[0], v: c.wallImpact[0] - before + 2.5, t: r.t});
    // a hit with another car: the race adds up the impact speed of every contact (race.js contact, atFault);
    // contacts with the same car less than 0.6 s apart are one hit
    const dc = r.contact[0] - contactBefore;
    if (dc > 0.5) {
      let j = -1, dj = Infinity;
      for (let i = 1; i < n; i++) { const d = Math.hypot(c.x[i] - c.x[0], c.y[i] - c.y[0]); if (d < dj) { dj = d; j = i; } }
      const last = this.carHits.at(-1), fault = r.atFault[0] - faultBefore;
      // one hit: its hardest impact (a step's contact can add several small ones), fault summed for the share
      if (last && last.j === j && r.t - last.end < 0.6) { last.v = Math.max(last.v, dc); last.sum += dc; last.fault += fault; last.end = r.t; }
      else this.carHits.push({car: true, j, with: r.names[j], x: c.x[0], y: c.y[0], v: dc, sum: dc, fault, t: r.t, end: r.t});
    }
    // trajectory: position, speed and the change of speed (m/s², lightly smoothed against step-to-step jitter)
    const v = c.speed(0), last = this.trail.at(-1);
    if (last) this.accel += ((v - last.v) / STEP - this.accel) * 0.5;
    this.trail.push({x: c.x[0], y: c.y[0], v, a: this.accel});
    observe(r, this.seenNow);
    observe(r, brainShow.obs);
  },
};

// ---------------------------------------------------------------- what the driver sees
// Decoded from the driver's own inputs (the same numbers its network reads), drawn over the track
// in world coordinates. The real track stays visible underneath for comparison.
const IX = {preview: OBS_LABELS.indexOf(`preview${PREVIEW[0]}_x`), side: OBS_LABELS.indexOf(`ahead${SIDE_PREVIEW[0]}_edge_left`),
  roomL: OBS_LABELS.indexOf('room_left'), roomR: OBS_LABELS.indexOf('room_right'), edgeL: OBS_LABELS.indexOf('edge_left'),
  edgeR: OBS_LABELS.indexOf('edge_right'), hs: OBS_LABELS.indexOf('heading_sin'), hc: OBS_LABELS.indexOf('heading_cos'), corner: OBS_LABELS.indexOf(`corner${CORNER_WINDOWS[0][0]}_${CORNER_WINDOWS[0][1]}`)};
const seen = new Float32Array(OBS_SIZE);
const radiusOf = v => v > 0.2 ? 40 / (v * v) : Infinity;             // corner input = sqrt(40 / radius), capped at 3; wider than 1 km = straight
const CORNER_COLORS = ['#f2c14e', '#e76624', '#eb6263', '#c25bd6'];
const RUNOFF_COLORS = ['#c3c8d0', '#5fbf6a', '#d9a35b'];             // tarmac, grass, gravel (overlay)

function viewTransform(view) {      // the same transform TrackView.draw used for this frame
  const W = view.canvas.width, H = view.canvas.height, b = view.bounds;
  let s, cx, cy;
  if (view.mode === 'follow' && view.cam) { s = view.zoom * view.dpr; cx = view.cam.x; cy = view.cam.y; }
  else { s = Math.min(W / (b.x1 - b.x0), H / (b.y1 - b.y0)) * 0.94; cx = (b.x0 + b.x1) / 2; cy = (b.y0 + b.y1) / 2; }
  return {s, ox: W / 2 - cx * s, oy: H / 2 + cy * s};
}

// pose: where the car is drawn this frame (between two physics steps, a = how far from the previous one)
function drawSight(r, pose) {
  const view = replay.view, g = view.ctx, c = r.c, tr = r.track, dpr = view.dpr, S0 = pose.s;
  for (let k = 0; k < OBS_SIZE; k++) seen[k] = replay.seenBefore[k] + (replay.seenNow[k] - replay.seenBefore[k]) * pose.a;
  const {s, ox, oy} = viewTransform(view), px = 1 / s * dpr;          // px: one CSS pixel in metres
  const X = pose.x, Y = pose.y, cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw);
  const W = (f, l) => [X + f * cy - l * sy, Y + f * sy + l * cy];     // car frame (forward, left) -> world
  g.save(); g.setTransform(s, 0, 0, -s, ox, oy); g.lineJoin = 'round'; g.lineCap = 'round';
  // corner windows: the stretch of track each corner input covers, coloured, with the radius it reports
  const labels = [];
  CORNER_WINDOWS.forEach(([a, b], k) => {
    const v = seen[IX.corner + k], R = radiusOf(v);
    g.strokeStyle = CORNER_COLORS[k]; g.globalAlpha = 0.25 + 0.25 * Math.min(1, v / 2); g.lineWidth = Math.max(2 * tr.halfWidth, 10 * px);
    g.beginPath();
    for (let d = a; d <= b; d += 4) { const p = tr.pointAt(S0 + d); if (d === a) g.moveTo(p.x, p.y); else g.lineTo(p.x, p.y); }
    g.stroke();
    const m = tr.pointAt(S0 + (a + b) / 2);
    labels.push([m.x, m.y, `${a}-${b} m: ${Number.isFinite(R) ? `tightest r ${R < 10 ? R.toFixed(1) : R.toFixed(0)} m` : 'straight'}`, CORNER_COLORS[k]]);
  });
  g.globalAlpha = 1;
  // The track frame at the car, decoded from its inputs: the angle between its nose and the track gives
  // the track direction (tf, tl) and left normal (nf, nl) in the car frame; its distances to the two
  // edges give its offset from the centreline. Distances across the track are measured along that
  // normal, not sideways from the car's nose.
  const he = Math.atan2(seen[IX.hs], seen[IX.hc]), tf = Math.cos(he), tl = -Math.sin(he), nf = Math.sin(he), nl = Math.cos(he);
  const off = (seen[IX.edgeR] - seen[IX.edgeL]) * 10 / 2, centre = [-off * nf, -off * nl];
  // wall distances beside the car, along the track normal
  g.strokeStyle = '#9aa3ad'; g.lineWidth = 3 * px;
  for (const [room, side] of [[seen[IX.roomL] * 20, 1], [seen[IX.roomR] * 20, -1]]) {
    const f = side * room * nf, l = side * room * nl, [a1, b1] = W(f - 4 * tf, l - 4 * tl), [a2, b2] = W(f + 4 * tf, l + 4 * tl);
    g.beginPath(); g.moveTo(a1, b1); g.lineTo(a2, b2); g.stroke();
  }
  // the centreline points it sees, joined: the path its network gets (from the centreline beside the car)
  const pts = [centre, ...PREVIEW.map((d, k) => [seen[IX.preview + 2 * k] * d, seen[IX.preview + 2 * k + 1] * d])];
  g.strokeStyle = '#338ced'; g.lineWidth = 2.5 * px; g.setLineDash([6 * px, 4 * px]);
  g.beginPath(); pts.forEach(([f, l], k) => { const [x, y] = W(f, l); if (k) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke();
  g.setLineDash([]);
  // each side at 0, 30, 80, 160 and 300 m (placed along the seen path): green to the track edge, then
  // the run-off coloured by its surface out to the wall, which ends in a grey cap
  const along = d => {           // point and direction at distance d along the seen polyline
    if (d === 0) return {f: centre[0], l: centre[1], nf, nl};       // beside the car: the track's own normal
    const ds = [0, ...PREVIEW];
    let k = 1; while (k < ds.length - 1 && ds[k] < d) k++;
    const t = Math.max(0, Math.min(1, (d - ds[k - 1]) / (ds[k] - ds[k - 1]))), [f0, l0] = pts[k - 1], [f1, l1] = pts[k];
    const L = Math.hypot(f1 - f0, l1 - l0) || 1;
    return {f: f0 + (f1 - f0) * t, l: l0 + (l1 - l0) * t, nf: -(l1 - l0) / L, nl: (f1 - f0) / L};
  };
  SIDE_PREVIEW.forEach((d, k) => {
    const b = IX.side + 6 * k, p = along(d);
    for (const [sg, edge, wall, surf] of [[1, seen[b] * 10, seen[b + 2] * 20, seen[b + 4]], [-1, seen[b + 1] * 10, seen[b + 3] * 20, seen[b + 5]]]) {
      const at = off => W(p.f + p.nf * sg * off, p.l + p.nl * sg * off), seg = (a, z, col, w) => {
        const [x1, y1] = at(a), [x2, y2] = at(z); g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
      };
      seg(0, edge, '#8fd3ff', 2.5 * px);
      seg(edge, wall, RUNOFF_COLORS[Math.round(surf * 2)], 4 * px);
      const [cx1, cy1] = W(p.f + p.nf * sg * wall - p.nl * 3, p.l + p.nl * sg * wall + p.nf * 3), [cx2, cy2] = W(p.f + p.nf * sg * wall + p.nl * 3, p.l + p.nl * sg * wall - p.nf * 3);
      g.strokeStyle = '#9aa3ad'; g.lineWidth = 3 * px; g.beginPath(); g.moveTo(cx1, cy1); g.lineTo(cx2, cy2); g.stroke();
    }
  });
  g.fillStyle = '#338ced'; g.strokeStyle = '#0c0d0f'; g.lineWidth = 1.5 * px;
  pts.slice(1).forEach(([f, l]) => { const [x, y] = W(f, l); g.beginPath(); g.arc(x, y, 4 * px, 0, 7); g.fill(); g.stroke(); });
  g.restore();
  // labels in screen space
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.font = `${11 * dpr}px system-ui, sans-serif`; g.textBaseline = 'middle';
  if (view.mode === 'follow') PREVIEW.forEach((d, k) => {
    const [x, y] = W(pts[k + 1][0], pts[k + 1][1]); g.fillStyle = '#cfe3fb'; g.fillText(`${d} m`, ox + x * s + 7 * dpr, oy - y * s);
  });
  for (const [x, y, text, col] of labels) {
    const sx = ox + x * s + 12 * dpr, sy2 = oy - y * s, w = g.measureText(text).width + 8 * dpr;
    g.fillStyle = 'rgba(12,13,15,0.8)'; g.fillRect(sx, sy2 - 8 * dpr, w, 16 * dpr);
    g.fillStyle = col; g.fillRect(sx, sy2 - 8 * dpr, 3 * dpr, 16 * dpr);
    g.fillStyle = '#efefef'; g.fillText(text, sx + 6 * dpr, sy2);
  }
  g.restore();
  // the true tightest radius in each window, for comparison with what the input reports
  $('sight').innerHTML = CORNER_WINDOWS.map(([a, b], k) => {
    let kmax = 0; for (let d = a; d <= b; d += 2) kmax = Math.max(kmax, Math.abs(tr.curv[tr.pointAt(S0 + d).i]));
    const R = radiusOf(seen[IX.corner + k]);
    return `<tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${CORNER_COLORS[k]};margin-right:6px"></i>${a}-${b} m</td><td class="num">${seen[IX.corner + k].toFixed(2)}</td><td class="num">${Number.isFinite(R) ? R.toFixed(1) + ' m' : '–'}</td><td class="num">${kmax > 1e-4 ? (1 / kmax).toFixed(1) + ' m' : '–'}</td></tr>`;
  }).join('');
}

function frame(t) {
  const dt = Math.min(0.1, (t - replay.last) / 1000 || 0);
  replay.last = t;
  const r = replay.race;
  if (r) {
    if (!r.done) {
      replay.acc += dt * replay.speed;
      let n = 0;
      while (replay.acc >= STEP && !r.done && n++ < 400) { replay.step(); replay.view.fx.step(replay.race); replay.acc -= STEP; }
    } else if (!replay.doneAt) replay.doneAt = t;
    else if (t - replay.doneAt > 3000) replay.start();
    const c = r.c, a = r.done ? 1 : Math.min(1, replay.acc / STEP), p = replay.prev;
    replay.view.fx.now = r.t - (1 - a) * STEP;
    let x = c.x[0], y = c.y[0], yaw = c.yaw[0], sNow = c.s[0];
    if (p) {
      x = p.x + (x - p.x) * a; y = p.y + (y - p.y) * a; let d = yaw - p.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); yaw = p.yaw + d * a;
      let ds = sNow - p.s; if (Math.abs(ds) > r.track.length / 2) ds -= Math.sign(ds) * r.track.length;   // across the line
      sNow = p.s + ds * a;
    }
    const cars = [{x, y, yaw, color: TEAMS[0].color, label: r.n > 1 ? 'this driver' : '', out: (r.stopped[0] || c.dnf[0]) && !r.finished[0]}];
    for (let i = 1; i < r.n; i++) {
      const q = replay.prevAll?.[i];
      let xi = c.x[i], yi = c.y[i], wi = c.yaw[i];
      if (q) { xi = q.x + (xi - q.x) * a; yi = q.y + (yi - q.y) * a; let d = wi - q.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); wi = q.yaw + d * a; }
      cars.push({x: xi, y: yi, yaw: wi, color: TEAMS[i % TEAMS.length].color, label: r.names[i], out: !!c.dnf[i] || !c.active[i]});
    }
    replay.view.draw(cars, {focus: 0});
    if ($('sightOn').checked) drawSight(r, {x, y, yaw, s: sNow, a: p ? a : 1});
    if ($('hitsOn').checked) drawHits(r, {x, y});
    if (t - (replay.outsAt || 0) > 100) { replay.outsAt = t; drawOuts(r); drawDamage(r); }
    const laps = [...Array(r.laps[0]).keys()].length ? `Last lap ${Number.isFinite(r.lastLap[0]) ? fmtLap(r.lastLap[0]) : '–'} · best ${Number.isFinite(r.bestLap[0]) ? fmtLap(r.bestLap[0]) : '–'}` : 'No lap yet';
    // a practice episode ends as in training: stuck or crashed out, or cut off at the time limit
    const e = replay.env, ended = r.stuck[0] || r.c.dnf[0] || replay.learnerStuck ? (r.c.dnf[0] ? 'Crashed out.' : 'Stopped: no progress for ' + r.cfg.stuckTimeout + ' s.') : null;
    $('status').innerHTML = replay.mode === 'race' && r.n > 1 ? raceText(r)
      : e
      ? `<b>${(c.speed(0) * 3.6).toFixed(0)} km/h</b> · ${(Math.max(0, r.progress[0]) / 1000).toFixed(2)} km driven · ${r.t.toFixed(1)} of ${r.cfg.timeLimit} s<br>${startText(e)}<br>`
        + `${ended || (r.done ? 'Cut off at the time limit, still going.' : 'Driving, with the training noise.')}<br><span class="small">Checkpoint after ${replay.updates} updates.</span><br>${hitsText(r)}`
      : `<b>${(c.speed(0) * 3.6).toFixed(0)} km/h</b> · ${(Math.max(0, r.progress[0]) / 1000).toFixed(2)} km · ${r.t.toFixed(1)} s<br>${laps}<br>`
      + `${r.finished[0] ? 'Finished its 2 laps.' : c.dnf[0] ? 'Retired: race-ending damage.' : r.stopped[0] ? 'Stopped: no progress for ' + r.cfg.stuckTimeout + ' s.' : 'Driving.'}<br><span class="small">Checkpoint after ${replay.updates} updates.</span><br>${hitsText(r)}`;
  }
  for (const h of brainCtx.frameHooks) h(t);
  requestAnimationFrame(frame);
}

// Steering, pedal and reverse request, as the app's Brain tab shows them: a bar from the centre, coloured
// by value. These are the values the car gets (clipped to -1..1; in practice starts, with the noise).
const OUTS = ['Steer', 'Pedal', 'Reverse'];
function drawOuts(r) {
  const v = replay.out, c = r.c;
  const words = [v[0] < -0.05 ? 'right' : v[0] > 0.05 ? 'left' : 'straight', v[1] >= 0 ? 'throttle' : 'brake', c.reverse[0] ? 'reverse' : v[2] > 0.5 ? 'asks' : 'forward'];
  $('outs').innerHTML = OUTS.map((k, j) => `<div class="o"><span class="label">${k}</span><i><b style="left:${v[j] < 0 ? 50 + 50 * v[j] : 50}%;width:${50 * Math.abs(v[j])}%;background:${diverging(v[j])}"></b></i>`
    + `<span class="num">${v[j].toFixed(2)} <span class="muted">${words[j]}</span></span></div>`).join('');
}

// ---------------------------------------------------------------- trajectory
// The line behind the car: width from speed, colour from acceleration (blue up to 8 m/s², light grey when
// coasting, orange then red braking down to -35 m/s²). Consecutive pieces of the same colour and width are
// drawn as one path, so a long replay stays cheap to draw.
const COAST = [190, 190, 200], ACCEL = [47, 140, 255], BRAKE1 = [255, 138, 31], BRAKE2 = [235, 60, 60];
const mix = (p, q, f) => p.map((x, i) => Math.round(x + (q[i] - x) * f));
function trailColor(a) {
  if (a >= 0) return mix(COAST, ACCEL, Math.min(1, a / 8));
  const t = Math.min(1, -a / 35);
  return t < 0.5 ? mix(COAST, BRAKE1, t * 2) : mix(BRAKE1, BRAKE2, (t - 0.5) * 2);
}
// Drawn by the track view between the track and the car (its underlay hook), so the car stays on top.
function drawTrail(g, {s, ox, oy}) {
  const tr = replay.trail;
  if (!$('trailOn').checked || tr.length < 2) return;
  const px = replay.view.dpr / s;
  g.save(); g.setTransform(s, 0, 0, -s, ox, oy); g.lineCap = 'round'; g.lineJoin = 'round';
  // quantised colour (21 steps from braking to accelerating) and width (12 steps up to 300 km/h)
  const ci = a => a >= 0 ? 10 + Math.round(10 * Math.min(1, a / 8)) : 10 - Math.round(10 * Math.min(1, -a / 35));
  const wi = v => Math.round(11 * Math.min(1, v / 83.3));
  let key = -1;
  // up to the step before the newest: the car is drawn between those two, so the line stays behind it
  for (let i = 1; i < tr.length - 1; i++) {
    const p = tr[i - 1], q = tr[i], k = ci(q.a) * 100 + wi(q.v);
    if (Math.hypot(q.x - p.x, q.y - p.y) > 50) { if (key >= 0) g.stroke(); key = -1; continue; }   // a jump: new episode or reset
    if (k !== key) {
      if (key >= 0) g.stroke();
      key = k; const c = Math.floor(k / 100) - 10, w = k % 100;
      g.strokeStyle = `rgb(${trailColor(c >= 0 ? c / 10 * 8 : c / 10 * 35).join(',')})`; g.lineWidth = (1.5 + 7.5 * w / 11) * px;
      g.beginPath(); g.moveTo(p.x, p.y);
    }
    g.lineTo(q.x, q.y);
  }
  if (key >= 0) g.stroke();
  g.restore();
}

// ---------------------------------------------------------------- hits (walls and other cars)
// A mark where each wall hit happened, sized and coloured by impact speed (yellow up to 18 km/h, orange up to
// 36, red above), and a ring round the car for a moment after each hit.
const hitColor = v => v * 3.6 < 18 ? '#f2c14e' : v * 3.6 < 36 ? '#ff8a1f' : '#eb4b4b';
// Wall hits are dots, hits with other cars diamonds (white edge: the stewards' rule blames this driver).
// Size and colour from the impact speed: yellow under 18 km/h, orange under 36, red above.
function drawHits(r, car) {
  const view = replay.view, g = view.ctx, {s, ox, oy} = viewTransform(view), px = view.dpr / s, hits = replay.hits, carHits = replay.carHits;
  if (!hits.length && !carHits.length) return;
  g.save(); g.setTransform(s, 0, 0, -s, ox, oy);
  for (const h of hits) {
    g.beginPath(); g.arc(h.x, h.y, (3 + Math.min(9, h.v * 0.6)) * px, 0, 2 * Math.PI);
    g.fillStyle = hitColor(h.v) + 'b0'; g.fill(); g.lineWidth = 1.5 * px; g.strokeStyle = '#111'; g.stroke();
  }
  for (const h of carHits) {
    const q = (4 + Math.min(10, h.v * 0.6)) * px;
    g.beginPath(); g.moveTo(h.x, h.y + q); g.lineTo(h.x + q, h.y); g.lineTo(h.x, h.y - q); g.lineTo(h.x - q, h.y); g.closePath();
    g.fillStyle = hitColor(h.v) + 'c0'; g.fill(); g.lineWidth = (h.fault > h.sum / 2 ? 2 : 1.5) * px; g.strokeStyle = h.fault > h.sum / 2 ? '#f2f2f4' : '#111'; g.stroke();
  }
  const last = [hits.at(-1), carHits.at(-1)].filter(Boolean).sort((p, q) => q.t - p.t)[0], age = r.t - last.t;
  if (age < 1.2) {
    g.beginPath(); g.arc(car.x, car.y, (14 + 22 * age) * px, 0, 2 * Math.PI);
    g.lineWidth = 3 * px; g.strokeStyle = hitColor(last.v); g.globalAlpha = 1 - age / 1.2; g.stroke();
  }
  g.restore();
}
function hitsText(r) {
  const hits = replay.hits;
  const hardest = hits.reduce((m, h) => Math.max(m, h.v), 0);
  let t = hits.length ? `Wall hits (dots): <b style="font-size:inherit">${hits.length}</b>, hardest ${(hardest * 3.6).toFixed(0)} km/h` : 'No wall hits';
  if (r.n > 1) {
    const ch = replay.carHits, mine = ch.filter(h => h.fault > h.sum / 2).length, top = ch.reduce((m, h) => h.v > m.v ? h : m, {v: 0});
    t += ch.length ? ` · hits with other cars (diamonds): <b style="font-size:inherit">${ch.length}</b>, ${mine} this driver's fault (white edge), hardest ${(top.v * 3.6).toFixed(0)} km/h with ${esc(top.with)}`
      : ' · no hits with other cars';
  }
  if (r.cfg.damageScale > 0) t += ` · damage on${r.cfg.damageScale < 1 ? ` (${Math.round(100 * r.cfg.damageScale)}% of a race's)` : ''}`;
  else t += ' · damage off';
  return `<span class="small">${t}</span>`;
}

// ---------------------------------------------------------------- car damage
// The car from above, each part coloured by its damage (physics.js applyDamage): grey intact, then yellow,
// orange, red at 100%. Shown only when the replay has damage on. Suspension or chassis at 100% retires the car.
const DMG_STOPS = [[0, [58, 58, 66]], [0.25, [242, 193, 78]], [0.6, [255, 138, 31]], [1, [235, 75, 75]]];
function dmgColor(v) {
  v = Math.max(0, Math.min(1, v));
  let k = 1; while (k < DMG_STOPS.length - 1 && v > DMG_STOPS[k][0]) k++;
  const [a, ca] = DMG_STOPS[k - 1], [b, cb] = DMG_STOPS[k], f = (v - a) / (b - a);
  return `rgb(${ca.map((x, i) => Math.round(x + (cb[i] - x) * f)).join(',')})`;
}
function drawDamage(r) {
  const el = $('damage'), on = r.cfg.damageScale > 0;
  el.hidden = !on;
  if (!on) return;
  const c = r.c, pct = v => `${Math.round(100 * Math.min(1, v))}%`, PUNCT = 'rgb(235,75,75)', TYRE = '#1c1c21';
  $('dmgWingF').setAttribute('fill', dmgColor(c.dmgWing[0]));
  for (const e of $('dmgFloor').children) e.setAttribute('fill', dmgColor(c.dmgFloor[0]));
  $('dmgChassis').setAttribute('fill', dmgColor(c.dmgChassis[0]));
  $('dmgArms').setAttribute('stroke', dmgColor(c.dmgSusp[0]));
  for (const id of ['tyreFL', 'tyreFR']) $(id).setAttribute('fill', c.punctF[0] ? PUNCT : TYRE);
  for (const id of ['tyreRL', 'tyreRR']) $(id).setAttribute('fill', c.punctR[0] ? PUNCT : TYRE);
  const pull = c.steerPull[0], rows = [['Front wing', pct(c.dmgWing[0])], ['Floor', pct(c.dmgFloor[0])], ['Suspension', pct(c.dmgSusp[0])],
    ['Chassis', pct(c.dmgChassis[0])], ['Tyres', c.punctF[0] || c.punctR[0] ? `puncture ${c.punctF[0] ? 'front' : ''}${c.punctF[0] && c.punctR[0] ? ' + ' : ''}${c.punctR[0] ? 'rear' : ''}` : 'fine']];
  if (Math.abs(pull) > 0.001) rows.push(['Steering', `pulls ${pull > 0 ? 'left' : 'right'}`]);
  $('damageList').innerHTML = rows.map(([k, v]) => `<span class="muted">${k}</span><span class="num">${v}</span>`).join('')
    + (c.dnf[0] ? '<span style="grid-column:1/-1;color:#eb4b4b"><b>Retired</b>: race-ending damage</span>' : '');
}

// A practice race's standings: position, car, laps or distance, and how it ended; contact for every car.
function raceText(r) {
  const c = r.c, key = i => r.finished[i] ? r.finishTime[i] : 1e6 - r.progress[i];
  const order = [...Array(r.n).keys()].sort((p, q) => key(p) - key(q));
  const state = i => r.finished[i] ? fmtLap(r.finishTime[i]) : c.dnf[i] ? (r.events.some(e => e[2] === `${r.names[i]} retires - stuck`) ? 'out: stuck' : 'out: damage')
    : `${(Math.max(0, r.progress[i]) / 1000).toFixed(2)} km`;
  const rows = order.map((i, k) => `<tr${i === 0 ? ' style="font-weight:600"' : ''}><td>P${k + 1}</td><td><span class="tbar" style="display:inline-block;width:4px;height:10px;margin-right:5px;background:${TEAMS[i % TEAMS.length].color}"></span>${esc(r.names[i])}</td>`
    + `<td class="num">${state(i)}</td><td class="num muted">contact ${r.contact[i].toFixed(0)}, fault ${r.atFault[i].toFixed(0)}</td></tr>`).join('');
  return `Practice race, ${r.n} cars, 2 laps, this driver from <b>${replay.raceFrom}</b> (from pole and from last in turn) · ${r.t.toFixed(1)} s`
    + `<table class="small" style="margin:4px 0">${rows}</table><span class="small">Checkpoint after ${replay.updates} updates. Contact: m/s of car-to-car impact, fault: the part the stewards' rule blames on that car.</span><br>${hitsText(r)}`;
}

// what kind of practice start this episode had
function startText(e) {
  const at = km => `${(km / 1000).toFixed(2)} km`, roll = e.rolling ? 'rolling' : 'from standstill';
  if (e.startKind === 'grid') return `Practice race, standing start from grid slot ${e.slot + 1} of ${e.n}.`;
  if (e.startKind === 'grass') return `Off the track, on the run-off beside it near ${at(e.startPlace)}, ${(e.race.c.vx[0] * 3.6).toFixed(0)} km/h at the start: rejoin practice.`;
  if (e.startKind === 'scatter') return `Practice race, all ${e.n} cars scattered within ${e.cfg.spread} m and already moving.`;
  return e.startKind === 'line' ? 'Start line, from standstill.'
    : e.startKind === 'own' ? `Before a place where this driver stopped (${at(e.startPlace)}), ${roll}.`
    : e.startKind === 'corner' ? `Before a hard corner (${at(e.startPlace)}), ${roll}.`
    : `Random place on the lap, ${roll}.`;
}
const NOTES = {
  line: 'The run\'s most recent checkpoint (saved at every timed run), driving from the start line without noise, as in the timed run. It reloads the checkpoint each time it starts again.',
  practice: 'The run\'s most recent checkpoint in practice episodes on this track, one after another: started as in training (start line, rolling, before a hard corner or, if the run uses them, before its own stopping places, with the run\'s shares; in a run with practice races, that share of episodes among its rivals), with the training noise, until it stops or reaches the episode time limit.',
  race: 'The run\'s most recent checkpoint in a 2-lap practice race against the run\'s rivals (saved drivers, frozen, no noise), as the run measures it: standing start on the real grid, collisions, dirty air and damage, from pole and from last in turn. Rivals are labelled by their saved name (whose car they drive); in a self-play run they all drive this checkpoint\'s network.',
};
function setMode(m) {
  replay.mode = m; $('replayNote').textContent = NOTES[m];
  document.querySelectorAll('[data-start]').forEach(x => x.classList.toggle('on', x.dataset.start === m));
  replay.start();
}

async function boot() {
  const tum = await fetch('/tracks/tum-widths.json').then(r => r.ok ? r.json() : null).catch(() => null);
  circuits = withTum(await (await fetch('/tracks/circuits.json')).json(), tum);
  setCircuits(circuits);
  initBrain($('brain'), brainCtx).show();
  replay.view = new TrackView($('track')); replay.view.fx = new TrackFx(); replay.view.mode = 'follow'; replay.view.underlay = drawTrail;
  $('run').onchange = () => { $('follow').checked = false; refresh(); };
  $('trackPick').onchange = () => replay.start();
  $('replayNote').textContent = NOTES.line;
  for (const b of document.querySelectorAll('[data-start]')) b.onclick = () => setMode(b.dataset.start);
  $('smoothEval').onchange = () => refresh();
  for (const b of document.querySelectorAll('[data-speed]')) b.onclick = () => {
    replay.speed = +b.dataset.speed; document.querySelectorAll('[data-speed]').forEach(x => x.classList.toggle('on', x === b));
  };
  for (const b of document.querySelectorAll('[data-cam]')) b.onclick = () => {
    replay.view.mode = b.dataset.cam; replay.view.cam = null; document.querySelectorAll('[data-cam]').forEach(x => x.classList.toggle('on', x === b));
  };
  await refresh();
  setInterval(() => refresh().catch(err => console.error(err)), 5000);
  requestAnimationFrame(frame);
}
boot().catch(err => { console.error(err); document.body.insertAdjacentHTML('afterbegin', `<p class="fatal">Could not start: ${esc(err.message)}</p>`); });
