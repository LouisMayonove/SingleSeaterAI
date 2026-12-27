// Top-down single-seater physics (port of the original Python model).
//
// * Dynamic bicycle model with a magic-formula lateral tyre curve and a friction circle.
// * Front and rear downforce (from each car's wing genes) and drag grow with speed^2.
// * Longitudinal load transfer; fronts can lock, rear braking is brake-by-wire limited,
//   no traction control.
// * Tyres: per-axle wear and temperature driven by sliding power; compound, wear cliff and
//   temperature window set grip.
// * Dirty air (downforce loss, hotter tyres) and slipstream (less drag) from cars ahead.
// * Walls and car-to-car contact as rigid-body impulses; damage depends on where and how hard.

import {G, RHO, CAR, COMPOUNDS, MEDIUM} from './config.js';
import {KERB_WIDTH, SURFACES} from './track.js';
import {SETUP, IDX, DEFAULT_GENES, decode} from './setup.js';

export const WEAR_K = 1.0e-7;     // wear per joule of sliding energy
export const HEAT_K = 2.2e-4;     // deg C per joule of sliding energy
export const COOL_K = 0.020;      // cooling rate (1/s), increased with speed
export const T_AMBIENT = 30.0;
export const T_BLANKET = 85.0;
const CIRCLE_OFFS = [1.8, 0.0, -1.8];   // collision shape: 3 circles along the body
const CIRCLE_R = 1.0, HALF_LEN = 2.8, HALF_WID = 1.0;
const HALF_TRACK = 0.85;                  // wheel centre from the car's centreline (m)
// how far a wheel, or a corner of the body, can be from the car's centre across the track at any angle, with a little to
// spare: nearer the centreline than this, no wheel is off the track and no corner in a wall, and nothing need be computed
const WHEEL_REACH = Math.hypot(Math.max(CAR.a, CAR.b), HALF_TRACK) + 0.01, BODY_REACH = Math.hypot(HALF_LEN, HALF_WID) + 0.01;
const E_CAR = 0.25, E_WALL = 0.15, MU_CONTACT = 0.35;

const F64 = ['hw', 'x', 'y', 'yaw', 'vx', 'vy', 'r', 'delta', 'steer', 'pedal', 'axf',
  'frontWing', 'rearWing', 'brakeBias', 'frontGrip', 'rearGrip', 'camber',
  'wearF', 'wearR', 'tempF', 'tempR', 'slideF', 'slideR', 'fuel',
  'dmgWing', 'dmgFloor', 'dmgSusp', 'dmgChassis', 'punctF', 'punctR', 'steerPull',
  'ghost', 'wake', 'slip', 's', 'd', 'wallL', 'wallR',
  'wallImpact',
  'revHold',
  'spinR', 'lockF'];   // for drawing only: rear wheelspin and front lock-up, 0..1 (see integrate)   // reverse-gear request (driver's third output) and how long it has been held at a standstill      // total wall impact speed above 2.5 m/s (m/s), for the time-trial score
const U8 = ['active', 'dnf', 'offtrack', 'compound',
  'surfFL', 'surfFR', 'surfRL', 'surfRR',   // surface under each wheel: 0 track or kerb, 1 + run-off surface
  'runL', 'runR',
  'reverse'];                               // 1 in reverse gear                          // run-off surface beside the car on each side

