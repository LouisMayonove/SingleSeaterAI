// SingleSeater AI - live training in the browser.
//
// Ten teams learn to drive by reinforcement learning (PPO), each on its own. Background Web Workers
// run every team's round (drive with exploration, then learn from it, then a timed run). The page
// meanwhile shows every team's current driver on the round's track, the progress charts, the lap
// records and a timeline. The run is saved in the browser (IndexedDB) after every round and can be
// exported to / imported from a file.

import {TeamTrainer, teamsConfig, timeEstimate, PHASES, phases} from './rl/teams.js';
import {PARAM_GROUPS} from './rl/params.js';
import {applyParams, getParam} from './rl/params.js';
import {status as runStatus, tiles as runTiles, teamRows, records, timeline, diagnostics, fmtLap, fmtKm, teamName, median} from './rl/report.js';
import {loadCircuits, getTrack, defaultPool, circuitList, trackName, shortTrackName} from './tracks.js';
import {WorkerPool} from './pool.js';
import {saveRun, loadRun, listRuns, deleteRun, renameRun, exportRun, importRun} from './store.js';
import {TrackView, TrackFx} from './render.js';
import {LineChart} from './chart.js';
import {Race} from './race.js';
import {team, drivingRace} from './config.js';
import {speedProfile} from './limits.js';
import {walls} from './physics.js';
import {timedRunConfig, DrivenRace} from './rl/rollout.js';
import {driverState, driverFrom} from './rl/pack.js';
import {esc} from './util.js';
import {SERIES} from './shared/colors.js';
import * as tracksTab from './tabs/tracks.js';
import * as physicsTab from './tabs/physics.js';
import * as brainTab from './tabs/brain.js';
import * as welcomeTab from './tabs/welcome.js';
import * as seasonTab from './tabs/season.js';
import * as raceTab from './tabs/race.js';
import * as teamsTab from './tabs/teams.js';
import * as brainPanel from './tabs/brainpanel.js';
import {probeTracks, measure, smooth, fieldTraits} from './shared/probe.js';
import {Tape} from './tabs/tape.js';
import {Season} from './rl/season.js';
import {SeasonRunner} from './session.js';
import {initSettings, changedParams, userChanged, fmtParam, byPath, DEFAULTS} from './tabs/settings.js';

const $ = id => document.getElementById(id);
const STEP = 0.05;                                 // simulated seconds per control step
const ICON = {
  play: '<path d="M2 1l9 5-9 5z" fill="currentColor"/>',
  pause: '<rect x="1" y="1" width="3.5" height="10" fill="currentColor"/><rect x="7.5" y="1" width="3.5" height="10" fill="currentColor"/>',
};

// The season (rl/season.js) holds everything; `trainer` is the TeamTrainer the Live tab shows: the
// pre-season's, or the practice under way at a race weekend.
let circuits, season, trainer, runner = null, pool = null;
let running = false;
let settings = null;                                // the training settings dialog (tabs/settings.js)
const ui = {};
const tabs = {};
let driver = null, wantDriver = false;      // the driver's view (tabs/brain.js), a camera mode of the Train tab
let currentTab = 'train';
let expert = false;                         // Expert mode: the training controls, settings, charts and diagnostics (docs/ui.md)

// ---------------------------------------------------------------- helpers
const trackLen = key => getTrack(key).length;
function poolFor(choice) {
  if (choice === 'all') return defaultPool();
  if (choice === 'real') return circuitList().map(c => c.key);
  if (choice === 'gen') return defaultPool().filter(k => k.startsWith('gen:'));
  return [choice];
}
const teamColor = t => team(t).color;
const pct = v => `${Math.round(100 * v)}%`;

// The timeline: milestones read from the run's history (so they survive a reload), plus this
// session's messages (started, paused, errors). Each kind of entry has the flag colour of its meaning.
const KIND = {
  good: {tag: 'First lap', flag: 'var(--green)'},
  share: {tag: 'Record', flag: 'var(--purple)', cls: 'record'},
  error: {tag: 'Error', flag: 'var(--red)'},
  gen: {tag: '', flag: ''},
  session: {tag: '', flag: ''},
};
const session = [];
function log(text, cls = 'session') {
  session.push({gen: trainer ? trainer.round : 0, text, cls, session: true, t: new Date()});
  if (session.length > 50) session.shift();
  if (ui.log && trainer) renderTimeline();
  // seen without Expert mode; the same error again (a fault every round) is not repeated
  if (cls === 'error' && ui.moments && !moments.some(m => m.cls === 'error' && m.text === text)) moment({kind: 'Error', cls: 'error', text, round: trainer?.round ?? null});
}
function renderTimeline() {
  const events = [...timeline(trainer, trackName, ui.everyGen.checked), ...session.map(e => ({...e}))]
    .map((e, k) => ({...e, k})).sort((a, b) => b.gen - a.gen || !!b.session - !!a.session || (a.session ? b.t - a.t : a.k - b.k)).slice(0, 300);
  ui.log.innerHTML = events.map(e => {
    const k = KIND[e.cls] ?? KIND.session;
    const flag = k.flag ? `<svg class="flag" width="16" height="16" aria-hidden="true"><use href="#flag" fill="${k.flag}"/></svg>` : '<span class="flag" style="width:16px"></span>';
    return `<li class="${k.cls ?? e.cls}"><span class="g">${e.session ? e.t.toTimeString().slice(0, 5) : 'Round ' + e.gen}</span>${flag}<span>${k.tag ? `<b>${k.tag}</b>` : ''}${esc(e.text)}</span></li>`;
  }).join('');
}

// a new run: teams and the settings carried over ({path: value}, params.js) on top of the defaults
function newTrainer(choice, params = {}) {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0] % 1e9;
  return new TeamTrainer(applyParams(teamsConfig({seed, poolChoice: choice}), params), poolFor(choice));
}
const newRunText = t => `New run: ${t.teams.length} teams, each with an untrained driver and its own random car setup.`;

// ---------------------------------------------------------------- saved runs
// The app opens on a fresh run; each run gets its own saved entry (store.js) once a step has run, so fresh
// runs left unused don't fill the list. ids: season → its saved id (null until saved). Saves go one after
// the other, so a run's first save has its id before the next one.
const ids = new WeakMap();
let saving = Promise.resolve(), savedCount = 0;
function persist(se, st, force = false) {
  const started = se.stage !== 'preseason' || se.pre.round > 0;
  if (!force && !started && ids.get(se) == null) return saving;
  saving = saving.then(async () => {
    const was = ids.get(se) ?? null, id = await saveRun(st, was);
    ids.set(se, id);
    if (was == null) countRuns();
  }).catch(err => log('Could not save the run in this browser: ' + err.message, 'error'));
  return saving;
}
async function countRuns() {
  try { savedCount = (await listRuns()).length; } catch { savedCount = 0; }
  if (ui.runsSub) ui.runsSub.textContent = savedCount ? `${savedCount} in this browser: open, rename, delete` : 'None yet: a run is saved once it has run a step';
  return savedCount;
}
// what the list says about a run's progress
function runProgress(m) {
  if (m.kind && m.kind !== 'season') return `Training, round ${m.round.toLocaleString()}`;
  if (m.stage === 'finished') return `Season finished · ${m.of} weekend${m.of === 1 ? '' : 's'}`;
  if (m.stage === 'season') return `Weekend ${Math.min(m.weekends + 1, m.of)} of ${m.of}`;
  return `Pre-season, round ${m.round.toLocaleString()}`;
}
const fmtWhen = t => new Date(t).toLocaleString(undefined, {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});

// switch the app to another run (loaded, imported or new): its id, the tabs, the show
function openRun(se, id, text) {
  setSeason(se); ids.set(se, id);
  session.length = 0; log(text);
  momSeen.clear(); momLapped = -1; momPhase = 0; moments.length = 0; snaps.length = 0; traitCache = null; trainingMoments(true); renderMoments();
  refreshStats(); updateControls(); newShow(); tabs.season?.refresh();
}

// The Saved runs dialog: each run's name, progress and last save, with Open, Rename and Delete.
let runsList = [];
async function openRuns() {
  await saving;
  try { runsList = await listRuns(); } catch (err) { log('Saved runs are unavailable in this browser: ' + err.message, 'error'); return; }
  savedCount = runsList.length; countRuns();
  paintRuns();
  if (!ui.runsDlg.open) ui.runsDlg.showModal();
}
function paintRuns(editing = null) {
  const cur = ids.get(season);
  ui.runsList.innerHTML = runsList.length ? runsList.map(m => {
    const open = m.id === cur;
    return `<li data-id="${esc(m.id)}">
      <div class="rn-name">${editing === m.id ? `<input value="${esc(m.name)}" maxlength="80" aria-label="Name of the run">` : `<b>${esc(m.name)}</b>`}${open ? '<span class="rn-open">Open now</span>' : ''}</div>
      <small>${esc(runProgress(m))}${m.teams ? ` · ${m.teams} teams` : ''} · saved ${esc(fmtWhen(m.updated))}</small>
      <div class="rn-acts">${open ? '' : `<button type="button" class="btn btn-sm" data-rn="open"${running ? ' disabled title="Pause to open another run"' : ''}>Open</button>`}<button type="button" class="btn btn-sm" data-rn="rename">Rename</button><button type="button" class="btn btn-sm" data-rn="delete"${open && running ? ' disabled title="Pause to delete the open run"' : ''}>Delete</button></div>
    </li>`;
  }).join('') : '<li><span class="empty">No saved runs yet. A run is saved here once it has run a step.</span></li>';
  const input = ui.runsList.querySelector('input');
  if (input) {
    input.focus(); input.select();
    const done = async ok => {
      if (input.dataset.done) return; input.dataset.done = 1;
      const id = input.closest('li').dataset.id, name = input.value.trim();
      if (ok && name) { await renameRun(id, name); runsList.find(m => m.id === id).name = name.slice(0, 80); }
      paintRuns();
    };
    input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); done(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); } };
    input.onblur = () => done(true);
  }
}
// Open a saved run (Saved runs, or Continue on the landing page); returns whether it opened.
async function openSaved(id, name) {
  try {
    const st = await loadRun(id);
    if (!st) throw new Error('it is no longer saved');
    const se = Season.fromState(st);
    openRun(se, id, `Opened “${name}”: ${se.info().label}.`);
    return true;
  } catch (err) { log(`Could not open “${name}”: ${err.message}`, 'error'); return false; }
}
let deleting = null;
function wireRuns() {
  ui.runsList.onclick = async e => {
    const b = e.target.closest('[data-rn]'); if (!b) return;
    const id = b.closest('li').dataset.id, m = runsList.find(r => r.id === id);
    if (b.dataset.rn === 'rename') paintRuns(id);
    else if (b.dataset.rn === 'delete') {
      deleting = id;
      ui.rdText.textContent = `“${m.name}” (${runProgress(m).toLowerCase()}) is deleted from this browser. This can't be undone; export it first (Run menu) to keep a copy.` +
        (id === ids.get(season) ? ' It is the run open now: a new run starts.' : '');
      ui.runDel.showModal();
    } else if (b.dataset.rn === 'open' && !running) {
      b.disabled = true; b.textContent = 'Opening…';
      if (await openSaved(id, m.name)) { ui.runsDlg.close(); location.hash = season.stage === 'preseason' ? '#train' : '#season'; }
      else paintRuns();
    }
  };
  ui.runDel.addEventListener('close', async () => {
    const id = deleting; deleting = null;
    if (ui.runDel.returnValue !== 'ok' || !id) return;
    const m = runsList.find(r => r.id === id);
    await saving;
    try { await deleteRun(id); } catch (err) { log('Could not delete the run: ' + err.message, 'error'); return; }
    log(`Deleted the saved run “${m?.name ?? id}”.`);
    if (id === ids.get(season)) { const se = new Season(newTrainer('all')); openRun(se, null, newRunText(se.pre)); }
    openRuns();
  });
}

