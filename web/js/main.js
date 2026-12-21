// The app (docs/redesign.md): one season, watched from start to end. This controller owns the season, its
// runner and the worker pool, saves after every step, and picks the screen from where the season is:
//   no season open → start;  pre-season → preseason;  weekends → weekend;  finished → champion.
// Screens are modules under screens/ with mount(root, app) → {update(event), destroy()}.

import {TeamTrainer, teamsConfig} from './rl/teams.js';
import {applyParams} from './rl/params.js';
import {loadCircuits, defaultPool, circuitList, shortTrackName} from './tracks.js';
import {WorkerPool} from './pool.js';
import {saveRun, loadRun, listRuns, importRun} from './store.js';
import {Season} from './rl/season.js';
import {SeasonRunner} from './session.js';
import * as start from './screens/start.js';
import * as preseason from './screens/preseason.js';
import * as weekend from './screens/weekend.js';
import {nextToWatch} from './screens/weekend.js';
import * as champion from './screens/champion.js';
import {openReplay} from './screens/replay.js';
import {openTeam, closeTeam} from './screens/teamcard.js';
import * as profile from './screens/profile.js';
import {initGuide} from './guide/guide.js';
import {profileJobs, analyse} from './screens/profiling.js';
import {driverState} from './rl/pack.js';

const $ = id => document.getElementById(id);

// The two lengths offered on the start screen (agreed 21 December 2026). A full season keeps the lab's default
// pre-season: practice races from round 3,000, ending 1,000 rounds later. A short season aims at a 30-minute
// pre-season: damage ramps in over 150 rounds instead of 300, practice races begin at round 300 and run for 400
// rounds (below the 1,000 the lab recommends, so expect rougher racing), on three contrasting circuits.
export const LENGTHS = {
  short: {name: 'Short season', calendar: ['real:monza', 'real:monaco', 'real:spa'],
    params: {'preseason.rampRounds': 150, 'preseason.racesFrom': 300}, phase3: 400},
  full: {name: 'Full season', calendar: null, params: {}, phase3: 1000},   // every real circuit
};
// ?quick in the address: a season of a few minutes, to check the screens (untrained drivers, 2 circuits)
if (new URLSearchParams(location.search).has('quick')) Object.assign(LENGTHS.short, {name: 'Quick test',
  calendar: ['real:monza', 'real:spa'], params: {'preseason.rampRounds': 2, 'preseason.racesFrom': 3}, phase3: 3, weekend: {practiceRounds: 3}});
const calendarOf = len => LENGTHS[len].calendar ?? circuitList().map(c => c.key);
const preseasonEnd = (pre, len) => Math.max(pre.round, (pre.cfg.preseason?.racesFrom ?? 0) + LENGTHS[len].phase3);
// Pace before any round has run, for the start screen: about 21 rounds a minute in phase 3 on 15 threads
// (status.md, 18 December 2026), rounds before phase 3 about 1.6 times as fast, practice 1.7 times as slow
// (all nine rivals on track), scaled to this computer's threads.
const threads = () => Math.max(1, (navigator.hardwareConcurrency || 4) - 1);
export function roughMinutes(len) {
  const perMin = 21 * Math.min(threads(), 15) / 15;
  const racesFrom = LENGTHS[len].params['preseason.racesFrom'] ?? teamsConfig({seed: 1}).preseason.racesFrom;
  return Math.round(racesFrom / (1.6 * perMin) + LENGTHS[len].phase3 / perMin + 100 * calendarOf(len).length * 1.7 / perMin);
}
export function roughPreseasonMinutes(len) {
  const perMin = 21 * Math.min(threads(), 15) / 15;
  const racesFrom = LENGTHS[len].params['preseason.racesFrom'] ?? teamsConfig({seed: 1}).preseason.racesFrom;
  return Math.round(racesFrom / (1.6 * perMin) + LENGTHS[len].phase3 / perMin);
}

