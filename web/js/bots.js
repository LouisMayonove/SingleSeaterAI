// A hand-written autopilot: physics test driver, the "100% pace" benchmark for the AI, and
// simple opponents. Not used for training.

import {G, RHO, CAR} from './config.js';
import {Rng} from './rng.js';

export function speedProfile(track, grip = 0.86, frontWing = 0.5, rearWing = 0.5) {
  const mu = CAR.mu * grip, m = CAR.mass + 20;
  const cla = CAR.clfBase + CAR.clfRange * frontWing + CAR.clrBase + CAR.clrRange * rearWing;
  const n = track.n, v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const k = Math.max(Math.abs(track.curv[i]), Math.abs(track.curv[(i + 1) % n]), Math.abs(track.curv[(i - 1 + n) % n]));
    const denom = k - mu * 0.5 * RHO * cla / m;
    v[i] = Math.min(denom > 1e-6 ? Math.sqrt(mu * G / denom) : 120, 100);
  }
  for (let pass = 0; pass < 3; pass++) for (let i = n - 1; i >= 0; i--) {   // braking zones
    const nxt = v[(i + 1) % n], a = mu * (G + 0.5 * RHO * cla * nxt * nxt / m) * 0.85;
    v[i] = Math.min(v[i], Math.sqrt(nxt * nxt + 2 * a * track.segLen[i]));
  }
  return v;
}

export class Autopilot {
  constructor(track, n, {skill = null, seed = 0, centre = false, grip = 0.78} = {}) {
    const rng = new Rng(seed + 99);
    this.track = track;
    this.profile = speedProfile(track, grip);
    this.skill = skill || new Float64Array(n).fill(1);
    this.home = Float64Array.from({length: n}, () => centre ? 0 : rng.uniform(-2, 2));
    this.offset = Float64Array.from(this.home);
    this.out = new Float32Array(2 * n);
  }

  act(race) {
    const c = race.c, tr = this.track, n = c.n, K = race.K;
    for (let i = 0; i < n; i++) {
      const hw = Math.max(c.hw[i] - 1.5, 0.5);
      const v = c.speed(i);
      let vt = Infinity;
      for (let k = 1; k <= 3; k++) vt = Math.min(vt, this.profile[(c.seg[i] + k) % tr.n]);
      vt *= this.skill[i];
      // traffic: lift behind slower cars, pull out to the side with more room
      let target = this.home[i];
      if (K > 1) {
        const g0 = Math.floor(i / K) * K;
        let nearest = Infinity, dBlk = 0;
        for (let j = g0; j < g0 + K; j++) {
          if (j === i || !c.active[j] || c.ghost[j] > 0) continue;
          const dp = race.progress[j] - race.progress[i], dd = c.d[j] - c.d[i];
          if (dp > 2 && dp < 40 && Math.abs(dd) < 2.8) {
            vt = Math.min(vt, c.speed(j) + Math.max(dp - 10, 0) * 0.4);
            if (dp < nearest) { nearest = dp; dBlk = c.d[j]; }
          }
        }
        if (nearest < Infinity) target = Math.max(-hw, Math.min(hw, dBlk + (dBlk > 0 ? -4.5 : 4.5)));
      }
      this.offset[i] += Math.max(-0.6, Math.min(0.6, target - this.offset[i]));
      let pedal = Math.max(-1, Math.min(1, (vt - v) * 0.6));
      const look = 8 + 0.45 * v, p = tr.pointAt(c.s[i] + look, this.offset[i]);
      let alpha = Math.atan2(p.y - c.y[i], p.x - c.x[i]) - c.yaw[i];
      alpha = ((alpha + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
      const delta = Math.atan2(2 * CAR.wheelbase * Math.sin(alpha), look);
      let steer = Math.max(-1, Math.min(1, (1 + v / 45) * delta / CAR.maxSteer + 0.02 * (this.offset[i] - c.d[i])));
      pedal = Math.max(pedal, -1 + 0.7 * Math.abs(steer));
      const rearSlip = Math.abs(c.vy[i] - CAR.b * c.r[i]) / Math.max(Math.abs(c.vx[i]), 5);
      if (pedal > 0) {
        pedal *= Math.min(1, Math.max(0.1, 1 - (rearSlip - 0.03) * 15));
        if (v < 40) pedal = Math.min(pedal, 1 - 0.5 * Math.abs(steer));
      }
      if (rearSlip > 0.05) steer = Math.max(-1, Math.min(1, steer - 1.2 * Math.atan2(c.vy[i], Math.max(c.vx[i], 5))));
      this.out[2 * i] = steer; this.out[2 * i + 1] = pedal;
    }
    return this.out;
  }
}
