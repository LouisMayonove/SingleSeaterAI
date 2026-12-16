// What a driver senses, and the neural network that turns that into steering and pedal.
//
// Every driver is a small fully connected network (tanh). Parameters are one flat Float32Array
// per driver, laid out layer by layer as W[in][out] (row-major) followed by the biases - the
// same layout as the original Python version, which genetics.neuronMap relies on.

import {CAR, COMPOUNDS} from './config.js';
import {SETUP, N_SETUP} from './genetics.js';

export const PREVIEW = [10, 20, 35, 55, 80, 110, 150, 200, 260];   // metres ahead (centreline points)
export const WIDTH_PREVIEW = [0, 30, 80, 160];                    // metres ahead (track width)
// tightest corner (largest curvature) in each window ahead, metres; added after the setup inputs so
// brains from before keep working (their weights from these inputs are zero, see expandBrain)
export const CORNER_WINDOWS = [[0, 50], [50, 100], [100, 175], [175, 275]];
export const N_OPP = 3;            // nearest opponents sensed
export const OPP_RANGE = 80;

export const OBS_LABELS = [
  'speed', 'lateral_speed', 'yaw_rate', 'steer_angle', 'track_offset', 'room_left', 'room_right',
  'heading_sin', 'heading_cos',
  ...PREVIEW.flatMap(d => [`preview${d}_x`, `preview${d}_y`]),
  ...WIDTH_PREVIEW.map(d => `width${d}`),
  'wear_front', 'wear_rear', 'temp_front', 'temp_rear', 'compound',
  'dmg_wing', 'dmg_floor', 'puncture', 'dmg_susp', 'dirty_air', 'slipstream',
  ...Array.from({length: N_OPP}, (_, k) => ['x', 'y', 'vx', 'vy', 'present'].map(f => `opp${k}_${f}`)).flat(),
  'race_progress', 'laps_to_pit', 'offtrack',
  ...SETUP.map(g => `setup_${g.name}`),          // the driver knows which car it has been given
  ...CORNER_WINDOWS.map(([a, b]) => `corner${a}_${b}`),
];
// inputs a brain had before the corner inputs existed
export const OBS_SIZE_V1 = OBS_LABELS.length - CORNER_WINDOWS.length;
export const OBS_SIZE = OBS_LABELS.length;
export const HIDDEN = [32, 16];
export const N_OUT = 2;
export const LAYERS = [OBS_SIZE, ...HIDDEN, N_OUT];
export const N_PARAMS = LAYERS.slice(1).reduce((s, b, l) => s + LAYERS[l] * b + b, 0);

const wrap = a => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };
const clip = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const fin = v => Number.isFinite(v) ? v : 0;

// Fill obs (Float32Array n * OBS_SIZE) with every car's observation.
export function observe(race, obs = new Float32Array(race.n * OBS_SIZE)) {
  const c = race.c, tr = race.track, n = c.n, K = race.K;
  const total = race.cfg.mode === 'laps' ? race.total : race.cfg.timeLimit * 70;
  const near = new Int32Array(N_OPP), nearD = new Float64Array(N_OPP);
  for (let i = 0; i < n; i++) {
    const o = i * OBS_SIZE;
    let k = o;
    const cy = Math.cos(c.yaw[i]), sy = Math.sin(c.yaw[i]), hw = c.hw[i] || tr.halfWidth;
    obs[k++] = c.vx[i] / 90; obs[k++] = c.vy[i] / 10; obs[k++] = c.r[i] / 1.5;
    obs[k++] = c.delta[i] / CAR.maxSteer; obs[k++] = c.d[i] / hw;
    obs[k++] = (c.wallL[i] - c.d[i]) / 20; obs[k++] = (c.wallR[i] + c.d[i]) / 20;
    const he = wrap(c.yaw[i] - tr.heading[c.seg[i]]);
    obs[k++] = Math.sin(he); obs[k++] = Math.cos(he);
    for (const d of PREVIEW) {
      const p = tr.pointAt(c.s[i] + d), dx = p.x - c.x[i], dy = p.y - c.y[i];
      obs[k++] = (dx * cy + dy * sy) / d; obs[k++] = (-dx * sy + dy * cy) / d;
    }
    for (const d of WIDTH_PREVIEW) obs[k++] = (tr.hw[tr.pointAt(c.s[i] + d).i] - 6.5) / 2;   // 0 = a 13 m track
    const cmp = COMPOUNDS[c.compound[i]];
    obs[k++] = c.wearF[i]; obs[k++] = c.wearR[i];
    obs[k++] = (c.tempF[i] - cmp.tOpt) / 30; obs[k++] = (c.tempR[i] - cmp.tOpt) / 30;
    obs[k++] = (cmp.grip - 0.975) / 0.025;
    obs[k++] = c.dmgWing[i]; obs[k++] = c.dmgFloor[i]; obs[k++] = Math.max(c.punctF[i], c.punctR[i]);
    obs[k++] = c.dmgSusp[i]; obs[k++] = c.wake[i]; obs[k++] = c.slip[i];
    // nearest visible opponents in the same group, in this car's frame
    obs.fill(0, k, k + N_OPP * 5);
    if (K > 1) {
      nearD.fill(Infinity); near.fill(-1);
      const g0 = Math.floor(i / K) * K;
      for (let j = g0; j < g0 + K; j++) {
        if (j === i || !c.active[j] || c.ghost[j] > 0) continue;
        const d = Math.hypot(c.x[j] - c.x[i], c.y[j] - c.y[i]);
        if (d >= OPP_RANGE) continue;
        for (let m = 0; m < N_OPP; m++) if (d < nearD[m]) {
          for (let q = N_OPP - 1; q > m; q--) { nearD[q] = nearD[q - 1]; near[q] = near[q - 1]; }
          nearD[m] = d; near[m] = j; break;
        }
      }
      const [wix, wiy] = c.worldVel(i);
      for (let m = 0; m < N_OPP; m++) {
        const j = near[m], b = k + 5 * m;
        if (j < 0) continue;
        const dx = c.x[j] - c.x[i], dy = c.y[j] - c.y[i], [wjx, wjy] = c.worldVel(j), dvx = wjx - wix, dvy = wjy - wiy;
        obs[b] = clip((dx * cy + dy * sy) / 50, -1.6, 1.6);
        obs[b + 1] = clip((-dx * sy + dy * cy) / 15, -1.6, 1.6);
        obs[b + 2] = clip((dvx * cy + dvy * sy) / 20, -2, 2);
        obs[b + 3] = clip((-dvx * sy + dvy * cy) / 10, -2, 2);
        obs[b + 4] = 1;
      }
    }
    k += N_OPP * 5;
    obs[k++] = clip(race.progress[i] / total, 0, 1);
    obs[k++] = Math.min(race.lapsToPit(i), 5) / 5;
    obs[k++] = c.offtrack[i];
    const genes = race.genes[i];
    for (let g = 0; g < N_SETUP; g++) obs[k++] = genes[g] - 0.5;
    // corners ahead, on a square-root scale like corner speed: 1 = a 40 m radius bend, 2 = 10 m
    {
      let j = c.seg[i], ahead = -(c.s[i] - tr.cum[j]), w = 0, mx = 0;
      while (w < CORNER_WINDOWS.length) {
        if (ahead >= CORNER_WINDOWS[w][1]) { obs[k++] = Math.min(3, Math.sqrt(mx * 40)); w++; mx = 0; continue; }
        if (ahead >= CORNER_WINDOWS[w][0]) mx = Math.max(mx, Math.abs(tr.curv[j]));
        ahead += tr.segLen[j]; j = (j + 1) % tr.n;
      }
    }
    for (let q = o; q < k; q++) obs[q] = fin(obs[q]);
  }
  return obs;
}

