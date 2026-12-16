// SingleSeater AI - live training in the browser.
//
// Background Web Workers run each generation's time trials and races. The page meanwhile shows
// a live race of every team's current best driver on the current training track, the progress
// charts, and a log. The run is saved in the browser (IndexedDB) after every generation and
// can be exported to / imported from a file.

import {Trainer, trainConfig, stageRaceConfig} from './evolution.js';
import {setCircuits, getTrack, defaultPool, circuitList} from './tracks.js';
import {WorkerPool} from './pool.js';
import {saveRun, loadRun, exportRun, importRun} from './store.js';
import {TrackView} from './render.js';
import {LineChart} from './chart.js';
import {Race} from './race.js';
import {observe, act, OBS_SIZE} from './brain.js';
import {unpackBrains} from './imitate.js';
import {TEAMS, COMPOUNDS} from './config.js';
import {IDX} from './genetics.js';
import {status as runStatus, tiles as runTiles, timeline, diagnostics, stageInfo} from './progress.js';
import * as tracksTab from './tabs/tracks.js';
import * as physicsTab from './tabs/physics.js';
import * as brainTab from './tabs/brain.js';
import * as geneticsTab from './tabs/genetics.js';

const $ = id => document.getElementById(id);
const SERIES = {a: '#338ced', b: '#e76624'};      // validated pair (dark surface)
const STEP = 0.05;                                 // simulated seconds per control step

let circuits, trainer, pool = null;
let running = false;
const ui = {};
const tabs = {};
let currentTab = 'train';

// ---------------------------------------------------------------- helpers
const trackName = key => {
  const [kind, id] = key.split(':');
  return kind === 'real' ? (circuits.circuits.find(c => c.id === id)?.name ?? id) : `Generated #${id}`;
};
const pct = v => (v * 100).toFixed(0) + '%';
const fmtTime = s => {
  if (!Number.isFinite(s)) return '–';
  const m = Math.floor(s / 60), r = s - 60 * m;
  return m ? `${m}:${r.toFixed(1).padStart(4, '0')}` : r.toFixed(1) + 's';
};
function poolFor(choice) {
  if (choice === 'all') return defaultPool();
  if (choice === 'real') return circuitList().map(c => c.key);
  if (choice === 'gen') return defaultPool().filter(k => k.startsWith('gen:'));
  return [choice];
}
// The timeline: milestones read from the run's history (so they survive a reload), plus this
// session's messages (started, paused, errors).
const session = [];
function log(text, cls = 'session') {
  session.push({gen: trainer ? trainer.gen : 0, text, cls, session: true, t: new Date()});
  if (session.length > 50) session.shift();
  if (ui.log && trainer) renderTimeline();
}
const esc = s => String(s).replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[ch]);
function renderTimeline() {
  const events = [...timeline(trainer, trackName, ui.everyGen.checked), ...session.map(e => ({...e}))]
    .map((e, k) => ({...e, k})).sort((a, b) => b.gen - a.gen || !!b.session - !!a.session || (a.session ? b.t - a.t : a.k - b.k)).slice(0, 300);
  ui.log.innerHTML = events.map(e => `<li class="${e.cls}"><span class="g">${e.session ? e.t.toTimeString().slice(0, 5) : 'gen ' + e.gen}</span>${esc(e.text)}</li>`).join('');
}

// Training settings the user can change (input id, config key, shown as % or not, range).
const SETTINGS = [
  {id: 'setAdvance', key: 'advancePace', pct: true, min: 0.5, max: 1.5, name: 'Pass mark, drive and stint'},
  {id: 'setPractice', key: 'practicePace', pct: true, min: 0.5, max: 1.5, name: 'Pass mark, Practice'},
  {id: 'setPatience', key: 'advancePatience', min: 1, max: 20, name: 'Generations in a row'},
  {id: 'setTrialEvery', key: 'raceTrialEvery', min: 0, max: 20, name: 'Time trial every N race generations'},
];
function showSettings() {
  for (const s of SETTINGS) $(s.id).value = s.pct ? Math.round(100 * trainer.cfg[s.key]) : trainer.cfg[s.key];
}
function bindSettings() {
  for (const s of SETTINGS) $(s.id).onchange = async e => {
    let v = +e.target.value;
    if (!Number.isFinite(v)) return showSettings();
    v = s.pct ? v / 100 : Math.round(v);
    v = Math.min(s.max, Math.max(s.min, v));
    trainer.cfg[s.key] = v;
    showSettings();
    log(`${s.name}: ${s.pct ? Math.round(100 * v) + '%' : v}.${running ? ' Applies from the next generation.' : ''}`);
    refreshStats();
    if (!running) await saveRun(trainer.state());
  };
}

