// What a driver senses: the observation its neural network reads every decision (the networks
// themselves are in rl/ppo.js).

import {CAR as BASE, COMPOUNDS} from './config.js';
import {SETUP, N_SETUP} from './setup.js';

export const PREVIEW = [10, 20, 35, 55, 80, 110, 150, 200, 260, 300];   // metres ahead (centreline points)
// metres ahead where the driver is told, on each side, the track edge, the wall and the run-off surface
export const SIDE_PREVIEW = [0, 30, 80, 160, 300];
export const SIDE_FIELDS = ['edge_left', 'edge_right', 'wall_left', 'wall_right', 'runoff_left', 'runoff_right'];
// tightest corner (largest curvature) in each window ahead, metres
export const CORNER_WINDOWS = [[0, 50], [50, 100], [100, 175], [175, 300]];
// what the driver controls: steering (-1 right .. 1 left) and pedal (-1 full brake .. 1 full throttle; braking
// held at a standstill selects reverse, see physics.js)
export const ACTIONS = ['steer', 'pedal'];
export const N_ACT = ACTIONS.length;
// raceProgress: whether race_progress is filled in. Its scale differs between practice (distance / (episode
// time x 70 m/s)) and timed runs or races (share of the race distance), so a driver would read the same moment
// of a race differently in training and in a race; 0 until strategy needs it.
export const OBS_OPTS = {raceProgress: false};
export const N_OPP = 3;            // nearest opponents sensed
export const OPP_RANGE = 80;

export const OBS_LABELS = [
  'speed', 'lateral_speed', 'yaw_rate', 'steer_angle', 'reverse_gear', 'last_steer', 'last_pedal',
  'track_offset', 'edge_left', 'edge_right', 'room_left', 'room_right',
  'surface_front_left', 'surface_front_right', 'surface_rear_left', 'surface_rear_right',
  'heading_sin', 'heading_cos',
  ...PREVIEW.flatMap(d => [`preview${d}_x`, `preview${d}_y`]),
  ...SIDE_PREVIEW.flatMap(d => SIDE_FIELDS.map(f => `ahead${d}_${f}`)),
  'wear_front', 'wear_rear', 'temp_front', 'temp_rear', 'compound',
  'dmg_wing', 'dmg_floor', 'puncture', 'dmg_susp', 'dirty_air', 'slipstream',
  ...Array.from({length: N_OPP}, (_, k) => ['x', 'y', 'vx', 'vy', 'present'].map(f => `opp${k}_${f}`)).flat(),
  'race_progress', 'laps_to_pit',
  ...SETUP.map(g => `setup_${g.name}`),          // the driver knows which car it has been given
  ...CORNER_WINDOWS.map(([a, b]) => `corner${a}_${b}`),
];
export const OBS_SIZE = OBS_LABELS.length;

// The catalogue: every input a driver can be given. It starts with the inputs above (what a driver without a list
// of its own reads), then the car's spec and a short memory. A driver with a list (PPO.inputs, labels of this
// catalogue) reads only those, in that order. New inputs may only ever be added at the end, and none renamed:
// saved drivers name theirs.
const MASS0 = 800, CLF0 = BASE.clfBase + BASE.clfRange / 2, CLR0 = BASE.clrBase + BASE.clrRange / 2, CDA0 = BASE.cdaBase + (BASE.cdaFront + BASE.cdaRear) / 2;
export const CAR_LABELS = ['car_power', 'car_mass', 'car_grip', 'car_downforce_front', 'car_downforce_rear', 'car_drag', 'car_brakes', 'car_lock'];
// memory: these inputs as they were 1, 2 and 3 decisions (0.1 s each) ago; before that, or when nobody looked, as now
export const MEMORY_INPUTS = ['speed', 'lateral_speed', 'yaw_rate', 'steer_angle', 'track_offset', 'heading_sin', 'last_steer', 'last_pedal'];
export const MEMORY_LAGS = [1, 2, 3];
const MEMORY_TICKS = 2, MEM_AT = MEMORY_INPUTS.map(l => OBS_LABELS.indexOf(l)), MEM_SLOTS = Math.max(...MEMORY_LAGS) * MEMORY_TICKS + 1;
export const ALL_LABELS = [...OBS_LABELS, ...CAR_LABELS, ...MEMORY_LAGS.flatMap(g => MEMORY_INPUTS.map(l => `${l}_ago${g}`))];
export const ALL_SIZE = ALL_LABELS.length;
// Where a driver's inputs are in the catalogue (null for a driver without a list: the first OBS_SIZE).
export function inputIndex(labels) {
  if (!labels) return null;
  return Int32Array.from(labels, l => { const k = ALL_LABELS.indexOf(l); if (k < 0) throw new Error(`unknown input ${l}`); return k; });
}
// How wide a car's row of observations must be for these drivers: the whole catalogue as soon as one has a list.
export const obsWidth = drivers => drivers.some(d => d.inputs) ? ALL_SIZE : OBS_SIZE;

