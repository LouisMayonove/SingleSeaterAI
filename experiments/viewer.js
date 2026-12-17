// Live viewer for experiment runs (served by tools/serve.mjs at /experiments/viewer.html).
// Reads experiments/logs/<run>.log every few seconds and plots it; replays the run's latest
// checkpoint (experiments/checkpoints/<run>.json) on track with the app's own code.

import {LineChart} from '/js/chart.js';
import {TrackView} from '/js/render.js';
import {setCircuits, getTrack} from '/js/tracks.js';
import {Race} from '/js/race.js';
import {raceConfig, TEAMS} from '/js/config.js';
import {observe, OBS_SIZE} from '/js/brain.js';
import {PPO} from '/js/rl/ppo.js';
import {SLOTS} from '/js/tabs/colors.js';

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
        return {key, laps, dist: km ? +km[1] : null, stopped: /stopped/.test(seg), wall};
      });
      out.evals.push({it: out.its.at(-1)?.it ?? 0, min: +m[2], tracks});
    }
  }
  return out;
}

const charts = {};
function makeCharts(evalKeys) {
  charts.eval = new LineChart($('evalChart'), {title: 'Timed run: distance before stopping', xName: 'Update', fmt: v => v.toFixed(2) + ' km', yMin: 0,
    note: 'From the start line, no noise, 2 laps at most. A track that completes its 2 laps shows 2 laps of distance.',
    series: evalKeys.slice(0, 4).map((k, i) => ({key: k, name: trackName(k), color: SLOTS[i]})), empty: 'Appears at the first timed run'});
  charts.ep = new LineChart($('epChart'), {title: 'Practice: distance per episode', xName: 'Update', fmt: v => v.toFixed(0) + ' m', yMin: 0,
    note: 'Average over the episodes that ended in this update (with exploration noise, from random points).', series: [{key: 'dist', name: 'Distance', color: SLOTS[0]}]});
  charts.stuck = new LineChart($('stuckChart'), {title: 'Practice: episodes that ended stuck or crashed', xName: 'Update', fmt: v => v.toFixed(0) + '%', yMin: 0, yMax: 100,
    note: 'The rest were cut off at the time limit while still going.', series: [{key: 'stuck', name: 'Stuck', color: SLOTS[1]}]});
  charts.std = new LineChart($('stdChart'), {title: 'Exploration noise', xName: 'Update', fmt: v => v.toFixed(2), yMin: 0,
    note: 'Standard deviation of the random variation added to steering and pedal while practising.',
    series: [{key: 's0', name: 'Steering', color: SLOTS[0]}, {key: 's1', name: 'Pedal', color: SLOTS[1]}]});
}

const trackName = key => {
  const [kind, id] = key.split(':');
  return kind === 'real' ? (circuits.circuits.find(c => c.id === id)?.name ?? id) : `Generated #${id}`;
};

async function refresh() {
  const runs = await (await fetch('/experiments/runs', {cache: 'no-store'})).json();
  const sel = $('run'), keep = sel.value;
  sel.innerHTML = runs.map(r => `<option value="${esc(r.name)}">${esc(r.name)}</option>`).join('');
  const want = $('follow').checked && runs.length ? runs[0].name : (runs.some(r => r.name === keep) ? keep : runs[0]?.name);
  if (!want) return;
  sel.value = want;
  const text = await (await fetch(`/experiments/logs/${encodeURIComponent(want)}.log`, {cache: 'no-store'})).text();
  const p = parse(text);
  const keys = p.evals.at(-1)?.tracks.map(t => t.key) ?? [];
  if (want !== run || !charts.eval || charts.keys !== keys.join()) {
    if (want !== run) replay.stop();
    run = want; makeCharts(keys); charts.keys = keys.join();
    $('trackPick').innerHTML = keys.map(k => `<option value="${k}">${esc(trackName(k))}</option>`).join('');
  }
  parsed = p;
  const last = p.its.at(-1), total = p.args?.iterations;
  $('progress').textContent = last ? `update ${last.it}${total ? ' of ' + total : ''} · ${last.M.toFixed(2)} M decisions${p.evals.length ? ` · ${p.evals.at(-1).min} min` : ''}${p.done ? ' · finished' : ' · running'}` : 'starting…';
  $('meta').textContent = p.args ? `Settings: ${JSON.stringify({tracks: p.args.tracks, seed: p.args.seed, env: p.args.env, ppo: p.args.ppo})}` : '';
  charts.eval.update(p.evals.map(e => Object.fromEntries([['x', e.it], ...e.tracks.map(t => {
    const L = getTrack(t.key).length;
    return [t.key, (t.laps.length ? t.laps.length * L : t.dist * 1000) / 1000];
  })])));
  charts.ep.update(p.its.map(r => ({x: r.it, dist: r.dist})));
  charts.stuck.update(p.its.map(r => ({x: r.it, stuck: r.stuck})));
  charts.std.update(p.its.map(r => ({x: r.it, s0: r.s0, s1: r.s1})));
  const ev = p.evals.at(-1);
  $('latest').innerHTML = ev ? `<thead><tr><th>Track</th><th class="num">Result</th><th class="num">Wall</th></tr></thead><tbody>${ev.tracks.map(t =>
    `<tr><td>${esc(trackName(t.key))}</td><td class="num">${t.laps.length ? t.laps.map(fmtLap).join(' / ') : `${t.dist.toFixed(2)} km${t.stopped ? ', stopped' : ''}`}</td><td class="num">${t.wall.toFixed(0)}</td></tr>`).join('')}</tbody>`
    : '<tbody><tr><td class="muted">No timed run yet.</td></tr></tbody>';
  if (!replay.race && keys.length) replay.start();
}