// The imitation start: brains trained to copy the autopilot (web/brains/imitation.json, built by
// tools/imitate.mjs), one per team.
let imitation = null;
async function imitationBrains() {
  if (!imitation) imitation = unpackBrains((await (await fetch('brains/imitation.json')).json()).brains);
  return imitation;
}
async function newTrainer(choice, start = ui.startChoice?.value || 'imitation') {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0] % 1e9;
  let seeds = null;
  if (start === 'imitation') {
    try { seeds = await imitationBrains(); } catch (err) { log('Could not load the autopilot copies, starting from random brains: ' + err.message, 'error'); }
  }
  // the training settings carry over from the current run
  const keep = trainer ? Object.fromEntries(SETTINGS.map(s => [s.key, trainer.cfg[s.key]])) : {};
  return new Trainer(trainConfig({...keep, seed, poolChoice: choice}), poolFor(choice), seeds);
}
const newRunText = t => t.cfg.start === 'imitation'
  ? 'New run: 10 teams of 20 drivers. Each team starts from a brain trained to copy the autopilot (its other drivers are mutated copies), with random car setups.'
  : 'New run: 10 teams of 20 drivers with random brains and random car setups.';

// ---------------------------------------------------------------- training loop
async function trainLoop() {
  running = true; updateControls();
  const threads = +ui.threads.value;
  if (!pool) pool = new WorkerPool(threads, circuits); else pool.resize(threads);
  log(`Training started on ${pool.size} thread${pool.size > 1 ? 's' : ''}.`);
  while (running) {
    trainer.cfg.trialChunk = Math.max(5, Math.ceil(trainer.n / (pool.size * 2)));
    const jobs = trainer.jobs(), t0 = performance.now(), gen = trainer.gen;
    const what = jobs[0].kind === 'race' ? 'races' : 'time trials';
    setProgress(0, jobs.length, `Generation ${gen}: ${what} on ${trackName(jobs[0].track)}`);
    let results;
    try {
      results = await pool.run(jobs, (d, n) => setProgress(d, n, `Generation ${gen}: ${what} on ${trackName(jobs[0].track)}`));
    } catch (err) {
      log('Training stopped by an error: ' + err.message, 'error');
      console.error(err);
      running = false;
      break;
    }
    const rec = trainer.complete(results, (performance.now() - t0) / 1000);
    try { await saveRun(trainer.state()); } catch (err) { log('Could not save the run in this browser: ' + err.message, 'error'); }
    onGeneration(rec);
  }
  log(`Paused after generation ${trainer.gen - 1}. The run is saved in this browser.`);
  setProgress(0, 0, '');
  updateControls();
}

function setProgress(done, total, text) {
  ui.progressText.textContent = total ? `${text} · ${done}/${total}` : (running ? 'Pausing…' : 'Paused');
  ui.progressBar.style.width = total ? `${100 * done / total}%` : '0%';
}

function onGeneration() {
  refreshStats();
  tabs.genetics?.refresh();
}

