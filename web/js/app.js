// SingleSeater AI - live training in the browser.
//
// Ten teams learn to drive by reinforcement learning (PPO), each on its own. Background Web Workers
// run every team's round (drive with exploration, then learn from it, then a timed run). The page
// meanwhile shows every team's current driver on the round's track, the progress charts, the lap
// records and a timeline. The run is saved in the browser (IndexedDB) after every round and can be
// exported to / imported from a file.

import {TeamTrainer, teamsConfig} from './rl/teams.js';
import {status as runStatus, tiles as runTiles, teamRows, records, timeline, diagnostics, fmtLap, fmtKm, teamName} from './rl/report.js';
import {setCircuits, withTum, getTrack, defaultPool, circuitList} from './tracks.js';
import {WorkerPool} from './pool.js';
import {saveRun, loadRun, exportRun, importRun} from './store.js';
import {TrackView} from './render.js';
import {LineChart} from './chart.js';
import {Race} from './race.js';
import {raceConfig, TEAMS, COMPOUNDS} from './config.js';
import {observe, OBS_SIZE, N_ACT} from './brain.js';
import * as tracksTab from './tabs/tracks.js';
import * as physicsTab from './tabs/physics.js';
import * as brainTab from './tabs/brain.js';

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
const trackLen = key => getTrack(key).length;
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
const esc = s => String(s).replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[ch]);

// The timeline: milestones read from the run's history (so they survive a reload), plus this
// session's messages (started, paused, errors).
const session = [];
function log(text, cls = 'session') {
  session.push({gen: trainer ? trainer.round : 0, text, cls, session: true, t: new Date()});
  if (session.length > 50) session.shift();
  if (ui.log && trainer) renderTimeline();
}
function renderTimeline() {
  const events = [...timeline(trainer, trackName, ui.everyGen.checked), ...session.map(e => ({...e}))]
    .map((e, k) => ({...e, k})).sort((a, b) => b.gen - a.gen || !!b.session - !!a.session || (a.session ? b.t - a.t : a.k - b.k)).slice(0, 300);
  ui.log.innerHTML = events.map(e => `<li class="${e.cls}"><span class="g">${e.session ? e.t.toTimeString().slice(0, 5) : 'round ' + e.gen}</span>${esc(e.text)}</li>`).join('');
}

function newTrainer(choice) {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0] % 1e9;
  return new TeamTrainer(teamsConfig({seed, poolChoice: choice}), poolFor(choice));
}
const newRunText = t => `New run: ${t.teams.length} teams, each with an untrained driver and its own random car setup.`;

// ---------------------------------------------------------------- training loop
async function trainLoop() {
  running = true; updateControls();
  const threads = +ui.threads.value;
  if (!pool) pool = new WorkerPool(threads, circuits); else pool.resize(threads);
  log(`Training started on ${pool.size} thread${pool.size > 1 ? 's' : ''}.`);
  while (running) {
    const jobs = trainer.jobs(), t0 = performance.now(), round = trainer.round;
    const what = `Round ${round}: teams drive and learn, then a timed run on ${trackName(trainer.trackFor(round))}`;
    setProgress(0, jobs.length, what);
    let results;
    try {
      results = await pool.run(jobs, (d, n) => setProgress(d, n, what));
    } catch (err) {
      log('Training stopped by an error: ' + err.message, 'error');
      console.error(err);
      running = false;
      break;
    }
    trainer.complete(results, (performance.now() - t0) / 1000);
    try { await saveRun(trainer.state()); } catch (err) { log('Could not save the run in this browser: ' + err.message, 'error'); }
    refreshStats();
  }
  log(`Paused after round ${trainer.round - 1}. The run is saved in this browser.`);
  setProgress(0, 0, '');
  updateControls();
}

function setProgress(done, total, text) {
  ui.progressText.textContent = total ? `${text} · ${done}/${total} teams` : (running ? 'Pausing…' : 'Paused');
  ui.progressBar.style.width = total ? `${100 * done / total}%` : '0%';
}