const app = {
  season: null, id: null, runner: null, pool: null, running: false, saved: null,
  screen: null, screenName: null,
  trackName: shortTrackName,
  save: () => app.season ? persist(app.season.state()) : saving,
  refresh: () => route(),
  openTeam: (id, brain) => openTeam(app, id, brain),
  closeTeam: () => closeTeam(),
  // back to the start screen (from the champion): the finished season stays saved until a new one replaces it
  toStart: async () => {
    app.runner?.pause(); await saving;
    app.season = null; app.after = null; app.saved = await latestSaved();
    route();
  },
  lengths: LENGTHS, roughMinutes: len => roughMinutes(len), roughPreseasonMinutes: len => roughPreseasonMinutes(len), calendarOf: len => calendarOf(len),
};

// ---------------------------------------------------------------- saving
let saving = Promise.resolve();
function persist(st) {
  saving = saving.then(async () => { app.id = await saveRun(st, app.id); })
    .catch(err => console.error('Could not save the season in this browser:', err));
  return saving;
}
// The season to offer on the start screen: the most recently saved one.
async function latestSaved() {
  try { return (await listRuns()).filter(m => m.kind === 'season').sort((a, b) => b.updated - a.updated)[0] ?? null; }
  catch { return null; }
}

// ---------------------------------------------------------------- running
function open(se, id) {
  app.season = se; app.id = id;
  app.runner = new SeasonRunner(se, null, {
    save: st => persist(st),
    onError: err => { console.error(err); emit({type: 'error', message: err.message}); },
    onProgress: (done, total) => emit({type: 'progress', done, total}),
    onStep: step => {
      if (needsProfile(se)) app.runner.pause();             // the pre-season is over: profiling comes first
      try { emit({type: 'step', ...step}); } catch (err) { console.error(err); }
    },
  });
}

// ---------------------------------------------------------------- the profiling (screens/profiling.js)
// Between the pre-season and the first race weekend: every team's final pre-season driver tested on every
// circuit, read-only. Kept in se.ui.profile with the season's number; the screen stays until it is seen.
const needsProfile = se => se.stage === 'season' && !se.weekends.length && se.ui.profile?.season !== se.number;
const profileShown = se => se.stage !== 'preseason' && (needsProfile(se) || se.ui.profile?.season === se.number && !se.ui.profile.seen);
class ProfilePool extends WorkerPool {
  spawn() {
    const w = new Worker(new URL('./screens/profile.worker.js', import.meta.url), {type: 'module'});
    w.postMessage({type: 'init', circuits: this.circuits});
    return w;
  }
}
// The tests on the workers; returns the analysis. drivers: {team: packed driver}
async function profileOf(drivers, seed) {
  const jobs = profileJobs(drivers, circuitList().map(c => c.key), seed);
  const pool = new ProfilePool(threads(), app.circuits);
  pool.minWait = 600;
  app.profiling = {done: 0, total: jobs.length};
  try {
    const results = await pool.run(jobs, (d, n) => { app.profiling = {done: d, total: n}; emit({type: 'progress', done: d, total: n}); });
    return analyse(jobs, results, Object.keys(drivers).map(Number));
  } finally { pool.resize(0); app.profiling = null; }
}
async function runProfile(se) {
  se.ui.profile = {season: se.number, seen: false, ...await profileOf(se.base.drivers, se.number)};
  await persist(se.state());
}
// ?profile in the address, then Continue: a trial profiling of the saved season's drivers as they are (during a
// pre-season, its drivers now; later, the pre-season's final ones), to try the tests without a whole pre-season.
// Training pauses while it runs and goes on after; the result is shown but not saved (se.trialProfile).
const TRIAL = new URLSearchParams(location.search).has('profile');
async function trialProfile(se) {
  if (app.running) { app.pause(); while (app.running) await new Promise(r => setTimeout(r, 200)); }
  app.trialRunning = true; route();
  try {
    const drivers = se.stage === 'preseason' ? Object.fromEntries(se.pre.teams.map(t => [t.id, {...driverState(t.ppo), genes: Array.from(t.genes)}])) : se.base.drivers;
    se.trialProfile = {season: se.number, trial: true, round: se.pre.round, ...await profileOf(drivers, se.number)};
  } catch (err) { console.error(err); emit({type: 'error', message: err.message}); }
  finally { app.trialRunning = false; route(); }
  if (se.stage !== 'finished') run();
}
app.profileSeen = () => {
  if (app.season?.trialProfile || app.trialRunning) { if (app.season.trialProfile) { app.season.trialProfile = null; route(); } return; }
  const p = app.season?.ui.profile; if (p) { p.seen = true; app.save(); route(); } };
