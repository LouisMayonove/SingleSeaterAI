// The driving world as reinforcement learning sees it: one car alone on a track.
//
// Each decision (20 a second, or fewer with `repeat`) the driver sees its observation, chooses steering and pedal, and gets a
// reward: metres of progress along the track, minus costs for its mistakes (hitting a wall, standing
// still). Nothing tells it how to drive. An episode ends when the car is stuck (no progress for a
// few seconds) or crashes out, or is cut off at the time limit.

import {Race} from '../race.js';
import {raceConfig} from '../config.js';
import {OBS_SIZE, N_ACT, observe} from '../brain.js';
import {N_GENES} from '../setup.js';
import {speedProfile, reachableSpeed} from '../limits.js';
import {walls} from '../physics.js';

export const ENV_DEFAULTS = {
  episodeTime: 40,        // s; then the episode is cut off (not a failure: the critic estimates the rest)
  stuckTimeout: 3,        // s without progress ends the episode
  progressScale: 0.05,    // reward per metre of progress (20 m = 1)
  wallCost: 0.1,          // reward lost per m/s of wall impact above 2.5 m/s
  tyreWear: 0, damage: 0,
  repeat: 1,              // control steps each decision is held for (1 = 20 decisions a second, 2 = 10)
  idleCost: 0,            // reward lost per decision spent below idleSpeed (standing still earns nothing otherwise)
  idleSpeed: 3,           // m/s
  stuckCost: 0,           // reward lost when the episode ends because the car got stuck or crashed out
  startLineShare: 0,      // share of episodes that start on the real start line (from standstill, like the timed run)
  rollingShare: 0,        // share of the other episodes that start on the move: random speed, line and angle
  cornerShare: 0,         // share of the episodes not on the start line that start 20-150 m before a hard corner of the pool
  cornerRadius: 15,       // m; a hard corner is tighter than this (0: radius not used)
  cornerDrop: 0,          // km/h; or takes at least this much speed off from the end of the straight before (0: not used)
  ownShare: 0,            // share of those corner starts moved to the driver's own stopping places (env.ownPoints), when it has any
  grassShare: 0,          // share of the episodes not on the start line that start off the track, on the run-off beside it
                          // near a hard corner (where cars run wide), standing or slow, to learn to rejoin
};

// Hard corners of a track: distance along the lap of the tightest point of every bend tighter than
// `radius` m, and of every corner whose apex is at least `drop` km/h slower than the speed the car
// reaches before braking for it (both judged on the speed the car can actually reach, reachableSpeed).
// A corner found both ways is kept once.
function hardCorners(tr, radius, drop) {
  const n = tr.n, k = i => Math.abs(tr.curv[(i + n) % n]), out = [];
  if (radius > 0) {
    let best = -1;
    for (let i = 0; i <= n; i++) {
      const kk = i < n ? (k(i - 1) + k(i) + k(i + 1)) / 3 : 0;
      if (kk > 1 / radius) { if (best < 0 || kk > (k(best - 1) + k(best) + k(best + 1)) / 3) best = i; }
      else if (best >= 0) { out.push(tr.cum[best]); best = -1; }
    }
  }
  if (drop > 0) {
    const v = reachableSpeed(tr);
    for (let i = 0; i < n; i++) {
      if (!(v[i] < v[(i - 1 + n) % n] && v[i] <= v[(i + 1) % n])) continue;        // an apex: slowest point of a corner
      let pre = v[i];                                                               // back up the braking zone to its start
      for (let q = 1; q < n && v[(i - q + n) % n] >= v[(i - q + 1 + n) % n] - 1e-9; q++) pre = v[(i - q + n) % n];
      const s = tr.cum[i];
      if ((pre - v[i]) * 3.6 >= drop && !out.some(o => Math.abs(o - s) < 30 || Math.abs(o - s) > tr.length - 30)) out.push(s);
    }
  }
  return out.sort((a, b) => a - b);
}

