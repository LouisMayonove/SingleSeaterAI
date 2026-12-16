// Imitation start: teach a brain to copy the hand-written autopilot before evolution begins.
//
// Behaviour cloning with DAgger: first the autopilot drives (with random steering nudges so it also
// shows how to recover from being off line) and every observation is recorded with the autopilot's
// steering and pedal; the network is fitted to those by gradient descent. Then the student drives
// itself, mixed with the autopilot less and less, and the autopilot labels the situations the
// student gets itself into, so it learns to recover from its own mistakes. Solo driving only:
// racing, tyres and strategy are left to evolution.

import {Race} from './race.js';
import {raceConfig} from './config.js';
import {Autopilot} from './bots.js';
import {LAYERS, N_PARAMS, OBS_SIZE, observe, act, initParams} from './brain.js';
import {reference, runRace, stageRaceConfig, trainConfig} from './evolution.js';
import {randomGenes, N_GENES} from './genetics.js';
import {Rng} from './rng.js';

export const IMITATION = {
  rounds: [1, 0.6, 0.3, 0],   // share of steps the autopilot drives in each data round
  episodes: 6,                // per round: 75 s trials of `cars` ghost cars on random tracks
  cars: 8, keepEvery: 2,      // record every other control step (20 Hz -> 10 Hz)
  epochs: 6, batch: 64, lr: 2e-3,
  // the exact braking point is hard for this small network to learn, so the student is taught to be
  // cautious: where the autopilot brakes, more pedal than it costs overWeight times as much as less. A driver that
  // brakes early survives, and evolution then learns to brake later; one that brakes late crashes.
  pedalWeight: 1, brakeWeight: 0, overWeight: 4,
  nudge: 0.35,                // size of the random steering nudges while the autopilot drives
};

// Fit params (Float32Array, brain layout) to (X, Y) by Adam on squared error. X: Float32Array
// rows * OBS_SIZE, Y: Float32Array rows * 2.
export function fit(params, X, Y, rows, rng, {epochs = 6, batch = 64, lr = 2e-3, pedalWeight = 1, brakeWeight = 0, overWeight = 1} = {}) {
  const L = LAYERS.length - 1, offs = [];
  let o = 0;
  for (let l = 0; l < L; l++) { offs.push(o); o += LAYERS[l] * LAYERS[l + 1] + LAYERS[l + 1]; }
  const w = Float64Array.from(params), g = new Float64Array(N_PARAMS), m = new Float64Array(N_PARAMS), v = new Float64Array(N_PARAMS);
  const acts = LAYERS.map(s => new Float64Array(s)), delta = LAYERS.map(s => new Float64Array(s));
  const order = Int32Array.from({length: rows}, (_, i) => i);
  let t = 0, loss = 0;
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = rows - 1; i > 0; i--) { const j = rng.int(0, i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    loss = 0;
    for (let b0 = 0; b0 < rows; b0 += batch) {
      const bn = Math.min(batch, rows - b0);
      g.fill(0);
      for (let q = b0; q < b0 + bn; q++) {
        const r = order[q];
        for (let k = 0; k < OBS_SIZE; k++) acts[0][k] = X[r * OBS_SIZE + k];
        for (let l = 0; l < L; l++) {                         // forward
          const a = LAYERS[l], bsz = LAYERS[l + 1], ow = offs[l], ob = ow + a * bsz, inp = acts[l], out = acts[l + 1];
          for (let u = 0; u < bsz; u++) out[u] = w[ob + u];
          for (let k = 0; k < a; k++) { const x = inp[k]; if (x === 0) continue; const row = ow + k * bsz; for (let u = 0; u < bsz; u++) out[u] += x * w[row + u]; }
          for (let u = 0; u < bsz; u++) out[u] = Math.tanh(out[u]);
        }
        const y = acts[L];
        for (let u = 0; u < 2; u++) {
          const t = Y[r * 2 + u], e = y[u] - t, wt = u === 0 ? 1 : (pedalWeight + (t < 0.5 ? brakeWeight : 0)) * (e > 0 && t < 0 ? overWeight : 1);
          loss += e * e; delta[L][u] = 2 * wt * e * (1 - y[u] * y[u]) / bn;
        }
        for (let l = L - 1; l >= 0; l--) {                    // backward
          const a = LAYERS[l], bsz = LAYERS[l + 1], ow = offs[l], ob = ow + a * bsz, inp = acts[l], d = delta[l + 1];
          for (let u = 0; u < bsz; u++) g[ob + u] += d[u];
          for (let k = 0; k < a; k++) {
            const x = inp[k], row = ow + k * bsz;
            let s = 0;
            for (let u = 0; u < bsz; u++) { g[row + u] += x * d[u]; s += w[row + u] * d[u]; }
            if (l > 0) delta[l][k] = s * (1 - x * x);
          }
        }
      }
      t++;
      const b1 = 0.9, b2 = 0.999, c1 = 1 - b1 ** t, c2 = 1 - b2 ** t;
      for (let p = 0; p < N_PARAMS; p++) {
        m[p] = b1 * m[p] + (1 - b1) * g[p]; v[p] = b2 * v[p] + (1 - b2) * g[p] * g[p];
        w[p] -= lr * (m[p] / c1) / (Math.sqrt(v[p] / c2) + 1e-8);
      }
    }
  }
  params.set(w);
  return loss / rows;
}

