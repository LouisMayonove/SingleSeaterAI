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
import {trainRound, evaluate} from './rollout.js';
import {OBS_SIZE, N_ACT} from '../brain.js';
import {Rng} from '../rng.js';
import {N_GENES, IDX, randomGenes} from '../setup.js';

export function teamsConfig(over = {}) {
  return {
    teams: 10,
    envs: 32, steps: 256,                 // per team and round: 32 cars x 256 decisions = 8192 decisions
    // learning settings from the settings search of 18 December 2026 (set c04, docs/status.md): a higher
    // floor on the exploration noise and a small entropy bonus keep drivers exploring
    ppo: {...PPO_DEFAULTS, hidden: [32, 32], epochs: 3, lr: 4.33e-4, entCoef: 4.76e-4, logStdMin: -1.74, gamma: 0.98, targetKL: 0.037},
    env: {...ENV_DEFAULTS, repeat: 2, stuckTimeout: 6, wallCost: 0.3, idleCost: 0.05, stuckCost: 5, startLineShare: 0.25, rollingShare: 0.6, cornerShare: 0.4},
    evalLaps: 2, evalCap: 300,
    seed: 1, poolChoice: 'all',
    // The pre-season (docs/status.md, "Where the app is going"). Phase 1, getting round the tracks: alone,
    // no damage, the wall cost above. Phase 2 from round damageFrom: damage rises from none to `damage`
    // (1 = a race's) over rampRounds rounds, and the wall cost with it from env.wallCost to `wallCost`
    // (experiments of 18 December: with damage, a wall cost of 1.0 halves wall contact and retirements
    // fall). The timed runs use the same damage as that round's practice. Phase 3 (practice races) is to come.
    preseason: {damageFrom: 1500, rampRounds: 200, damage: 1, wallCost: 1.0},
    ...over,
  };
}

// The pre-season phase of a round and its settings: {phase, damage, wallCost, ramp (0..1)}.
export function phaseAt(cfg, round) {
  const p = cfg.preseason;
  if (!p || round < p.damageFrom) return {phase: 1, damage: 0, wallCost: cfg.env.wallCost, ramp: 0};
  const f = Math.min(1, (round - p.damageFrom) / Math.max(1, p.rampRounds));
  return {phase: 2, damage: p.damage * f, wallCost: cfg.env.wallCost + (p.wallCost - cfg.env.wallCost) * f, ramp: f};
}

// A team's car: its own random setup; strategy genes stay neutral until strategy matters (pit stops).
function teamGenes(rng) {
  const g = randomGenes(rng);
  g[IDX.tyre1] = 0.5;                                  // mediums (wear is off for now)
  return g;
}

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
    this.round = 0;
    this.history = [];                                 // per round: {round, track, seconds, teams: [{dist, laps, stuck, ...}]}
  }
  trackFor(round) { return this.pool[round % this.pool.length]; }
  phase(round = this.round) { return phaseAt(this.cfg, round); }

  // One job per team: its state goes to a worker, which trains it for a round and evaluates it.
  jobs() {
    const track = this.trackFor(this.round), ph = this.phase(), env = {...this.cfg.env, damage: ph.damage, wallCost: ph.wallCost};
    return this.teams.map(t => ({kind: 'team', team: t.id, round: this.round, ppo: t.ppo.state(), genes: Array.from(t.genes),
      seed: t.envSeed + this.round, pool: this.pool, evalTrack: track, cfg: {envs: this.cfg.envs, steps: this.cfg.steps, env,
        evalLaps: this.cfg.evalLaps, evalCap: this.cfg.evalCap, evalDamage: ph.damage}}));
  }

  complete(results, seconds = 0) {
    const track = this.trackFor(this.round), ph = this.phase();
    const rec = {round: this.round, track, seconds: +seconds.toFixed(1), phase: ph.phase, damage: +ph.damage.toFixed(3), teams: []};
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
      rec.teams[r.team] = row;
    }
    this.history.push(rec);
    this.round++;
    return rec;
  }

  // ---------------- persistence
  state() {
    return {kind: 'ppo-teams', version: 1, cfg: this.cfg, pool: this.pool, round: this.round, rng: this.rng.state(), history: this.history,
      teams: this.teams.map(t => ({id: t.id, genes: Array.from(t.genes), ppo: t.ppo.state(), envSeed: t.envSeed, decisions: t.decisions,
        episodes: t.episodes, records: t.records, firstLap: t.firstLap ?? null}))};
  }
  static fromState(s) {
    if (s?.kind !== 'ppo-teams' || s.teams?.some(t => t.ppo.obsSize !== OBS_SIZE || t.ppo.actSize !== N_ACT))
      throw new Error('This run was made by an older version of the app and cannot be loaded.');
    const tt = Object.create(TeamTrainer.prototype);
    // runs saved before the pre-season existed get its default settings (they enter phase 2 at its round)
    Object.assign(tt, {cfg: {...s.cfg, preseason: s.cfg.preseason ?? teamsConfig().preseason}, pool: s.pool, round: s.round, history: s.history, rng: Rng.fromState(s.rng)});
    tt.teams = s.teams.map(t => ({...t, genes: Float32Array.from(t.genes), ppo: PPO.fromState(t.ppo), firstLap: t.firstLap ?? undefined}));
    return tt;
  }
}

// Worker side: train one team for a round and evaluate it.
export function runTeamJob(job, getTrack) {
  const ppo = PPO.fromState(job.ppo), rng = new Rng(job.seed), genes = Float32Array.from(job.genes);
  const tracks = job.pool.map(k => getTrack(k));
  const envs = Array.from({length: job.cfg.envs}, () => new DriveEnv(tracks, rng, job.cfg.env, genes));
  const train = trainRound(ppo, envs, job.cfg.steps);
  const ev = evaluate(ppo, getTrack(job.evalTrack), genes, {laps: job.cfg.evalLaps, timeCap: job.cfg.evalCap,
    stuckTimeout: job.cfg.env.stuckTimeout, repeat: job.cfg.env.repeat || 1, damage: job.cfg.evalDamage || 0});
  return {kind: 'team', team: job.team, ppo: ppo.state(), train, eval: ev};
}

export const N_TEAM_GENES = N_GENES;
