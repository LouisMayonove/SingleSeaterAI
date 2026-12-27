// The driving world as reinforcement learning sees it: one car alone on a track.
//
// Each decision (20 a second, or fewer with `repeat`) the driver sees its observation, chooses steering and pedal, and gets a
// reward: metres of progress along the track, minus costs for its mistakes (hitting a wall, standing
// still). Nothing tells it how to drive. An episode ends when the car is stuck (no progress for a
// few seconds) or crashes out, or is cut off at the time limit.

import {Race} from '../race.js';
import {drivingRace} from '../config.js';
import {OBS_SIZE, ALL_SIZE, N_ACT, observe} from '../brain.js';
import {N_GENES} from '../setup.js';
import {vmaxOf} from '../limits.js';
import {walls} from '../physics.js';

// Worn tyres at an episode's start for car i (see startWear): rear wear x in 0..startWear with a density falling
// linearly to 0 at startWear (inverse of its distribution function), front 50-100% of that; nothing, and no random
// draw, without wear.
export function wornStart(c, i, rng, cfg) {
  if (!(cfg.tyreWear > 0 && cfg.startWear > 0)) return;
  c.wearR[i] = cfg.startWear * (1 - Math.sqrt(1 - rng.random())); c.wearF[i] = c.wearR[i] * rng.uniform(0.5, 1);
}
export const wearOf = (c, i) => (c.wearF[i] + c.wearR[i]) / 2;

export const ENV_DEFAULTS = {
  episodeTime: 40,        // s; then the episode is cut off (not a failure: the critic estimates the rest)
  stuckTimeout: 3,        // s without progress ends the episode (with stopEnds)
  stopEnds: false,        // whether stopping (no progress for stuckTimeout) ends a practice episode. Off: a stopped car keeps
                          // paying idleCost until it moves again or the episode ends, so giving up is never cheaper than
                          // carrying on (short tests of 20 December: more laps and fewer stops; experiments/quick.mjs)
  warmStart: true,        // each round, every car first drives a random 0 to episodeTime s into its episode (not trained on), so
                          // training sees every part of an episode, not only the first round's length (steps x repeat / 20 s)
  progressScale: 0.05,    // reward per metre of progress (20 m = 1)
  wallCost: 0.1,          // reward lost per m/s of wall impact above 2.5 m/s
  tyreWear: 0, damage: 0,
  startWear: 0,           // with tyreWear: each episode's tyres start worn, rear 0 to startWear, more often little
                          // than much (front 50-100% of that), so 40 s episodes also show worn tyres; no draw when off
  wearCost: 0,            // reward lost per unit of tyre wear (mean of both axles; 1 = a set worn out)
  repeat: 1,              // control steps each decision is held for (1 = 20 decisions a second, 2 = 10)
  idleCost: 0,            // reward lost per decision spent below idleSpeed (standing still earns nothing otherwise)
  idleSpeed: 3,           // m/s
  race: null,             // more race settings (raceConfig), e.g. the game's GAME_RACE
  allInputs: false,       // observations with the whole catalogue (brain.js), for drivers with a list of inputs
  steerChangeCost: 0,     // reward lost per unit of change of the steering request between decisions (smooth driving; the
                          // app's teams use 0.1, teams.js); practice races (pack.js) do not charge it
  pedalChangeCost: 0,     // the same for the pedal request (experiments; off)
  ease: 0,                // control steps a change of the steering or pedal request is spread over (config.js; 0: at once). The
                          // app's screens and race weekends do not use it yet: for experiments only
  rescueCost: 0,          // reward lost each time the car is put back on the track (race setting `rescue`)
  stuckCost: 0,           // reward lost when the episode ends because the car got stuck or crashed out
  startLineShare: 0,      // share of episodes that start on the real start line (from standstill, like the timed run)
  rollingShare: 0,        // share of the other episodes that start on the move: random speed, line and angle
  cornerShare: 0,         // share of the episodes not on the start line that start 20-150 m before a hard corner of the pool
  cornerRadius: 15,       // m; a hard corner is tighter than this (0: radius not used)
  grassShare: 0,          // share of the episodes not on the start line that start off the track, on the run-off beside it
                          // near a hard corner (where cars run wide), standing or slow, to learn to rejoin
};

