// What the full car can do with a given setup, from the simulation's own constants (config.js): downforce and drag,
// cornering, braking, top speed. For explaining the car; the simulation itself is physics.js.
import {G, RHO, CAR} from '../config.js';

export const sp = CAR, M = sp.mass + 15, RG = 1 + sp.rearGripRange / 2, L = sp.wheelbase;

// Downforce and drag for one setup (wings 0..1)
export const aero = (fw, rw) => {
  const clf = sp.clfBase + sp.clfRange * fw, clr = sp.clrBase + sp.clrRange * rw;
  return {clf, clr, cla: clf + clr, cda: sp.cdaBase + sp.cdaFront * fw + sp.cdaRear * rw};
};
export const q = kmh => 0.5 * RHO * (kmh / 3.6) ** 2;
export const cornerG = (a, kmh) => sp.mu * (M * G + q(kmh) * a.cla) * (1 + RG) / 2 / M / G;
export const brakeG = (a, kmh) => (Math.min(sp.maxBrakeForce, sp.mu * (M * G + q(kmh) * a.cla)) + q(kmh) * a.cda) / M / G;
export const accelG = (a, kmh) => {
  const v = Math.max(kmh / 3.6, 1);
  const drive = Math.min(sp.power / v, sp.maxDriveForce, sp.mu * RG * (M * G * sp.a / L + q(kmh) * a.clr));
  return (drive - q(kmh) * a.cda - sp.rollingResist * M * G) / M / G;
};
// top speed: where drag and rolling resistance use all the engine's power
export function topSpeed(a) {
  let lo = 20, hi = 600;
  for (let k = 0; k < 50; k++) { const mid = (lo + hi) / 2; if (accelG(a, mid) > 0) lo = mid; else hi = mid; }
  return lo;
}
// steady-state corner speed for a radius, never above the car's top speed (flat out)
export function cornerSpeed(a, R) {
  const denom = 1 / R - sp.mu * 0.5 * RHO * a.cla / M, top = topSpeed(a);
  return denom > 1e-6 ? Math.min(Math.sqrt(sp.mu * G / denom) * 3.6, top) : top;
}
