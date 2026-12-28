// Ten teams, each a reinforcement learner of its own.
//
// Every team has its own driving policy and critic (PPO), its own car setup and its own random start,
// and learns only from its own driving: no team ever copies another, so each one can find its own way
// to be fast. A round: every team drives for a while with exploration noise and updates its networks
// from it (in parallel, one team per worker), then its driver is evaluated alone from the real start
// line of the round's track, without noise. The measures are the distance it covers before it stops
// and, once it completes laps, its lap times.

import {PPO, PPO_DEFAULTS} from './ppo.js';
import {DriveEnv, ENV_DEFAULTS} from './env.js';
import {PackEnv, driverState, driverFrom} from './pack.js';
import {TRAINING_PARAMS, changeParams} from './params.js';
import {trainRound, evaluate, warmUp} from './rollout.js';
import {OBS_SIZE, N_ACT} from '../brain.js';
import {Rng} from '../rng.js';
import {IDX, N_SETUP, randomGenes} from '../setup.js';

export function teamsConfig(over = {}) {
  return {
    teams: 10,
    envs: 32, steps: 256,                 // per team and round: 32 cars x 256 decisions = 8192 decisions
    // learning settings from the settings search of 18 December 2026 (set c04, docs/experiments.md): a higher
    // floor on the exploration noise and a small entropy bonus keep drivers exploring
    ppo: {...PPO_DEFAULTS, hidden: [32, 32], epochs: 3, lr: 4.33e-4, entCoef: 4.76e-4, logStdMin: -1.74, gamma: 0.98, targetKL: 0.037},
    // steerChangeCost: smooth steering (with the last requests as inputs); tests of 20 December 2026: steering on straights
    // 5-10x calmer, and with damage from the start half the retirements (docs/experiments.md)
    env: {...ENV_DEFAULTS, repeat: 2, stuckTimeout: 6, wallCost: 0.3, idleCost: 0.2, stuckCost: 5, startLineShare: 0.25, rollingShare: 0.6, cornerShare: 0.4, steerChangeCost: 0.1},
    evalLaps: 2, evalCap: 300,
    seed: 1, poolChoice: 'all',
    // The pre-season (docs/status.md, "The season"). Phase 1, getting round the tracks: alone,
    // no damage, the wall cost above. Phase 2 from round damageFrom: damage rises from none to `damage`
    // (1 = a race's) over rampRounds rounds, and the wall cost with it from env.wallCost to `wallCost`
    // (experiments of 18 December: with damage, a wall cost of 1.0 halves wall contact and retirements
    // fall). The timed runs use the same damage as that round's practice.
    // Phase 3 from round racesFrom: practice races. A share raceShare of each team's practice cars race
    // `cars` cars at a time against the other teams' latest drivers (no noise), with collisions, dirty air
    // and the round's damage: standing starts on the grid (gridShare) or all cars scattered within `spread` m
    // and moving. Contact costs contactCost per m/s (only contact the team's car caused, with
    // contactFaultOnly); stopping costs stopCost. A share grassShare of the practice starts away from the
    // line begin on the run-off beside the track, to learn to rejoin. Settings from the phase-3 experiments
    // of 18 December (docs/experiments.md): racing a quarter of the time and grass starts keep the most of the
    // drivers' solo driving. The timed run stays alone.
    // Damage from the start (20 December 2026): drivers that meet damage only after 1,500 rounds keep a wall-bouncing
    // style; with damage ramped in over the first 300 rounds, they finish more runs with damage and more practice races.
    // Tyre wear (21 December 2026): comes in with damage, on the same ramp, up to `wear` (1 = a race's), in
    // practice, practice races and the timed run. Practice episodes start on worn tyres, 0 to startWear with
    // density falling linearly to 0 at startWear (P(x) = 0.02 - 0.0002x for x in % when startWear is 1), since a
    // 40 s episode wears tyres by only a few per cent; wearCost is a small reward lost per unit of wear (mean of
    // both axles, 1 = a worn-out set), so drivers learn to spare their tyres a little.
    preseason: {damageFrom: 0, rampRounds: 300, damage: 1, wallCost: 1.0, wear: 1, startWear: 1, wearCost: 10,
      racesFrom: 3000, raceShare: 0.25, cars: 5, gridShare: 0.5, spread: 150, contactCost: 1, contactFaultOnly: true, stopCost: 10, grassShare: 0.4},
    // Staged car setups (experiments; null = off: each team keeps its random setup from round 0). With
    // `setup`: every team drives the default setup (all 0.5) until presetFrom, then moves to its own preset
    // over rampRounds; from presetFrom each practice car drives the team setup plus a random offset of up
    // to +-spread on every setup value (pairs of cars with opposite offsets), so drivers learn to read their
    // car; from evolveFrom the team setup moves each round by lr times the mean offset weighted by the
    // centred ranks of the cars' practice reward (an evolution strategy on the 5 setup values).
    setup: null,
    ...over,
  };
}
export const SETUP_STAGES = {presetFrom: 750, rampRounds: 100, spread: 0.1, evolveFrom: 1500, lr: 0.2};
const PRESEASON_DEFAULTS = teamsConfig().preseason;
// The pre-season's phases for screens: names, labels and a sentence each; phases(cfg) adds the round each
// starts at in that run (counting from 0). What each phase does is phaseAt's.
export const PHASES = [
  {n: 1, name: 'Getting round', short: 'P1', band: 'Phase 1', say: 'Each driver practises alone, with no damage, until it can complete laps'},
  {n: 2, name: 'Damage', short: 'P2', band: 'Phase 2 · damage', say: 'Hitting a wall costs speed and can retire the car'},
  {n: 3, name: 'Practice races', short: 'P3', band: 'Phase 3 · races', say: 'Part of each team\'s practice is spent racing the other teams\' drivers'},
];
export function phases(cfg) {
  const p = {...PRESEASON_DEFAULTS, ...cfg.preseason}, from = [0, p.damageFrom, p.racesFrom];
  return PHASES.map((ph, k) => ({...ph, from: from[k]}));
}
// the pre-season settings that are also PackEnv's options (pack.js), handed to the workers with each job
const PACK_KEYS = ['cars', 'gridShare', 'spread', 'contactCost', 'contactFaultOnly', 'stopCost'];