// A brain saved before the corner inputs existed: insert zero weights for them, so it drives exactly
// as before. Other brains are returned unchanged.
export function expandBrain(p) {
  const old = OBS_SIZE_V1 * HIDDEN[0] + HIDDEN[0] + HIDDEN[0] * HIDDEN[1] + HIDDEN[1] + HIDDEN[1] * N_OUT + N_OUT;
  if (p.length !== old) return p;
  const q = new Float32Array(N_PARAMS);
  q.set(p.subarray(0, OBS_SIZE_V1 * HIDDEN[0]), 0);               // first layer rows = inputs; new rows stay 0
  q.set(p.subarray(OBS_SIZE_V1 * HIDDEN[0]), OBS_SIZE * HIDDEN[0]);
  return q;
}

// Random network parameters (scaled so early drivers give varied but unsaturated outputs).
export function initParams(rng) {
  const p = new Float32Array(N_PARAMS);
  let o = 0;
  for (let l = 0; l < LAYERS.length - 1; l++) {
    const a = LAYERS[l], b = LAYERS[l + 1], s = 1 / Math.sqrt(a);
    for (let q = 0; q < a * b; q++) p[o++] = rng.normal(0, s);
    o += b;                                     // biases start at zero
  }
  return p;
}

// Evaluate one network per car. brains: array of Float32Array (one per car, null = no driver).
// Writes (steer, pedal) per car into out (Float32Array 2n).
const H = new Float32Array(Math.max(...LAYERS)), H2 = new Float32Array(Math.max(...LAYERS));
export function act(brains, obs, out = new Float32Array(brains.length * 2)) {
  for (let i = 0; i < brains.length; i++) {
    const p = brains[i];
    if (!p) { out[2 * i] = 0; out[2 * i + 1] = 0; continue; }
    let inp = H, nxt = H2, o = 0;
    for (let q = 0; q < OBS_SIZE; q++) inp[q] = obs[i * OBS_SIZE + q];
    for (let l = 0; l < LAYERS.length - 1; l++) {
      const a = LAYERS[l], b = LAYERS[l + 1], bo = o + a * b;
      for (let u = 0; u < b; u++) nxt[u] = p[bo + u];
      for (let q = 0; q < a; q++) {
        const x = inp[q]; if (x === 0) continue;
        const row = o + q * b;
        for (let u = 0; u < b; u++) nxt[u] += x * p[row + u];
      }
      for (let u = 0; u < b; u++) nxt[u] = Math.tanh(nxt[u]);
      o = bo + b;
      [inp, nxt] = [nxt, inp];
    }
    out[2 * i] = inp[0]; out[2 * i + 1] = inp[1];
  }
  return out;
}

// Hidden activations of one driver (for the Brain view).
export function activations(p, x) {
  const acts = [Float32Array.from(x)];
  let inp = acts[0], o = 0;
  for (let l = 0; l < LAYERS.length - 1; l++) {
    const a = LAYERS[l], b = LAYERS[l + 1], bo = o + a * b, h = new Float32Array(b);
    for (let u = 0; u < b; u++) { let s = p[bo + u]; for (let q = 0; q < a; q++) s += inp[q] * p[o + q * b + u]; h[u] = Math.tanh(s); }
    acts.push(h); inp = h; o = bo + b;
  }
  return acts;
}
