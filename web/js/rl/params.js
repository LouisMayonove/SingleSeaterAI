// Training settings the user can change, for the app's settings panel and TeamTrainer.setParams.
//
// Each entry: path into the run's settings (teamsConfig), a plain label, its group, the kind of value
// ('number', 'int', 'share' (0..1, shown as %), 'bool'), limits and step, unit, a one-line explanation,
// and `fixed: true` when it can only be set when starting a new run (applyParams on a fresh teamsConfig()).
// Every other setting can also change during a run (TeamTrainer.setParams) and applies from the next round.
// Defaults are teamsConfig()'s. Round numbers (damageFrom, racesFrom) are stored counting from 0, as the
// run's history does; screens show them counting from 1.
// The network's size is not here: it is set per team (a later step, docs/status.md).

export const PARAM_GROUPS = [
  {id: 'run', name: 'Run', say: 'How many teams there are and how much each practises per round.'},
  {id: 'learning', name: 'Learning', say: 'How each team\'s network learns from its practice (PPO).'},
  {id: 'practice', name: 'Practice', say: 'How practice episodes start, end and are scored, alone on track.'},
  {id: 'timed', name: 'Timed run', say: 'The run alone from the start line after every round, the score of the round.'},
  {id: 'phase2', name: 'Pre-season phase 2: damage', say: 'When damage comes in, how fast, and how much hitting a wall then costs.'},
  {id: 'wear', name: 'Tyre wear', say: 'When tyre wear comes in during the pre-season, how fast, and how worn the tyres are when a practice run starts.'},
  {id: 'phase3', name: 'Pre-season phase 3: practice races', say: 'When teams start racing each other in practice, and how those races are run and scored.'},
];