// ---------------------------------------------------------------- stats & charts
function refreshStats() {
  const h = trainer.history, s = runStatus(trainer, trackName, trackLen);
  ui.trackChoice.value = trainer.cfg.poolChoice || 'all';
  ui.headline.textContent = s.headline;
  ui.trendBadge.textContent = s.badge[0]; ui.trendBadge.className = 'badge ' + s.badge[1];
  ui.tiles.innerHTML = runTiles(trainer, trackLen).map(t => `<div class="${t.key ? 'key' : ''}"><span class="k">${esc(t.k)}</span><b>${esc(t.v)}</b><small>${esc(t.d)}</small></div>`).join('');
  renderTimeline();
  renderTables();
  const med = a => { const q = [...a].sort((x, y) => x - y); return q[q.length >> 1]; };
  ui.distChart.update(h.map(r => {
    const L = trackLen(r.track), d = r.teams.map(x => Math.max(0, x.dist) / L);      // share of a lap
    return {x: r.round, a: Math.max(...d), b: med(d), note: trackName(r.track)};
  }));
  ui.lapChart.update(h.map(r => ({x: r.round, a: r.teams.filter(x => x.laps.length).length, note: trackName(r.track)})));
}

function renderTables() {
  const {rec} = records(trainer);
  const rows = Object.entries(rec).sort((a, b) => trackName(a[0]).localeCompare(trackName(b[0])));
  const teamCell = t => `<td class="team"><i style="background:${TEAMS[t % TEAMS.length].color}"></i>${esc(teamName(t))}</td>`;
  ui.records.innerHTML = rows.length ? `<thead><tr><th>Track</th><th class="num">Record</th><th>Team</th><th class="num">Round</th></tr></thead><tbody>${rows.map(([k, r]) =>
    `<tr><td>${esc(trackName(k))}</td><td class="num">${fmtLap(r.lap)}</td>${teamCell(r.team)}<td class="num muted">${r.round}</td></tr>`).join('')}</tbody>`
    : '<tbody><tr><td class="muted">No lap completed yet. A lap time is recorded the first time a team\'s driver gets round in its timed run.</td></tr></tbody>';
  ui.teams.innerHTML = `<thead><tr><th>Team</th><th class="num" title="Front / rear wing angle of the team's car">Wings F/R</th><th class="num" title="Simulated driving the team has practised">Practice</th>
    <th class="num" title="Exploration noise on steering / pedal while practising: it shrinks as the driver gets sure of itself">Noise</th><th class="num">Last timed run</th><th>First lap</th><th class="num">Records</th></tr></thead><tbody>${teamRows(trainer).map(r =>
    `<tr>${teamCell(r.team)}<td class="num">${Math.round(100 * r.front)}/${Math.round(100 * r.rear)}</td>
    <td class="num">${r.hours.toFixed(1)} h</td><td class="num">${r.noise.map(v => v.toFixed(2)).join(' / ')}</td><td class="num">${esc(r.now)}</td>
    <td>${r.firstLap ? `round ${r.firstLap.round}, ${esc(trackName(r.firstLap.track))}` : '<span class="muted">not yet</span>'}</td><td class="num">${r.records}</td></tr>`).join('')}</tbody>`;
}

function updateControls() {
  ui.start.textContent = running ? 'Pause' : (trainer.round ? 'Resume training' : 'Start training');
  ui.start.classList.toggle('active', running);
  for (const b of [ui.reset, ui.importBtn]) b.disabled = running;
  ui.threads.disabled = running;
  if (!running) setProgress(0, 0, '');
}

// ---------------------------------------------------------------- live run
// Every team's current driver, alone on the latest round's track from the start line (cars are
// ghosts), without exploration noise: the same test as the timed run.
const show = {race: null, speed: 1, acc: 0, last: 0, doneAt: 0, focus: -1, lbAt: 0};
// what the tab modules can see
const ctx = {get trainer() { return trainer; }, get circuits() { return circuits; }, show, trackName, getTrack, frameHooks: []};