// The pre-season phase of a round and its settings: {phase, damage, wallCost, ramp (0..1), races (share of
// the practice cars racing; 0 before phase 3), tyreWear (on the damage ramp)}. Damage and wall cost follow phase 2's ramp in phase 3 too.
export function phaseAt(cfg, round) {
  const p = {...PRESEASON_DEFAULTS, ...cfg.preseason};
  const f = round < p.damageFrom ? 0 : Math.min(1, (round - p.damageFrom) / Math.max(1, p.rampRounds));
  const damage = p.damage * f, wallCost = cfg.env.wallCost + (p.wallCost - cfg.env.wallCost) * f;
  const races = round >= p.racesFrom && cfg.teams > 1 ? p.raceShare : 0;
  const phase = round >= p.racesFrom ? 3 : round >= p.damageFrom ? 2 : 1;
  const tyreWear = p.wear * f;
  return {phase, damage, wallCost, ramp: f, races, tyreWear};
}

// How long training should take from here, from the time the last rounds took (history rows' seconds,
// the workers' time per round; saving and drawing add a little). Practice races make a round slower: a
// quarter of the cars racing took 1.6 times as long (18 December, 15 threads), so before phase 3 its rounds
// are estimated at 1 + 2.4 × raceShare times the recent ones; in phase 3, from phase-3 rounds themselves.
// Returns {perRound (s, now), phase2, phase3 (s until that phase starts; 0 once in it), toRound(r) (s until
// round r, counting from 0), rounds (how many recent rounds this rests on)}; null before any round.
export const RACE_ROUND_COST = 2.4;
export function timeEstimate(tt, window = 30) {
  const rows = tt.history.slice(-window).filter(h => h.seconds > 0);
  if (!rows.length) return null;
  const p = {...PRESEASON_DEFAULTS, ...tt.cfg.preseason};
  const solo = rows.filter(h => !h.races), raced = rows.filter(h => h.races);
  const mean = a => a.reduce((x, h) => x + h.seconds, 0) / a.length;
  const slow = 1 + RACE_ROUND_COST * p.raceShare;
  const soloS = solo.length ? mean(solo) : mean(raced) / slow;
  const raceS = raced.length >= 5 || !solo.length ? mean(raced) : soloS * slow;
  const per = r => (r >= p.racesFrom && tt.cfg.teams > 1 && p.raceShare > 0 ? raceS : soloS);
  const toRound = r => {
    const a = tt.round, b = Math.max(a, r), m = Math.min(Math.max(p.racesFrom, a), b);
    return (m - a) * per(a) + (b - m) * per(b - 1 < p.racesFrom ? a : p.racesFrom);
  };
  return {perRound: per(tt.round), phase2: toRound(p.damageFrom), phase3: toRound(p.racesFrom), toRound, rounds: rows.length};
}