export const TRAINING_PARAMS = [
  // run
  {path: 'teams', group: 'run', label: 'Teams', kind: 'int', min: 2, max: 10, step: 1, fixed: true,
    say: 'How many teams train, each with its own car and network. Set when starting a new run.'},
  {path: 'envs', group: 'run', label: 'Practice cars per team', kind: 'int', min: 4, max: 64, step: 4,
    say: 'Cars each team drives at once in a round. More: more practice per round, slower rounds.'},
  {path: 'steps', group: 'run', label: 'Decisions per practice car', kind: 'int', min: 64, max: 1024, step: 32,
    say: 'How long each practice car drives in a round, in decisions (10 a second).'},

  // learning
  {path: 'ppo.lr', group: 'learning', label: 'Learning rate', kind: 'number', min: 1e-5, max: 3e-3, step: 1e-5, log: true,
    say: 'How big a step the network takes after each round. Too high: unstable; too low: slow.'},
  {path: 'ppo.epochs', group: 'learning', label: 'Passes over each round', kind: 'int', min: 1, max: 10, step: 1,
    say: 'How many times the network learns from the same round of practice.'},
  {path: 'ppo.gamma', group: 'learning', label: 'Look-ahead (discount)', kind: 'number', min: 0.9, max: 0.999, step: 0.001,
    say: 'How far ahead the driver weighs what follows: 0.98 is about 5 s at 10 decisions a second.'},
  {path: 'ppo.lam', group: 'learning', label: 'Advantage smoothing (GAE λ)', kind: 'number', min: 0.8, max: 1, step: 0.01,
    say: 'How much the credit for a result is spread back over earlier decisions.'},
  {path: 'ppo.clip', group: 'learning', label: 'Step limit (clip)', kind: 'number', min: 0.05, max: 0.5, step: 0.01,
    say: 'How far one round may change any decision\'s probability.'},
  {path: 'ppo.targetKL', group: 'learning', label: 'Change limit per round (KL)', kind: 'number', min: 0.005, max: 0.2, step: 0.001,
    say: 'Learning stops early in a round once the driver has changed this much.'},
  {path: 'ppo.entCoef', group: 'learning', label: 'Exploration bonus', kind: 'number', min: 0, max: 0.01, step: 1e-5,
    say: 'A small reward for keeping the driving noise up, so teams keep trying new things.'},
  {path: 'ppo.logStdMin', group: 'learning', label: 'Least exploration noise (log)', kind: 'number', min: -4, max: -0.5, step: 0.01,
    say: 'The noise in practice never falls below this (−1.74: about 0.18 on steering and pedal).'},

  // practice
  {path: 'env.episodeTime', group: 'practice', label: 'Practice episode length', kind: 'number', min: 10, max: 120, step: 5, unit: 's',
    say: 'A practice episode is cut off after this long (not a failure).'},
  {path: 'env.stuckTimeout', group: 'practice', label: 'Stopped after', kind: 'number', min: 2, max: 20, step: 1, unit: 's',
    say: 'A car with no progress for this long is stopped, in practice and in the timed run.'},
  {path: 'env.wallCost', group: 'practice', label: 'Wall cost (phase 1)', kind: 'number', min: 0, max: 5, step: 0.05, unit: 'per m/s',
    say: 'Reward lost per m/s of wall impact. In phase 2 it rises to the phase-2 wall cost.'},
  {path: 'env.steerChangeCost', group: 'practice', label: 'Steering change cost', kind: 'number', min: 0, max: 1, step: 0.01, unit: 'per change',
    say: 'Reward lost for changing the steering request between decisions. Smooth steering: fewer wall scrapes, less sliding.'},
  {path: 'env.idleCost', group: 'practice', label: 'Standing-still cost', kind: 'number', min: 0, max: 0.5, step: 0.01, unit: 'per decision',
    say: 'Reward lost for every decision spent below 3 m/s.'},
  {path: 'env.stuckCost', group: 'practice', label: 'Stopping or crashing out cost', kind: 'number', min: 0, max: 30, step: 0.5,
    say: 'Reward lost when a practice episode ends with the car stopped or out.'},
  {path: 'env.startLineShare', group: 'practice', label: 'Starts on the start line', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'Share of practice episodes that start on the real start line, from standstill.'},
  {path: 'env.rollingShare', group: 'practice', label: 'Rolling starts', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'Share of the other episodes that start already on the move.'},
  {path: 'env.cornerShare', group: 'practice', label: 'Starts before hard corners', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'Share of the episodes away from the line that start 20-150 m before a hard corner.'},

  // timed run
  {path: 'evalLaps', group: 'timed', label: 'Laps', kind: 'int', min: 1, max: 5, step: 1, say: 'Laps of the timed run.'},
  {path: 'evalCap', group: 'timed', label: 'Time limit', kind: 'number', min: 60, max: 900, step: 30, unit: 's', say: 'The timed run ends after this long.'},

  // phase 2
  {path: 'preseason.damageFrom', group: 'phase2', label: 'Starts at round', kind: 'int', min: 0, max: 100000, step: 50,
    say: 'The round from which damage comes in.'},
  {path: 'preseason.rampRounds', group: 'phase2', label: 'Rounds to full damage', kind: 'int', min: 1, max: 5000, step: 10,
    say: 'Damage and the wall cost rise steadily over this many rounds.'},
  {path: 'preseason.damage', group: 'phase2', label: 'Damage', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'How much damage hits do at the end of the ramp; 100% is a race\'s.'},
  {path: 'preseason.wallCost', group: 'phase2', label: 'Wall cost (phase 2)', kind: 'number', min: 0, max: 5, step: 0.05, unit: 'per m/s',
    say: 'Wall cost at the end of the ramp. 1.0 halved wall contact in tests; 2.0 and more made drivers timid.'},

  // tyre wear
  {path: 'preseason.wearFrom', group: 'wear', label: 'Starts at round', kind: 'int', min: 0, max: 100000, step: 50,
    say: 'The round from which tyre wear comes in, in practice, practice races and the timed run.'},
  {path: 'preseason.wearRamp', group: 'wear', label: 'Rounds to full wear', kind: 'int', min: 1, max: 5000, step: 10,
    say: 'Tyre wear rises steadily over this many rounds.'},
  {path: 'preseason.wear', group: 'wear', label: 'Tyre wear', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'How fast tyres wear at the end of the ramp; 100% is a race\'s.'},
  {path: 'preseason.startWear', group: 'wear', label: 'Worn tyres at the start', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'Practice runs start on tyres already worn up to this much, so drivers learn worn tyres too: a 40 s run wears them by only a few per cent.'},

  // phase 3
  {path: 'preseason.racesFrom', group: 'phase3', label: 'Starts at round', kind: 'int', min: 0, max: 100000, step: 50,
    say: 'The round from which teams race each other in practice.'},
  {path: 'preseason.raceShare', group: 'phase3', label: 'Practice cars racing', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'Share of each team\'s practice cars in races; the rest practise alone. A quarter kept the most solo driving in tests.'},
  {path: 'preseason.cars', group: 'phase3', label: 'Cars per practice race', kind: 'int', min: 2, max: 10, step: 1,
    say: 'The team\'s car and up to this many minus one of the other teams\' latest drivers.'},
  {path: 'preseason.gridShare', group: 'phase3', label: 'Standing starts', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'Share of practice races from a standing start on the grid; the rest start with all cars scattered and moving.'},
  {path: 'preseason.spread', group: 'phase3', label: 'Scatter distance', kind: 'number', min: 30, max: 500, step: 10, unit: 'm',
    say: 'In scattered starts, rivals start within this distance ahead of or behind the team\'s car.'},
  {path: 'preseason.contactCost', group: 'phase3', label: 'Car contact cost', kind: 'number', min: 0, max: 5, step: 0.05, unit: 'per m/s',
    say: 'Reward lost per m/s of contact with another car.'},
  {path: 'preseason.contactFaultOnly', group: 'phase3', label: 'Only contact it caused', kind: 'bool',
    say: 'Charge the contact cost only for contact the stewards\' rule blames on the team\'s car.'},
  {path: 'preseason.stopCost', group: 'phase3', label: 'Stopping cost in races', kind: 'number', min: 0, max: 30, step: 0.5,
    say: 'Reward lost when the team\'s car stops in a practice race. Above the crashing-out cost, so giving up is never the cheap way out.'},
  {path: 'preseason.grassShare', group: 'phase3', label: 'Starts on the grass', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'Share of practice starts away from the line that begin on the run-off beside the track, to learn to rejoin (only where there is room).'},
];