// ---------------------------------------------------------------- the season loop
function setSeason(se) {
  season = se; trainer = se.practice ?? se.pre;
  runner = new SeasonRunner(se, null, {
    save: st => persist(se, st),
    onError: err => { log('Stopped by an error: ' + err.message, 'error'); console.error(err); },
    onProgress: (d, n, info) => setProgress(d, n, stepText(info)),
    // a fault in the screens must not stop training (it once did, silently, in phase 3): it is reported, and
    // the season goes on
    onStep: step => { try { afterStep(step); } catch (err) { console.error(err); log(`Could not update the screens after a step (training goes on): ${err.message}`, 'error'); } },
  });
}
// what the screens do after each step of the season
function afterStep({kind}) {
  const was = trainer;
  trainer = season.practice ?? season.pre;
  if (kind === 'practice' && !season.practice) log(`Practice at ${trackName(season.weekend.track)} done after ${season.weekend.practice.rounds} rounds. Qualifying is next.`);
  if (kind === 'readiness' && season.readiness && season.stage === 'season') moment({kind: 'The season begins', cls: 'season', text: `${season.cfg.calendar.length} race weekends, starting at ${trackName(season.cfg.calendar[0])}.`, href: '#season'});
  if (kind === 'readiness' && season.readiness) log(`Pre-season over after round ${season.pre.round.toLocaleString()}. Race readiness: ${Math.round(100 * season.readiness.finishShare)}% of cars finished the test races${season.readiness.warn ? ' (low: most races may end in crashes)' : ''}. The drivers are frozen; the season starts.`, season.readiness.warn ? 'error' : 'session');
  if (kind === 'qualifying') {
    log(`Qualifying at ${trackName(season.weekend.track)}: pole for ${teamName(season.weekend.race1.grid[0])}.`);
    moment({kind: 'Pole position', cls: 'season', text: `${teamName(season.weekend.race1.grid[0])} starts first at ${trackName(season.weekend.track)}.`, href: `#season/w${season.weekend.index + 1}`});
  }
  if (kind === 'race') {
    const w = season.weekend, which = w.race2?.result && w.session === 'done' ? 'race2' : 'race1';
    log(`Race ${which === 'race1' ? 1 : 2} at ${trackName(w.track)} is ready to watch.`);
    moment({kind: 'Race ready', cls: 'season', text: `Race ${which === 'race1' ? 1 : 2} at ${trackName(w.track)}.`, href: `#race/${w.index + 1}/${which === 'race1' ? 1 : 2}`});
    if (season.stage === 'finished') moment({kind: 'Season over', cls: 'season', text: `Season ${season.number} is decided. Watch the races to find out who is champion.`, href: '#season'});
    if ((season.ui.stopBefore || 'races') !== 'nothing') location.hash = `#race/${w.index + 1}/${which === 'race1' ? 1 : 2}`;
  }
  if (was !== trainer) { newShow(); momSeen.clear(); momLapped = -1; momPhase = 0; trainingMoments(true); }
  else trainingMoments();
  refreshStats();
  tabs.season?.refresh(); tabs.teams?.refresh();
}
function ensurePool() {
  const threads = +ui.threads.value;
  if (!pool) pool = new WorkerPool(threads, circuits); else pool.resize(threads);
  pool.onRestart = (id, s) => log(`A job got no answer from its thread for ${Math.round(s)} s; started again on a fresh thread.`, 'error');
  runner.pool = pool;
}

// ---------------------------------------------------------------- moments
// The feed beside the track (docs/ui.md): a team's first lap, every team lapping, a track record, and the
// season's moments (from onStep), latest first. A training moment keeps every team's driver as it drove that
// round's timed run (driverState, about 19 KB each, in memory only), so Watch replays exactly that run,
// following the team. Season moments link to their page (a race replay, the calendar).
const moments = [], momSeen = new Set(), snaps = [];
let momLapped = -1, momPhase = 0;
const MAX_MOMENTS = 40, MAX_SNAPS = 25;
// every team's driver now: the drivers of the latest timed run (round trainer.round)
function snapshot() {
  const last = snaps.at(-1);
  if (last?.of === trainer && last.round === trainer.round) return last;
  const r = Math.max(0, trainer.round - 1), cfg = trainer.cfg;
  const snap = {of: trainer, round: trainer.round, key: trainer.trackFor(r), damage: trainer.phase(r).damage, wear: trainer.phase(r).tyreWear,
    laps: cfg.evalLaps, cap: cfg.evalCap, stuck: cfg.env.stuckTimeout, repeat: cfg.env.repeat || 1,
    teams: trainer.teams.map(t => t.id), genes: trainer.teams.map(t => Float32Array.from(t.genes)), drivers: trainer.teams.map(t => driverState(t.ppo))};
  snaps.push(snap);
  if (snaps.length > MAX_SNAPS) { const old = snaps.shift(); for (const m of moments) if (m.snap === old) m.snap = null; }
  return snap;
}
// kind: the tag; cls: its colour (good, record, season); round: shown beside it; team: the car to follow
function moment({kind, text, cls = 'good', round = null, snap = null, team = -1, href = '', view = '', fresh = true}) {
  moments.unshift({kind, text, cls, round, snap, team, href, view, fresh, at: Date.now()});
  if (moments.length > MAX_MOMENTS) moments.length = MAX_MOMENTS;
  renderMoments();
}
function renderMoments() {
  ui.moments.innerHTML = moments.length ? moments.map((m, k) => {
    const act = m.snap || m.view ? `<button class="btn btn-sm" data-mom="${k}">Watch</button>` : m.href ? `<a class="btn btn-sm" href="${esc(m.href)}">${m.cls === 'season' && !m.href.startsWith('#race') ? 'Open' : 'Watch'}</a>` : '';
    return `<li class="mom ${m.cls}${m.fresh ? ' new' : ''}${m.snap || m.view ? ' watchable' : ''}"${m.snap || m.view ? ` data-mom="${k}"` : ''}>
      <span class="g">${m.round != null ? `Round ${m.round.toLocaleString()}` : ''}</span><span class="t"><b>${esc(m.kind)}</b>${esc(m.text)}</span>${act}</li>`;
  }).join('') : '<li class="empty">First laps, records and the season\'s big moments appear here as they happen. Click one to watch it.</li>';
  for (const m of moments) m.fresh = false;
}
function watchMoment(m) {
  location.hash = '#train';
  if (m.view) { setKind(m.view); return; }
  newShow(m.snap);
  const i = m.snap.teams.indexOf(m.team);
  setCamera(show.cam === 'driver' ? 'driver' : i >= 0 ? 'follow' : 'fit', i);
}
// the run's own moments, from its history. prime: a run just opened: list what happened, without a replay
// (except the latest round's, whose drivers are the current ones)
function trainingMoments(prime = false) {
  const n = trainer.teams.length, lapped = trainer.teams.filter(t => t.firstLap).length, found = [];
  for (const t of trainer.teams) if (t.firstLap) found.push({round: t.firstLap.round + 1, team: t.id, kind: 'First lap', cls: 'good',
    text: `${teamName(t.id)} gets round ${trackName(t.firstLap.track)} in ${fmtLap(t.firstLap.lap)}.`});
  for (const e of records(trainer).events) found.push({round: e.round + 1, team: trainer.teams[e.team]?.id ?? e.team, kind: 'Track record', cls: 'record',
    text: `${teamName(trainer.teams[e.team]?.id ?? e.team)}, ${trackName(e.track)}: ${fmtLap(e.lap)}${e.prev ? ` (was ${fmtLap(e.prev.lap)})` : ''}.`});
  found.sort((a, b) => a.round - b.round);
  for (const f of found) {
    const key = `${f.round}|${f.kind}|${f.text}`;
    if (momSeen.has(key)) continue;
    momSeen.add(key);
    const live = f.round === trainer.round;                  // driven by the current drivers
    moment({...f, snap: live ? snapshot() : null, fresh: !prime});
  }
  if (!prime && momLapped >= 0 && lapped === n && momLapped < n) moment({kind: 'Every team laps', text: `All ${n} drivers can now get round a lap.`, round: trainer.round, snap: snapshot()});
  momLapped = lapped;
  // phase 3 reached: the viewer can now show a practice session or a race
  const ph = trainer.phase(Math.max(0, trainer.round - 1)).phase;
  if (!prime && momPhase && momPhase < 3 && ph === 3 && season.stage === 'preseason')
    moment({kind: 'Phase 3', cls: 'season', round: trainer.round, view: 'race', text: 'The teams now train together: races, practice sessions and time trials. Watch them race.'});
  momPhase = ph;
}
// "Weekend 2 · Spa · Race 1": the season's label with the circuit
function seasonLabel(info) {
  if (!info.weekend) return info.label;
  const [w, ...rest] = info.label.split(' · ');
  return [w, shortTrackName(info.weekend.track), ...rest].join(' · ');
}
// what the progress bar says while a step runs
function stepText(info) {
  if (info.stage === 'preseason') {
    const round = trainer.round, ph = trainer.phase(round);
    return `Pre-season phase ${ph.phase}${ph.phase === 2 ? ` (damage ${Math.round(100 * ph.damage)}%)` : ph.phase === 3 ? ` (practice races, damage ${Math.round(100 * ph.damage)}%)` : ''}: practise, learn, then timed run on ${trackName(trainer.trackFor(round))}`;
  }
  const where = info.weekend ? trackName(info.weekend.track) : '';
  if (info.session === 'practice') return `${where} practice, round ${info.round + 1} of ${info.rounds}: practise, learn, then timed run`;
  if (info.session === 'qualifying') return `${where} qualifying: each car alone`;
  return `${where} ${info.session === 'race1' ? 'race 1' : 'race 2'}: computing the result`;
}
async function trainLoop() {
  running = true; ensurePool(); updateControls();
  log(`${seasonLabel(season.info())}: started on ${pool.size} thread${pool.size > 1 ? 's' : ''}.`);
  tabs.season?.refresh();
  try { await runner.run({stopBefore: season.ui.stopBefore || 'races'}); }
  catch (err) { console.error(err); log('Stopped by an error: ' + err.message, 'error'); }
  finally {
    running = false;
    log(season.stage === 'finished' ? `Season ${season.number} finished. Saved in this browser.` : `Stopped before ${seasonLabel(season.info())}. Saved in this browser.`);
    setProgress(0, 0, ''); updateControls(); tabs.season?.refresh();
  }
}

