// How long a season is: the lengths offered on the start screen, the custom one, and how long each takes on this device.
// A plan: {name, say (what to expect, on the start screen), teams, drive (rounds learning to drive, alone), race (rounds learning to race), practice (rounds before
// each race weekend), circuits (track keys; null: every real circuit), ramp? (rounds until full damage)}.
import {circuitList} from './tracks.js';
import {WEEKEND_DEFAULTS} from './rl/weekend.js';

const FIRST = ['real:monza', 'real:monaco', 'real:spa'];   // three contrasting circuits, first in short and custom seasons

// Short: fewer rounds than the training defaults (rough racing), six teams since 28 December 2026 to save time.
// Full: the default pre-season (teams.js).
export const PLANS = {
  short: {name: 'Short season', teams: 6, drive: 300, race: 400, practice: 100, circuits: FIRST,
    say: 'Drivers learn to lap, but crash often. Expect chaotic races with few finishers.'},
  full: {name: 'Full season', teams: 10, drive: 3000, race: 1000, practice: 100, circuits: null,
    say: 'Ten times more practice alone, so drivers are steadier. Expect more finishers, but still plenty of crashes.'},
};

// The custom season's settings: {id, label, say, min, max, step}. At least 4 teams: with fewer, the profiling cannot tell
// a strong point from a weak one.
export const CUSTOM = [
  {id: 'teams', label: 'Teams', unit: '', min: 4, max: 10, step: 1, say: 'Cars on the grid, each with its own driver.'},
  {id: 'drive', label: 'Learning to drive', unit: 'rounds', min: 100, max: 4000, step: 100, say: 'Alone on track. Damage builds up on the way.'},
  {id: 'race', label: 'Learning to race', unit: 'rounds', min: 100, max: 2000, step: 100, say: 'Then a quarter of the practice is racing the others.'},
  {id: 'weekends', label: 'Race weekends', unit: '', min: 1, max: 10, step: 1, say: 'One circuit each, with two races.'},
  {id: 'practice', label: 'Practice before each', unit: 'rounds', min: 20, max: 200, step: 20, say: 'Training on the weekend\'s circuit.'},
];
export const CUSTOM_START = {teams: 6, drive: 600, race: 600, weekends: 3, practice: 100};

// Settings as chosen (or as kept by the browser) to a plan, every value within its limits
export function customPlan(values = {}) {
  const v = Object.fromEntries(CUSTOM.map(c => {
    const x = Number(values?.[c.id] ?? CUSTOM_START[c.id]);
    return [c.id, Math.min(c.max, Math.max(c.min, c.min + Math.round(((Number.isFinite(x) ? x : CUSTOM_START[c.id]) - c.min) / c.step) * c.step))];
  }));
  const all = circuitList().map(c => c.key), order = [...FIRST.filter(k => all.includes(k)), ...all.filter(k => !FIRST.includes(k))];
  return {name: 'Custom season', say: 'You choose the teams, the training and the race weekends.', teams: v.teams, drive: v.drive, race: v.race, practice: v.practice, circuits: order.slice(0, v.weekends), values: {...v, weekends: Math.min(v.weekends, order.length)}};
}
export const circuitsOf = plan => plan.circuits ?? circuitList().map(c => c.key);

// The plan as training settings (params.js) for a new run
export const paramsOf = plan => ({teams: plan.teams, 'preseason.racesFrom': plan.drive,
  'preseason.rampRounds': plan.ramp ?? Math.min(300, Math.max(1, Math.round(plan.drive / 2)))});

// ---------------------------------------------------------------- time
// Seconds a round takes with one team on the reference computer (28 December 2026, Firefox, 16 threads): alone, with a
// quarter of the practice racing, weekend practice (and per car on track); and the speed test's time there, in ms.
export const REF = {solo: 0.42, race: 0.7, weekend: 0.72, weekendCar: 0.148, test: 38};
// Jobs side by side slow each other down, by the share of the device's threads busy. Measured there: 1.17 times with 6
// teams, 1.9 with 10 (more jobs than its 8 cores). A phone with 7 busy threads of 8 slowed less, so its times come out high.
const crowd = busy => busy <= 0.4 ? 1 + 0.45 * busy : Math.min(1.9, 1.18 + 3 * (busy - 0.4));

// Seconds a round of `teams` jobs takes on `threads` workers, each `job` s long alone
const roundOf = (teams, threads, job, cores) =>
  job * (Math.floor(teams / threads) * crowd(threads / cores) + (teams % threads ? crowd(teams % threads / cores) : 0));
// {first (until the first race: the pre-season and one weekend's practice), total} in minutes. speed: this device's against the reference (pace.worker.js), cores: its hardware threads.
export function estimate(plan, {cores = 4, speed = 1} = {}) {
  const threads = Math.max(1, cores - 1), n = plan.teams, per = job => roundOf(n, threads, job, cores) / speed;
  const pre = plan.drive * per(REF.solo) + plan.race * per(REF.race);
  const cars = Math.min(n, WEEKEND_DEFAULTS.practiceCars), weekend = plan.practice * per(REF.weekend + REF.weekendCar * cars) + (3 + 0.6 * WEEKEND_DEFAULTS.raceLaps) / speed;
  return {first: (pre + weekend) / 60, total: (pre + circuitsOf(plan).length * weekend) / 60};
}