// ---------------------------------------------------------------- stats & charts
function refreshStatus() {
  const s = runStatus(trainer);
  ui.headline.textContent = s.headline;
  ui.trendBadge.textContent = trainer.history.length ? s.trend.label : 'Not started';
  ui.trendBadge.className = 'badge ' + (trainer.history.length ? s.trend.cls : 'neutral');
  ui.trendText.textContent = trainer.history.length ? s.trend.text : '';
  ui.stepper.innerHTML = s.steps.map(st => `<li class="${st.state}"><b>${st.n}. ${esc(st.name)}</b>
    <span>${esc(st.what)}</span><small>${esc(st.pass(trainer.cfg))}${st.note ? ' · ' + esc(st.note) : ''}</small></li>`).join('');
  const m = s.meter;
  if (!m) ui.meter.innerHTML = '';
  else {
    const x = v => `${(100 * Math.min(v, m.max) / m.max).toFixed(1)}%`;
    ui.meter.innerHTML = `<div class="meter-label"><span>${esc(m.label)}</span><b>${pct(m.value)}</b>
      <small>${m.streak !== undefined ? `target ${pct(m.target)} · ${m.streak} of ${m.patience} generations in a row`
        : `target ${pct(m.target)} for damage to rise · damage now ${pct(m.damage)}`}</small></div>
      <div class="meter-bar"><i style="width:${x(m.value)}" class="${m.value >= m.target ? 'ok' : ''}"></i><em style="left:${x(m.target)}" title="target"></em></div>
      ${m.streak !== undefined ? `<div class="pips">${Array.from({length: m.patience}, (_, k) => `<i class="${k < m.streak ? 'on' : ''}"></i>`).join('')}</div>` : ''}`;
  }
  ui.warnings.innerHTML = s.warnings.map(w => `<p class="warning">${esc(w)}</p>`).join('');
  ui.tiles.innerHTML = runTiles(trainer).map(t => `<div class="${t.key ? 'key' : ''}"><span class="k">${esc(t.k)}</span><b>${esc(t.v)}</b><small>${esc(t.d)}</small></div>`).join('');
}

function refreshStats() {
  const h = trainer.history;
  showSettings();
  ui.trackChoice.value = trainer.cfg.poolChoice || 'all';
  refreshStatus();
  renderTimeline();

  const bands = [];
  for (const r of h) {
    const b = bands[bands.length - 1];
    const label = stageInfo(trainer, r.stage).short;
    if (b && b.label === label) b.to = r.gen; else bands.push({from: r.gen, to: r.gen, label, alt: bands.length % 2 === 1});
  }
  // the dashed line: the stage's target (Practice 90%, otherwise 85%); in the race stage, the autopilot itself
  const c = trainer.cfg, target = r => r.trial ? 1 : c.start === 'imitation' && r.stage === 'stint' ? (c.practicePace ?? 0.9) : c.advancePace;
  ui.paceChart.update(h.filter(r => r.paceBest !== undefined).map(r => ({x: r.gen, a: r.paceBest, b: r.paceTeamMedian, t: target(r), note: trackName(r.track) + (r.trial ? ' (pace trial)' : '')})), bands);
  ui.outcomeChart.update(h.filter(r => r.stage === 'race' && !r.trial).map(r => ({x: r.gen, a: r.finished, b: r.dnf, d: r.damage, note: trackName(r.track)})), []);
  ui.raceChart.update(h.filter(r => r.stage === 'race' && !r.trial).map(r => ({x: r.gen, a: r.best, b: r.median, note: trackName(r.track)})), []);
}

function updateControls() {
  ui.start.textContent = running ? 'Pause' : (trainer.gen ? 'Resume training' : 'Start training');
  ui.start.classList.toggle('active', running);
  for (const b of [ui.reset, ui.importBtn, $('showcaseBtn')]) b.disabled = running;
  ui.threads.disabled = running;
  if (!running) setProgress(0, 0, '');
}

// ---------------------------------------------------------------- live race
const show = {race: null, speed: 1, acc: 0, last: 0, doneAt: 0, focus: -1, lbAt: 0};
// what the tab modules can see
const ctx = {get trainer() { return trainer; }, get circuits() { return circuits; }, show, trackName, getTrack, frameHooks: []};

