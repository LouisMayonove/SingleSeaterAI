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
import {drivingRace} from '../config.js';
import {OBS_SIZE, ALL_SIZE, N_ACT, observe, inputIndex} from '../brain.js';
import {walls} from '../physics.js';
import {vmaxOf} from '../limits.js';
import {ENV_DEFAULTS, LearnerEnv, wornStart, wearOf, pastFinish} from './env.js';
import {DrivenRace} from './rollout.js';
import {MLP, RunningNorm, greedyAction} from './ppo.js';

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
  return {...(ppo.inputs ? {inputs: [...ppo.inputs]} : {}), sizes: Array.from(ppo.pi.sizes), pi: Float32Array.from(ppo.pi.p), mean: Float32Array.from(ppo.norm.mean), var: Float32Array.from(ppo.norm.var)};
}
export function driverFrom(d) {
  const pi = new MLP(d.sizes, null); pi.p.set(d.pi);
  const norm = new RunningNorm(d.sizes[0], inputIndex(d.inputs)); norm.mean.set(d.mean); norm.var.set(d.var);
  return {pi, norm, inputs: d.inputs ?? null, _x: new Float64Array(d.sizes[0])};
}



export class PackEnv extends LearnerEnv {
  // rivals: [{ppo, genes, car?}] (PPO objects, not trained here); car: the learner's spec (makeCar), or null: CAR
  constructor(tracks, rng, opts = {}, genes, rivals, car = null) {
    super();
    this.cfg = {...ENV_DEFAULTS, ...PACK_DEFAULTS, ...opts};
    this.tracks = tracks; this.rng = rng; this.genes = genes; this.rivals = rivals; this.car = car;
    this.n = Math.min(this.cfg.cars, 1 + rivals.length);
    this.S = this.cfg.allInputs ? ALL_SIZE : OBS_SIZE;
    this.obsAll = new Float32Array(this.n * this.S);
    this.obs = this.obsAll.subarray(0, this.S);
    this.acts = new Float32Array(this.n * N_ACT);
    this.rc = drivingRace({mode: 'time', timeLimit: this.cfg.episodeTime, stewards: false, tyreWear: this.cfg.tyreWear,
      damageScale: this.cfg.damage, ease: this.cfg.ease, stuckTimeout: this.cfg.stopEnds ? this.cfg.stuckTimeout : 1e9, ...this.cfg.race});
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
    const cars = this.cars = [this.car, ...this.lineup.map(k => this.rivals[k].car ?? null)];
    this.grid = rng.random() < this.cfg.gridShare;
    this.startKind = this.grid ? 'grid' : 'scatter';
    if (this.grid) {
      const slots = Array.from({length: n}, (_, i) => i);
      for (let k = n - 1; k > 0; k--) { const j = rng.int(0, k + 1); [slots[k], slots[j]] = [slots[j], slots[k]]; }
      this.slot = slots[0];
      this.race = new Race(this.track, n, n, this.rc, {genes, cars, seed: rng.int(0, 1e9), grid: slots});
    } else {
      this.race = new Race(this.track, n, n, this.rc, {genes, cars, seed: rng.int(0, 1e9), startFrac: rng.random() * (this.track.sprint ? this.track.sprint / this.track.length : 1)});
      this.scatter();
    }
    this.lastProgress = this.race.progress[0]; this.lastImpact = 0; this.lastContact = 0; this.epReturn = 0; this.epSteps = 0;
    for (let i = 0; i < n; i++) wornStart(this.race.c, i, rng, this.cfg);
    this.lastWear = wearOf(this.race.c, 0);
    observe(this.race, this.obsAll);
    return this.obs;
  }
  // every car on the move: the learner at the race's start point, the rivals within `spread` m of it
  scatter() {
    const r = this.race, c = r.c, tr = this.track, rng = this.rng, n = this.n, cfg = this.cfg;
    const at = [0], sp = Math.min(cfg.spread, tr.length / 2);   // at most half a lap: anywhere on it
    for (let i = 1; i < n; i++) {
      let o = 0;
      for (let tries = 0; tries < 50; tries++) { o = rng.uniform(-sp, sp); if (at.every(a => Math.abs(a - o) >= cfg.minGap)) break; }
      at.push(o);
    }
    for (let i = 0; i < n; i++) {
      const s = r.startAt + at[i], j = tr.pointAt(s).i, p = tr.pointAt(s, rng.uniform(-0.6, 0.6) * tr.hw[j]);
      c.x[i] = p.x; c.y[i] = p.y; c.yaw[i] = p.heading + rng.normal(0, 0.06); c.seg[i] = p.i;
      c.vx[i] = rng.uniform(0.3, 1) * Math.min(vmaxOf(tr, this.cars[i])[j], 85); c.vy[i] = 0; c.r[i] = 0;
      r.progress[i] = at[i];
    }
    walls(c, tr, 0, r.rng);
    r.prevS.set(c.s); r.bestProgress.set(r.progress);
  }
  step(a) {
    const c = this.cfg, race = this.race, S = this.S;
    for (let j = 0; j < N_ACT; j++) this.acts[j] = Math.max(-1, Math.min(1, a[j]));
    for (let i = 1; i < this.n; i++) greedyAction(this.rivals[this.lineup[i - 1]].ppo, this.obsAll, i * S, this.acts, i * N_ACT);
    let finished = false, stuck = false;
    for (let k = 0; k < c.repeat && !finished; k++) {
      finished = race.step(this.acts);
      stuck = race.c.active[0] === 1 && race.t - race.bestProgressT[0] > c.stuckTimeout;   // the learner's own, shorter rule
      if (stuck || race.c.dnf[0]) break;
    }
    if (pastFinish(race)) finished = true;
    const contact = c.contactFaultOnly ? race.atFault[0] : race.contact[0], cost = c.contactCost * (contact - this.lastContact);
    this.lastContact = contact;
    const failCost = stuck && !race.c.dnf[0] && c.stopCost != null ? c.stopCost : c.stuckCost;
    return this.endStep(finished, stuck || race.c.dnf[0] === 1, cost, failCost);
  }
  see() { observe(this.race, this.obsAll); }
  info(prog, impact, failed) {
    const race = this.race;
    return {ret: this.epReturn, dist: prog, impact, contact: race.contact[0], atFault: race.atFault[0], seconds: race.t, failed,
      retired: race.c.dnf[0] === 1, track: this.track.key, kind: this.startKind, pack: true};
  }
}

