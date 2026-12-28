// The fastest speed the car can carry at each point of a track: cornering limited by grip (with
// downforce), and braking zones before every corner. Used for fastest possible laps, starts and the test driver; grip = share of the
// tyres' full grip used.

import {G, RHO, CAR as BASE} from './config.js';

export function speedProfile(track, grip = 1, frontWing = 0.5, rearWing = 0.5, car = BASE) {
  const CAR = car;
  const mu = CAR.mu * grip, m = CAR.mass + 20;
  const cla = CAR.clfBase + CAR.clfRange * frontWing + CAR.clrBase + CAR.clrRange * rearWing;
  const n = track.n, v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const k = Math.max(Math.abs(track.curv[i]), Math.abs(track.curv[(i + 1) % n]), Math.abs(track.curv[(i - 1 + n) % n]));
    const denom = k - mu * 0.5 * RHO * cla / m;
    v[i] = Math.min(denom > 1e-6 ? Math.sqrt(mu * G / denom) : 120, 100);
  }
  for (let pass = 0; pass < 3; pass++) for (let i = n - 1; i >= 0; i--) {   // braking zones
    const nxt = v[(i + 1) % n], a = Math.min(mu * (G + 0.5 * RHO * cla * nxt * nxt / m) * 0.85, CAR.maxBrakeForce / m);
    v[i] = Math.min(v[i], Math.sqrt(nxt * nxt + 2 * a * track.segLen[i]));
  }
  return v;
}

// The speed the car can actually reach at each point (m/s): the speed limit above, and no more than it
// can gain accelerating out of the corner before (engine power, traction, drag). Mid wing settings.
export function reachableSpeed(track, CAR = BASE) {
  const v = Float64Array.from(speedProfile(track, 1, 0.5, 0.5, CAR)), n = track.n, m = CAR.mass + 20, cda = CAR.cdaBase + 0.5 * (CAR.cdaFront + CAR.cdaRear);
  for (let pass = 0; pass < 3; pass++) for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, u = Math.max(v[i], 1);
    const acc = Math.min(CAR.mu * G * 0.85, CAR.power / (m * u)) - 0.5 * RHO * cda * u * u / m;
    v[j] = Math.min(v[j], Math.sqrt(Math.max(0, u * u + 2 * acc * track.segLen[i])));
  }
  return v;
}

// speedProfile of a track for a car's spec, kept on the track (one per spec).
export function vmaxOf(track, car = null) {
  if (!car || car === BASE) return track.vmax ??= speedProfile(track);
  const by = track.vmaxBy ??= new WeakMap();
  if (!by.has(car)) by.set(car, speedProfile(track, 1, 0.5, 0.5, car));
  return by.get(car);
}

// A time no driver should beat by much: the centreline from a standstill at the start line, over `dist` m, always
// at the grip limit, full power or full braking, mid wings, fresh tyres, never slower than the tightest circle the
// steering allows. Drivers are scored as a share of it (100% = as fast; a good line can gain a few per cent).
export function idealTime(track, CAR = BASE, dist = track.sprint ?? track.length) {
  const v = speedProfile(track, 1, 0.5, 0.5, CAR), n = track.n, m = CAR.mass + 20;
  const cda = CAR.cdaBase + 0.5 * (CAR.cdaFront + CAR.cdaRear), cl = CAR.clfBase + CAR.clrBase + 0.5 * (CAR.clfRange + CAR.clrRange);
  let u = 0.5, t = 0, s = -12;
  for (let i = n - 3; s < dist; i = (i + 1) % n) {
    const ds = track.segLen[i], q = 0.5 * RHO * u * u;
    const a = (Math.min(CAR.power / Math.max(u, 5), CAR.maxDriveForce, CAR.mu * (0.6 * m * G + q * cl * 0.6)) - q * cda) / m - CAR.rollingResist * G;
    const w = Math.max(0.5, Math.min(v[(i + 1) % n], Math.sqrt(Math.max(0.25, u * u + 2 * a * ds)))), step = Math.min(ds, dist - s);
    t += step / ((u + w) / 2); u = w; s += ds;
  }
  return t;
}