function extras(race, obs, S) {
  const c = race.c, n = race.n, tick = Math.round(race.t * 20), M = MEM_AT.length;
  const log = race.memory ??= {tick: new Int32Array(MEM_SLOTS).fill(-1), x: new Float32Array(MEM_SLOTS * n * M)}, now = tick % MEM_SLOTS;
  log.tick[now] = tick;
  for (let i = 0; i < n; i++) {
    const o = i * S, sp = c.spec[i], fw = c.frontWing[i], rw = c.rearWing[i];
    let k = o + OBS_SIZE;
    obs[k++] = sp.power / BASE.power; obs[k++] = sp.mass / MASS0; obs[k++] = sp.mu / BASE.mu;
    obs[k++] = (sp.clfBase + sp.clfRange * fw) / CLF0; obs[k++] = (sp.clrBase + sp.clrRange * rw) / CLR0;
    obs[k++] = (sp.cdaBase + sp.cdaFront * fw + sp.cdaRear * rw) / CDA0;
    obs[k++] = sp.maxBrakeForce / BASE.maxBrakeForce; obs[k++] = sp.maxSteer / BASE.maxSteer;
    for (let m = 0; m < M; m++) log.x[(now * n + i) * M + m] = obs[o + MEM_AT[m]];
    for (const g of MEMORY_LAGS) {
      const t = tick - g * MEMORY_TICKS, slot = t >= 0 && log.tick[t % MEM_SLOTS] === t ? t % MEM_SLOTS : now;
      for (let m = 0; m < M; m++) obs[k++] = log.x[(slot * n + i) * M + m];
    }
  }
}

const wrap = a => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };
const clip = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const fin = v => Number.isFinite(v) ? v : 0;

// Fill obs with every car's observation, a row per car: OBS_SIZE wide, or ALL_SIZE (the whole catalogue) if obs has room.
export function observe(race, obs = new Float32Array(race.n * OBS_SIZE)) {
  const c = race.c, tr = race.track, n = c.n, K = race.K, S = obs.length / n;
  const total = race.cfg.mode === 'laps' ? race.total : race.cfg.timeLimit * 70;
  const near = new Int32Array(N_OPP), nearD = new Float64Array(N_OPP);
  for (let i = 0; i < n; i++) {
    const o = i * S;
    let k = o;
    const cy = Math.cos(c.yaw[i]), sy = Math.sin(c.yaw[i]), hw = c.hw[i] || tr.halfWidth;
    obs[k++] = c.vx[i] / 90; obs[k++] = c.vy[i] / 10; obs[k++] = c.r[i] / 1.5;
    obs[k++] = c.delta[i] / c.spec[i].maxSteer; obs[k++] = c.reverse[i];
    obs[k++] = c.steer[i]; obs[k++] = c.pedal[i];          // its last requests, so it can steer smoothly (steerChangeCost)
    // where the car is across the track: offset, distance to each edge (negative = beyond it) and wall,
    // and the surface under each wheel (0 track or kerb, then 1/3 tarmac, 2/3 grass, 1 gravel run-off)
    obs[k++] = c.d[i] / hw; obs[k++] = (hw - c.d[i]) / 10; obs[k++] = (hw + c.d[i]) / 10;
    obs[k++] = (c.wallL[i] - c.d[i]) / 20; obs[k++] = (c.wallR[i] + c.d[i]) / 20;
    obs[k++] = c.surfFL[i] / 3; obs[k++] = c.surfFR[i] / 3; obs[k++] = c.surfRL[i] / 3; obs[k++] = c.surfRR[i] / 3;
    const he = wrap(c.yaw[i] - tr.heading[c.seg[i]]);
    obs[k++] = Math.sin(he); obs[k++] = Math.cos(he);
    // (tr.pointAt(s + d) without building an object: the segment by walking ahead, then the same sums)
    let js = c.seg[i];
    for (const d of PREVIEW) {
      let sd = (c.s[i] + d) % tr.length; if (sd < 0) sd += tr.length;
      js = tr.segAt(sd, js);
      const t = sd - tr.cum[js], dx = tr.px[js] + tr.tx[js] * t + tr.nx[js] * 0 - c.x[i], dy = tr.py[js] + tr.ty[js] * t + tr.ny[js] * 0 - c.y[i];
      obs[k++] = (dx * cy + dy * sy) / d; obs[k++] = (-dx * sy + dy * cy) / d;
    }
    // each side ahead, from the centreline: track edge, wall, run-off surface (0 tarmac, 0.5 grass, 1 gravel).
    // Today's tracks are symmetric, so the left and right edges are equal; walls and run-off differ.
    js = c.seg[i];
    for (const d of SIDE_PREVIEW) {
      const j = js = tr.segAt(c.s[i] + d, js);
      obs[k++] = tr.hw[j] / 10; obs[k++] = tr.hw[j] / 10;
      obs[k++] = tr.wallL[j] / 20; obs[k++] = tr.wallR[j] / 20;
      obs[k++] = tr.surfL[j] / 2; obs[k++] = tr.surfR[j] / 2;
    }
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
    obs[k++] = OBS_OPTS.raceProgress ? clip(race.progress[i] / total, 0, 1) : 0;
    obs[k++] = Math.min(race.lapsToPit(i), 5) / 5;
    const genes = race.genes[i];
    for (let g = 0; g < N_SETUP; g++) obs[k++] = genes[g] - 0.5;
    // corners ahead, on a square-root scale like corner speed: 1 = a 40 m radius bend, 2 = 10 m
    {
      // (at most two laps of segments: a position that is not a number must not stop the program)
      let j = c.seg[i], ahead = -(c.s[i] - tr.cum[j]), w = 0, mx = 0, guard = 2 * tr.n;
      if (!Number.isFinite(ahead)) ahead = 0;
      while (w < CORNER_WINDOWS.length) {
        if (--guard < 0) { obs[k++] = 0; w++; continue; }
        if (ahead >= CORNER_WINDOWS[w][1]) { obs[k++] = Math.min(3, Math.sqrt(mx * 40)); w++; mx = 0; continue; }
        if (ahead >= CORNER_WINDOWS[w][0]) mx = Math.max(mx, Math.abs(tr.curv[j]));
        ahead += tr.segLen[j]; j = (j + 1) % tr.n;
      }
    }
    for (let q = o; q < k; q++) obs[q] = fin(obs[q]);
  }
  if (S >= ALL_SIZE) extras(race, obs, S);
  return obs;
}
