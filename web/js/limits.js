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

// The speed the car can actually reach at each point (m/s): the speed limit above, and no more than it
// can gain accelerating out of the corner before (engine power, traction, drag). Mid wing settings.
export function reachableSpeed(track) {
  const v = Float64Array.from(speedProfile(track)), n = track.n, m = CAR.mass + 20, cda = CAR.cdaBase + 0.5 * (CAR.cdaFront + CAR.cdaRear);
  for (let pass = 0; pass < 3; pass++) for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, u = Math.max(v[i], 1);
    const acc = Math.min(CAR.mu * G * 0.85, CAR.power / (m * u)) - 0.5 * RHO * cda * u * u / m;
    v[j] = Math.min(v[j], Math.sqrt(Math.max(0, u * u + 2 * acc * track.segLen[i])));
  }
  return v;
}