// ---------------------------------------------------------------- the replay
const STEP = 0.05;
const replay = {
  view: null, race: null, ppo: null, speed: 1, acc: 0, last: 0, tick: 0, doneAt: 0, repeat: 2, obs: new Float32Array(OBS_SIZE), out: new Float32Array(2),
  stop() { this.race = null; },
  async start() {
    const key = $('trackPick').value;
    if (!run || !key) return;
    let st;
    try { st = await (await fetch(`/experiments/checkpoints/${encodeURIComponent(run)}.json`, {cache: 'no-store'})).json(); } catch { this.race = null; return; }
    this.ppo = PPO.fromState(st);
    const env = parsed?.args?.env || {};
    this.repeat = env.repeat || 1;
    const tr = getTrack(key), rc = raceConfig({mode: 'laps', nLaps: 2, timeLimit: 300, collisions: false, dirtyAir: false, tyreWear: 0, fuelKg: 0,
      pitstops: false, damageScale: 0, stuckTimeout: env.stuckTimeout ?? 6});
    this.race = new Race(tr, 1, 1, rc, {seed: 1, names: ['driver'], timing: true});
    Object.assign(this, {acc: 0, tick: 0, doneAt: 0, prev: null, updates: st.updates});
    this.view.setTrack(tr);
  },
  step() {
    const r = this.race, c = r.c;
    this.prev = {x: c.x[0], y: c.y[0], yaw: c.yaw[0]};
    if (this.tick++ % this.repeat === 0) {
      observe(r, this.obs);
      const d = this.ppo.act(this.obs, 0, null, 0, true);
      this.out[0] = Math.max(-1, Math.min(1, d.a[0])); this.out[1] = Math.max(-1, Math.min(1, d.a[1]));
    }
    r.step(this.out);
  },
};

function frame(t) {
  const dt = Math.min(0.1, (t - replay.last) / 1000 || 0);
  replay.last = t;
  const r = replay.race;
  if (r) {
    if (!r.done) {
      replay.acc += dt * replay.speed;
      let n = 0;
      while (replay.acc >= STEP && !r.done && n++ < 400) { replay.step(); replay.acc -= STEP; }
    } else if (!replay.doneAt) replay.doneAt = t;
    else if (t - replay.doneAt > 3000) replay.start();
    const c = r.c, a = r.done ? 1 : Math.min(1, replay.acc / STEP), p = replay.prev;
    let x = c.x[0], y = c.y[0], yaw = c.yaw[0];
    if (p) { x = p.x + (x - p.x) * a; y = p.y + (y - p.y) * a; let d = yaw - p.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); yaw = p.yaw + d * a; }
    replay.view.draw([{x, y, yaw, color: TEAMS[0].color, label: '', out: r.stopped[0] && !r.finished[0]}], {focus: 0});
    const laps = [...Array(r.laps[0]).keys()].length ? `Last lap ${Number.isFinite(r.lastLap[0]) ? fmtLap(r.lastLap[0]) : '–'} · best ${Number.isFinite(r.bestLap[0]) ? fmtLap(r.bestLap[0]) : '–'}` : 'No lap yet';
    $('status').innerHTML = `<b>${(c.speed(0) * 3.6).toFixed(0)} km/h</b> · ${(Math.max(0, r.progress[0]) / 1000).toFixed(2)} km · ${r.t.toFixed(1)} s<br>${laps}<br>`
      + `${r.finished[0] ? 'Finished its 2 laps.' : r.stopped[0] ? 'Stopped: no progress for ' + r.cfg.stuckTimeout + ' s.' : 'Driving.'}<br><span class="small">Checkpoint after ${replay.updates} updates. Steering ${replay.out[0].toFixed(2)}, pedal ${replay.out[1].toFixed(2)}.</span>`;
  }
  requestAnimationFrame(frame);
}

async function boot() {
  circuits = await (await fetch('/tracks/circuits.json')).json();
  setCircuits(circuits);
  replay.view = new TrackView($('track'));
  $('run').onchange = () => { $('follow').checked = false; refresh(); };
  $('trackPick').onchange = () => replay.start();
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