// Train one imitation brain. tracks: Track objects to practise on. Returns {brain, loss, rows}.
export function imitationBrain(tracks, seed = 1, opts = {}, onProgress = null) {
  const c = {...IMITATION, ...opts}, rng = new Rng(seed);
  const brain = initParams(rng);
  const cap = c.rounds.length * c.episodes * c.cars * Math.ceil(75 * 20 / c.keepEvery);
  const X = new Float32Array(cap * OBS_SIZE), Y = new Float32Array(cap * 2);
  let rows = 0, loss = 0;
  const rc = raceConfig({mode: 'time', timeLimit: 75, collisions: false, dirtyAir: false, tyreWear: 0, fuelKg: 0, pitstops: false, damageScale: 0,
    stuckTimeout: 1e9});   // stopped students stay on track, so they learn to get going again
  c.rounds.forEach((beta, round) => {
    for (let e = 0; e < c.episodes; e++) {
      const tr = tracks[rng.int(0, tracks.length)], n = c.cars;
      const genes = Array.from({length: n}, () => randomGenes(rng));
      const race = new Race(tr, n, 1, rc, {genes, seed: rng.int(0, 1e9), startFrac: rng.random()});
      const ap = new Autopilot(tr, n, {centre: true});
      const obs = new Float32Array(n * OBS_SIZE), mine = new Float32Array(2 * n), exec = new Float32Array(2 * n);
      const nudge = new Float64Array(n);
      for (let step = 0; ; step++) {
        observe(race, obs);
        const expert = ap.act(race);
        if (beta < 1) act(Array(n).fill(brain), obs, mine);
        for (let i = 0; i < n; i++) {
          if (step % c.keepEvery === 0 && race.c.active[i] && rows < cap) {
            X.set(obs.subarray(i * OBS_SIZE, (i + 1) * OBS_SIZE), rows * OBS_SIZE);
            Y[rows * 2] = expert[2 * i]; Y[rows * 2 + 1] = expert[2 * i + 1]; rows++;
          }
          nudge[i] = 0.95 * nudge[i] + (rng.random() < 0.03 ? rng.normal(0, c.nudge) : 0);
          const useExpert = rng.random() < beta;
          exec[2 * i] = Math.max(-1, Math.min(1, (useExpert ? expert[2 * i] : mine[2 * i]) + (useExpert ? nudge[i] : 0)));
          exec[2 * i + 1] = useExpert ? expert[2 * i + 1] : mine[2 * i + 1];
        }
        if (race.step(exec)) break;
      }
    }
    loss = fit(brain, X, Y, rows, rng, c);
    if (onProgress) onProgress({round, rows, loss});
  });
  return {brain, loss, rows};
}

// Stage-1 pace (with the wall penalty) of one brain from each of `starts` points round each track,
// with a middle-of-the-range car setup. Returns the list of paces.
export function benchmark(brain, tracks, starts = [0, 0.25, 0.5, 0.75]) {
  const cfg = trainConfig(), rc = stageRaceConfig('drive', cfg), out = [];
  for (const tr of tracks) for (const f of starts) {
    const race = runRace(new Race(tr, 1, 1, rc, {genes: [new Float32Array(N_GENES).fill(0.5)], startFrac: f}), [brain]);
    out.push(race.progress[0] / reference(tr, rc, f) - cfg.wallPenalty * race.c.wallImpact[0]);
  }
  return out;
}

// Pack brains for a JSON file (base64 of the Float32 bytes) and back.
export function packBrains(brains) {
  return brains.map(b => {
    const u8 = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  });
}
export function unpackBrains(list) {
  return list.map(s => {
    const bin = atob(s), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const b = new Float32Array(u8.buffer);
    if (b.length !== N_PARAMS) throw new Error(`imitation brain has ${b.length} parameters, the network has ${N_PARAMS}`);
    return b;
  });
}