function newShow() {
  const n = trainer.teams.length, key = trainer.trackFor(Math.max(0, trainer.round - 1)), tr = getTrack(key), cfg = trainer.cfg;
  const rc = raceConfig({mode: 'laps', nLaps: cfg.evalLaps, timeLimit: cfg.evalCap, collisions: false, dirtyAir: false, tyreWear: 0, fuelKg: 0,
    pitstops: false, damageScale: 0, stuckTimeout: cfg.env.stuckTimeout});
  const race = new Race(tr, n, 1, rc, {genes: trainer.teams.map(t => t.genes), seed: 1, names: trainer.teams.map(t => teamName(t.id)), timing: true});
  Object.assign(show, {race, key, round: trainer.round, teams: trainer.teams.map(t => t.id), ppos: trainer.teams.map(t => t.ppo),
    obs: new Float32Array(n * OBS_SIZE), out: new Float32Array(N_ACT * n), repeat: cfg.env.repeat || 1, tick: 0, prev: null, acc: 0, doneAt: 0});
  ui.view.setTrack(tr);
  ui.showTitle.textContent = trainer.round === 0 ? `${trackName(key)} · untrained drivers, one per team` : `${trackName(key)} · every team's driver after round ${trainer.round - 1}`;
  ui.showSub.textContent = `The timed run: ${cfg.evalLaps} laps from the start line, alone on track (cars are ghosts), no exploration noise. A car that makes no progress for ${cfg.env.stuckTimeout} s is stopped where it is: the distance it reached is its score until it completes laps.`;
}

function stepShow() {
  const r = show.race, c = r.c, n = r.n;
  show.prev = {x: Float64Array.from(c.x), y: Float64Array.from(c.y), yaw: Float64Array.from(c.yaw)};
  if (show.tick++ % show.repeat === 0) {          // drivers decide every `repeat` control steps, as in training
    observe(r, show.obs);
    for (let i = 0; i < n; i++) {
      const d = show.ppos[i].act(show.obs, i * OBS_SIZE, null, 0, true);
      for (let j = 0; j < N_ACT; j++) show.out[N_ACT * i + j] = Math.max(-1, Math.min(1, d.a[j]));
    }
  }
  r.step(show.out);
}