// The progress bar: one segment per team, lit when its job for this round is done.
function setProgress(done, total, text) {
  ui.progressText.textContent = total ? text : (running ? 'Pausing after this step…' : season.stage !== 'preseason' ? seasonLabel(season.info()) : trainer.round ? 'Paused' : 'Ready to start');
  ui.progressCount.textContent = total ? `${done} / ${total} teams` : '';
  const n = total || trainer.teams.length;
  if (ui.segments.children.length !== n) ui.segments.innerHTML = '<i></i>'.repeat(n);
  [...ui.segments.children].forEach((s, k) => s.classList.toggle('on', k < done));
  ui.segments.setAttribute('aria-valuemax', n); ui.segments.setAttribute('aria-valuenow', done);
}

// ---------------------------------------------------------------- stats & charts
function refreshStats() {
  const h = trainer.history, s = runStatus(trainer, trackName, trackLen), n = trainer.teams.length;
  ui.trackChoice.value = season.pre.cfg.poolChoice || 'all';
  ui.trackChoice.disabled = season.stage !== 'preseason';     // a weekend's practice is on its own circuit
  ui.trackChoice.title = season.stage !== 'preseason' ? 'During a season, practice is on the weekend\'s circuit' : 'The tracks the teams practise on and are timed on';
  ui.roundNum.textContent = trainer.round;
  ui.headline.textContent = s.headline.replace('Press Start training.', `Press ${ui.start.querySelector('span').textContent}.`);   // the button's own words (Expert mode)
  ui.trendBadge.querySelector('span').textContent = s.badge[0]; ui.trendBadge.className = 'flag-badge ' + s.badge[1];
  ui.statusRound.textContent = h.length ? `After round ${h.at(-1).round + 1}` : '';
  ui.exportName.textContent = `${exportBase()}.json.gz`;

  // teams that have lapped: a light per team, green once it has
  const lapped = trainer.teams.filter(t => t.firstLap).length;
  ui.lights.innerHTML = trainer.teams.map(t => `<i class="${t.firstLap ? 'on' : ''}"></i>`).join('');
  ui.lappedNum.textContent = `${lapped} / ${n}`;

  // key numbers: the key tile large, the others below it
  const tiles = runTiles(trainer, trackLen), key = tiles.find(t => t.key), rest = tiles.filter(t => !t.key);
  const [kv, kof] = key.v.split(' of ');
  ui.kpis.innerHTML = `<div class="kpi-main"><div class="label">${esc(key.k)}</div><div class="big"><span class="num">${esc(kv)}</span>${kof ? `<span class="of">of ${esc(kof)}</span>` : ''}</div><div class="sub">${esc(key.d)}</div></div>`
    + `<div class="kpi-grid">${rest.map(t => `<div><span class="label">${esc(t.k)}</span><span class="num">${esc(t.v)}</span><span class="sub">${esc(t.d)}</span></div>`).join('')}</div>`;

  noteTraits();
  renderStrip();
  ui.lapChart.yMax = n;
  const nc = Object.keys(changedParams(season.pre.cfg)).length;
  ui.settingsSub.textContent = nc ? `${nc} changed from the defaults` : 'Learning, practice, phases';
  fillCfg();
  settings?.refresh();
  renderPhase();
  renderGuide();
  renderTimeline();
  renderTables();
  const note = r => trackName(r.track) + ((r.phase ?? 1) === 3 ? ' · practice races' : '') + ((r.phase ?? 1) >= 2 ? ` · damage ${Math.round(100 * (r.damage ?? 0))}%` : '') + (r.wear ? ` · tyre wear ${Math.round(100 * r.wear)}%` : '');
  const dist = h.map(r => {
    const L = trackLen(r.track), d = r.teams.map(x => Math.max(0, x.dist) / L);      // share of a lap
    return {x: r.round + 1, a: Math.max(...d), b: median(d), note: note(r)};
  });
  const bands = phaseBands(h);
  ui.distChart.update(dist, bands);
  const last = dist.at(-1);
  ui.distChart.setFinding(last ? `In round ${last.x} on ${esc(last.note)}, the median team covered <b>${pct(last.b)}</b> of a lap, the furthest <b>${pct(last.a)}</b>.` : '');
  const laps = h.map(r => ({x: r.round + 1, a: r.teams.filter(x => x.laps.length).length, note: note(r)}));
  ui.lapChart.update(laps, bands);
  const ll = laps.at(-1);
  ui.lapChart.setFinding(ll ? `<b>${ll.a} of ${n}</b> teams completed a lap in round ${ll.x}, on ${esc(ll.note)}.` : '');
}

// The personalities (tabs/probe.js), measured once per round of the trainer shown and smoothed over the last
// rounds (season.ui.traitAvg, saved with the run). Each team's words are kept with the round they first
// appeared (season.ui.traitSince), so the Teams page can say since when.
let traitCache = null;
function traits() {
  if (!trainer) return null;
  if (traitCache?.of === trainer && traitCache.round === trainer.round) return traitCache.f;
  const ui = season.ui, now = measure(trainer.teams, probeTracks(circuitList).map(getTrack));
  if (ui.traitAvgRound !== trainer.round) { smooth(ui.traitAvg ??= {}, now); ui.traitAvgRound = trainer.round; }
  const f = fieldTraits(trainer.teams, ui.traitAvg);
  traitCache = {of: trainer, round: trainer.round, f};
  return f;
}
function noteTraits() {
  const f = traits(), since = season.ui.traitSince ??= {};
  for (const t of trainer.teams) {
    const w = f.words[t.id].join('|');
    if (since[t.id]?.words !== w) since[t.id] = {words: w, round: Math.max(0, trainer.round - 1)};
  }
}