function newShow() {
  const tb = trainer.teamBests(), stage = trainer.genKind();     // in the race stage, every 4th generation is a time trial
  const key = trainer.trackFor(trainer.gen), tr = getTrack(key);
  const rc = stageRaceConfig(stage, trainer.cfg, trainer.damage);
  const n = tb.length, K = stage === 'race' ? n : 1;
  const genes = tb.map(i => { const g = Float32Array.from(trainer.genes[i]); if (stage !== 'race') g[IDX.tyre1] = 0.5; return g; });
  const starts = stage === 'race' ? [0] : trainer.trialStarts(trainer.gen), startFrac = starts[0];
  const race = new Race(tr, n, K, rc, {genes, seed: trainer.gen, names: tb.map(i => trainer.name(i)), timing: true, startFrac});
  Object.assign(show, {race, key, stage, gen: trainer.gen, teams: tb.map(i => trainer.team(i)), brains: tb.map(i => trainer.brains[i]),
    obs: new Float32Array(n * OBS_SIZE), out: new Float32Array(2 * n), prev: null, acc: 0, doneAt: 0});
  ui.view.setTrack(tr);
  ui.showTitle.textContent = trainer.gen === 0 ? `${trackName(key)} · ${trainer.cfg.start === 'imitation' ? 'autopilot copies before evolution' : 'untrained drivers'}, one per team`
    : `${trackName(key)} · best driver of each team after generation ${trainer.gen - 1}`;
  ui.showSub.textContent = stage === 'race' ? `${rc.nLaps}-lap race, damage ${pct(rc.damageScale)}`
    : `${rc.timeLimit} s time trial from ${race.startAt < 1 ? 'the start line' : `${(race.startAt / 1000).toFixed(1)} km into the lap`} (${starts.length > 1 ? `each driver also runs from ${starts.slice(1).map(f => (f * tr.length / 1000).toFixed(1)).join(' & ')} km; ` : ''}the start points move every generation), cars are ghosts${rc.tyreWear ? ', tyres wear' : ''}. A car that makes no progress for ${rc.stuckTimeout} s is stopped where it is.`;
  ui.boardHint.textContent = stage === 'race' ? 'Click a driver to follow them. Scroll to zoom while following.'
    : `Faded, STOPPED: no progress for ${rc.stuckTimeout} s (standing still, too slow or going backwards); it keeps the distance it reached as its score. Untrained drivers often never get going. Click a driver to follow them.`;
}

function stepShow() {
  const r = show.race, c = r.c;
  show.prev = {x: Float64Array.from(c.x), y: Float64Array.from(c.y), yaw: Float64Array.from(c.yaw)};
  observe(r, show.obs);
  act(show.brains, show.obs, show.out);
  r.step(show.out);
}

function standings() {
  const r = show.race, c = r.c;
  const idx = Array.from({length: r.n}, (_, i) => i);
  const cls = i => r.finished[i] ? 0 : c.dnf[i] ? 2 : 1;
  idx.sort((a, b) => cls(a) - cls(b) || (r.finished[a] ? r.finishTime[a] + r.penalty[a] - r.finishTime[b] - r.penalty[b] : r.progress[b] - r.progress[a]));
  return idx;
}

function frame(t) {
  const dt = Math.min(0.1, (t - show.last) / 1000 || 0);
  show.last = t;
  if (!show.race) newShow();
  const r = show.race;
  if (!r.done) {
    show.acc += dt * show.speed;
    let steps = 0;
    while (show.acc >= STEP && !r.done && steps++ < 400) { stepShow(); show.acc -= STEP; }
  } else if (!show.doneAt) show.doneAt = t;
  else if (t - show.doneAt > 4000) newShow();

  const c = show.race.c, a = show.race.done ? 1 : Math.min(1, show.acc / STEP), p = show.prev;
  const order = standings(), rank = new Int32Array(c.n);
  order.forEach((i, k) => { rank[i] = k; });
  const lead = order[0];
  const cars = Array.from({length: c.n}, (_, i) => {
    let x = c.x[i], y = c.y[i], yaw = c.yaw[i];
    if (p && c.active[i]) {
      x = p.x[i] + (x - p.x[i]) * a; y = p.y[i] + (y - p.y[i]) * a;
      let d = yaw - p.yaw[i]; d = Math.atan2(Math.sin(d), Math.cos(d)); yaw = p.yaw[i] + d * a;
    }
    const labelled = ui.view.mode === 'follow' || rank[i] < 3 || i === show.focus;
    return {x, y, yaw, color: TEAMS[show.teams[i] % TEAMS.length].color, ghost: show.race.K === 1,
      out: c.dnf[i] || show.race.finished[i] || show.race.stopped[i], label: labelled ? show.race.names[i] : ''};
  });
  const focus = show.focus >= 0 ? show.focus : lead;
  if (currentTab === 'train') {
    ui.view.draw(cars, {focus, note: show.key.startsWith('real:') ? 'Circuit layout © OpenStreetMap contributors' : ''});
    if (t - show.lbAt > 250) { show.lbAt = t; drawBoard(order); }
  }
  for (const h of ctx.frameHooks) h(t);
  requestAnimationFrame(frame);
}