// Hard corners of a track: distance along the lap of the tightest point of every bend tighter than
// `radius` m, in lap order.
function hardCorners(tr, radius) {
  const n = tr.n, k = i => Math.abs(tr.curv[(i + n) % n]), out = [];
  if (radius > 0) {
    let best = -1;
    for (let i = 0; i <= n; i++) {
      const kk = i < n ? (k(i - 1) + k(i) + k(i + 1)) / 3 : 0;
      if (kk > 1 / radius) { if (best < 0 || kk > (k(best - 1) + k(best) + k(best + 1)) / 3) best = i; }
      else if (best >= 0) { out.push(tr.cum[best]); best = -1; }
    }
  }
  return out;
}

// What both training worlds (this one and the practice races of pack.js) do at the end of a step. The
// learner is car 0 of this.race; see() writes the observations.
// A sprint (a track with a finish line of its own) is over for car 0 once it is past the line: practice stops there,
// cut off like the time limit, whatever the distance it started from.
export const pastFinish = race => !!race.track.sprint && race.startAt + race.progress[0] >= race.track.sprint;

export class LearnerEnv {
  // The reward: progress, minus the wall cost, tyre wear, idling and `cost` (the env's own costs this step). The
  // episode ends when the car failed (stuck or out: failCost) or the time is up (truncated: cut off, not
  // failed, so the critic estimates the rest). Returns {reward, done, truncated, info}; this.obs is then the
  // next observation (after a reset, the new episode's first one). info(prog, impact, failed): the row of a
  // finished episode.
  endStep(finished, failed, cost, failCost) {

    const c = this.cfg, race = this.race, prog = race.progress[0], impact = race.c.wallImpact[0];
    let reward = c.progressScale * (prog - this.lastProgress) - c.wallCost * (impact - this.lastImpact) - cost;
    if (c.wearCost) { const w = wearOf(race.c, 0); reward -= c.wearCost * (w - this.lastWear); this.lastWear = w; }
    if (race.rescues[0] > (this.epSteps ? this.lastRescues : 0)) reward -= c.rescueCost;
    this.lastRescues = race.rescues[0];
    if (race.c.speed(0) < c.idleSpeed) reward -= c.idleCost;
    this.lastProgress = prog; this.lastImpact = impact;
    const done = failed || finished, truncated = finished && !failed;
    if (failed) reward -= failCost;
    this.epReturn += reward; this.epSteps++;
    let info = null;
    if (done) {
      if (truncated) { this.see(); this.termObs = Float32Array.from(this.obs); }   // for the critic's estimate
      info = this.info(prog, impact, failed);
      this.episodes++;
      if (this.sink) this.sink.push(info);                             // for the caller's statistics (practice races)
      this.reset();
    } else this.see();
    return {reward, done, truncated, info};
  }
}

