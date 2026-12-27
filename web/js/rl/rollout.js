// Driving and learning, shared by the app's workers and the experiment scripts.
//
// trainRound: the team's cars drive with the current policy (with exploration noise), then the
// policy and critic are updated from what happened. evaluate: the policy drives alone from the real
// start line without noise; the measures are the distance it covers and, once it completes laps,
// its lap times.

import {Race} from '../race.js';
import {drivingRace} from '../config.js';
import {N_ACT, observe, obsWidth, inputIndex} from '../brain.js';
import {gae, greedyAction} from './ppo.js';

// The race settings of a timed run: one car alone (no collisions, no dirty air), no tyre wear, fuel or stops.
export const timedRunConfig = ({laps = 2, timeCap = 300, damage = 0, tyreWear = 0, stuckTimeout = 3, ease = 0} = {}) => drivingRace({solo: true, mode: 'laps',
  nLaps: laps, timeLimit: timeCap, damageScale: damage, tyreWear, stuckTimeout, ease});

// Before a round: each env drives a random number of decisions, up to an episode's length, with the driver's
// greedy action and without learning or statistics (sink off), so the round starts at every age of an episode.
// warmStart 'short': only up to the age where the round's `steps` decisions still fit in the episode (cheaper:
// about 7 s instead of 20 s of driving per car with the app's settings, at the cost of covering the start and
// the end of episodes less often).
export function warmUp(ppo, envs, rng, steps = 0) {
  const act = new Float32Array(N_ACT);
  for (const env of envs) {
    const c = env.cfg, sink = env.sink, len = Math.round(c.episodeTime * 20 / (c.repeat || 1));
    const n = rng.int(0, c.warmStart === 'short' ? Math.max(1, len - steps) : len);
    env.sink = null;
    for (let t = 0; t < n; t++) { greedyAction(ppo, env.obs, 0, act, 0); env.step(act); }
    env.sink = sink;
  }
}

// What a driver sees in practice, exploration noise included, without learning: normalised observations, one row per
// decision, for PPO.copyInto.
export function lessons(ppo, envs, steps = 512) {
  const S = ppo.obsSize, W = envs[0].obs.length, Ne = envs.length, N = Ne * steps;
  const X = new Float32Array(N * S), RAW = new Float32Array(N * W), A = new Float64Array(N * N_ACT), LOGP = new Float64Array(N), V = new Float64Array(N);
  for (let t = 0; t < steps; t++) {
    for (let k = 0; k < Ne; k++) RAW.set(envs[k].obs, (t * Ne + k) * W);
    ppo.actMany(RAW, X, t * Ne, Ne, A, LOGP, V, W);
    for (let e = 0; e < Ne; e++) envs[e].step(A.subarray((t * Ne + e) * N_ACT, (t * Ne + e + 1) * N_ACT));
  }
  return X;
}