async function run() {
  if (app.running || !app.season) return;
  if (!app.pool) app.pool = new WorkerPool(threads(), app.circuits);
  app.runner.pool = app.pool;
  app.running = true; route();
  try {
    for (;;) {
      if (needsProfile(app.season)) { await runProfile(app.season); emit({type: 'step', kind: 'profile'}); }
      if (app.pausing) break;
      await app.runner.run({stopBefore: 'nothing'});
      if (app.pausing || !needsProfile(app.season)) break;   // stopped for the profiling, or paused, or done
    }
  }
  catch (err) { console.error(err); emit({type: 'error', message: err.message}); }
  finally { app.running = false; app.pausing = false; app.stepFrac = 0; route(); }
}

// Pause: the step under way finishes (and is saved), then nothing runs until Resume. For when the computer is
// needed for something else; the page can also be closed and the season continued later.
app.pause = () => { if (!app.running) return; app.pausing = true; app.runner.pause(); paintBar(); };
app.resume = () => { app.error = null; run(); };

// Start a new season of the chosen length; it replaces the saved one.
app.startNew = async len => {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0] % 1e9;
  const cfg = applyParams(teamsConfig({seed, poolChoice: 'all'}), LENGTHS[len].params);
  await begin(new Season(new TeamTrainer(cfg, defaultPool())), len);
};
// Start from a file exported by the lab (for example a pre-season trained for hours): a season already
// under way carries on as it is; a pre-season is planned with the chosen length, and ends at once if it
// has trained past that length's end.
app.importFile = async (file, len) => {
  const se = Season.fromState(await importRun(file));
  await begin(se, len);
};
async function begin(se, len) {
  if (se.stage === 'preseason') {
    se.plan({calendar: calendarOf(len), preseasonRounds: preseasonEnd(se.pre, len), ...LENGTHS[len].weekend});
    se.ui.length = len;
  }
  await saving;
  open(se, app.saved?.id ?? null);   // replaces the saved season
  await persist(se.state());
  run();
}
app.continueSaved = async () => {
  const st = await loadRun(app.saved.id);
  if (!st) throw new Error('the season is no longer saved');
  open(Season.fromState(st), app.saved.id);
  if (TRIAL) return trialProfile(app.season);
  run();
};

// ---------------------------------------------------------------- screens
function emit(ev) {
  if (ev.type === 'error') app.error = ev.message;
  if (ev.type === 'step') { app.error = null; app.stepFrac = 0; }
  if (ev.type === 'progress') app.stepFrac = ev.done / ev.total;
  if (ev.type === 'step') { const name = screenFor(); if (name !== app.screenName) return route(); }
  paintBar();
  app.screen?.update?.(ev);
}
function screenFor() {
  const se = app.season;
  if (!se) return 'start';
  if (app.trialRunning || se.trialProfile) return 'profile';
  if (se.stage === 'preseason') return 'preseason';
  if (profileShown(se)) return 'profile';
  return nextToWatch(se, app).mode === 'champion' ? 'champion' : 'weekend';   // preseason, weekend and champion screens come next (docs/redesign.md, build order)
}
const SCREENS = {start, preseason, profile, weekend, champion};
function route() {
  const name = screenFor();
  paintBar();
  if (name === app.screenName) { app.screen?.update?.({type: 'state'}); return; }
  app.screen?.destroy?.();
  closeTeam();
  const root = $('screen');
  root.replaceChildren();
  root.dataset.screen = name;
  app.screenName = name;
  app.screen = SCREENS[name].mount(root, app);
}