export class DriveEnv extends LearnerEnv {
  constructor(tracks, rng, opts = {}, genes = null, car = null) {
    super();
    this.cfg = {...ENV_DEFAULTS, ...opts};
    this.tracks = tracks; this.rng = rng;
    this.genes = genes || new Float32Array(N_GENES).fill(0.5);
    this.car = car;                                                      // its spec (makeCar), or null: CAR
    this.obs = new Float32Array(this.cfg.allInputs ? ALL_SIZE : OBS_SIZE);
    this.act = new Float32Array(N_ACT);
    this.rc = drivingRace({solo: true, mode: 'time', timeLimit: this.cfg.episodeTime, tyreWear: this.cfg.tyreWear,
      damageScale: this.cfg.damage, ease: this.cfg.ease, stuckTimeout: this.cfg.stopEnds ? this.cfg.stuckTimeout : 1e9, ...this.cfg.race});
    this.episodes = 0;
    // every hard corner of the pool, so tracks with more of them get more of these starts
    const r = this.cfg.cornerRadius;
    this.corners = this.cfg.cornerShare > 0 ? tracks.flatMap(tr => ((tr.hardCorners ??= {})[r] ??= hardCorners(tr, r)).filter(s => !tr.sprint || s < tr.sprint).map(s => ({tr, s}))) : [];
    this.reset();
  }
  reset() {
    this.track = this.tracks[this.rng.int(0, this.tracks.length)];
    const line = this.rng.random() < this.cfg.startLineShare;
    let startFrac = line ? 0 : this.rng.random() * (this.track.sprint ? this.track.sprint / this.track.length : 1);
    this.startKind = line ? 'line' : 'random';                          // for display (experiment viewer)
    if (!line && this.corners.length && this.rng.random() < this.cfg.cornerShare) {
      const h = this.rng.choice(this.corners);
      this.track = h.tr; startFrac = (h.s - this.rng.uniform(20, 150)) / h.tr.length;
      this.startKind = 'corner'; this.startPlace = h.s;
    }
    // off the track: no extra draw when unused, so runs without it are unchanged
    const grass = !line && this.cfg.grassShare > 0 && this.rng.random() < this.cfg.grassShare && this.grassStart();
    if (!grass) this.race = new Race(this.track, 1, 1, this.rc, {genes: [this.genes], cars: [this.car], seed: this.rng.int(0, 1e9), startFrac});
    this.rolling = !line && !grass && this.rng.random() < this.cfg.rollingShare;
    if (this.rolling) this.rollingStart();
    this.lastProgress = this.race.progress[0]; this.lastImpact = 0; this.epReturn = 0; this.epSteps = 0;
    this.act?.fill(0);                                                  // a new car: no steering request yet (as c.steer)
    wornStart(this.race.c, 0, this.rng, this.cfg); this.lastWear = wearOf(this.race.c, 0);
    observe(this.race, this.obs);
    return this.obs;
  }
  // A start on the run-off beside the track, 3-15 m past the edge (at least 2.5 m from the wall), around a
  // hard corner of the pool (or anywhere when there are none): heading roughly along the track, at 0-15 m/s.
  // Returns false when that side has no room (the episode then starts as usual).
  grassStart() {
    const rng = this.rng, h = this.corners.length ? rng.choice(this.corners) : null;
    const tr = h ? h.tr : this.track, s = h ? h.s + rng.uniform(-30, 60) : rng.random() * tr.length;
    const side = rng.random() < 0.5 ? 1 : -1, j = tr.pointAt(s).i, hw = tr.hw[j], wall = side > 0 ? tr.wallL[j] : tr.wallR[j];
    if (!(wall - 2.5 > hw + 3)) return false;
    const d = side * rng.uniform(hw + 3, Math.min(wall - 2.5, hw + 15));
    this.track = tr;
    this.race = new Race(tr, 1, 1, this.rc, {genes: [this.genes], cars: [this.car], seed: rng.int(0, 1e9), startFrac: (s + 12) / tr.length});
    const c = this.race.c, p = tr.pointAt(s, d);
    c.x[0] = p.x; c.y[0] = p.y; c.yaw[0] = p.heading + rng.normal(0, 0.3); c.vx[0] = rng.uniform(0, 15);
    walls(c, tr, 0, this.race.rng);                                     // where it now is across the track, for its first inputs
    this.startKind = 'grass'; this.startPlace = s;
    return true;
  }
  // A start already on the move: 30-100% of the fastest speed the car could carry at that point (braking
  // in time for what comes next), anywhere across the inner 60% of the track, nose up to ~7 deg off.
  rollingStart() {
    const r = this.race, c = r.c, tr = this.track, rng = this.rng;
    const vmax = vmaxOf(tr, this.car), s = r.startAt - 12, j = tr.pointAt(s).i;
    const p = tr.pointAt(s, rng.uniform(-0.6, 0.6) * tr.hw[j]);
    c.x[0] = p.x; c.y[0] = p.y; c.yaw[0] = p.heading + rng.normal(0, 0.06);
    c.vx[0] = rng.uniform(0.3, 1) * Math.min(vmax[j], 85);
    walls(c, tr, 0, r.rng);                                             // where it now is across the track, for its first inputs
  }
  // action: [steer, pedal, reverse] (clipped to -1..1). Returns {reward, done, truncated, info}; this.obs is
  // the next observation (after a reset, the new episode's first one).
  step(a) {
    const c = this.cfg, race = this.race;
    const steerChange = Math.abs(Math.max(-1, Math.min(1, a[0])) - this.act[0]);
    const pedalChange = Math.abs(Math.max(-1, Math.min(1, a[1])) - this.act[1]);
    for (let j = 0; j < N_ACT; j++) this.act[j] = Math.max(-1, Math.min(1, a[j]));
    let finished = false;
    for (let k = 0; k < c.repeat && !finished; k++) {
      finished = race.step(this.act);
      if (race.stuck[0] || race.c.dnf[0]) break;
    }
    if (pastFinish(race)) finished = true;
    return this.endStep(finished, race.stuck[0] === 1 || race.c.dnf[0] === 1, c.steerChangeCost * steerChange + c.pedalChangeCost * pedalChange, c.stuckCost);
  }
  see() { observe(this.race, this.obs); }
  info(prog, impact, failed) {
    return {ret: this.epReturn, dist: prog, impact, seconds: this.race.t, failed, track: this.track.key, lapShare: prog / this.track.length};
  }
}