function drawBoard(order) {
  const r = show.race, c = r.c, race = r.K > 1, L = r.track.length;
  ui.clock.textContent = `${fmtTime(r.t)}${r.done ? ' · finished' : ''}`;
  const leader = order[0];
  ui.board.innerHTML = order.map((i, k) => {
    const team = TEAMS[show.teams[i] % TEAMS.length], cmp = COMPOUNDS[c.compound[i]];
    let info;
    if (c.dnf[i]) info = 'OUT';
    else if (r.inPit[i]) info = 'PIT';
    else if (race) info = k === 0 ? `Lap ${Math.min(r.laps[i] + 1, r.cfg.nLaps)}/${r.cfg.nLaps}` : (() => {
      const behind = (r.progress[leader] - r.progress[i]) / L;
      return behind >= 1 ? `+${Math.floor(behind)} lap` : Number.isFinite(r.gap(i)) ? `+${r.gap(i).toFixed(1)}s` : '';
    })();
    else info = `${(Math.max(0, r.progress[i]) / 1000).toFixed(2)} km`;
    if (r.finished[i]) info = race ? (k === 0 ? fmtTime(r.finishTime[i]) : `+${(r.finishTime[i] - r.finishTime[leader]).toFixed(1)}s`) : 'done';
    // time trial: stopped before the time is up = no progress for a while (standing, crawling or going backwards)
    const halted = !race && r.stopped[i] && r.t < r.cfg.timeLimit - 0.05;
    if (halted) info = `<span title="No progress for ${r.cfg.stuckTimeout} s: standing still, too slow or going backwards. It keeps the distance it reached (${(Math.max(0, r.progress[i]) / 1000).toFixed(2)} km) as its score.">STOPPED</span>`;
    const pen = r.penalty[i] ? ` <span class="pen">+${r.penalty[i]}s</span>` : '';
    const best = Number.isFinite(r.bestLap[i]) ? fmtTime(r.bestLap[i]) : '';
    return `<tr data-i="${i}" class="${i === show.focus ? 'focus' : ''}${c.dnf[i] || halted ? ' out' : ''}">
      <td class="pos">${k + 1}</td><td class="team"><i style="background:${team.color}"></i>${team.name}</td>
      <td>${r.names[i]}</td><td class="num">${info}${pen}</td><td class="num muted">${best}</td>
      <td class="tyre" title="${cmp.name} tyres, ${pct(Math.max(c.wearF[i], c.wearR[i]))} worn"><i style="background:${cmp.color}"></i>${cmp.letter}</td></tr>`;
  }).join('');
}