export class Cars {
  // One declared field per name of F64 and U8 (keep them in step). Created by name in a loop instead, an object with
  // this many fields becomes a hash table in V8, and every access in the physics a lookup.
  n; spec; seg; wheelArr; hw; x; y; yaw; vx; vy; r; delta; steer; pedal; axf; frontWing; rearWing; brakeBias;
  frontGrip; rearGrip; camber; wearF; wearR; tempF; tempR; slideF; slideR; fuel; dmgWing; dmgFloor; dmgSusp;
  dmgChassis; punctF; punctR; steerPull; ghost; wake; slip; s; d; wallL; wallR; wallImpact; revHold; spinR;
  lockF; active; dnf; offtrack; compound; surfFL; surfFR; surfRL; surfRR; runL; runR; reverse;
  // specs: per car, its spec (makeCar in config.js) or null; no list: every car is CAR
  constructor(n, specs = null) {
    this.n = n;
    this.spec = Array.from({length: n}, (_, i) => specs?.[i] ?? CAR);
    for (const k of F64) this[k] = new Float64Array(n);
    for (const k of U8) this[k] = new Uint8Array(n);
    this.seg = new Int32Array(n);
    this.active.fill(1); this.compound.fill(MEDIUM);
    this.tempF.fill(T_BLANKET); this.tempR.fill(T_BLANKET);
    this.wallL.fill(10); this.wallR.fill(10);
    for (let i = 0; i < n; i++) this.setSetup(i, DEFAULT_GENES);
  }
  // Build car i from the setup chromosome of a genome (values 0..1).
  setSetup(i, genes) {
    this.frontWing[i] = genes[IDX.front_wing];
    this.rearWing[i] = genes[IDX.rear_wing];
    this.brakeBias[i] = decode(SETUP[IDX.brake_bias], genes[IDX.brake_bias]);
    this.rearGrip[i] = 1 + this.spec[i].rearGripRange * genes[IDX.mech_balance];
    this.frontGrip[i] = 1 - this.spec[i].rearGripRange * (genes[IDX.mech_balance] - 0.5);   // same as before at 0.5
    this.camber[i] = genes[IDX.camber];
  }
  speed(i) { return Math.hypot(this.vx[i], this.vy[i]); }
  worldVel(i) { const c = Math.cos(this.yaw[i]), s = Math.sin(this.yaw[i]); return [this.vx[i] * c - this.vy[i] * s, this.vx[i] * s + this.vy[i] * c]; }
  setWorldVel(i, wx, wy) { const c = Math.cos(this.yaw[i]), s = Math.sin(this.yaw[i]); this.vx[i] = wx * c + wy * s; this.vy[i] = -wx * s + wy * c; }
}

export function aero(c, i) {
  const CAR = c.spec[i], clf = CAR.clfBase + CAR.clfRange * c.frontWing[i];
  const clr = CAR.clrBase + CAR.clrRange * c.rearWing[i];
  const cda = CAR.cdaBase + CAR.cdaFront * c.frontWing[i] + CAR.cdaRear * c.rearWing[i];
  return [clf, clr, cda];
}

// Where each wheel of car i is, in world metres, in the order of the surface fields (front left, front right,
// rear left, rear right): for skid marks, smoke and spray. out: an array of 8 numbers (x, y per wheel).
export const WHEELS = [['FL', CAR.a, HALF_TRACK], ['FR', CAR.a, -HALF_TRACK], ['RL', -CAR.b, HALF_TRACK], ['RR', -CAR.b, -HALF_TRACK]];
export function wheelPositions(c, i, out = new Float64Array(8)) {
  const cy = Math.cos(c.yaw[i]), sy = Math.sin(c.yaw[i]);
  WHEELS.forEach(([, fwd, side], w) => { out[2 * w] = c.x[i] + cy * fwd - sy * side; out[2 * w + 1] = c.y[i] + sy * fwd + cy * side; });
  return out;
}