export class DriveEnv {
  constructor(tracks, rng, opts = {}, genes = null) {
    this.cfg = {...ENV_DEFAULTS, ...opts};
    this.tracks = tracks; this.rng = rng;
    this.genes = genes || new Float32Array(N_GENES).fill(0.5);
    this.obs = new Float32Array(OBS_SIZE);
    this.act = new Float32Array(N_ACT);
    this.rc = raceConfig({mode: 'time', timeLimit: this.cfg.episodeTime, collisions: false, dirtyAir: false,
      tyreWear: this.cfg.tyreWear, fuelKg: 0, pitstops: false, damageScale: this.cfg.damage, stuckTimeout: this.cfg.stuckTimeout});
    this.episodes = 0;
    // every hard corner of the pool, so tracks with more of them get more of these starts
    const ck = `${this.cfg.cornerRadius}|${this.cfg.cornerDrop}`;
    this.corners = this.cfg.cornerShare > 0 ? tracks.flatMap(tr => ((tr.hardCorners ??= {})[ck] ??= hardCorners(tr, this.cfg.cornerRadius, this.cfg.cornerDrop)).map(s => ({tr, s}))) : [];
    this.reset();
  }
  // ownPoints: where this driver stopped in its timed runs, [{tr, s}] on tracks of this pool; may be shared
  // by all the envs of a run and changed between rounds.
  reset() {
    this.track = this.tracks[this.rng.int(0, this.tracks.length)];
    const line = this.rng.random() < this.cfg.startLineShare;
    let startFrac = line ? 0 : this.rng.random();
    this.startKind = line ? 'line' : 'random';                          // for display (experiment viewer)
    if (!line && this.corners.length && this.rng.random() < this.cfg.cornerShare) {
      // the driver's own stopping places (from its timed runs, set from outside); no extra draw when unused
      const own = this.cfg.ownShare > 0 && this.ownPoints?.length > 0 && this.rng.random() < this.cfg.ownShare;
      const h = this.rng.choice(own ? this.ownPoints : this.corners);
      this.track = h.tr; startFrac = (h.s - this.rng.uniform(20, 150)) / h.tr.length;
      this.startKind = own ? 'own' : 'corner'; this.startPlace = h.s;
    }
    // off the track: no extra draw when unused, so runs without it are unchanged
    const grass = !line && this.cfg.grassShare > 0 && this.rng.random() < this.cfg.grassShare && this.grassStart();
    if (!grass) this.race = new Race(this.track, 1, 1, this.rc, {genes: [this.genes], seed: this.rng.int(0, 1e9), startFrac});
    this.rolling = !line && !grass && this.rng.random() < this.cfg.rollingShare;
    if (this.rolling) this.rollingStart();
    this.lastProgress = this.race.progress[0]; this.lastImpact = 0; this.epReturn = 0; this.epSteps = 0;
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
    this.race = new Race(tr, 1, 1, this.rc, {genes: [this.genes], seed: rng.int(0, 1e9), startFrac: (s + 12) / tr.length});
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
    const vmax = tr.vmax ??= speedProfile(tr), s = r.startAt - 12, j = tr.pointAt(s).i;
    const p = tr.pointAt(s, rng.uniform(-0.6, 0.6) * tr.hw[j]);
    c.x[0] = p.x; c.y[0] = p.y; c.yaw[0] = p.heading + rng.normal(0, 0.06);
    c.vx[0] = rng.uniform(0.3, 1) * Math.min(vmax[j], 85);
  }
  // action: [steer, pedal, reverse] (clipped to -1..1). Returns {reward, done, truncated, info}; this.obs is
  // the next observation (after a reset, the new episode's first one).
  step(a) {
    const c = this.cfg, race = this.race;
    for (let j = 0; j < N_ACT; j++) this.act[j] = Math.max(-1, Math.min(1, a[j]));
    let finished = false;
    for (let k = 0; k < c.repeat && !finished; k++) {
      finished = race.step(this.act);
      if (race.stuck[0] || race.c.dnf[0]) break;
    }
    const prog = race.progress[0], impact = race.c.wallImpact[0];
    let reward = c.progressScale * (prog - this.lastProgress) - c.wallCost * (impact - this.lastImpact);
    if (race.c.speed(0) < c.idleSpeed) reward -= c.idleCost;
    this.lastProgress = prog; this.lastImpact = impact;
    const failed = race.stuck[0] === 1 || race.c.dnf[0] === 1;
    const done = failed || finished, truncated = finished && !failed;
    if (failed) reward -= c.stuckCost;
    this.epReturn += reward; this.epSteps++;
    let info = null;
    if (done) {
      if (truncated) { observe(race, this.obs); this.termObs = Float32Array.from(this.obs); }   // for the critic's estimate
      info = {ret: this.epReturn, dist: prog, impact, seconds: race.t, failed, track: this.track.key, lapShare: prog / this.track.length};
      this.episodes++;
      this.reset();
    } else observe(race, this.obs);
    return {reward, done, truncated, info};
  }
}