// A practice race for measurement: all cars from a standing start on the real grid, `laps` laps, no
// noise, collisions and damage on, the race's own rules (a car with no progress for 3 x stuckTimeout
// retires). drivers: [{ppo, genes}], in grid order. Returns per car {pos, finished, time, dist, laps,
// retired, stuckOut, contact, atFault, wall}.
export function raceRun(track, drivers, {laps = 2, timeCap = 300, stuckTimeout = 6, repeat = 2, damage = 1, ease = 0, seed = 1, race: more = null} = {}) {
  const n = drivers.length, rc = drivingRace({mode: 'laps', nLaps: laps, timeLimit: timeCap, stewards: false,
    damageScale: damage, ease, stuckTimeout, ...more});
  const race = new Race(track, n, n, rc, {genes: drivers.map(d => d.genes), cars: drivers.map(d => d.car ?? null), seed});
  new DrivenRace(race, drivers.map(d => d.ppo), repeat).run();
  const stuckOut = i => race.dnfReason[i] === 'stuck';
  const key = i => race.finished[i] ? race.finishTime[i] : 1e6 - race.progress[i];
  const order = [...Array(n).keys()].sort((a, b) => key(a) - key(b));
  return drivers.map((_, i) => ({pos: order.indexOf(i) + 1, finished: !!race.finished[i], time: race.finished[i] ? +race.finishTime[i].toFixed(2) : null,
    dist: +Math.max(0, race.progress[i]).toFixed(0), laps: race.laps[i], retired: !!race.c.dnf[i] && !stuckOut(i), stuckOut: stuckOut(i),
    contact: +race.contact[i].toFixed(1), atFault: +race.atFault[i].toFixed(1), wall: +race.c.wallImpact[i].toFixed(1), rescues: race.rescues[i]}));
}