// Small pure formulas, used by the simulation below and drawn by the Physics tab (so it shows what the
// simulation does):
// grip multiplier from tyre wear (0 new .. 1 worn out)
export const wearGrip = wear => 1 - 0.12 * wear - 1.5 * Math.max(wear - 0.7, 0) ** 2;
// grip multiplier from tyre temperature (deg C) for a compound (COMPOUNDS entry): 1 at its best temperature, 0.8 at worst
export const tempGrip = (temp, cmp) => Math.min(1, Math.max(0.8, 1 - 7e-5 * (temp - cmp.tOpt) ** 2));
// dirty air and slipstream from one car ahead, `gap` m behind its tail and `lat` m to the side: the share of
// downforce lost (down) and of drag removed (slip); several cars ahead combine as 1 - product of (1 - each)
// how strongly they act: in full dirty air (down = 1) a car keeps 1 - WAKE_DOWNFORCE of its downforce and its
// tyres heat 1 + WAKE_HEAT times as fast; in a full slipstream (slip = 1) it keeps 1 - WAKE_DRAG of its drag
export const WAKE_DOWNFORCE = 0.40, WAKE_DRAG = 0.35, WAKE_HEAT = 0.6;
export function wakeOf(gap, lat = 0) {
  const width = 1.8 + 0.03 * gap, latf = Math.exp(-((lat / width) ** 2));
  return {down: latf * Math.exp(-gap / 45), slip: latf * Math.exp(-gap / 22)};
}
// damage from one hit at impact speed sev (m/s) with damage scale `scale`, before capping at 1: wing (on the
// nose, or a front wheel above 6 m/s), floor (body), suspension (a wheel), chassis (any hit), and the
// chance of a puncture (a wheel). Suspension or chassis reaching 1 retires the car.
export function damageFromHit(sev, scale = 1) {
  const eff = Math.max(sev - 2.5, 0) * scale;
  return {wing: eff / 9, floor: eff / 16, susp: Math.max(sev - 6, 0) * scale / 12,
    chassis: (Math.max(sev - 3, 0) / 20) ** 2 * scale, punctureChance: Math.min(0.85, Math.max(0, (sev - 2) / 7)) * scale};
}

// Tyre grip multiplier for one axle (compound x wear x temperature x damage x camber).
export function gripFactor(c, i, axle) {
  const cmp = COMPOUNDS[c.compound[i]];
  const wear = axle ? c.wearR[i] : c.wearF[i], temp = axle ? c.tempR[i] : c.tempF[i];
  const wearF = wearGrip(wear);
  const tempF = tempGrip(temp, cmp);
  const punct = 1 - 0.6 * (axle ? c.punctR[i] : c.punctF[i]);
  return cmp.grip * wearF * tempF * punct * (1 - 0.3 * c.dmgSusp[i]) * (1 + c.spec[i].camberGrip * c.camber[i] * (2 - c.camber[i]));
}

