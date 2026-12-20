// The app (docs/redesign.md): one season, watched from start to end. This controller owns the season, its
// runner and the worker pool, saves after every step, and picks the screen from where the season is:
//   no season open → start;  pre-season → preseason;  weekends → weekend;  finished → champion.
// Screens are modules under screens/ with mount(root, app) → {update(event), destroy()}.

import {TeamTrainer, teamsConfig} from './rl/teams.js';
import {loadCircuits, defaultPool, circuitList, shortTrackName} from './tracks.js';
import {WorkerPool} from './pool.js';
import {saveRun, loadRun, listRuns} from './store.js';
import {Season} from './rl/season.js';
import {SeasonRunner} from './session.js';
import * as start from './screens/start.js';
import * as working from './screens/working.js';

const $ = id => document.getElementById(id);

// The two lengths offered on the start screen. The pre-season ends 1,000 rounds after practice races begin
// (as the lab's default season); a short season races on three contrasting circuits.
export const LENGTHS = {
  short: {name: 'Short season', calendar: ['real:monza', 'real:monaco', 'real:spa']},
  full: {name: 'Full season', calendar: null},   // every real circuit
};
const calendarOf = len => LENGTHS[len].calendar ?? circuitList().map(c => c.key);
const preseasonEnd = pre => Math.max(pre.round, (pre.cfg.preseason?.racesFrom ?? 0) + 1000);
// Pace before any round has run, for the start screen: about 21 rounds a minute on 15 threads (status.md,
// 18 December 2026), scaled to this computer's threads; practice 100 rounds a weekend at the same pace.
const threads = () => Math.max(1, (navigator.hardwareConcurrency || 4) - 1);
export function roughMinutes(len) {
  const perMin = 21 * Math.min(threads(), 15) / 15;
  const pre = (teamsConfig({seed: 1}).preseason?.racesFrom ?? 3000) + 1000;
  return Math.round((pre + 100 * calendarOf(len).length) / perMin);
}

const app = {
  season: null, id: null, runner: null, pool: null, running: false, saved: null,
  screen: null, screenName: null,
  trackName: shortTrackName,
  lengths: LENGTHS, roughMinutes: len => roughMinutes(len), calendarOf: len => calendarOf(len),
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
    onStep: step => { try { emit({type: 'step', ...step}); } catch (err) { console.error(err); } },
  });
}
async function run() {
  if (app.running || !app.season) return;
  if (!app.pool) app.pool = new WorkerPool(threads(), app.circuits);
  app.runner.pool = app.pool;
  app.running = true; route();
  try { await app.runner.run({stopBefore: 'nothing'}); }
  catch (err) { console.error(err); emit({type: 'error', message: err.message}); }
  finally { app.running = false; route(); }
}

// Start a new season of the chosen length; it replaces the saved one.
app.startNew = async len => {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0] % 1e9;
  const se = new Season(new TeamTrainer(teamsConfig({seed, poolChoice: 'all'}), defaultPool()));
  se.plan({calendar: calendarOf(len), preseasonRounds: preseasonEnd(se.pre)});
  se.ui.length = len;
  await saving;
  open(se, app.saved?.id ?? null);
  await persist(se.state());
  run();
};
app.continueSaved = async () => {
  const st = await loadRun(app.saved.id);
  if (!st) throw new Error('the season is no longer saved');
  open(Season.fromState(st), app.saved.id);
  run();
};

// ---------------------------------------------------------------- screens
function emit(ev) {
  if (ev.type === 'step') { const name = screenFor(); if (name !== app.screenName) return route(); }
  paintBar();
  app.screen?.update?.(ev);
}
function screenFor() {
  const se = app.season;
  if (!se) return 'start';
  return 'working';   // preseason, weekend and champion screens come next (docs/redesign.md, build order)
}
const SCREENS = {start, working};
function route() {
  const name = screenFor();
  paintBar();
  if (name === app.screenName) { app.screen?.update?.({type: 'state'}); return; }
  app.screen?.destroy?.();
  const root = $('screen');
  root.replaceChildren();
  root.dataset.screen = name;
  app.screenName = name;
  app.screen = SCREENS[name].mount(root, app);
}

// The season bar: pre-season, each weekend's circuit, champion; where the season is marked.
function paintBar() {
  const bar = $('bar'), se = app.season;
  bar.hidden = !se;
  $('work').hidden = !app.running;
  $('work').textContent = app.running ? 'Running' : '';
  if (!se) return;
  const info = se.info(), done = se.weekends.filter(w => w.session === 'done').length;
  const steps = [{label: 'Pre-season', state: info.stage === 'preseason' ? 'now' : 'done'},
    ...se.cfg.calendar.map((k, i) => ({label: shortTrackName(k),
      state: se.stage === 'preseason' ? '' : i < done ? 'done' : i === info.weekend?.index ? 'now' : ''})),
    {label: 'Champion', state: info.stage === 'finished' ? 'now' : ''}];
  bar.innerHTML = steps.map(s => `<li class="${s.state}">${s.label}</li>`).join('');
}

// ---------------------------------------------------------------- boot
async function boot() {
  app.circuits = await loadCircuits('tracks/');
  $('attribution').textContent = app.circuits.attribution ?? '';
  app.saved = await latestSaved();
  route();
}
boot().catch(err => { console.error(err); $('screen').textContent = 'The app could not start: ' + err.message; });

export default app;
