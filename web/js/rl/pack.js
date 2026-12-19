// Practice races (pre-season phase 3): the learning driver among rival cars, in one simulation.
//
// Same interface as DriveEnv (obs, step, reset, termObs), so trainRound uses either. The learner is
// car 0 of a race of `cars` cars with collisions, dirty air and damage; the others are rivals: frozen
// networks (copies of other drivers, each with its own car) that drive without exploration noise.
// Episodes start either standing on the real grid, the learner in a random slot, or scattered: every
// car already on the move somewhere within `spread` m ahead of or behind the learner. The reward is the
// learner's as when alone (progress, wall cost, idle and stuck costs) plus a cost per m/s of car contact
// (all of it, or with contactFaultOnly only what the stewards' rule blames on the learner); stopCost, when
// set, replaces stuckCost for an episode that ends with the learner stopped (not retired).

import {Race} from '../race.js';
import {raceConfig} from '../config.js';
import {OBS_SIZE, N_ACT, observe} from '../brain.js';
import {walls} from '../physics.js';
import {speedProfile} from '../limits.js';
import {ENV_DEFAULTS} from './env.js';
import {MLP, RunningNorm} from './ppo.js';

export const PACK_DEFAULTS = {
  cars: 5,               // learner + rivals in one race (at most 1 + the rivals given)
  gridShare: 0.5,        // share of episodes from a standing start on the grid; the rest scattered
  spread: 150,           // m; scattered starts: rivals within this distance ahead of or behind the learner (half a lap or more: anywhere)
  minGap: 14,            // m between two scattered cars
  contactCost: 1,        // reward lost per m/s of car contact
  contactFaultOnly: false, // count only contact the stewards' rule blames on the learner
  stopCost: null,        // reward lost when the learner stops (no progress for stuckTimeout); null: stuckCost
};

// The rival's action: the mean of its policy (no noise), clipped.
// What a driver needs to drive (rivalAction): its policy network and input scaling, as plain arrays to send
// to a worker or save (about 19 KB); and back. Its car setup travels separately (genes).
export function driverState(ppo) {
  return {sizes: Array.from(ppo.pi.sizes), pi: Float32Array.from(ppo.pi.p), mean: Float32Array.from(ppo.norm.mean), var: Float32Array.from(ppo.norm.var)};
}
export function driverFrom(d) {
  const pi = new MLP(d.sizes, null); pi.p.set(d.pi);
  const norm = new RunningNorm(d.sizes[0]); norm.mean.set(d.mean); norm.var.set(d.var);
  return {pi, norm, _x: new Float64Array(d.sizes[0])};
}

export function rivalAction(ppo, obs, o, out, oo) {
  const mu = ppo.pi.forward(ppo.norm.apply(obs, ppo._x, o, 0));
  for (let j = 0; j < N_ACT; j++) out[oo + j] = Math.max(-1, Math.min(1, mu[j]));
}