// A team's car: its own random setup and start compound (tyre1: soft, medium or hard, a third each), drawn
// when the season starts; the other strategy genes (stops) are unused without pit stops.
const teamGenes = rng => randomGenes(rng);

export class TeamTrainer {
  constructor(cfg = teamsConfig(), pool = []) {
    this.cfg = cfg;
    this.pool = pool;
    if (!pool.length) throw new Error('empty track pool');
    const rng = this.rng = new Rng(cfg.seed);
    this.teams = Array.from({length: cfg.teams}, (_, t) => ({
      id: t, genes: teamGenes(rng), ppo: new PPO(OBS_SIZE, N_ACT, cfg.ppo, rng.int(1, 1e9)), envSeed: rng.int(1, 1e9),
      decisions: 0, episodes: 0, records: {},          // records: per track, best lap time (s) and best distance (m)
    }));
    if (cfg.setup) for (const t of this.teams) { t.preset = t.genes.slice(0, N_SETUP); t.genes.fill(0.5, 0, N_SETUP); }
    this.round = 0;
    this.history = [];                                 // per round: {round, track, seconds, teams: [{dist, laps, stuck, ...}]}
  }
  trackFor(round) { return this.pool[round % this.pool.length]; }
  phase(round = this.round) { return phaseAt(this.cfg, round); }

  // One job per team: its state goes to a worker, which trains it for a round and evaluates it. The team's
  // learning settings come from the run's settings (the user may have changed them), its network sizes stay.
  // In phase 3 every job also carries the other teams' drivers, its rivals in practice races.
  jobs() {
    const track = this.trackFor(this.round), ph = this.phase(), p = {...PRESEASON_DEFAULTS, ...this.cfg.preseason};
    const env = {...this.cfg.env, damage: ph.damage, wallCost: ph.wallCost, ...(ph.races ? {grassShare: p.grassShare} : {}),
      ...(ph.tyreWear ? {tyreWear: ph.tyreWear, startWear: p.startWear, wearCost: p.wearCost} : {})};
    // the tyre wear inputs were always 0 before wear: their never-trained weights are cleared once, as for racing
    if (ph.tyreWear) for (const t of this.teams) if (!t.wore) { t.ppo.clearUnseenInputs(); t.wore = true; }
    let drivers = null;
    if (ph.races) {
      // a team's weights for inputs it has never seen (rivals, dirty air) were never trained: cleared once,
      // before its first practice race, so it starts by ignoring them (docs/experiments.md, phase 3)
      for (const t of this.teams) if (!t.raced) { t.ppo.clearUnseenInputs(); t.raced = true; }
      drivers = this.teams.map(t => ({team: t.id, genes: Array.from(t.genes), ...driverState(t.ppo)}));
    }
    const pack = ph.races ? {envShare: ph.races, ...Object.fromEntries(PACK_KEYS.map(k => [k, p[k]]))} : null;
    const {hidden, vfHidden, ...learn} = this.cfg.ppo;
    const su = this.cfg.setup && {...SETUP_STAGES, ...this.cfg.setup}, spread = su && this.round >= su.presetFrom ? su.spread : 0;
    if (su && this.round < su.evolveFrom) for (const t of this.teams) {   // stages 1a and 1b: default, then towards the preset
      t.preset ??= t.genes.slice(0, N_SETUP);                               // a run started without stages: its setup is the preset
      const f = this.round < su.presetFrom ? 0 : Math.min(1, (this.round - su.presetFrom + 1) / Math.max(1, su.rampRounds));
      for (let g = 0; g < N_SETUP; g++) t.genes[g] = 0.5 + (t.preset[g] - 0.5) * f;
    }
    return this.teams.map(t => {
      const st = t.ppo.state();
      return {kind: 'team', team: t.id, round: this.round, ppo: {...st, cfg: {...st.cfg, ...learn}}, genes: Array.from(t.genes),
        seed: t.envSeed + this.round, pool: this.pool, evalTrack: track, cfg: {envs: this.cfg.envs, steps: this.cfg.steps, env, pack,
          evalLaps: this.cfg.evalLaps, evalCap: this.cfg.evalCap, evalDamage: ph.damage, evalWear: ph.tyreWear, ...(spread ? {setupSpread: spread} : {})},
        rivals: drivers ? drivers.filter(d => d.team !== t.id) : null};
    });
  }