// ---------------------------------------------------------------- dynamics
// slowSteps: a car slower than SLOW is moved in this many smaller steps. At 60 Hz the tyres' sideways force overshoots
// there (its settling time shrinks with speed) and the car's rotation flips back and forth at every step; 4 cures it.
export const SLOW = 10;   // m/s
export function integrate(c, track, dtStep, tyreWear = 1, fuelBurn = 0, slowSteps = 1) {
  const L = CAR.wheelbase, wheelArr = c.wheelArr ??= [c.surfFL, c.surfFR, c.surfRL, c.surfRR];
  for (let i = 0; i < c.n; i++) {
    c.ghost[i] = Math.max(c.ghost[i] - dtStep, 0);
    if (!c.active[i]) continue;
    let v = Math.hypot(c.vx[i], c.vy[i]);
    const subs = slowSteps > 1 && v < SLOW ? slowSteps : 1, dt = dtStep / subs;
    // aero(c, i), without building an array every physics step
    const sp = c.spec[i], fwg = c.frontWing[i], rwg = c.rearWing[i];
    const clf = sp.clfBase + sp.clfRange * fwg, clr = sp.clrBase + sp.clrRange * rwg;
    const cda0 = sp.cdaBase + sp.cdaFront * fwg + sp.cdaRear * rwg;
    const onTrack = Math.abs(c.d[i]) + WHEEL_REACH < c.hw[i] + KERB_WIDTH;   // all four wheels, whatever its angle
    for (let sub = 0; sub < subs; sub++) {
    const m = sp.mass + c.fuel[i];
    const vx = c.vx[i], vy = c.vy[i], r = c.r[i];
    if (sub) v = Math.hypot(vx, vy);
    const q = 0.5 * RHO * v * v;

    // aero
    const loss = (1 - WAKE_DOWNFORCE * c.wake[i]) * (1 - 0.45 * c.dmgFloor[i]);
    const cda = cda0 * (1 - WAKE_DRAG * c.slip[i]) * (1 + 0.10 * c.dmgWing[i]);
    const downF = q * clf * loss * (1 - 0.6 * c.dmgWing[i]), downR = q * clr * loss;
    const drag = q * cda;

    // normal loads with load transfer
    const wt = m * sp.hCg / L * c.axf[i];
    const fzF = Math.max(m * G * sp.b / L + downF - wt, 0.15 * m * G * sp.b / L);
    const fzR = Math.max(m * G * sp.a / L + downR + wt, 0.15 * m * G * sp.a / L);

    // grip: the surface under each wheel; each axle gets the mean grip of its two wheels, and every
    // wheel off the track adds a quarter of its surface's drag
    let gripF = 0, gripR = 0, offDrag = 0, offWheels = 0;
    if (onTrack) { gripF = gripR = 1; c.surfFL[i] = c.surfFR[i] = c.surfRL[i] = c.surfRR[i] = 0; }
    else { const rel = c.yaw[i] - track.heading[c.seg[i]], srl = Math.sin(rel), crl = Math.cos(rel); for (let w = 0; w < 4; w++) {
      const fwd = w < 2 ? sp.a : -sp.b, side = w % 2 ? -HALF_TRACK : HALF_TRACK;
      const dw = c.d[i] + fwd * srl + side * crl;                     // the wheel's offset from the centreline
      const off = Math.abs(dw) > c.hw[i] + KERB_WIDTH, code = off ? (dw > 0 ? c.runL[i] : c.runR[i]) : -1;
      wheelArr[w][i] = code + 1;
      const S = off ? SURFACES[code] : null, g = off ? S.grip : 1;
      if (w < 2) gripF += g / 2; else gripR += g / 2;
      if (off) { offDrag += S.drag / 4; offWheels++; }
    } }
    c.offtrack[i] = offWheels === 4 ? 1 : 0;
    const capF = sp.mu * gripFactor(c, i, 0) * gripF * fzF * c.frontGrip[i];
    const capR = sp.mu * gripFactor(c, i, 1) * gripR * fzR * c.rearGrip[i];

    // steering actuator
    const target = Math.max(-1, Math.min(1, c.steer[i])) * sp.maxSteer + c.steerPull[i];
    const dmax = sp.steerRate * dt;
    c.delta[i] += Math.max(-dmax, Math.min(dmax, target - c.delta[i]));
    const delta = c.delta[i];

    // longitudinal forces
    const pedal = Math.max(-1, Math.min(1, c.pedal[i]));
    let throttle = Math.max(pedal, 0), brake = Math.max(-pedal, 0);
    // Reverse from the pedal: braking held for 1 s at a standstill selects reverse, where the pedal is mirrored
    // (braking drives backwards, the throttle brakes); throttle at a standstill selects forward again. A separate
    // reverse output, used until December 2026, drifted with nothing to learn from while moving and trapped cars
    // in reverse in races (docs/status.md).
    const still = Math.abs(vx) < 0.5;
    if (c.reverse[i]) { if (still && pedal > 0.1) c.reverse[i] = 0; c.revHold[i] = 0; }
    else if (still && pedal < -0.5) { c.revHold[i] += dt; if (c.revHold[i] >= 1) { c.reverse[i] = 1; c.revHold[i] = 0; } }
    else c.revHold[i] = 0;
    if (c.reverse[i]) [throttle, brake] = [brake, throttle];
    const rev = c.reverse[i] === 1, dir = vx > 0.5 ? 1 : vx < -0.5 ? -1 : 0;
    const fDrive = rev ? -3500 * throttle : throttle * Math.min(sp.power / Math.max(vx, 5), sp.maxDriveForce);
    const fBrake = brake * sp.maxBrakeForce * Math.abs(dir);
    const fxF = -dir * Math.min(fBrake * c.brakeBias[i], 0.98 * capF);
    // for drawing (skid marks, smoke): how far the asked-for drive and front braking go beyond the tyres'
    // grip, as a share of it (0 = within grip, 1 = twice the grip or more); the forces stay capped below
    c.spinR[i] = Math.min(1, Math.max(0, Math.abs(fDrive) - 0.98 * capR) / Math.max(capR, 1));
    c.lockF[i] = Math.min(1, Math.max(0, fBrake * c.brakeBias[i] - 0.98 * capF) / Math.max(capF, 1));
    const rearBrake = Math.min(fBrake * (1 - c.brakeBias[i]), 0.75 * capR);
    let fxR = fDrive - dir * rearBrake;
    fxR = Math.max(-0.98 * capR, Math.min(0.98 * capR, fxR));

    // lateral forces
    const vxs = Math.max(Math.abs(vx), 1);
    const alphaF = Math.atan2(vy + sp.a * r, vxs) - delta;
    const alphaR = Math.atan2(vy - sp.b * r, vxs);
    const dyF = Math.sqrt(Math.max(capF * capF - fxF * fxF, 0));
    const dyR = Math.sqrt(Math.max(capR * capR - fxR * fxR, 0));
    const w = Math.min(1, Math.max(0, (v - 2) / 3));     // kinematic model below walking pace
    // (w = 0, nearly standing: no sideways force, so the tyre curve is not worked out, only the sign of the zero kept)
    const fyF = -dyF * (w === 0 ? alphaF : Math.sin(sp.mfC * Math.atan(sp.mfB * alphaF))) * w;
    const fyR = -dyR * (w === 0 ? alphaR : Math.sin(sp.mfC * Math.atan(sp.mfBRear * alphaR))) * w;

    // resistances (gravel slows the car hard, grass much less)
    let resist = drag + sp.rollingResist * m * G + offDrag * m * G * Math.min(v / 3, 1);
    resist *= Math.sign(vx);

    const cd = Math.cos(delta), sd = Math.sin(delta);
    const fx = fxR + fxF * cd - fyF * sd - resist;
    const fy = fyR + fyF * cd + fxF * sd;
    const mz = sp.a * (fyF * cd + fxF * sd) - sp.b * fyR;
    const ax = fx / m, ay = fy / m;
    let vxN = vx + (ax + vy * r) * dt;
    let vyN = vy + (ay - vx * r) * dt;
    let rN = r + mz / sp.iz * dt;
    const slow = v < 3;
    // at walking pace the car stops rather than roll the other way, unless the engine drives it that way
    if (slow && (vx >= 0 ? vxN < 0 : vxN > 0) && Math.sign(vxN) !== (throttle > 0 ? (rev ? -1 : 1) : 0)) vxN = 0;
    vxN = Math.max(vxN, -5);
    const rKin = vxN * (w === 1 ? delta : Math.tan(delta)) / L;   // w = 1: multiplied by 0 below, only its sign counts
    vyN = w * vyN + (1 - w) * rKin * sp.b;
    rN = w * rN + (1 - w) * rKin;

    // tyre sliding power -> wear and temperature
    const uxF = Math.abs(fxF) / Math.max(capF, 1), uxR = Math.abs(fxR) / Math.max(capR, 1);
    const pF = Math.abs(fyF) * vxs * (w === 0 ? 0 : Math.abs(Math.sin(alphaF))) + Math.abs(fxF) * v * 0.06 * uxF * uxF;
    const pR = Math.abs(fyR) * vxs * (w === 0 ? 0 : Math.abs(Math.sin(alphaR))) + Math.abs(fxR) * v * 0.06 * uxR * uxR;
    c.slideF[i] = pF; c.slideR[i] = pR;
    const wm = tyreWear * WEAR_K * COMPOUNDS[c.compound[i]].wearRate * (1 + 0.5 * c.camber[i]) * dt;
    c.wearF[i] = Math.min(c.wearF[i] + wm * pF, 1);
    c.wearR[i] = Math.min(c.wearR[i] + wm * pR, 1);
    const hm = HEAT_K * (1 + WAKE_HEAT * c.wake[i]) * (1 + sp.camberHeat * c.camber[i]), cool = COOL_K * (1 + v / 40);
    c.tempF[i] += (hm * pF - cool * (c.tempF[i] - T_AMBIENT)) * dt;
    c.tempR[i] += (hm * pR - cool * (c.tempR[i] - T_AMBIENT)) * dt;
    if (fuelBurn > 0) c.fuel[i] = Math.max(c.fuel[i] - fuelBurn * throttle * dt, 0);

    // commit
    const cy = Math.cos(c.yaw[i]), sy = Math.sin(c.yaw[i]);
    c.vx[i] = vxN; c.vy[i] = vyN; c.r[i] = rN;
    c.x[i] += (vxN * cy - vyN * sy) * dt;
    c.y[i] += (vxN * sy + vyN * cy) * dt;
    c.yaw[i] += rN * dt;
    c.axf[i] += (ax - c.axf[i]) * Math.min(1, dt * 12);
    }
  }
}