// What the computer is working on, for the header (the viewer may be watching something earlier)
function computing(se) {
  const info = se.info();
  if (app.profiling) return `Profiling the teams: test ${app.profiling.done} of ${app.profiling.total}`;
  if (info.stage === 'preseason') return info.rounds && se.pre.round >= info.rounds ? 'Test races' : `Pre-season round ${(se.pre.round + 1).toLocaleString()}${info.rounds ? ` of ${info.rounds.toLocaleString()}` : ''}`;
  const where = shortTrackName(info.weekend.track);
  return info.session === 'practice' ? `${where} practice ${info.round + 1} of ${info.rounds}` : info.session === 'qualifying' ? `${where} qualifying` : `${where} race ${info.session === 'race1' ? 1 : 2}`;
}

// The season bar: pre-season, each weekend's circuit, champion; where the season is marked.
function paintBar() {
  const bar = $('bar'), se = app.season;
  bar.hidden = !se;
  const w = $('work'), box = $('workBox'), btn = $('pauseBtn');
  box.hidden = !se;
  if (se) {
    const done = se.stage === 'finished';
    w.className = 'work' + (app.error ? ' err' : app.running && !app.pausing ? ' on' : '');
    w.textContent = app.error ? 'Stopped by an error' : app.pausing ? 'Pausing after this step…'
      : app.running || app.profiling ? computing(se) : done ? 'Every race is ready' : 'Training paused';
    w.title = app.error ?? '';
    $('workMeter').parentElement.hidden = !app.running;
    $('workMeter').style.width = `${100 * (app.stepFrac || 0)}%`;
    btn.hidden = done;
    btn.disabled = app.pausing;
    btn.textContent = app.running ? 'Pause training' : app.error ? 'Try again' : 'Resume training';
    btn.classList.toggle('btn-primary', !app.running);
  }
  if (!se) return;
  // where the viewer is (the season may be computed ahead of what has been watched)
  const prof = profileShown(se) || !!(app.trialRunning || se.trialProfile), at = se.stage === 'preseason' || prof ? null : nextToWatch(se, app), champ = at?.mode === 'champion';
  const steps = [{label: 'Pre-season', state: at || prof ? 'done' : 'now'}, {label: 'Profiling', state: prof ? 'now' : at ? 'done' : ''},
    ...se.cfg.calendar.map((k, i) => ({label: shortTrackName(k),
      state: !at ? '' : champ || i < at.k ? 'done' : i === at.k ? 'now' : ''})),
    {label: 'Champion', state: champ ? 'now' : ''}];
  // a weekend whose first race has been watched can be watched again from here
  bar.innerHTML = steps.map((s, i) => {
    const w = i > 1 ? se.weekends[i - 2] : null;
    return `<li class="${s.state}">${w?.race1?.seen ? `<button data-replay="${i - 2}" title="Watch this weekend's races again">${s.label}</button>` : s.label}</li>`;
  }).join('');
}

// ---------------------------------------------------------------- boot
$('pauseBtn').addEventListener('click', () => app.running ? app.pause() : app.resume());
$('bar').addEventListener('click', e => { const b = e.target.closest('[data-replay]'); if (b) openReplay(app, +b.dataset.replay); });

async function boot() {
  app.circuits = await loadCircuits('tracks/');
  $('attribution').textContent = app.circuits.attribution ?? '';
  app.saved = await latestSaved();
  route();
  initGuide(app);
}
boot().catch(err => { console.error(err); $('screen').textContent = 'The app could not start: ' + err.message; });

export default app;