  // Change training settings during a run: {path: value}, paths and limits as in params.js (TRAINING_PARAMS).
  // Values are checked and kept within limits; each change is recorded with the round it applies from: the
  // next round whose jobs are built (with {running: true} while a round's jobs are already out, the one after).
  // Returns the changes made.
  setParams(changes, {running = false} = {}) {
    const made = changeParams(this.cfg, TRAINING_PARAMS, changes, {round: this.round + (running ? 1 : 0)});
    (this.changes ??= []).push(...made);
    return made;
  }

  complete(results, seconds = 0) {
    const track = this.trackFor(this.round), ph = this.phase();
    const rec = {round: this.round, track, seconds: +seconds.toFixed(1), phase: ph.phase, damage: +ph.damage.toFixed(3), ...(ph.tyreWear ? {wear: +ph.tyreWear.toFixed(3)} : {}), teams: []};
    if (ph.races) rec.races = ph.races;
    for (const r of results) {
      const t = this.teams[r.team];
      t.ppo = PPO.fromState(r.ppo);
      t.decisions += r.train.decisions; t.episodes += r.train.episodes;
      const ev = r.eval, best = ev.laps.length ? Math.min(...ev.laps) : null, prev = t.records[track] || {};
      const row = {dist: ev.dist, laps: ev.laps, stuck: ev.stuck, dnf: !!ev.dnf, wall: ev.wall, epDist: +r.train.epDist.toFixed(0),
        epStuck: +r.train.epStuck.toFixed(3), std: r.train.std.map(v => +v.toFixed(3)), kl: +r.train.kl.toFixed(4), decisions: t.decisions};
      if (best !== null && !(prev.lap <= best)) { row.lapRecord = {lap: best, prev: prev.lap ?? null}; t.records[track] = {...prev, lap: best}; }
      if (!(prev.dist >= ev.dist)) t.records[track] = {...(t.records[track] || prev), dist: ev.dist};
      if (best !== null && !t.firstLap) { t.firstLap = {round: this.round, track, lap: best}; row.firstLap = true; }
      if (r.race) row.race = r.race;
      const su = this.cfg.setup && {...SETUP_STAGES, ...this.cfg.setup};
      if (su && r.offsets && this.round >= su.evolveFrom) evolveSetup(t.genes, r.offsets, r.train.envReward, su.lr);
      if (su) row.setup = Array.from(t.genes.slice(0, N_SETUP), v => +v.toFixed(3));
      rec.teams[r.team] = row;
    }
    this.history.push(rec);
    this.round++;
    return rec;
  }

  // ---------------- persistence
  state() {
    return {kind: 'ppo-teams', version: 1, cfg: this.cfg, pool: this.pool, round: this.round, rng: this.rng.state(), history: this.history,
      changes: this.changes ?? [],
      teams: this.teams.map(t => ({id: t.id, genes: Array.from(t.genes), ppo: t.ppo.state(), envSeed: t.envSeed, decisions: t.decisions,
        episodes: t.episodes, records: t.records, firstLap: t.firstLap ?? null, raced: !!t.raced, wore: !!t.wore, ...(t.preset ? {preset: Array.from(t.preset)} : {})}))};
  }
  static fromState(s) {
    if (s?.kind !== 'ppo-teams' || s.teams?.some(t => t.ppo.obsSize !== OBS_SIZE || t.ppo.actSize !== N_ACT))
      throw new Error('This run was made by an older version of the app and cannot be loaded.');
    const tt = Object.create(TeamTrainer.prototype);
    // runs saved before the pre-season existed get its default settings (they enter phase 2 at its round);
    // settings a run never had are filled with the values its practice and learning already fell back to
    // (ENV_DEFAULTS, PPO_DEFAULTS), so the settings panel shows what the run really uses. Settings the run
    // has keep their values: a run keeps the defaults of the day it was started.
    Object.assign(tt, {cfg: {...s.cfg, env: {...ENV_DEFAULTS, ...s.cfg.env}, ppo: {...PPO_DEFAULTS, ...s.cfg.ppo},
      preseason: {...PRESEASON_DEFAULTS, ...s.cfg.preseason}}, pool: s.pool, round: s.round, history: s.history,
      changes: s.changes ?? [], rng: Rng.fromState(s.rng)});
    tt.teams = s.teams.map(t => ({...t, genes: Float32Array.from(t.genes), ppo: PPO.fromState(t.ppo), firstLap: t.firstLap ?? undefined}));
    return tt;
  }
}