// ---------------------------------------------------------------- damage
// Damage car i hit with closing speed sev (m/s) at local point (lx, ly). Returns true if the hit
// caused meaningful damage (used by the stewards to size penalties).
export function applyDamage(c, i, sev, lx, ly, scale, rng, punctures = true) {
  if (scale <= 0) return false;
  const dmg = damageFromHit(sev, scale);
  const side = Math.abs(ly) > 0.5, nose = lx >= 2.3;
  const frontWheel = lx > 0.8 && lx < 2.3 && side, rearWheel = lx < -1.0 && side;
  const body = !(nose || frontWheel || rearWheel);
  const before = [c.dmgWing[i], c.punctF[i] + c.punctR[i], c.dmgSusp[i], c.dnf[i]];
  if (nose || (frontWheel && sev > 6)) c.dmgWing[i] = Math.min(1, c.dmgWing[i] + dmg.wing);
  if (body) c.dmgFloor[i] = Math.min(1, c.dmgFloor[i] + dmg.floor);
  if (frontWheel || rearWheel) {
    const s = dmg.susp;
    c.dmgSusp[i] = Math.min(1, c.dmgSusp[i] + s);
    if (frontWheel) c.steerPull[i] = Math.max(-0.06, Math.min(0.06, c.steerPull[i] + s * (rng.random() < 0.5 ? -0.03 : 0.03)));
    if (punctures && rng.random() < dmg.punctureChance) {
      if (frontWheel) c.punctF[i] = 1; else c.punctR[i] = 1;
    }
  }
  c.dmgChassis[i] += dmg.chassis;
  if (c.dmgSusp[i] >= 1 || c.dmgChassis[i] >= 1) { c.dnf[i] = 1; c.active[i] = 0; }
  return (c.dmgWing[i] - before[0] > 0.15) || (c.punctF[i] + c.punctR[i] > before[1])
    || (c.dmgSusp[i] - before[2] > 0.15) || (c.dnf[i] && !before[3]);
}