// ---------------------------------------------------------------- boot
async function boot() {
  for (const id of ['log', 'progressText', 'progressBar', 'headline', 'trendBadge', 'trendText', 'stepper', 'meter', 'warnings', 'tiles',
    'everyGen', 'copyDiag', 'copyNote', 'diagText', 'start', 'reset', 'exportBtn', 'importBtn', 'importFile', 'threads', 'trackChoice', 'startChoice', 'board', 'boardHint', 'clock', 'showTitle', 'showSub']) ui[id] = $(id);
  circuits = await (await fetch('tracks/circuits.json')).json();
  setCircuits(circuits);
  $('attribution').textContent = circuits.attribution;

  const hc = navigator.hardwareConcurrency || 4;
  for (let k = 1; k <= hc; k++) ui.threads.add(new Option(`${k} thread${k > 1 ? 's' : ''}`, k));
  ui.threads.value = Math.max(1, hc - 1);
  ui.trackChoice.add(new Option('All tracks, in rotation', 'all'));
  ui.trackChoice.add(new Option('Real circuits, in rotation', 'real'));
  ui.trackChoice.add(new Option('Generated tracks, in rotation', 'gen'));
  const grp = document.createElement('optgroup'); grp.label = 'One circuit only';
  for (const c of circuitList()) grp.appendChild(new Option(c.name, c.key));
  ui.trackChoice.add(grp);

  ui.view = new TrackView($('race'));
  ui.paceChart = new LineChart($('paceChart'), {title: 'Stages 1-2: pace compared with the autopilot', fmt: pct,
    note: 'How far drivers get in the time trial, as a share of the autopilot\'s distance on the same track. Each generation runs on a different track, so the lines are jumpy; look at the trend. "Median team": take each team\'s best driver, then the middle one of the ten. The stage passes when the orange line stays above the dashed target.',
    series: [{key: 'a', name: 'Best driver', color: SERIES.a}, {key: 'b', name: 'Median team', color: SERIES.b},
      {key: 't', name: 'Target', color: '#8b8f96', dash: true}],
    empty: 'Appears after the first generation'});
  ui.outcomeChart = new LineChart($('outcomeChart'), {title: 'Stage 3: how races end', fmt: pct, yMin: 0, yMax: 1,
    note: 'Share of cars that finished and that retired, and the damage level. Healthy racing: finishing high, retiring low, damage climbing to 100%.',
    series: [{key: 'a', name: 'Finished', color: SERIES.a}, {key: 'b', name: 'Retired', color: SERIES.b}, {key: 'd', name: 'Damage', color: '#8b8f96', dash: true}],
    empty: 'Appears once the drivers reach the race stage'});
  ui.raceChart = new LineChart($('raceChart'), {title: 'Stage 3: race score', fmt: v => v.toFixed(1),
    note: 'What evolution maximises in races: 4 × share of the distance covered, +2 for finishing, then places and F1 points for classified cars, minus 1.5 per penalty. A race win with no penalties scores about 40.',
    series: [{key: 'a', name: 'Best driver', color: SERIES.a}, {key: 'b', name: 'Median driver', color: SERIES.b}],
    empty: 'Appears once the drivers reach the race stage'});
  ui.everyGen.onchange = renderTimeline;
  ui.copyDiag.onclick = async () => {
    const text = diagnostics(trainer, trackName);
    const size = `${text.split('\n').length} lines, about ${Math.round(text.length / 4).toLocaleString()} tokens`;
    try {
      await Promise.race([navigator.clipboard.writeText(text), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 1500))]); ui.copyNote.textContent = `Copied (${size}). Paste it into your AI assistant.`; ui.diagText.hidden = true; }
    catch { ui.diagText.value = text; ui.diagText.hidden = false; ui.diagText.select(); ui.copyNote.textContent = `Could not copy automatically: select the text below and copy it (${size}).`; }
    setTimeout(() => { ui.copyNote.textContent = ''; }, 8000);
  };

  let state = null;
  try { state = await loadRun(); } catch (err) { log('Saved runs are unavailable in this browser: ' + err.message, 'error'); }
  trainer = state ? Trainer.fromState(state) : await newTrainer('all');
  log(state ? `Resumed the saved run at generation ${trainer.gen}.` : newRunText(trainer));

  // optional: a trained run published with the site (web/showcase.json.gz), offered on request
  const showcase = $('showcaseBtn');
  fetch('showcase.json.gz', {method: 'HEAD'}).then(r => { if (r.ok) showcase.hidden = false; }).catch(() => {});
  let showcaseArmed = 0;
  showcase.onclick = async () => {
    if (running) return;
    if (trainer.gen > 0 && Date.now() - showcaseArmed > 3000) {        // don't replace a run in progress by accident
      showcaseArmed = Date.now(); showcase.textContent = 'Click again to replace your run';
      setTimeout(() => { showcase.textContent = 'Load trained showcase run'; }, 3000);
      return;
    }
    showcaseArmed = 0; showcase.textContent = 'Load trained showcase run';
    try {
      const blob = await (await fetch('showcase.json.gz')).blob();
      trainer = Trainer.fromState(await importRun(blob));
      await saveRun(trainer.state());
      log(`Loaded the showcase run: generation ${trainer.gen}, ${trainer.stage} stage. Your previous run was replaced; press Start to keep training it.`);
      refreshStats(); updateControls(); newShow(); tabs.genetics?.refresh();
    } catch (err) { log('Could not load the showcase run: ' + err.message, 'error'); }
  };

  ui.start.onclick = () => { if (running) { running = false; setProgress(0, 0, ''); ui.progressText.textContent = 'Pausing after this generation…'; } else trainLoop(); };
  let armed = 0;
  ui.reset.onclick = async () => {
    if (Date.now() - armed > 3000) { armed = Date.now(); ui.reset.textContent = 'Click again to discard this run'; setTimeout(() => { ui.reset.textContent = 'New run'; }, 3000); return; }
    armed = 0; ui.reset.textContent = 'New run';
    trainer = await newTrainer(ui.trackChoice.value);
    await saveRun(trainer.state());
    session.length = 0; log(newRunText(trainer));
    refreshStats(); updateControls(); newShow();
  };
  bindSettings();
  ui.trackChoice.onchange = async () => {
    trainer.cfg.poolChoice = ui.trackChoice.value;
    trainer.pool = poolFor(ui.trackChoice.value);
    log(`Training tracks: ${ui.trackChoice.selectedOptions[0].text}.`);
    if (!running) await saveRun(trainer.state());
  };
  ui.exportBtn.onclick = async () => {
    const {blob, ext} = await exportRun(trainer.state());
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `singleseater-gen${trainer.gen}.${ext}`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  ui.importBtn.onclick = () => ui.importFile.click();
  ui.importFile.onchange = async () => {
    const f = ui.importFile.files[0]; ui.importFile.value = '';
    if (!f) return;
    try {
      trainer = Trainer.fromState(await importRun(f));
      await saveRun(trainer.state());
      log(`Imported ${f.name}: generation ${trainer.gen}, ${trainer.stage} stage.`);
      refreshStats(); updateControls(); newShow();
    } catch (err) { log('Import failed: ' + err.message, 'error'); }
  };
  for (const b of document.querySelectorAll('[data-speed]')) b.onclick = () => {
    show.speed = +b.dataset.speed;
    document.querySelectorAll('[data-speed]').forEach(x => x.classList.toggle('on', x === b));
  };
  for (const b of document.querySelectorAll('[data-cam]')) b.onclick = () => {
    ui.view.mode = b.dataset.cam; ui.view.cam = null;
    if (b.dataset.cam === 'fit') show.focus = -1;
    document.querySelectorAll('[data-cam]').forEach(x => x.classList.toggle('on', x === b));
  };
  $('nextShow').onclick = () => newShow();
  ui.board.onclick = e => {
    const tr = e.target.closest('tr'); if (!tr) return;
    show.focus = +tr.dataset.i; ui.view.mode = 'follow'; ui.view.cam = null;
    document.querySelectorAll('[data-cam]').forEach(x => x.classList.toggle('on', x.dataset.cam === 'follow'));
  };

  tabs.tracks = tracksTab.init($('tab-tracks'), ctx);
  tabs.physics = physicsTab.init($('tab-physics'), ctx);
  tabs.brain = brainTab.init($('tab-brain'), ctx);
  tabs.genetics = geneticsTab.init($('tab-genetics'), ctx);
  const route = () => {
    const name = (location.hash.slice(1) || 'train');
    currentTab = document.getElementById('tab-' + name) ? name : 'train';
    for (const sec of document.querySelectorAll('[data-tab]')) sec.hidden = sec.dataset.tab !== currentTab;
    for (const a of document.querySelectorAll('nav a')) a.classList.toggle('on', a.getAttribute('href') === '#' + currentTab);
    for (const [k, tab] of Object.entries(tabs)) if (k !== currentTab) tab.hide?.();
    tabs[currentTab]?.show();
  };
  window.addEventListener('hashchange', route);
  route();

  refreshStats(); updateControls();
  requestAnimationFrame(frame);
}

boot().catch(err => { console.error(err); document.body.insertAdjacentHTML('afterbegin', `<p class="fatal">Could not start: ${err.message}</p>`); });