function standings() {
  const r = show.race, c = r.c;
  const idx = Array.from({length: r.n}, (_, i) => i);
  const cls = i => r.finished[i] ? 0 : c.dnf[i] ? 2 : 1;
  idx.sort((a, b) => cls(a) - cls(b) || (r.finished[a] ? r.bestLap[a] - r.bestLap[b] : r.progress[b] - r.progress[a]));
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
    return {x, y, yaw, color: TEAMS[show.teams[i] % TEAMS.length].color, ghost: true,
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
  const r = show.race, c = r.c;
  ui.clock.textContent = `${fmtTime(r.t)}${r.done ? ' · finished' : ''}`;
  ui.board.innerHTML = order.map((i, k) => {
    const team = TEAMS[show.teams[i] % TEAMS.length];
    const halted = r.stopped[i] && !r.finished[i];
    let info = r.finished[i] ? 'done' : `${fmtKm(r.progress[i])}${r.laps[i] ? ` · lap ${Math.min(r.laps[i] + 1, r.cfg.nLaps)}` : ''}`;
    if (halted) info = `<span title="No progress for ${r.cfg.stuckTimeout} s: standing still, too slow or going backwards. Its score is the distance it reached.">STOPPED ${fmtKm(r.progress[i])}</span>`;
    const best = Number.isFinite(r.bestLap[i]) ? fmtLap(r.bestLap[i]) : '';
    return `<tr data-i="${i}" class="${i === show.focus ? 'focus' : ''}${c.dnf[i] || halted ? ' out' : ''}">
      <td class="pos">${k + 1}</td><td class="team"><i style="background:${team.color}"></i>${team.name}</td>
      <td class="num">${info}</td><td class="num muted" title="Best lap">${best}</td></tr>`;
  }).join('');
}

// ---------------------------------------------------------------- boot
async function boot() {
  for (const id of ['log', 'progressText', 'progressBar', 'headline', 'trendBadge', 'tiles', 'records', 'teams',
    'everyGen', 'copyDiag', 'copyNote', 'diagText', 'start', 'reset', 'exportBtn', 'importBtn', 'importFile', 'threads', 'trackChoice', 'board', 'clock', 'showTitle', 'showSub']) ui[id] = $(id);
  const tum = await fetch('tracks/tum-widths.json').then(r => r.ok ? r.json() : null).catch(() => null);
  circuits = withTum(await (await fetch('tracks/circuits.json')).json(), tum);
  setCircuits(circuits);
  $('attribution').textContent = circuits.attribution;

  const hc = navigator.hardwareConcurrency || 4;
  for (let k = 1; k <= hc; k++) ui.threads.add(new Option(`${k} thread${k > 1 ? 's' : ''}`, k));
  ui.threads.value = Math.max(1, hc - 1);
  ui.trackChoice.add(new Option('All tracks', 'all'));
  ui.trackChoice.add(new Option('Real circuits', 'real'));
  ui.trackChoice.add(new Option('Generated tracks', 'gen'));
  const grp = document.createElement('optgroup'); grp.label = 'One circuit only';
  for (const c of circuitList()) grp.appendChild(new Option(c.name, c.key));
  ui.trackChoice.add(grp);

  ui.view = new TrackView($('race'));
  ui.distChart = new LineChart($('distChart'), {title: 'Share of a lap covered in the timed run', fmt: v => (100 * v).toFixed(0) + '%', yMin: 0, yMax: 2, xName: 'Round',
    note: 'How far each team\'s driver gets from the start line before it stops, as a share of that track\'s lap: 100% = one full lap, 200% = both laps of the timed run. Each round is timed on the next track of the rotation. "Median team": the middle one of the ten.',
    series: [{key: 'a', name: 'Furthest team', color: SERIES.a}, {key: 'b', name: 'Median team', color: SERIES.b}],
    empty: 'Appears after the first round'});
  ui.everyGen.onchange = renderTimeline;
  ui.copyDiag.onclick = async () => {
    const text = diagnostics(trainer, trackName, trackLen);
    const size = `${text.split('\n').length} lines, about ${Math.round(text.length / 4).toLocaleString()} tokens`;
    try {
      await Promise.race([navigator.clipboard.writeText(text), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 1500))]); ui.copyNote.textContent = `Copied (${size}). Paste it into your AI assistant.`; ui.diagText.hidden = true; }
    catch { ui.diagText.value = text; ui.diagText.hidden = false; ui.diagText.select(); ui.copyNote.textContent = `Could not copy automatically: select the text below and copy it (${size}).`; }
    setTimeout(() => { ui.copyNote.textContent = ''; }, 8000);
  };

  let state = null;
  try { state = await loadRun(); } catch (err) { log('Saved runs are unavailable in this browser: ' + err.message, 'error'); }
  if (state) {
    try { trainer = TeamTrainer.fromState(state); log(`Resumed the saved run at round ${trainer.round}.`); }
    catch (err) { state = null; log(`The saved run can't be continued, so a new run starts. ${err.message}`, 'error'); }
  }
  if (!state) { trainer = newTrainer('all'); log(newRunText(trainer)); }
  ui.lapChart = new LineChart($('lapChart'), {title: 'Teams that completed a lap in the timed run', fmt: v => v.toFixed(0), yMin: 0, yMax: trainer.teams.length, xName: 'Round',
    note: `Out of ${trainer.teams.length}. Their lap times are in the records table below.`, series: [{key: 'a', name: 'Teams', color: SERIES.a}],
    empty: 'Appears after the first round'});

  ui.start.onclick = () => { if (running) { running = false; setProgress(0, 0, ''); ui.progressText.textContent = 'Pausing after this round…'; } else trainLoop(); };
  let armed = 0;
  ui.reset.onclick = async () => {
    if (Date.now() - armed > 3000) { armed = Date.now(); ui.reset.textContent = 'Click again to discard this run'; setTimeout(() => { ui.reset.textContent = 'New run'; }, 3000); return; }
    armed = 0; ui.reset.textContent = 'New run';
    trainer = newTrainer(ui.trackChoice.value);
    await saveRun(trainer.state());
    session.length = 0; log(newRunText(trainer));
    refreshStats(); updateControls(); newShow();
  };
  ui.trackChoice.onchange = async () => {
    trainer.cfg.poolChoice = ui.trackChoice.value;
    trainer.pool = poolFor(ui.trackChoice.value);
    log(`Tracks: ${ui.trackChoice.selectedOptions[0].text}. Practice and timed runs use them from the next round.`);
    if (!running) await saveRun(trainer.state());
  };
  ui.exportBtn.onclick = async () => {
    const {blob, ext} = await exportRun(trainer.state());
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `singleseater-round${trainer.round}.${ext}`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  ui.importBtn.onclick = () => ui.importFile.click();
  ui.importFile.onchange = async () => {
    const f = ui.importFile.files[0]; ui.importFile.value = '';
    if (!f) return;
    try {
      trainer = TeamTrainer.fromState(await importRun(f));
      await saveRun(trainer.state());
      log(`Imported ${f.name}: round ${trainer.round}.`);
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
