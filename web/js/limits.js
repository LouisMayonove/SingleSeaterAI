// The fastest speed the car can carry at each point of a track: cornering limited by grip (with
// downforce), and braking zones before every corner. Shown on the Tracks tab; grip = share of the
// tyres' full grip used.

import {G, RHO, CAR} from './config.js';

export function speedProfile(track, grip = 1, frontWing = 0.5, rearWing = 0.5) {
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