// The season's weekend settings (Season.setParams), described the same way; paths into the season's settings
// (WEEKEND_DEFAULTS in weekend.js). Kept apart from TRAINING_PARAMS, which describes a TeamTrainer's settings.
// The calendar, the planned end of the pre-season and the readiness circuits are lists or rounds: plan() sets them.
export const WEEKEND_GROUPS = [
  {id: 'weekend', name: 'Race weekends', say: 'How each weekend is run: practice on the circuit, qualifying, then two races.'},
  {id: 'readiness', name: 'Race readiness', say: 'The test races before a season starts.'},
];
export const WEEKEND_PARAMS = [
  {path: 'practiceRounds', group: 'weekend', label: 'Practice rounds', kind: 'int', min: 1, max: 2000, step: 25,
    say: 'Training rounds of practice on the weekend\'s circuit, from the frozen drivers.'},
  {path: 'practiceCars', group: 'weekend', label: 'Cars in each practice session', kind: 'int', min: 2, max: 10, step: 1,
    say: 'The team\'s practice car and up to this many minus one of the other teams\' drivers (5: four rivals; 10: all nine).'},
  {path: 'practiceRaceShare', group: 'weekend', label: 'Practice cars among the others', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'Share of practice cars that drive among the other teams\' drivers; the rest drive alone.'},
  {path: 'practiceGridShare', group: 'weekend', label: 'Standing starts in practice', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'Share of practice episodes from a standing start on the grid; the rest start scattered and moving.'},
  {path: 'practiceSpread', group: 'weekend', label: 'Practice scatter distance', kind: 'number', min: 30, max: 1e9, step: 10, unit: 'm',
    say: 'The others start within this distance of the car; 1,000 m or more means anywhere on the lap.'},
  {path: 'qualiLaps', group: 'weekend', label: 'Qualifying laps', kind: 'int', min: 1, max: 5, step: 1,
    say: 'Each car alone, from a standing start; its best lap sets the grid.'},
  {path: 'raceLaps', group: 'weekend', label: 'Race laps', kind: 'int', min: 1, max: 20, step: 1, say: 'Laps of each of the two races.'},
  {path: 'reverseTop', group: 'weekend', label: 'Reversed places for race 2', kind: 'int', min: 0, max: 10, step: 1,
    say: 'Race 2 starts from race 1\'s result with this many leading places reversed.'},
  {path: 'readyLaps', group: 'readiness', label: 'Laps', kind: 'int', min: 1, max: 5, step: 1, say: 'Laps of each test race.'},
  {path: 'readyWarn', group: 'readiness', label: 'Warn below', kind: 'share', min: 0, max: 1, step: 0.05,
    say: 'A warning when fewer cars than this finish the test races.'},
];

export function getParam(cfg, path) {
  return path.split('.').reduce((o, k) => o?.[k], cfg);
}
export function setParam(cfg, path, value) {
  const ks = path.split('.'), last = ks.pop();
  ks.reduce((o, k) => o[k] ??= {}, cfg)[last] = value;
}
// {path: value} changes to cfg, each checked against its description in `params` (TRAINING_PARAMS or
// WEEKEND_PARAMS); settings that are `fixed` only with fixed: true (a new run). Returns the changes made, as
// records {...stamp, path, from, to} (stamp: when they apply, {round} or {weekend}).
export function changeParams(cfg, params, changes, stamp, {fixed = false} = {}) {
  const made = [];
  for (const [path, value] of Object.entries(changes)) {
    const P = params.find(q => q.path === path);
    if (!P) throw new Error(`unknown setting ${path}`);
    if (P.fixed && !fixed) throw new Error(`${P.label} is set when starting a new run`);
    const v = checkParam(P, value), from = getParam(cfg, path);
    if (v === from) continue;
    setParam(cfg, path, v);
    made.push({...stamp, path, from, to: v});
  }
  return made;
}
// Settings for a new run: teamsConfig() with {path: value} changes, each checked. Returns the config.
export function applyParams(cfg, changes) {
  changeParams(cfg, TRAINING_PARAMS, changes, {}, {fixed: true});
  return cfg;
}
// A value as the setting accepts it: a boolean, or a finite number within its limits (whole for 'int').
export function checkParam(P, value) {
  if (P.kind === 'bool') return value === true || value === 'true' || value === 1;
  let v = typeof value === 'string' ? parseFloat(value) : value;
  if (!Number.isFinite(v)) throw new Error(`${P.label}: not a number`);
  v = Math.min(P.max, Math.max(P.min, v));
  return P.kind === 'int' ? Math.round(v) : v;
}
