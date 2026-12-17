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
import {speedProfile} from '../limits.js';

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
};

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
    this.reset();
  }
  reset() {
    this.track = this.tracks[this.rng.int(0, this.tracks.length)];
    const line = this.rng.random() < this.cfg.startLineShare;
    this.race = new Race(this.track, 1, 1, this.rc, {genes: [this.genes], seed: this.rng.int(0, 1e9), startFrac: line ? 0 : this.rng.random()});
    if (!line && this.rng.random() < this.cfg.rollingShare) this.rollingStart();
    this.lastProgress = this.race.progress[0]; this.lastImpact = 0; this.epReturn = 0; this.epSteps = 0;
    observe(this.race, this.obs);
    return this.obs;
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
