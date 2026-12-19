// Driving and learning, shared by the app's workers and the experiment scripts.
//
// trainRound: the team's cars drive with the current policy (with exploration noise), then the
// policy and critic are updated from what happened. evaluate: the policy drives alone from the real
// start line without noise; the measures are the distance it covers and, once it completes laps,
// its lap times.

import {Race} from '../race.js';
import {raceConfig} from '../config.js';
import {OBS_SIZE, N_ACT, observe} from '../brain.js';
import {gae, greedyAction} from './ppo.js';

// The race settings of a timed run: one car alone (no collisions, no dirty air), no tyre wear, fuel or stops.
export const timedRunConfig = ({laps = 2, timeCap = 300, damage = 0, stuckTimeout = 3} = {}) => raceConfig({mode: 'laps', nLaps: laps,
  timeLimit: timeCap, collisions: false, dirtyAir: false, tyreWear: 0, fuelKg: 0, pitstops: false, damageScale: damage, stuckTimeout});

// envs: DriveEnv[]; steps per env. Returns statistics of the round.
export function trainRound(ppo, envs, steps) {
  const S = OBS_SIZE, Ne = envs.length, N = Ne * steps;
  const X = new Float32Array(N * S), RAW = new Float32Array(N * S), A = new Float64Array(N * N_ACT), LOGP = new Float64Array(N),
    V = new Float64Array(N), R = new Float64Array(N), DONE = new Uint8Array(N);
  const episodes = [];
  for (let t = 0; t < steps; t++) for (let e = 0; e < Ne; e++) {
    const i = t * Ne + e, env = envs[e];
    RAW.set(env.obs, i * S);
    const d = ppo.act(env.obs, 0, X, i * S);
    for (let j = 0; j < N_ACT; j++) A[i * N_ACT + j] = d.a[j];
    LOGP[i] = d.logp; V[i] = d.v;
    const r = env.step(d.a);
    R[i] = r.reward;
    if (r.done) {
      DONE[i] = 1; episodes.push(r.info);
      if (r.truncated) R[i] += ppo.cfg.gamma * ppo.value(env.termObs);   // cut off, not failed: the critic estimates the rest
    }
  }
  const lastV = envs.map(env => ppo.value(env.obs));
  const {ADV, RET} = gae(R, DONE, V, lastV, steps, Ne, ppo.cfg.gamma, ppo.cfg.lam);
  const st = ppo.update({X, A, LOGP, ADV, RET, rows: N});
  ppo.norm.update(RAW, N);
  const mean = k => episodes.length ? episodes.reduce((s, e) => s + +e[k], 0) / episodes.length : NaN;
  return {decisions: N, episodes: episodes.length, epDist: mean('dist'), epStuck: mean('failed'), epWall: mean('impact'),
    rewardPerStep: R.reduce((a, b) => a + b, 0) / N, std: st.std, kl: st.kl, clipFrac: st.clipFrac, vLoss: st.vLoss};
}

// The team's driver alone from the real start line, no exploration noise, until it stops making
// progress or completes `laps` laps (or timeCap seconds). Returns {dist, laps: [lap times, s], stuck, time, wall}.
// damage: damage scale (0 = indestructible, as in training so far; 1 = a race). dnf in the result: retired
// with race-ending damage.
export function evaluate(ppo, track, genes, {laps = 2, timeCap = 300, stuckTimeout = 3, repeat = 1, onStep = null, damage = 0} = {}) {
  const race = new Race(track, 1, 1, timedRunConfig({laps, timeCap, damage, stuckTimeout}), {genes: [genes], seed: 1});
  const obs = new Float32Array(OBS_SIZE), a = new Float32Array(N_ACT), times = [];
  let lapsSeen = 0, done = false;
  while (!done) {
    observe(race, obs);
    greedyAction(ppo, obs, 0, a, 0);
    for (let k = 0; k < repeat && !done; k++) {
      done = race.step(a);
      if (race.laps[0] > lapsSeen) { lapsSeen = race.laps[0]; times.push(+race.lastLap[0].toFixed(3)); }
      if (onStep) onStep(race);
    }
  }
  if (race.finished[0] && times.length < laps) times.push(+(race.finishTime[0] - times.reduce((s, v) => s + v, 0)).toFixed(3));
  return {dist: +Math.max(0, race.progress[0]).toFixed(1), laps: times, stuck: !!race.stuck[0], dnf: !!race.c.dnf[0], time: +race.t.toFixed(2), wall: +race.c.wallImpact[0].toFixed(1)};
}