export class PackEnv {
  // rivals: [{ppo, genes}] (PPO objects, not trained here)
  constructor(tracks, rng, opts = {}, genes, rivals) {
    this.cfg = {...ENV_DEFAULTS, ...PACK_DEFAULTS, ...opts};
    this.tracks = tracks; this.rng = rng; this.genes = genes; this.rivals = rivals;
    this.n = Math.min(this.cfg.cars, 1 + rivals.length);
    this.obsAll = new Float32Array(this.n * OBS_SIZE);
    this.obs = this.obsAll.subarray(0, OBS_SIZE);
    this.acts = new Float32Array(this.n * N_ACT);
    this.rc = raceConfig({mode: 'time', timeLimit: this.cfg.episodeTime, collisions: true, dirtyAir: true, stewards: false,
      tyreWear: this.cfg.tyreWear, fuelKg: 0, pitstops: false, damageScale: this.cfg.damage, stuckTimeout: this.cfg.stuckTimeout});
    this.episodes = 0;
    this.reset();
  }
  reset() {
    const rng = this.rng, n = this.n;
    this.track = this.tracks[rng.int(0, this.tracks.length)];
    // which rivals this episode (a random choice of n - 1 of them, in random order)
    const pick = this.rivals.map((_, k) => k);
    for (let k = pick.length - 1; k > 0; k--) { const j = rng.int(0, k + 1); [pick[k], pick[j]] = [pick[j], pick[k]]; }
    this.lineup = pick.slice(0, n - 1);
    const genes = [this.genes, ...this.lineup.map(k => this.rivals[k].genes)];
    this.grid = rng.random() < this.cfg.gridShare;
    this.startKind = this.grid ? 'grid' : 'scatter';
    if (this.grid) {
      const slots = Array.from({length: n}, (_, i) => i);
      for (let k = n - 1; k > 0; k--) { const j = rng.int(0, k + 1); [slots[k], slots[j]] = [slots[j], slots[k]]; }
      this.slot = slots[0];
      this.race = new Race(this.track, n, n, this.rc, {genes, seed: rng.int(0, 1e9), grid: slots});
    } else {
      this.race = new Race(this.track, n, n, this.rc, {genes, seed: rng.int(0, 1e9), startFrac: rng.random()});
      this.scatter();
    }
    this.lastProgress = this.race.progress[0]; this.lastImpact = 0; this.lastContact = 0; this.epReturn = 0; this.epSteps = 0;
    observe(this.race, this.obsAll);
    return this.obs;
  }
  // every car on the move: the learner at the race's start point, the rivals within `spread` m of it
  scatter() {
    const r = this.race, c = r.c, tr = this.track, rng = this.rng, n = this.n, cfg = this.cfg;
    const vmax = tr.vmax ??= speedProfile(tr), at = [0], sp = Math.min(cfg.spread, tr.length / 2);   // at most half a lap: anywhere on it
    for (let i = 1; i < n; i++) {
      let o = 0;
      for (let tries = 0; tries < 50; tries++) { o = rng.uniform(-sp, sp); if (at.every(a => Math.abs(a - o) >= cfg.minGap)) break; }
      at.push(o);
    }
    for (let i = 0; i < n; i++) {
      const s = r.startAt + at[i], j = tr.pointAt(s).i, p = tr.pointAt(s, rng.uniform(-0.6, 0.6) * tr.hw[j]);
      c.x[i] = p.x; c.y[i] = p.y; c.yaw[i] = p.heading + rng.normal(0, 0.06); c.seg[i] = p.i;
      c.vx[i] = rng.uniform(0.3, 1) * Math.min(vmax[j], 85); c.vy[i] = 0; c.r[i] = 0;
      r.progress[i] = at[i];
    }
    walls(c, tr, 0, r.rng);
    r.prevS.set(c.s); r.bestProgress.set(r.progress);
  }
  step(a) {
    const c = this.cfg, race = this.race, S = OBS_SIZE;
    for (let j = 0; j < N_ACT; j++) this.acts[j] = Math.max(-1, Math.min(1, a[j]));
    for (let i = 1; i < this.n; i++) rivalAction(this.rivals[this.lineup[i - 1]].ppo, this.obsAll, i * S, this.acts, i * N_ACT);
    let finished = false, stuck = false;
    for (let k = 0; k < c.repeat && !finished; k++) {
      finished = race.step(this.acts);
      stuck = race.c.active[0] === 1 && race.t - race.bestProgressT[0] > c.stuckTimeout;   // the learner's own, shorter rule
      if (stuck || race.c.dnf[0]) break;
    }
    const prog = race.progress[0], impact = race.c.wallImpact[0], contact = c.contactFaultOnly ? race.atFault[0] : race.contact[0];
    let reward = c.progressScale * (prog - this.lastProgress) - c.wallCost * (impact - this.lastImpact) - c.contactCost * (contact - this.lastContact);
    if (race.c.speed(0) < c.idleSpeed) reward -= c.idleCost;
    this.lastProgress = prog; this.lastImpact = impact; this.lastContact = contact;
    const failed = stuck || race.c.dnf[0] === 1;
    const done = failed || finished, truncated = finished && !failed;
    if (failed) reward -= stuck && !race.c.dnf[0] && c.stopCost != null ? c.stopCost : c.stuckCost;
    this.epReturn += reward; this.epSteps++;
    let info = null;
    if (done) {
      if (truncated) { observe(race, this.obsAll); this.termObs = Float32Array.from(this.obs); }
      info = {ret: this.epReturn, dist: prog, impact, contact: race.contact[0], atFault: race.atFault[0], seconds: race.t, failed,
        retired: race.c.dnf[0] === 1, track: this.track.key, kind: this.startKind, pack: true};
      this.episodes++;
      if (this.sink) this.sink.push(info);                             // for the caller's statistics
      this.reset();
    } else observe(race, this.obsAll);
    return {reward, done, truncated, info};
  }
}

// A practice race for measurement: all cars from a standing start on the real grid, `laps` laps, no
// noise, collisions and damage on, the race's own rules (a car with no progress for 3 x stuckTimeout
// retires). drivers: [{ppo, genes}], in grid order. Returns per car {pos, finished, time, dist, laps,
// retired, stuckOut, contact, atFault, wall}.
export function raceRun(track, drivers, {laps = 2, timeCap = 300, stuckTimeout = 6, repeat = 2, damage = 1} = {}) {
  const n = drivers.length, rc = raceConfig({mode: 'laps', nLaps: laps, timeLimit: timeCap, collisions: true, dirtyAir: true, stewards: false,
    tyreWear: 0, fuelKg: 0, pitstops: false, damageScale: damage, stuckTimeout});
  const names = drivers.map((_, i) => `car${i}`);
  const race = new Race(track, n, n, rc, {genes: drivers.map(d => d.genes), seed: 1, names});
  const obs = new Float32Array(n * OBS_SIZE), acts = new Float32Array(n * N_ACT);
  let done = false;
  while (!done) {
    observe(race, obs);
    for (let i = 0; i < n; i++) rivalAction(drivers[i].ppo, obs, i * OBS_SIZE, acts, i * N_ACT);
    for (let k = 0; k < repeat && !done; k++) done = race.step(acts);
  }
  const stuckOut = new Set(race.events.filter(e => / retires - stuck/.test(e[2])).map(e => e[2].split(' ')[0]));
  const key = i => race.finished[i] ? race.finishTime[i] : 1e6 - race.progress[i];
  const order = [...Array(n).keys()].sort((a, b) => key(a) - key(b));
  return drivers.map((_, i) => ({pos: order.indexOf(i) + 1, finished: !!race.finished[i], time: race.finished[i] ? +race.finishTime[i].toFixed(2) : null,
    dist: +Math.max(0, race.progress[i]).toFixed(0), laps: race.laps[i], retired: !!race.c.dnf[i] && !stuckOut.has(names[i]), stuckOut: stuckOut.has(names[i]),
    contact: +race.contact[i].toFixed(1), atFault: +race.atFault[i].toFixed(1), wall: +race.c.wallImpact[i].toFixed(1)}));
}