const cross = (ax, ay, bx, by) => ax * by - ay * bx;

// ---------------------------------------------------------------- walls
const proj = {};
export function walls(c, track, damageScale, rng) {
  for (let i = 0; i < c.n; i++) {
    track.project(c.x[i], c.y[i], c.seg[i], proj);
    c.seg[i] = proj.seg; c.s[i] = proj.s; c.d[i] = proj.d; c.wallL[i] = proj.wl; c.wallR[i] = proj.wr; c.hw[i] = proj.hw;
    c.runL[i] = proj.sl; c.runR[i] = proj.sr;
    if (!c.active[i]) continue;
    if (proj.d + BODY_REACH < proj.wl && -proj.d + BODY_REACH < proj.wr) continue;     // out of reach of both walls at any angle
    const rel = c.yaw[i] - track.heading[proj.seg];
    const ext = HALF_WID * Math.abs(Math.cos(rel)) + HALF_LEN * Math.abs(Math.sin(rel));
    const penL = proj.d + ext - proj.wl, penR = -proj.d + ext - proj.wr;
    if (penL <= 0 && penR <= 0) continue;
    const left = penL > penR, pen = left ? penL : penR, sgn = left ? 1 : -1;
    const nx = track.nx[proj.seg] * sgn, ny = track.ny[proj.seg] * sgn;    // outward wall normal
    c.x[i] -= nx * pen; c.y[i] -= ny * pen;
    // contact point: the car corner furthest into the wall
    const hx = Math.cos(c.yaw[i]), hy = Math.sin(c.yaw[i]);
    let best = -Infinity, rx = 0, ry = 0, lx = 0, ly = 0;
    for (const fl of [HALF_LEN, -HALF_LEN]) for (const fw of [HALF_WID, -HALF_WID]) {
      const px = hx * fl - hy * fw, py = hy * fl + hx * fw, pr = px * nx + py * ny;
      if (pr > best) { best = pr; rx = px; ry = py; lx = fl; ly = fw; }
    }
    let [wx, wy] = c.worldVel(i);
    const om = c.r[i];
    const vpx = wx - om * ry, vpy = wy + om * rx, vn = vpx * nx + vpy * ny;
    const m = c.spec[i].mass + c.fuel[i], iz = c.spec[i].iz;
    const rn = cross(rx, ry, nx, ny);
    const jn = vn > 0 ? (1 + E_WALL) * vn / (1 / m + rn * rn / iz) : 0;
    const tx = -ny, ty = nx, vt = vpx * tx + vpy * ty, rt = cross(rx, ry, tx, ty);
    const jt = Math.max(-MU_CONTACT * jn, Math.min(MU_CONTACT * jn, vt / (1 / m + rt * rt / iz)));
    const Px = -(jn * nx + jt * tx), Py = -(jn * ny + jt * ty);
    wx += Px / m; wy += Py / m;
    c.r[i] = Math.max(-6, Math.min(6, om + cross(rx, ry, Px, Py) / iz));
    c.setWorldVel(i, wx, wy);
    if (vn > 2.5) { c.wallImpact[i] += vn - 2.5; applyDamage(c, i, vn, lx, ly, damageScale, rng, false); }
  }
}