// The team setup moves by lr times the mean of the cars' offsets weighted by the centred ranks of their
// practice reward (-0.5 worst .. 0.5 best), each value kept in 0..1.
function evolveSetup(genes, offsets, reward, lr) {
  const n = reward.length, order = Array.from(reward.keys()).sort((a, b) => reward[a] - reward[b]), w = new Float64Array(n);
  order.forEach((e, k) => w[e] = n > 1 ? k / (n - 1) - 0.5 : 0);
  const sw = w.reduce((a, b) => a + Math.abs(b), 0) || 1;
  for (let g = 0; g < N_SETUP; g++) {
    let d = 0;
    for (let e = 0; e < n; e++) d += w[e] * offsets[e][g];
    genes[g] = Math.min(1, Math.max(0, genes[g] + lr * d / sw * 2));
  }
}

// Worker side: train one team for a round and evaluate it. In phase 3 a share of its practice cars race
// the other teams' drivers (PackEnv); their episodes are summed up in `race`.
export function runTeamJob(job, getTrack) {
  const ppo = PPO.fromState(job.ppo), rng = new Rng(job.seed), genes = Float32Array.from(job.genes);
  const tracks = job.pool.map(k => getTrack(k)), pack = job.cfg.pack;
  const rivals = pack && job.rivals?.length ? job.rivals.map(d => ({ppo: driverFrom(d), genes: Float32Array.from(d.genes), team: d.team})) : [];
  const nPack = rivals.length ? Math.round(job.cfg.envs * pack.envShare) : 0, raceEps = [];
  // setupSpread: each practice car drives the team setup plus its own offset (pairs with opposite offsets)
  const sp = job.cfg.setupSpread || 0, offsets = sp ? [] : null;
  const carGenes = e => {
    if (!sp) return genes;
    const o = e % 2 ? offsets[e - 1].map(v => -v) : Array.from({length: N_SETUP}, () => (rng.random() * 2 - 1) * sp);
    offsets.push(o);
    const g = Float32Array.from(genes);
    for (let k = 0; k < N_SETUP; k++) g[k] = Math.min(1, Math.max(0, g[k] + o[k]));
    return g;
  };
  const envs = Array.from({length: job.cfg.envs}, (_, e) => {
    const cg = carGenes(e);
    if (e >= nPack) return new DriveEnv(tracks, rng, job.cfg.env, cg);
    const pe = new PackEnv(tracks, rng, {...job.cfg.env, ...pack}, cg, rivals);
    pe.sink = raceEps;
    return pe;
  });
  const t0 = performance.now();
  if (job.cfg.env.warmStart ?? ENV_DEFAULTS.warmStart) warmUp(ppo, envs, rng, job.cfg.steps);
  const t1 = performance.now(), train = trainRound(ppo, envs, job.cfg.steps), t2 = performance.now();
  const mean = k => raceEps.length ? +(raceEps.reduce((s, e) => s + +e[k], 0) / raceEps.length).toFixed(3) : null;
  const race = nPack ? {episodes: raceEps.length, out: mean('failed'), retired: mean('retired'), contact: mean('contact'), atFault: mean('atFault'), dist: mean('dist')} : null;
  const ev = evaluate(ppo, getTrack(job.evalTrack), genes, {laps: job.cfg.evalLaps, timeCap: job.cfg.evalCap,
    stuckTimeout: job.cfg.env.stuckTimeout, repeat: job.cfg.env.repeat || 1, damage: job.cfg.evalDamage || 0, tyreWear: job.cfg.evalWear || 0, ease: job.cfg.env.ease || 0});
  // where the worker's time went (ms): warm-up, driving and learning, timed run
  train.ms = {warm: Math.round(t1 - t0), train: Math.round(t2 - t1), eval: Math.round(performance.now() - t2)};
  if (!sp) delete train.envReward;
  return {kind: 'team', team: job.team, ppo: ppo.state(), train, eval: ev, race, ...(sp ? {offsets} : {})};
}