// envs: DriveEnv[]; steps per env. Returns statistics of the round.
export function trainRound(ppo, envs, steps) {
  // S: the inputs this driver reads of an observation row (at: which); RAW keeps only those
  const S = ppo.obsSize, Ne = envs.length, N = Ne * steps, at = inputIndex(ppo.inputs);
  const X = new Float32Array(N * S), RAW = new Float32Array(N * S), A = new Float64Array(N * N_ACT), LOGP = new Float64Array(N),
    V = new Float64Array(N), R = new Float64Array(N), BOOT = new Float64Array(N), DONE = new Uint8Array(N);
  const episodes = [], envReward = new Float64Array(Ne), t0 = performance.now();
  for (let t = 0; t < steps; t++) for (let e = 0; e < Ne; e++) {
    const i = t * Ne + e, env = envs[e];
    if (e === 0) {                                    // every car's decision of this step, the networks run once for all
      for (let k = 0, q = i * S; k < Ne; k++) { const o = envs[k].obs; for (let c = 0; c < S; c++) RAW[q++] = o[at ? at[c] : c]; }
      ppo.actMany(RAW, X, i, Ne, A, LOGP, V, S, true);
    }
    const r = env.step(A.subarray(i * N_ACT, (i + 1) * N_ACT));
    R[i] = r.reward; envReward[e] += r.reward;
    if (r.done) {
      DONE[i] = 1; episodes.push(r.info);
      if (r.truncated) BOOT[i] = ppo.cfg.gamma * ppo.value(env.termObs);   // cut off, not failed: the critic estimates the rest
    }
  }
  const t1 = performance.now();
  const rewardPerStep = R.reduce((a, b) => a + b, 0) / N;
  // retNorm: rewards in units of the running sd of the discounted return (the critic learns those units)
  const sd = ppo.cfg.retNorm ? ppo.returnScale(R, DONE, steps, Ne) : 1;
  for (let i = 0; i < N; i++) R[i] = R[i] / sd + BOOT[i];
  const lastV = envs.map(env => ppo.value(env.obs));
  const {ADV, RET} = gae(R, DONE, V, lastV, steps, Ne, ppo.cfg.gamma, ppo.cfg.lam);
  const st = ppo.update({X, A, LOGP, ADV, RET, rows: N});
  ppo.norm.update(RAW, N, S, true);
  const mean = k => episodes.length ? episodes.reduce((s, e) => s + +e[k], 0) / episodes.length : NaN;
  return {decisions: N, episodes: episodes.length, epDist: mean('dist'), epStuck: mean('failed'), epWall: mean('impact'),
    rewardPerStep, envReward, std: st.std, kl: st.kl, clipFrac: st.clipFrac, vLoss: st.vLoss,
    msDrive: Math.round(t1 - t0), msLearn: Math.round(performance.now() - t1)};
}

// A race driven by networks, without exploration noise: every `repeat` control steps each car's driver
// (drivers[i]: a PPO, or a driver from driverFrom in pack.js) decides on what it sees, then the race steps.
// Used by the timed runs, qualifying, practice and season races, and the Train tab's replay. Notes each car's
// lap times as they come (lapTimes).
export class DrivenRace {
  constructor(race, drivers, repeat = 1) {
    Object.assign(this, {race, drivers, repeat, tick: 0});
    this.S = obsWidth(drivers);
    this.obs = new Float32Array(race.n * this.S); this.acts = new Float32Array(race.n * N_ACT);
    this.times = Array.from({length: race.n}, () => []); this.lapsSeen = new Int32Array(race.n);
  }
  // one control step (1/20 s); returns whether the race is over
  step() {
    const r = this.race;
    if (this.tick++ % this.repeat === 0) {
      observe(r, this.obs);
      for (let i = 0; i < r.n; i++) greedyAction(this.drivers[i], this.obs, i * this.S, this.acts, i * N_ACT);
    }
    const done = r.step(this.acts);
    for (let i = 0; i < r.n; i++) if (r.laps[i] > this.lapsSeen[i]) { this.lapsSeen[i] = r.laps[i]; this.times[i].push(+r.lastLap[i].toFixed(3)); }
    return done;
  }
  run() { while (!this.step()); return this; }
  // car i's lap times (s), with the last of `laps` laps from its finish time (the race ends at the line)
  lapTimes(i, laps) {
    const r = this.race, t = this.times[i].slice();
    if (r.finished[i] && t.length < laps) t.push(+(r.finishTime[i] - t.reduce((s, v) => s + v, 0)).toFixed(3));
    return t;
  }
}

// The team's driver alone from the real start line, no exploration noise, until it stops making
// progress or completes `laps` laps (or timeCap seconds). Returns {dist, laps: [lap times, s], stuck, time, wall}.
// damage: damage scale (0 = indestructible, as in training so far; 1 = a race). dnf in the result: retired
// with race-ending damage.
export function evaluate(ppo, track, genes, {laps = 2, timeCap = 300, stuckTimeout = 3, repeat = 1, damage = 0, tyreWear = 0, ease = 0, car = null} = {}) {
  const race = new Race(track, 1, 1, timedRunConfig({laps, timeCap, damage, tyreWear, stuckTimeout, ease}), {genes: [genes], cars: [car], seed: 1});
  const dr = new DrivenRace(race, [ppo], repeat).run();
  return {dist: +Math.max(0, race.progress[0]).toFixed(1), laps: dr.lapTimes(0, laps), stuck: !!race.stuck[0], dnf: !!race.c.dnf[0], time: +race.t.toFixed(2), wall: +race.c.wallImpact[0].toFixed(1)};
}