// ---------------------------------------------------------------- car contact
// Resolve contacts within groups of K consecutive cars. Returns contact events for the stewards.
export function collide(c, K, damageScale, rng) {
  const events = [];
  if (K < 2) return events;
  const reach = (2 * HALF_LEN + 0.6) ** 2;
  for (let g0 = 0; g0 < c.n; g0 += K) {
    for (let i = g0; i < g0 + K; i++) {
      if (!c.active[i] || c.ghost[i] > 0) continue;
      for (let j = i + 1; j < g0 + K; j++) {
        if (!c.active[j] || c.ghost[j] > 0) continue;
        const dx = c.x[j] - c.x[i], dy = c.y[j] - c.y[i];
        if (dx * dx + dy * dy > reach) continue;
        const hix = Math.cos(c.yaw[i]), hiy = Math.sin(c.yaw[i]), hjx = Math.cos(c.yaw[j]), hjy = Math.sin(c.yaw[j]);
        let dmin = Infinity, ca = 0, cb = 0;
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
          const ex = c.x[j] + hjx * CIRCLE_OFFS[b] - (c.x[i] + hix * CIRCLE_OFFS[a]);
          const ey = c.y[j] + hjy * CIRCLE_OFFS[b] - (c.y[i] + hiy * CIRCLE_OFFS[a]);
          const dd = Math.hypot(ex, ey);
          if (dd < dmin) { dmin = dd; ca = a; cb = b; }
        }
        if (dmin >= 2 * CIRCLE_R) continue;
        const ax = c.x[i] + hix * CIRCLE_OFFS[ca], ay = c.y[i] + hiy * CIRCLE_OFFS[ca];
        const bx = c.x[j] + hjx * CIRCLE_OFFS[cb], by = c.y[j] + hjy * CIRCLE_OFFS[cb];
        dmin = Math.max(dmin, 1e-6);
        const nx = (bx - ax) / dmin, ny = (by - ay) / dmin, pen = 2 * CIRCLE_R - dmin;
        const cpx = ax + nx * (CIRCLE_R - pen / 2), cpy = ay + ny * (CIRCLE_R - pen / 2);
        const rix = cpx - c.x[i], riy = cpy - c.y[i], rjx = cpx - c.x[j], rjy = cpy - c.y[j];
        let [wix, wiy] = c.worldVel(i), [wjx, wjy] = c.worldVel(j);
        const oi = c.r[i], oj = c.r[j];
        const rvx = (wjx - oj * rjy) - (wix - oi * riy), rvy = (wjy + oj * rjx) - (wiy + oi * rix);
        const vn = rvx * nx + rvy * ny;
        const mi = c.spec[i].mass + c.fuel[i], mj = c.spec[j].mass + c.fuel[j], Ii = c.spec[i].iz, Ij = c.spec[j].iz;
        const rin = cross(rix, riy, nx, ny), rjn = cross(rjx, rjy, nx, ny);
        const jn = vn < 0 ? -(1 + E_CAR) * vn / (1 / mi + 1 / mj + rin * rin / Ii + rjn * rjn / Ij) : 0;
        const tx = -ny, ty = nx, vt = rvx * tx + rvy * ty;
        const rit = cross(rix, riy, tx, ty), rjt = cross(rjx, rjy, tx, ty);
        const jt = Math.max(-MU_CONTACT * jn, Math.min(MU_CONTACT * jn, -vt / (1 / mi + 1 / mj + rit * rit / Ii + rjt * rjt / Ij)));
        const Px = jn * nx + jt * tx, Py = jn * ny + jt * ty;
        c.setWorldVel(i, wix - Px / mi, wiy - Py / mi);
        c.setWorldVel(j, wjx + Px / mj, wjy + Py / mj);
        c.r[i] = Math.max(-6, Math.min(6, oi - cross(rix, riy, Px, Py) / Ii));
        c.r[j] = Math.max(-6, Math.min(6, oj + cross(rjx, rjy, Px, Py) / Ij));
        c.x[i] -= nx * pen / 2; c.y[i] -= ny * pen / 2; c.x[j] += nx * pen / 2; c.y[j] += ny * pen / 2;

        const sev = Math.max(-vn, 0);
        const lxi = rix * hix + riy * hiy, lyi = -rix * hiy + riy * hix;
        const lxj = rjx * hjx + rjy * hjy, lyj = -rjx * hjy + rjy * hjx;
        const sigI = applyDamage(c, i, sev, lxi, lyi, damageScale, rng);
        const sigJ = applyDamage(c, j, sev, lxj, lyj, damageScale, rng);
        // stewards' view: who caused it?
        const iFront = lxi > 1.6, jFront = lxj > 1.6;
        const ui = wix * nx + wiy * ny, uj = -(wjx * nx + wjy * ny);
        let fault = -1;
        if (iFront && !jFront) fault = i;
        else if (jFront && !iFront) fault = j;
        else if (ui - uj > 1.5) fault = i;
        else if (uj - ui > 1.5) fault = j;
        events.push({i, j, sev, fault, sigI, sigJ});
      }
    }
  }
  return events;
}

// ---------------------------------------------------------------- dirty air
export function wake(c, K) {
  if (K < 2) { c.wake.fill(0); c.slip.fill(0); return; }
  for (let g0 = 0; g0 < c.n; g0 += K) {
    for (let f = g0; f < g0 + K; f++) {
      let pw = 1, ps = 1;
      if (c.active[f]) {
        const hfx = Math.cos(c.yaw[f]), hfy = Math.sin(c.yaw[f]);
        for (let l = g0; l < g0 + K; l++) {
          if (l === f || !c.active[l]) continue;
          const hx = Math.cos(c.yaw[l]), hy = Math.sin(c.yaw[l]);
          if (hx * hfx + hy * hfy <= 0.5) continue;
          const dx = c.x[f] - c.x[l], dy = c.y[f] - c.y[l];
          const dist = -(dx * hx + dy * hy) - HALF_LEN;
          if (dist <= 0 || dist >= 160) continue;
          const w = wakeOf(dist, -dx * hy + dy * hx);
          pw *= 1 - w.down;
          ps *= 1 - w.slip;
        }
      }
      c.wake[f] = 1 - pw; c.slip[f] = 1 - ps;
    }
  }
}