// The story stepper (pre-season testing, race weekends, champion) and the strip under the live view: the
// pre-season's plan, or the championship's leaders.
const PHASE_SAY = ['learning to drive', 'learning to survive damage', 'learning to race'];
function renderStory() {
  const st = season.stage, info = season.info(), steps = [...ui.story.children];
  const now = st === 'preseason' ? 0 : st === 'season' ? 1 : 2;
  steps.forEach((li, k) => { li.className = k < now ? 'done' : k === now ? 'now' : 'later'; if (k === now) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
  const ph = season.pre.phase();
  steps[0].querySelector('span').textContent = st === 'preseason' ? `Round ${season.pre.round.toLocaleString()}${season.planned ? ` of ${season.cfg.preseasonRounds.toLocaleString()}` : ''} · ${PHASE_SAY[ph.phase - 1] ?? ''}` : 'Done';
  const of = season.cfg.calendar.length;
  steps[1].querySelector('span').textContent = st === 'season' && info.weekend ? `Weekend ${info.weekend.index + 1} of ${of} · ${shortTrackName(info.weekend.track)}` : of ? `${of} weekends` : 'Planned when the season starts';
  steps[2].querySelector('span').textContent = st === 'finished' ? 'Decided' : '';
}
function renderStrip() {
  const el = ui.seasonStrip, st = season.stage;
  if (st === 'preseason') {
    if (!season.planned) { el.hidden = true; return; }
    const est = season.info().eta;
    el.innerHTML = `<span class="label">Season ${season.number}</span><span>Pre-season testing until round <b class="num">${season.cfg.preseasonRounds.toLocaleString()}</b>, then <b>${season.cfg.calendar.length} race weekends</b>${est ? `: the first race in about <b>${fmtDur(est)}</b>` : ''}.</span><a href="#season">Calendar ›</a>`;
    el.hidden = false; return;
  }
  const rows = season.standings(), raced = rows.reduce((a, r) => Math.max(a, r.races), 0);
  el.innerHTML = `<span class="label">Championship${raced ? ` · after ${raced} race${raced === 1 ? '' : 's'}` : ''}</span>` + (raced
    ? `<ol class="strip-top">${rows.slice(0, 5).map((r, k) => `<li><span class="num">${k + 1}</span><span class="tbar" style="background:${teamColor(r.team)}"></span>${esc(teamName(r.team))}<b class="num">${r.points}</b></li>`).join('')}</ol>`
    : '<span>No race watched yet: the standings fill in as you watch the races.</span>') + '<a href="#season">Standings ›</a>';
  el.hidden = false;
}

// Text that quotes the run's settings (How training works, the welcome screen): [data-cfg] spans.
function fillCfg() {
  const c = trainer.cfg, n = c.teams, words = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  const decide = 20 / (c.env.repeat || 1), share = v => v === 0.25 ? 'A quarter' : v === 0.5 ? 'Half' : `${Math.round(100 * v)}%`;
  const v = {teams: words[n] ?? n, envs: c.envs, secs: Math.round(c.steps / decide), decisions: (c.envs * c.steps).toLocaleString(), decide,
    startLine: share(c.env.startLineShare), stuck: c.env.stuckTimeout, laps: c.evalLaps, lapsWord: c.evalLaps === 1 ? 'lap' : 'laps'};
  for (const el of document.querySelectorAll('[data-cfg]')) el.textContent = v[el.dataset.cfg] ?? el.textContent;
}

// a duration, roughly: 40 s, 25 min, 3 h 10 min, 2 days 4 h
function fmtDur(sec) {
  if (sec < 90) return `${Math.max(1, Math.round(sec))} s`;
  const m = Math.round(sec / 60);
  if (m < 90) return `${m} min`;
  const m10 = Math.round(m / 10) * 10, h = Math.floor(m10 / 60), mm = m10 % 60;     // never "1 h 60 min"
  if (h < 48) return mm && h < 10 ? `${h} h ${mm} min` : `${Math.round(m / 60)} h`;
  const d = Math.floor(h / 24), hh = h % 24;
  return hh ? `${d} days ${hh} h` : `${d} days`;
}

// the export file's name: the run's place in its season
const exportBase = () => season.stage === 'preseason' ? `singleseater-s${season.number}-round${season.pre.round}` : `singleseater-s${season.number}-weekend${season.weekends.length}`;

// The pre-season stepper in the status strip: the phase of the next round (runs saved before the
// phases existed have no phase in their history and read as phase 1).
// training settings changed (records of TeamTrainer.setParams), in the timeline: each with its group
function logSettings(made) {
  const group = id => PARAM_GROUPS.find(g => g.id === id)?.name.toLowerCase();
  log(`Settings changed from round ${(made[0].round + 1).toLocaleString()}: ${made.map(c => { const P = byPath[c.path];
    return `${P.label} (${group(P.group)}) ${fmtParam(P, c.from)} → ${fmtParam(P, c.to)}`; }).join('; ')}.`);
}

function renderPhase() {
  renderStory();
  const ph = trainer.phase(), from = trainer.cfg.preseason?.damageFrom;
  for (const li of ui.phases.children) {
    const k = +li.dataset.phase;
    li.className = k < ph.phase ? 'done' : k === ph.phase ? 'now' : 'later';
    if (k === ph.phase) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  }
  const p2 = ui.phases.children[1].querySelector('span');
  p2.innerHTML = ph.phase === 2 && ph.ramp < 1 ? `Damage <span class="dmg">${Math.round(100 * ph.damage)}%</span>` : 'Damage';
  // time left, from the pace of recent rounds (timeEstimate in rl/teams.js): on the phases still to come,
  // and the pace with what 1,000 more rounds take beside the stepper; rough until a few rounds have run
  const est = timeEstimate(trainer), rough = est && est.rounds < 5, list = phases(trainer.cfg);
  for (const li of ui.phases.children) {
    const k = +li.dataset.phase, left = est && k > 1 && est.toRound(list[k - 1].from);
    let eta = li.querySelector('.eta');
    if (!left) { eta?.remove(); continue; }
    if (!eta) li.insertAdjacentHTML('beforeend', '<small class="eta"></small>'), eta = li.querySelector('.eta');
    eta.textContent = `in ~${fmtDur(left)}`;
  }
  ui.pace.hidden = !est || season.stage !== 'preseason';
  if (est) {
    ui.pace.textContent = `~${est.perRound < 10 ? est.perRound.toFixed(1) : Math.round(est.perRound)} s a round · 1,000 more ~${fmtDur(est.toRound(trainer.round + 1000))}${rough ? ' (rough)' : ''}`;
    ui.pace.title = `From the last ${est.rounds} round${est.rounds > 1 ? 's' : ''} on ${trainer.cfg.poolChoice === 'all' ? 'all tracks' : 'these tracks'}, at ${ui.threads.value} threads. Practice races make phase-3 rounds slower; changing threads or practice settings changes the pace.`;
  }
  const pre = trainer.cfg.preseason;
  ui.phases.title = ph.phase === 1 && from != null ? `Phase 2 from round ${(from + 1).toLocaleString()}, then damage rises over ${pre.rampRounds} rounds`
    : ph.phase === 2 && pre?.racesFrom != null ? `Phase 3, practice races, from round ${(pre.racesFrom + 1).toLocaleString()}`
    : ph.phase === 3 ? `${Math.round(100 * ph.races)}% of each team's practice cars race the other teams' drivers` : '';
}

// What a newcomer needs before the first laps: an overlay on the stage until a round has been timed,
// and a line under the headline saying that crashing is normal until the first laps. The round
// numbers are from the browser test in docs/experiments.md (first lap at round 30, 8 of 10 teams by 63, counted
// from 0 there; shown here from 1).
function renderGuide() {
  const h = trainer.history, n = trainer.teams.length, lapped = trainer.teams.filter(t => t.firstLap).length;
  ui.stageEmpty.hidden = h.length > 0;
  if (!h.length) {
    ui.seTitle.textContent = running ? 'Round 1 under way' : 'Nothing timed yet';
    ui.seText.textContent = running
      ? `Every team is practising, then learning. When all ${n === 10 ? 'ten' : n} have driven their timed run, it replays here, ranked on the timing board.`
      : `Press ${ui.start.querySelector('span').textContent}. Each round, every team practises, learns, then drives a timed run from the start line. It replays here, crashes and all.`;
  }
  let text = '';
  if (h.length && !lapped) text = trainer.round < 60
    ? '<b>Normal for now:</b> untrained drivers crash or stop within the first corners, and get a little further round by round. In a test run the first lap came at round 31.'
    : '<b>Slower than the test run</b> (first lap at round 31). Narrow, twisty tracks take longer; the distance chart shows whether drivers are still getting further.';
  else if (lapped && lapped < n && trainer.round < 150) text = `<b>${lapped} of ${n} teams have lapped.</b> The others usually follow: in a test run 8 of 10 were lapping by round 64.`;
  // in a season, say what this tab is showing: practice's timed runs, or the last pre-season one
  if (season.stage !== 'preseason') {
    const info = season.info();
    text = season.stage === 'finished' ? `<b>Season ${season.number} is over.</b> Below: the drivers' last pre-season timed run. <a href="#season">Season ›</a>`
      : `<b>${esc(seasonLabel(info))}</b>${running ? ' under way' : ' is next'}. ${trainer === season.practice ? 'Practice timed runs replay below.' : 'Below: the drivers\' last pre-season timed run; races replay in this tab.'} <a href="#season">Season ›</a>`;
  }
  ui.phases.hidden = season.stage !== 'preseason' || trainer !== season.pre;
  ui.expect.innerHTML = text; ui.expect.hidden = !text;
}

// Chart bands, one per run of rounds in the same phase; none until a second phase has begun.
function phaseBands(h) {
  const out = [];
  for (const r of h) {
    const p = r.phase ?? 1, b = out.at(-1);
    const x = r.round + 1;                                // the charts' x: rounds counted from 1
    if (b && b.phase === p) b.to = x; else out.push({phase: p, from: x, to: x});
  }
  if (out.length < 2) return [];
  return out.map(b => ({from: b.from, to: b.to, alt: b.phase === 2, label: PHASES[b.phase - 1]?.band ?? `Phase ${b.phase}`}));
}

function renderTables() {
  const {rec} = records(trainer);
  const rows = Object.entries(rec).sort((a, b) => trackName(a[0]).localeCompare(trackName(b[0])));
  const teamCell = t => `<td class="team"><span class="tbar" style="background:${teamColor(t)}"></span>${esc(teamName(t))}</td>`;
  ui.records.innerHTML = rows.length ? `<thead><tr><th>Track</th><th class="num">Record</th><th>Team</th><th class="num">Round</th></tr></thead><tbody>${rows.map(([k, r]) =>
    `<tr><td>${esc(trackName(k))}</td><td class="num" style="color:var(--purple)">${fmtLap(r.lap)}</td>${teamCell(r.team)}<td class="num muted">${r.round + 1}</td></tr>`).join('')}</tbody>`
    : '<tbody><tr class="empty-row"><td>No lap completed yet. A lap time is recorded the first time a team\'s driver gets round in its timed run.</td></tr></tbody>';
  const lastRace = trainer.history.findLast(r => r.races);
  // a round with no finished practice race has no statistics (NaN, null once saved to a file)
  const fin = v => typeof v === 'number' && Number.isFinite(v);
  const raceCell = k => { const x = lastRace?.teams[k]?.race; return x && fin(x.out) && fin(x.atFault) ? `<td class="num">${Math.round(100 * x.out)}% out · ${x.atFault.toFixed(1)} m/s</td>` : '<td class="num muted">–</td>'; };
  const raceHead = lastRace ? `<th class="num" title="Its practice races in round ${lastRace.round + 1}: share of them it did not finish (stopped, crashed out or retired), then the car contact it caused, in m/s of impact per race">Practice races</th>` : '';
  ui.teams.innerHTML = `<thead><tr><th>Team</th><th class="num" title="Front / rear wing angle of the team's car">Wings F / R</th><th class="num" title="Simulated driving the team has practised">Practice</th>
    <th class="num" title="Random variation on steering / pedal while practising: it shrinks as the driver gets sure of itself">Exploration</th><th class="num">Last timed run</th><th>First lap</th><th class="num">Records</th>${raceHead}</tr></thead><tbody>${teamRows(trainer).map((r, k) =>
    `<tr>${teamCell(r.team)}<td class="num">${Math.round(100 * r.front)}/${Math.round(100 * r.rear)}</td>
    <td class="num">${r.hours.toFixed(1)} h</td><td class="num">${r.noise.map(v => v.toFixed(2)).join(' / ')}</td><td class="num">${esc(r.now)}</td>
    <td>${r.firstLap ? `Round ${r.firstLap.round + 1}, ${esc(trackName(r.firstLap.track))}` : '<span class="muted">Not yet</span>'}</td><td class="num">${r.records}</td>${lastRace ? raceCell(k) : ''}</tr>`).join('')}</tbody>`;
}

function updateControls() {
  const info = season.info();
  const label = running ? 'Pause' : info.stage === 'preseason' ? (!expert && !season.planned ? 'Start the season' : trainer.round ? 'Resume training' : 'Start training') : (info.button ?? 'Season finished');
  ui.start.disabled = !running && !info.button;
  ui.start.querySelector('span').textContent = label;
  ui.start.querySelector('svg').innerHTML = running ? ICON.pause : ICON.play;
  ui.start.classList.toggle('running', running);
  for (const b of [ui.reset, ui.importBtn]) b.disabled = running;
  ui.threads.disabled = running;
  if (!running) setProgress(0, 0, '');
  if (!trainer.history.length) ui.headline.textContent = runStatus(trainer, trackName, trackLen).headline.replace('Press Start training.', `Press ${label}.`);
  renderGuide();
}

// ---------------------------------------------------------------- live run
// Every team's current driver, alone on the latest round's track from the start line (cars are
// ghosts), without exploration noise: the same test as the timed run.
const show = {fx: new TrackFx(), race: null, speed: 1, acc: 0, last: 0, doneAt: 0, focus: -1, lbAt: 0, ccAt: 0, paused: false, pick: '', seeking: false};
// what the tab modules can see
const ctx = {get trainer() { return trainer; }, get season() { return season; }, get circuits() { return circuits; }, show, trackName, shortTrackName, getTrack, frameHooks: [], brainPick: -1,
  circuitList, defaultPool, fmtDur: s => fmtDur(s), running: () => running,
  runNext: () => { if (!running) trainLoop(); },
  pause: () => { runner.pause(); setProgress(0, 0, ''); tabs.season?.refresh(); },
  save: () => persist(season, season.state()),
  openRuns: () => openRuns(),
  savedCount: () => savedCount,
  async checkReadiness() {
    ensurePool();
    try { const r = await runner.readiness(); log(`Race readiness at round ${trainer.round}: ${Math.round(100 * r.finishShare)}% of cars finished the test races.`); }
    catch (err) { log('The readiness check failed: ' + err.message, 'error'); }
  },
  // the plan from Plan the season: the pre-season's phase settings (training settings, on season.pre), then
  // season.plan (end round, calendar, weekend settings); the season then runs on its own to the end
  async launch(preChanges, plan) {
    const made = Object.keys(preChanges).length ? season.pre.setParams(preChanges, {running}) : [];
    if (made.length) logSettings(made);
    const was = season.planned;
    season.plan(plan);
    season.ui.stopBefore = 'nothing';
    log(`Season ${season.number} ${was ? 'plan changed' : 'launched'}: pre-season to round ${season.cfg.preseasonRounds.toLocaleString()}, then ${season.cfg.calendar.length} weekend${season.cfg.calendar.length === 1 ? '' : 's'}.`);
    await ctx.save(); refreshStats(); updateControls();
    if (!running) trainLoop();
  },
  openSettings: () => settings.open(),
  async nextSeason() {
    season.nextSeason(); trainer = season.pre;
    log(`Season ${season.number}: back to pre-season training, from the drivers of the last season.`);
    await ctx.save(); refreshStats(); updateControls(); newShow();
  },
  newRun: () => ui.reset.onclick(),
  driverView: () => setCamera('driver', show.focus >= 0 ? show.focus : standings()[0]),
  leader: () => standings()[0],
  visible: name => currentTab === name,
  traits: () => traits(),
  probeTracks: () => probeTracks(circuitList),
  expert: () => expert,
  listRuns: () => saving.then(() => listRuns()),
  runProgress: m => runProgress(m), fmtWhen: t => fmtWhen(t), openId: () => ids.get(season),
  // Start a season (the landing page, or Start the season for a newcomer): a fresh run unless the open one has
  // not run yet, then a season planned with the defaults (all real circuits, the pre-season to 1,000 rounds after
  // practice races begin, or now for a run already past that), and training starts.
  async startSeason() {
    if (running) { location.hash = '#train'; return; }
    if (season.stage !== 'preseason' || season.pre.round > 0 || ids.get(season) != null) { const se = new Season(newTrainer('all')); openRun(se, null, newRunText(se.pre)); }
    location.hash = '#train';
    const ps = season.pre.cfg.preseason ?? {};
    await ctx.launch({}, {calendar: circuitList().map(c => c.key), preseasonRounds: Math.max(season.pre.round, (ps.racesFrom ?? 0) + 1000)});
  },
  // Continue a saved run from the landing page: open it and carry on where it stopped
  async continueRun(id, name) {
    if (running) return;
    if (id !== ids.get(season) && !await openSaved(id, name)) return;
    location.hash = season.stage === 'preseason' ? '#train' : '#season';
    if (season.stage !== 'finished' && season.info().button) trainLoop();
  },
};

// The live view: the latest timed run, or `rep`, a moment's snapshot (a past round's drivers), replayed once
// and then back to the latest.
// The viewer's kinds (docs/ui.md): the timed run alone (time trial), and once phase 3 has begun, as the training
// does, a practice session (every team's driver on track at once, spread round the lap, flying laps for
// PRACTICE_TIME s) or a race from a grid ordered by the latest timed run. Neither changes any team's driver.
const PRACTICE_TIME = 150, PACK_STUCK = 6;
const phase3 = () => season.stage !== 'preseason' || trainer.phase(Math.max(0, trainer.round - 1)).phase === 3;
function setKind(kind) {
  show.kind = kind;
  document.querySelectorAll('[data-kind]').forEach(b => b.setAttribute('aria-pressed', b.dataset.kind === kind));
  newShow();
}
// the grid of a race view: the latest timed run's order (lap time, then distance); grid[i] = car i's slot
function gridFromLast(n) {
  const last = trainer.history.at(-1), key = k => { const row = last?.teams[k]; const lap = row?.laps?.length ? Math.min(...row.laps) : Infinity; return [lap, -(row?.dist ?? 0)]; };
  const order = [...Array(n).keys()].sort((a, b) => { const [la, da] = key(a), [lb, db] = key(b); return la - lb || da - db; });
  const grid = new Array(n); order.forEach((i, k) => { grid[i] = k; });
  return grid;
}
// a practice session's start: every car on the move, spread evenly round the lap, behind the line by its
// distance to it (so its first time over the line starts a flying lap: see stepShow)
function practiceStart(race, rng = Math.random) {
  const c = race.c, tr = race.track, L = tr.length, n = race.n, vmax = tr.vmax ??= speedProfile(tr);
  for (let i = 0; i < n; i++) {
    const at = (i + 0.2 + 0.6 * rng()) * L / n, s = race.startAt + at, j = tr.pointAt(s).i, p = tr.pointAt(s, (rng() - 0.5) * tr.hw[j]);
    c.x[i] = p.x; c.y[i] = p.y; c.yaw[i] = p.heading; c.seg[i] = p.i; c.vx[i] = 0.6 * Math.min(vmax[j], 80); c.vy[i] = 0; c.r[i] = 0;
    race.progress[i] = at - L;
  }
  walls(c, tr, 0, race.rng);
  race.prevS.set(c.s); race.bestProgress.set(race.progress);
}
function newShow(rep = null) {
  const cfg = trainer.cfg, r = Math.max(0, trainer.round - 1);
  const kind = rep || !phase3() ? 'trial' : show.kind ?? 'trial';
  ui.kindSeg.hidden = !phase3();
  document.querySelectorAll('[data-kind]').forEach(b => b.setAttribute('aria-pressed', b.dataset.kind === kind));
  if (show.pickFor !== trainer) fillTrackPick();
  const s = rep ?? {round: trainer.round, key: show.pick || trainer.trackFor(r), damage: trainer.phase(r).damage, wear: trainer.phase(r).tyreWear, laps: cfg.evalLaps, cap: cfg.evalCap,   // the timed run had that round's damage
    stuck: cfg.env.stuckTimeout, repeat: cfg.env.repeat || 1, teams: trainer.teams.map(t => t.id), genes: trainer.teams.map(t => t.genes)};
  const tr = getTrack(s.key), n = s.teams.length;
  let race;
  if (kind === 'trial') race = new Race(tr, n, 1, timedRunConfig({laps: s.laps, timeCap: s.cap, damage: s.damage, tyreWear: s.wear || 0, stuckTimeout: s.stuck}), {genes: s.genes, seed: 1, names: s.teams.map(teamName), timing: true});
  else {
    const rc = drivingRace({mode: kind === 'race' ? 'laps' : 'time', nLaps: s.laps, timeLimit: kind === 'race' ? s.cap : PRACTICE_TIME, stewards: false, damageScale: s.damage, tyreWear: s.wear || 0, stuckTimeout: PACK_STUCK});
    race = new Race(tr, n, n, rc, {genes: s.genes, seed: 1 + s.round, names: s.teams.map(teamName), timing: true, grid: kind === 'race' ? gridFromLast(n) : null});
    if (kind === 'practice') practiceStart(race);
  }
  // drivers decide every `repeat` control steps, as in training; the driver's view reads ppos, obs and repeat
  const drive = new DrivenRace(race, rep ? rep.drivers.map(driverFrom) : trainer.teams.map(t => t.ppo), s.repeat);
  Object.assign(show, {of: trainer, replay: !!rep, shown: kind, flying: new Uint8Array(n), race, drive, key: s.key, round: s.round, teams: s.teams, ppos: drive.drivers,
    obs: drive.obs, repeat: drive.repeat, prev: null, acc: 0, doneAt: 0});
  show.tape = new Tape(show, stepShow);
  show.paused = false;
  ui.view.setTrack(tr); show.fx.clear();
  ui.trackPick.disabled = !!rep;
  ui.showTitle.textContent = (rep ? 'Replay · ' : '') + trackName(s.key);
  const dmg = (s.damage ? ` · damage ${Math.round(100 * s.damage)}%` : '') + (s.wear ? ` · tyre wear ${Math.round(100 * s.wear)}%` : '');
  ui.showSub.textContent = kind === 'practice' ? `Practice session · round ${s.round}'s drivers all on track together, ${Math.round(PRACTICE_TIME / 60 * 10) / 10} min, flying laps${dmg}`
    : kind === 'race' ? `Race · round ${s.round}'s drivers, ${s.laps} laps from a grid in the order of their latest timed run, contact on${dmg}`
    : s.round === 0 ? 'Untrained drivers, one per team · alone on track, no exploration noise'
    : show.pick && !rep && show.pick !== trainer.trackFor(r) ? `Round ${s.round}'s drivers timed here, as in a timed run · ${s.laps} laps from the start line, alone, no noise${dmg}`
    : `Round ${s.round}'s timed run · ${s.laps} laps from the start line, alone, no noise${dmg}${rep ? ' · then back to the latest' : ''}`;
  ui.towerHead.textContent = {trial: 'Timed run', practice: 'Practice', race: 'Race'}[kind];
  ui.towerFoot.textContent = `Click a car or a row to follow it. Drag and scroll the map to look around. A car with no progress for ${s.stuck} s is stopped: the distance it reached is its score.`;
}

function stepShow() {
  const r = show.race, c = r.c;
  show.prev = {x: Float64Array.from(c.x), y: Float64Array.from(c.y), yaw: Float64Array.from(c.yaw)};
  show.drive.step();
  // practice: a car's first time over the line starts its flying lap (it began the session behind it)
  if (show.shown === 'practice') for (let i = 0; i < r.n; i++) if (!show.flying[i] && r.progress[i] >= 0) { show.flying[i] = 1; r.lapStart[i] = r.t; }
  show.fx.step(r);
  show.tape?.mark();
}

// The circuit picker: the round's track (the rotation the training follows), or any circuit or track of the run
function fillTrackPick() {
  show.pickFor = trainer;
  const sel = ui.trackPick, keep = show.pick;
  sel.innerHTML = '';
  sel.add(new Option("This round's track", ''));
  const grp = (label, keys) => { if (!keys.length) return; const g = document.createElement('optgroup'); g.label = label; for (const k of keys) g.append(new Option(trackName(k), k)); sel.append(g); };
  grp('Circuits', circuitList().map(c => c.key));
  grp('Generated tracks', (trainer.pool ?? []).filter(k => !k.startsWith('real:')));
  show.pick = [...sel.options].some(o => o.value === keep) ? keep : '';
  sel.value = show.pick;
}

// Playback (tabs/tape.js): pause, go back or forward, jump anywhere in what has been shown so far
function seekShow(t) {
  if (!show.tape) return;
  if (show.tape.seek(t)) show.fx.clear();
  Object.assign(show, {prev: null, acc: 0, doneAt: 0, lbAt: 0});
  syncPlay();
}
function setPaused(on) { show.paused = on; syncPlay(); }
function syncPlay() {
  const p = ui.pbPlay, r = show.race;
  p.querySelector('svg').innerHTML = show.paused ? ICON.play : ICON.pause;
  p.classList.toggle('paused', show.paused);
  p.title = show.paused ? 'Play (Space)' : 'Pause (Space)'; p.setAttribute('aria-label', show.paused ? 'Play' : 'Pause');
  if (!r || !show.tape) return;
  if (!show.seeking) { ui.pbSeek.max = Math.max(1, show.tape.maxT).toFixed(2); ui.pbSeek.value = r.t.toFixed(2); }
  ui.clock.textContent = `${fmtLap(r.t, 1)} / ${fmtLap(show.tape.maxT, 1)}${r.done ? ' · end' : ''}`;
}

function standings() {
  const r = show.race, c = r.c;
  const idx = Array.from({length: r.n}, (_, i) => i);
  if (show.shown === 'practice') {               // practice: the best flying lap, then those without one
    const lap = i => Number.isFinite(r.bestLap[i]) ? r.bestLap[i] : Infinity;
    return idx.sort((a, b) => (c.dnf[a] - c.dnf[b]) || lap(a) - lap(b) || r.progress[b] - r.progress[a]);
  }
  const cls = i => r.finished[i] ? 0 : c.dnf[i] ? 2 : 1;
  const done = show.shown === 'race' ? i => r.finishTime[i] : i => r.bestLap[i];     // a race: first over the line wins
  idx.sort((a, b) => cls(a) - cls(b) || (r.finished[a] ? done(a) - done(b) : r.progress[b] - r.progress[a]));
  return idx;
}

function frame(t) {
  const dt = Math.min(0.1, (t - show.last) / 1000 || 0);
  show.last = t;
  if (!show.race || show.of !== trainer) newShow();
  const r = show.race;
  if (show.paused) show.acc = 0;
  else if (!r.done) {
    show.acc += dt * show.speed;
    let steps = 0;
    while (show.acc >= STEP && !r.done && steps++ < 400) { stepShow(); show.acc -= STEP; }
  } else if (!show.doneAt) show.doneAt = t;
  else if (t - show.doneAt > 4000 && !show.seeking) newShow();

  const c = show.race.c, a = show.race.done ? 1 : Math.min(1, show.acc / STEP), p = show.prev;
  show.fx.now = show.race.t - (1 - a) * STEP;          // the moment drawn, between the last two steps
  const order = standings(), rank = new Int32Array(c.n);
  order.forEach((i, k) => { rank[i] = k; });
  const lead = order[0];
  const cars = Array.from({length: c.n}, (_, i) => {
    let x = c.x[i], y = c.y[i], yaw = c.yaw[i];
    if (p && c.active[i]) {
      x = p.x[i] + (x - p.x[i]) * a; y = p.y[i] + (y - p.y[i]) * a;
      let d = yaw - p.yaw[i]; d = Math.atan2(Math.sin(d), Math.cos(d)); yaw = p.yaw[i] + d * a;
    }
    const labelled = ui.view.mode === 'follow' || (ui.view.view?.k ?? 1) > 3 || rank[i] < 3 || i === show.focus;
    return {x, y, yaw, color: teamColor(show.teams[i]), ghost: true,
      out: c.dnf[i] || show.race.finished[i] || show.race.stopped[i], label: labelled ? show.race.names[i] : ''};
  });
  const focus = show.focus >= 0 ? show.focus : lead;
  show.cars = cars;                                // the smoothed positions, shared with the driver's view
  if (wantDriver) { wantDriver = false; setCamera('driver'); }
  if (currentTab === 'train') {
    if (show.cam !== 'driver') ui.view.draw(cars, {focus, note: show.key.startsWith('real:') ? 'Circuit layout © OpenStreetMap contributors' : ''});
    if (t - show.lbAt > 250) { show.lbAt = t; drawBoard(order); }
    syncPlay();
    if (ui.view.mode === 'follow' && t - show.ccAt > 150) { show.ccAt = t; drawCard(focus, rank[focus]); }
  }
  for (const h of ctx.frameHooks) h(t);
  requestAnimationFrame(frame);
}

const stateOf = (r, i) => r.c.dnf[i] ? 'Retired' : r.finished[i] ? 'Finished' : r.stopped[i] ? 'Stopped' : r.laps[i] ? `Lap ${Math.min(r.laps[i] + 1, r.cfg.nLaps)}` : 'Lap 1';

// The timing tower: position, team, distance (the first car still running) or gap to it, best lap.
function drawBoard(order) {
  const r = show.race, c = r.c;
  const clock = `${fmtLap(r.t, 1)}${r.done ? ' · done' : ''}`;
  ui.towerClock.textContent = clock;
  const newer = !show.replay && show.round < trainer.round;
  ui.nextShow.hidden = !show.replay && !newer;
  ui.nextShow.textContent = show.replay ? 'Back to latest' : `Round ${trainer.round} is ready ›`;
  const tw = document.querySelector('.stage-body .tower'), over = tw && getComputedStyle(tw).position === 'absolute' && show.cam !== 'driver';
  ui.view.insetLeft = over ? tw.offsetWidth + 12 : 0;
  const best = Math.min(...order.map(i => r.bestLap[i]));
  const ref = order.find(i => !r.finished[i] && !r.stopped[i] && !c.dnf[i]);
  const going = order.filter(i => !r.finished[i] && !r.stopped[i] && !c.dnf[i]).length, fin = order.filter(i => r.finished[i]).length, off = r.n - going - fin;
  ui.stageCount.textContent = [going && `${going} driving`, fin && `${fin} finished`, off && `${off} crashed or stopped`].filter(Boolean).join(' · ');
  ui.board.innerHTML = order.map((i, k) => {
    const halted = r.stopped[i] && !r.finished[i], out = c.dnf[i] || halted;
    let gap;
    if (r.finished[i]) gap = '<span class="chip">Finished</span>';
    else if (halted) gap = `<span class="chip" title="No progress for ${r.cfg.stuckTimeout} s: standing still, too slow or going backwards. Its score is the distance it reached.">Stopped</span> ${fmtKm(r.progress[i])}`;
    else if (c.dnf[i]) gap = '<span class="chip">Out</span>';
    else if (show.shown === 'practice') gap = show.flying[i] ? `Lap ${r.laps[i] + 1}` : 'Out lap';
    else if (i === ref) gap = fmtKm(r.progress[i]);
    else { const g = ((r.progress[ref] - r.progress[i]) / 1000).toFixed(2); gap = g === '0.00' ? '0.00' : `−${g}`; }   // no sign on a gap that rounds to nothing
    const lap = Number.isFinite(r.bestLap[i]) ? fmtLap(r.bestLap[i]) : '';
    return `<tr data-i="${i}" class="${i === show.focus ? 'focus' : ''}${out ? ' out' : ''}${i === ref ? ' lead' : ''}">
      <td class="p num">${k + 1}</td><td class="code"><span class="tbar" style="background:${teamColor(show.teams[i])}${out ? ';opacity:.4' : ''}"></span>${esc(r.names[i])}</td>
      <td class="gap num">${gap}</td><td class="lap num${lap && r.bestLap[i] === best ? ' best' : ''}">${lap}</td></tr>`;
  }).join('');
}

// The followed car, broadcast style.
function drawCard(i, rank) {
  const r = show.race;
  ui.ccPos.textContent = rank + 1; ui.ccTeam.style.background = teamColor(show.teams[i]);
  ui.ccName.textContent = r.names[i]; ui.ccState.textContent = stateOf(r, i);
  ui.ccSpeed.firstChild.nodeValue = r.c.dnf[i] ? 0 : Math.round(r.c.speed(i) * 3.6);
}

// Camera modes: 'fit' (whole track), 'follow' (one car) and 'driver' (one car's driver's view: what it
// senses and its network deciding, in place of the track).
// keep: going to 'fit' by dragging the map keeps the hand-held view; the Whole track button resets it.
function setCamera(mode, focus = show.focus, keep = false) {
  const drv = mode === 'driver';
  if (!keep) ui.view.view = null;
  if (mode !== 'fit' && focus < 0 && show.race) focus = standings()[0];
  ui.view.mode = drv ? 'follow' : mode; ui.view.cam = null;
  show.cam = mode;
  show.focus = mode === 'fit' ? -1 : focus;
  document.querySelectorAll('[data-cam]').forEach(x => x.setAttribute('aria-pressed', x.dataset.cam === mode));
  ui.carCard.hidden = mode !== 'follow';
  $('race').hidden = drv; ui.driverView.hidden = !drv; ui.driverView.closest('.stage-view').classList.toggle('driving', drv); ui.live.classList.toggle('driving', drv); document.querySelector('.stage-foot .zoom').hidden = drv;
  if (drv && currentTab === 'train') driver?.show(); else driver?.hide();
  if (mode === 'follow') { const order = standings(); const f = show.focus >= 0 ? show.focus : order[0]; drawCard(f, order.indexOf(f)); }
  const who = show.race?.names[show.focus];
  ui.towerFoot.textContent = mode === 'follow' ? `Following ${who}. Click another row to switch.`
    : drv ? `Driver's view: ${who}. Click another row to switch driver.` : 'Click a car or a row to follow it. Drag to pan, scroll or pinch to zoom, double-click for the whole track.';
  show.lbAt = 0;
}
function zoomBy(f) {
  if (show.cam === 'driver') return;
  if (ui.view.mode === 'fit') { ui.view.zoomAt(undefined, undefined, f); return; }
  const z = ui.view.zoom * f;
  if (z < 0.6) { setCamera('fit'); return; }
  ui.view.zoom = Math.min(40, z);
}

// ---------------------------------------------------------------- toggles
function setDetails(on) {
  ui.details.hidden = !on;
  ui.detailsBtn.setAttribute('aria-pressed', on);
  ui.detailsBtn.textContent = ui.detailsPhone.textContent = on ? 'Hide details' : 'Details';
  try { localStorage.setItem('ss.details', on ? '1' : ''); } catch {}
}
function popup(btn, el, open = el.hidden) {
  el.hidden = !open; btn.setAttribute('aria-expanded', open);
}

// ---------------------------------------------------------------- boot
async function boot() {
  for (const id of ['log', 'progressText', 'progressCount', 'segments', 'roundNum', 'headline', 'trendBadge', 'statusRound', 'lights', 'lappedNum', 'kpis', 'records', 'teams',
    'everyGen', 'copyDiag', 'copyNote', 'diagText', 'start', 'reset', 'exportBtn', 'exportName', 'importBtn', 'importFile', 'threads', 'trackChoice', 'board', 'clock', 'towerClock',
    'towerFoot', 'showTitle', 'showSub', 'carCard', 'ccPos', 'ccTeam', 'ccName', 'ccState', 'ccSpeed', 'ccBrain', 'details', 'detailsBtn', 'detailsPhone', 'runBtn', 'runMenu',
    'infoBtn', 'infoPop', 'runsBtn', 'runsSub', 'runsDlg', 'runsList', 'runDel', 'rdText', 'newRun', 'nrTracks', 'nrText', 'phases', 'stageEmpty', 'seTitle', 'seText', 'expect', 'driverView', 'settingsBtn', 'settingsSub', 'settingsDlg', 'nrTeams', 'nrKeep', 'nrKeepRow', 'nrKeepText', 'pace',
    'story', 'seasonStrip', 'moments', 'stageCount', 'expertToggle', 'nextShow', 'kindSeg', 'towerHead', 'trackPick', 'pbStart', 'pbBack', 'pbPlay', 'pbFwd', 'pbSeek',
    'settingsTop']) ui[id] = $(id);
  ui.live = document.querySelector('#tab-train .live');
  circuits = await loadCircuits('tracks/');
  $('attribution').textContent = circuits.attribution;

  const hc = navigator.hardwareConcurrency || 4;
  for (let k = 1; k <= hc; k++) ui.threads.add(new Option(`${k} thread${k > 1 ? 's' : ''}`, k));
  ui.threads.value = Math.max(1, hc - 1);
  for (const sel of [ui.trackChoice, ui.nrTracks]) {
    sel.add(new Option('All tracks', 'all'));
    sel.add(new Option('Real circuits', 'real'));
    sel.add(new Option('Generated tracks', 'gen'));
    const grp = document.createElement('optgroup'); grp.label = 'One circuit only';
    for (const c of circuitList()) grp.appendChild(new Option(c.name, c.key));
    sel.add(grp);
  }

  ui.view = new TrackView($('race'));
  ui.view.fx = show.fx;
  ui.view.enablePanZoom();
  ui.view.scaleInset = 104;                                    // clear of the zoom buttons
  ui.view.onDetach = () => setCamera('fit', -1, true);          // dragging the map lets go of the followed car
  ui.view.onTap = (x, y, px) => {                                // clicking a car follows it
    let best = -1, bd = (24 / px) ** 2;                          // within 24 screen pixels
    (show.cars || []).forEach((c, i) => { const d = (c.x - x) ** 2 + (c.y - y) ** 2; if (d < bd) { bd = d; best = i; } });
    if (best >= 0) setCamera('follow', best);
  };
  ui.distChart = new LineChart($('distChart'), {title: 'Distance in the timed run', fmt: pct, yMin: 0, yMax: 2, xName: 'Round', height: 210,
    note: 'How far each team\'s driver gets from the start line before it stops, as a share of that track\'s lap: 100% = one full lap, 200% = both laps of the timed run. Each round is timed on the next track of the rotation. "Median team": the middle one of the ten.',
    series: [{key: 'a', name: 'Furthest team', color: SERIES.best}, {key: 'b', name: 'Median team', color: SERIES.median}],
    empty: 'The first point appears after round 1', label: 'Share of a lap covered by the furthest and the median team, round by round'});
  ui.everyGen.onchange = renderTimeline;
  ui.copyDiag.onclick = async () => {
    const text = diagnostics(trainer, trackName, trackLen);
    const size = `${text.split('\n').length} lines, about ${Math.round(text.length / 4).toLocaleString()} tokens`;
    ui.copyNote.hidden = false;
    try {
      await Promise.race([navigator.clipboard.writeText(text), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 1500))]); ui.copyNote.textContent = `Copied (${size}). Paste it into your AI assistant.`; ui.diagText.hidden = true; }
    catch { ui.diagText.value = text; ui.diagText.hidden = false; ui.diagText.select(); ui.copyNote.textContent = `Could not copy automatically: select the text below and copy it (${size}).`; }
    setTimeout(() => { ui.copyNote.hidden = true; }, 8000);
  };

  // a fresh run every time; saved runs are opened from the Run menu
  setSeason(new Season(newTrainer('all'))); ids.set(season, null); log(newRunText(trainer));
  countRuns().then(n => { if (n) log(`${n} saved run${n === 1 ? '' : 's'} in this browser: Run menu › Saved runs to carry one on.`); tabs.season?.refresh(); });
  ui.lapChart = new LineChart($('lapChart'), {title: 'Teams that completed a lap', fmt: v => v.toFixed(0), yMin: 0, yMax: trainer.teams.length, yInteger: true, xName: 'Round', height: 200,
    note: `Teams whose driver completed at least one lap in that round's timed run, out of ${trainer.teams.length}. Their lap times are in the track records table.`, series: [{key: 'a', name: 'Teams', color: SERIES.best}],
    empty: 'The first point appears after round 1', label: 'Teams that completed a lap in the timed run, round by round'});

  // controls
  ui.start.onclick = () => { if (running) ctx.pause(); else if (!expert && season.stage === 'preseason' && !season.planned) ctx.startSeason(); else trainLoop(); };
  // Expert mode: remembered in this browser
  const setExpert = on => {
    expert = on; ui.expertToggle.checked = on; document.body.classList.toggle('expert', on);
    try { localStorage.setItem('ss.expert', on ? '1' : ''); } catch {}
    if (season) updateControls();
  };
  try { expert = !!localStorage.getItem('ss.expert'); } catch {}
  setExpert(expert);
  ui.expertToggle.onchange = () => setExpert(ui.expertToggle.checked);
  ui.runBtn.onclick = () => popup(ui.runBtn, ui.runMenu);
  ui.infoBtn.onclick = () => popup(ui.infoBtn, ui.infoPop);
  document.addEventListener('click', e => {
    if (!ui.runMenu.hidden && !e.target.closest('#runMenu, #runBtn')) popup(ui.runBtn, ui.runMenu, false);
    if (!ui.infoPop.hidden && !e.target.closest('#infoPop, #infoBtn')) popup(ui.infoBtn, ui.infoPop, false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { if (!ui.runMenu.hidden) { popup(ui.runBtn, ui.runMenu, false); ui.runBtn.focus(); } if (!ui.infoPop.hidden) popup(ui.infoBtn, ui.infoPop, false); return; }
    if (currentTab !== 'train' || e.target.closest('input, textarea, select, dialog') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') zoomBy(1.5);
    else if (e.key === '-') zoomBy(1 / 1.5);
  });
  // the pre-season's settings, never a weekend's practice (its practice settings are outside the panel's limits
  // and come from the season's weekend settings)
  settings = initSettings(ui.settingsDlg, {trainer: () => season.pre, running: () => running, applied: async made => {
    logSettings(made);
    if (!running) await ctx.save();
    refreshStats();
  }});
  ui.settingsBtn.onclick = () => { popup(ui.runBtn, ui.runMenu, false); settings.open(); };
  ui.nrTeams.innerHTML = Array.from({length: 9}, (_, k) => `<option value="${k + 2}">${k + 2} teams</option>`).join('');
  ui.reset.onclick = () => {
    popup(ui.runBtn, ui.runMenu, false);
    ui.nrTracks.value = ui.trackChoice.value;
    ui.nrTeams.value = trainer.cfg.teams;
    // only the settings changed by hand in this run, not older defaults it was started with
    const kept = Object.keys(userChanged(season.pre)), nc = kept.length;
    ui.nrKeepRow.hidden = !nc; ui.nrKeep.checked = true;
    ui.nrKeepText.textContent = `Keep the ${nc === 1 ? 'setting' : `${nc} settings`} you changed: ${kept.map(p => byPath[p].label.toLowerCase()).join(', ')}`;
    ui.nrText.textContent = ids.get(season) != null ? `This run (${runProgress({kind: 'season', stage: season.stage, round: season.pre.round, weekends: season.weekends.filter(w => w.session === 'done').length, of: season.cfg.calendar.length}).toLowerCase()}) stays in Saved runs, where you can open it again.`
      : 'This run has not run a step yet, so it is not saved; nothing is lost.';
    ui.newRun.showModal();
  };
  ui.newRun.addEventListener('close', async () => {
    if (ui.newRun.returnValue !== 'ok' || running) return;
    const kept = ui.nrKeep.checked && !ui.nrKeepRow.hidden ? userChanged(season.pre) : {};
    const se = new Season(newTrainer(ui.nrTracks.value, {teams: +ui.nrTeams.value, ...kept}));
    // the kept settings are this run's own changes from round 1, so they show as changes and carry on again
    se.pre.changes = Object.entries(kept).filter(([p, v]) => v !== getParam(DEFAULTS, p)).map(([path, to]) => ({round: 0, path, from: getParam(DEFAULTS, path), to}));
    openRun(se, null, newRunText(se.pre));
  });
  ui.threads.addEventListener('change', renderPhase);          // the pace note names the threads
  ui.trackChoice.onchange = async () => {
    season.pre.cfg.poolChoice = ui.trackChoice.value;
    season.pre.pool = poolFor(ui.trackChoice.value);
    log(`Tracks: ${ui.trackChoice.selectedOptions[0].text}. Practice and timed runs use them from the next round.`);
    if (!running) await ctx.save();
  };
  ui.exportBtn.onclick = async () => {
    popup(ui.runBtn, ui.runMenu, false);
    const {blob, ext} = await exportRun(season.state());
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${exportBase()}.${ext}`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  wireRuns();
  ui.runsBtn.onclick = () => { popup(ui.runBtn, ui.runMenu, false); openRuns(); };
  ui.importBtn.onclick = () => { popup(ui.runBtn, ui.runMenu, false); ui.importFile.click(); };
  ui.importFile.onchange = async () => {
    const f = ui.importFile.files[0]; ui.importFile.value = '';
    if (!f) return;
    try {
      const se = Season.fromState(await importRun(f));
      openRun(se, null, `Imported ${f.name}: ${se.info().label}. Saved as a new run.`);
      await persist(se, se.state(), true);
      if (ids.get(se)) await renameRun(ids.get(se), f.name.replace(/\.(json|gz)$/g, '').replace(/\.json$/, ''));
    } catch (err) { log('Import failed: ' + err.message, 'error'); setDetails(true); }
  };

  // the live view
  for (const b of document.querySelectorAll('[data-speed]')) b.onclick = () => {
    show.speed = +b.dataset.speed;
    document.querySelectorAll('[data-speed]').forEach(x => x.setAttribute('aria-pressed', x === b));
  };
  for (const b of document.querySelectorAll('[data-cam]')) b.onclick = () => setCamera(b.dataset.cam);
  $('zoomIn').onclick = () => zoomBy(1.5);
  $('zoomOut').onclick = () => zoomBy(1 / 1.5);
  ui.nextShow.onclick = () => newShow();
  ui.trackPick.onchange = () => { show.pick = ui.trackPick.value; newShow(); };
  ui.pbPlay.onclick = () => setPaused(!show.paused);
  ui.pbStart.onclick = () => seekShow(0);
  ui.pbBack.onclick = () => seekShow(show.race.t - 10);
  ui.pbFwd.onclick = () => {             // within what has been shown, a jump; past it, simulated on the spot
    const r = show.race, to = r.t + 10;
    seekShow(Math.min(to, show.tape.maxT));
    for (let k = 0; r.t < to - 1e-9 && !r.done && k < 400; k++) stepShow();
    show.prev = null; syncPlay();
  };
  ui.pbSeek.oninput = () => { show.seeking = true; seekShow(+ui.pbSeek.value); };
  ui.pbSeek.onchange = () => { show.seeking = false; syncPlay(); };
  ui.settingsTop.onclick = () => settings.open();
  document.addEventListener('keydown', e => {
    if (currentTab !== 'train' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, select, textarea, dialog, [contenteditable]')) return;
    const k = e.key;
    if (k === ' ' && !e.target.closest('button')) { e.preventDefault(); setPaused(!show.paused); }
    else if (k === 'ArrowLeft') { e.preventDefault(); seekShow(show.race.t - 5); }
    else if (k === 'ArrowRight') { e.preventDefault(); seekShow(Math.min(show.tape.maxT, show.race.t + 5)); }
    else if (k === 'Home') { e.preventDefault(); seekShow(0); }
  });
  for (const b of document.querySelectorAll('[data-kind]')) b.onclick = () => setKind(b.dataset.kind);
  renderMoments();
  ui.moments.onclick = e => { const el = e.target.closest('[data-mom]'); const m = el && moments[+el.dataset.mom]; if (m?.snap || m?.view) watchMoment(m); };
  ui.board.onclick = e => { const tr = e.target.closest('tr'); if (tr) setCamera(show.cam === 'driver' ? 'driver' : 'follow', +tr.dataset.i); };
  ui.ccBrain.onclick = () => setCamera('driver');
  $('showAll').onclick = () => {
    const t = $('showAll').closest('.tower'), c = t.classList.toggle('collapsed');   // its own tower: the Race tab has another
    $('showAll').textContent = c ? 'All' : 'Top 5'; $('showAll').setAttribute('aria-label', c ? 'Show all teams' : 'Show the top 5');
  };
  ui.detailsBtn.onclick = ui.detailsPhone.onclick = () => setDetails(ui.details.hidden);
  let detailsOn = false;
  try { detailsOn = !!localStorage.getItem('ss.details'); } catch {}
  setDetails(detailsOn);
  $('howLink').onclick = () => { setDetails(true); requestAnimationFrame(() => $('howTitle').scrollIntoView({block: 'start'})); };

  tabs.tracks = tracksTab.init($('tab-tracks'), ctx);
  tabs.physics = physicsTab.init($('tab-physics'), ctx);
  driver = brainTab.init($('tab-train'), ctx);
  tabs.welcome = welcomeTab.init($('tab-welcome'), ctx);
  tabs.season = seasonTab.init($('tab-season'), ctx); tabs.season.wire();
  tabs.race = raceTab.init($('tab-race'), ctx);
  tabs.teams = teamsTab.init($('tab-teams'), ctx);
  tabs.brainPanel = brainPanel.init($('brainPanel'), ctx);
  const route = () => {
    // the app opens on the landing page: start a season, or carry on with a saved one (docs/ui.md)
    const [first, ...args] = location.hash.slice(1).split('/');
    let name = first || 'welcome';
    if (name === 'brain') { history.replaceState(null, '', '#train'); name = 'train'; wantDriver = true; }    // the old Brain tab
    if (name === 'wlSeason') { requestAnimationFrame(() => $('wlSeason').scrollIntoView({block: 'start'})); name = 'welcome'; }    // How it works, on the landing page
    currentTab = document.getElementById('tab-' + name) ? name : 'train';
    for (const sec of document.querySelectorAll('[data-tab]')) sec.hidden = sec.dataset.tab !== currentTab;
    for (const a of document.querySelectorAll('.tabs a')) {
      if (a.getAttribute('href') === '#' + (currentTab === 'race' ? 'train' : currentTab)) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    for (const [k, tab] of Object.entries(tabs)) if (k !== currentTab && k !== 'brainPanel') tab.hide?.();
    tabs[currentTab]?.show(args);
    if (currentTab === 'train' && show.cam === 'driver') driver.show(); else driver.hide();
    if (currentTab === 'train') ui.view.resize();
  };
  window.addEventListener('hashchange', route);
  route();

  refreshStats(); updateControls();
  requestAnimationFrame(frame);
}

boot().catch(err => { console.error(err); document.body.insertAdjacentHTML('afterbegin', `<p class="fatal">Could not start: ${err.message}</p>`); });
