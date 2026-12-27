// Proximal Policy Optimisation (PPO) for continuous actions, in plain JavaScript (no dependencies,
// runs in browsers, workers and Node).
//
// A driver's mind is two small networks: the policy (observation -> mean steering and pedal, plus a
// learned amount of randomness per action) and the critic (observation -> how much reward to expect
// from here). Each update: drive with the current policy, compute for every decision how much better
// it turned out than the critic expected (the advantage, by GAE), then nudge the policy towards the
// better decisions, never too far in one update (the PPO clip).

import {Rng} from '../rng.js';
import {inputIndex, ALL_LABELS} from '../brain.js';
import {kernelModule, NetKernel} from './kernel.js';

const LOG2PI = Math.log(2 * Math.PI);

// A decision without exploration noise: the policy's mean action, clipped to [-1, 1], written to out[oo...].
// Exactly what act(..., true) gives, without the critic. ppo: a PPO, or a driver from driverFrom (pack.js).
export function greedyAction(ppo, obs, o, out, oo) {
  const mu = ppo.pi.forward(ppo.norm.apply(obs, ppo._x, o, 0));
  for (let j = 0; j < ppo.pi.sizes.at(-1); j++) out[oo + j] = Math.max(-1, Math.min(1, mu[j]));
}

// ---------------------------------------------------------------- a fully connected tanh network
// Parameters: one Float64Array, per layer W[in][out] row-major then the biases. Linear output.
export class MLP {
  constructor(sizes, rng, outScale = 1) {
    this.sizes = sizes;
    this.offs = [];
    let o = 0;
    for (let l = 0; l < sizes.length - 1; l++) { this.offs.push(o); o += sizes[l] * sizes[l + 1] + sizes[l + 1]; }
    this.n = o;
    this.p = new Float64Array(o);
    if (rng) for (let l = 0; l < sizes.length - 1; l++) {
      const a = sizes[l], b = sizes[l + 1], s = (l === sizes.length - 2 ? outScale : Math.SQRT2) / Math.sqrt(a);
      for (let q = 0; q < a * b; q++) this.p[this.offs[l] + q] = rng.normal(0, s);
    }
    this.acts = sizes.map(s => new Float64Array(s));
    this.deltas = sizes.map(s => new Float64Array(s));
  }
  // x: array-like of sizes[0], read from x[xo...]. Returns the output layer (reused buffer).
  forward(x, xo = 0) {
    const S = this.sizes, L = S.length - 1, p = this.p, A = this.acts;
    for (let k = 0; k < S[0]; k++) A[0][k] = x[xo + k];
    for (let l = 0; l < L; l++) {
      const a = S[l], b = S[l + 1], ow = this.offs[l], ob = ow + a * b, inp = A[l], out = A[l + 1];
      for (let u = 0; u < b; u++) out[u] = p[ob + u];
      for (let k = 0; k < a; k++) { const v = inp[k]; if (v === 0) continue; const row = ow + k * b; for (let u = 0; u < b; u++) out[u] += v * p[row + u]; }
      if (l < L - 1) for (let u = 0; u < b; u++) out[u] = Math.tanh(out[u]);
    }
    return A[L];
  }
  // After forward(): add d(loss)/d(params) to grad, given d(loss)/d(output).
  backward(dOut, grad) {
    const S = this.sizes, L = S.length - 1, p = this.p, A = this.acts, D = this.deltas;
    for (let u = 0; u < S[L]; u++) D[L][u] = dOut[u];
    for (let l = L - 1; l >= 0; l--) {
      const a = S[l], b = S[l + 1], ow = this.offs[l], ob = ow + a * b, inp = A[l], d = D[l + 1];
      for (let u = 0; u < b; u++) grad[ob + u] += d[u];
      for (let k = 0; k < a; k++) {
        const v = inp[k], row = ow + k * b;
        let s = 0;
        for (let u = 0; u < b; u++) { grad[row + u] += v * d[u]; s += p[row + u] * d[u]; }
        if (l > 0) D[l][k] = s * (1 - v * v);
      }
    }
  }

  // The same two passes over a whole minibatch at once: the learning update's hot loop. The rows of X
  // (each S wide) listed in `rows` go in, and the result is bit-for-bit what forward/backward give one
  // row at a time, because every sum adds the same terms in the same order (a skipped term is an exact
  // zero). Only the memory traffic changes: sums run in local variables, four at a time, over arrays
  // read in order (weights and gradient inputs transposed first), and inputs that are zero in the
  // whole batch (unused ones, about 30 of 103) are skipped. About 2-3 times faster.
  // forwardBatch returns the output layer, rows x out (reused buffer).
  forwardBatch(X, rows, S) { return kernelModule() ? this.forwardWasm(X, rows, S) : this.forwardBatchJs(X, rows, S); }
  // After forwardBatch(): add d(loss)/d(params), summed over the bn rows, to grad. dOut: rows x out.
  backwardBatch(dOut, grad, bn) { if (kernelModule()) this.backwardWasm(dOut, grad, bn); else this.backwardBatchJs(dOut, grad, bn); }

  // The two passes on WebAssembly SIMD (kernel.js): the same sums in the same order again, side by side.
  forwardWasm(X, rows, S) {
    const Z = this.sizes, L = Z.length - 1, p = this.p, bn = rows.length, a0 = Z[0];
    if (!this.k || this.k.cap < bn) this.k = new NetKernel(Z, bn);
    const K = this.k, cols = K.cols;
    let nc = 0;                                                // first-layer inputs that are not zero in every row
    for (let k = 0; k < a0; k++) for (let r = 0; r < bn; r++) if (X[rows[r] * S + k] !== 0) { cols[nc++] = k; break; }
    K.nc = nc;
    const A0 = K.A[0].v;
    for (let r = 0, q = 0; r < bn; r++) { const xo = rows[r] * S; for (let c = 0; c < nc; c++) A0[q++] = X[xo + cols[c]]; }
    for (let l = 0; l < L; l++) {
      const a = Z[l], b = Z[l + 1], ow = this.offs[l], ob = ow + a * b, n = l ? a : nc, W = K.W[l].v, out = K.A[l + 1].v, end = bn * b;
      if (l || nc === a0) W.set(p.subarray(ow, ob));
      else for (let c = 0, q = 0; c < nc; c++) for (let u = 0, o = ow + cols[c] * b; u < b; u++) W[q++] = p[o++];
      for (let q = 0; q < end;) for (let u = 0; u < b; u++) out[q++] = p[ob + u];
      K.gemm(K.A[l].at, n * 8, 8, K.W[l].at, b * 8, K.A[l + 1].at, b * 8, bn, n, b);
      if (l < L - 1) for (let q = 0; q < end; q++) out[q] = Math.tanh(out[q]);
    }
    return K.A[L].v;
  }
  backwardWasm(dOut, grad, bn) {
    const Z = this.sizes, L = Z.length - 1, K = this.k, cols = K.cols, G = K.G.v;
    K.D[L].v.set(dOut.subarray(0, bn * Z[L]));
    for (let l = L - 1; l >= 0; l--) {
      const a = Z[l], b = Z[l + 1], ow = this.offs[l], ob = ow + a * b, n = l ? a : K.nc, d = K.D[l + 1].v, nb = n * b;
      for (let r = 0, q = 0; r < bn; r++) for (let u = 0; u < b; u++) grad[ob + u] += d[q++];
      if (l) G.set(grad.subarray(ow, ob)); else for (let c = 0, q = 0; c < n; c++) for (let u = 0, o = ow + cols[c] * b; u < b; u++) G[q++] = grad[o++];
      for (let r = 0; r < bn; r += 32) K.gemm(K.A[l].at + r * n * 8, 8, n * 8, K.D[l + 1].at + r * b * 8, b * 8, K.G.at, b * 8, n, Math.min(32, bn - r), b);   // 32 rows at a time: they stay in the fastest cache
      if (l) grad.set(G.subarray(0, nb), ow); else for (let c = 0, q = 0; c < n; c++) for (let u = 0, o = ow + cols[c] * b; u < b; u++) grad[o++] = G[q++];
      if (l === 0) continue;                                   // no deltas needed for the inputs
      const T = K.T.v, W = K.W[l].v, dIn = K.D[l].v, inp = K.A[l].v, end = bn * a;
      for (let k = 0, q = 0; k < a; k++) for (let u = 0; u < b; u++) T[u * a + k] = W[q++];
      dIn.fill(0, 0, end);
      K.gemm(K.D[l + 1].at, b * 8, 8, K.T.at, a * 8, K.D[l].at, a * 8, bn, b, a);
      for (let q = 0; q < end; q++) { const v = inp[q]; dIn[q] *= 1 - v * v; }
    }
  }

  // The same in plain JavaScript, where WebAssembly SIMD is missing.
  forwardBatchJs(X, rows, S) {
    const Z = this.sizes, L = Z.length - 1, p = this.p, bn = rows.length, a0 = Z[0];
    if (!this.bA || this.bCap < bn) {
      const big = Math.max(...Z);
      this.bCap = bn;
      this.bA = Z.map(s => new Float64Array(bn * s)); this.bD = Z.map(s => new Float64Array(bn * s));
      this.bT1 = new Float64Array(big * bn); this.bT2 = new Float64Array(big * bn);
      this.bWT = Z.slice(1).map((b, l) => new Float64Array(Z[l] * b));
      this.bCols = new Int32Array(big); this.bAll = Int32Array.from({length: big}, (_, k) => k);
    }
    const A = this.bA, A0 = A[0];
    for (let r = 0; r < bn; r++) { const xo = rows[r] * S, ro = r * a0; for (let k = 0; k < a0; k++) A0[ro + k] = X[xo + k]; }
    let nc = 0;                                                // first-layer inputs that are not zero in every row
    for (let k = 0; k < a0; k++) { for (let r = 0; r < bn; r++) if (A0[r * a0 + k] !== 0) { this.bCols[nc++] = k; break; } }
    this.bNc = nc;
    for (let l = 0; l < L; l++) {
      const a = Z[l], b = Z[l + 1], ow = this.offs[l], ob = ow + a * b, inp = A[l], out = A[l + 1], act = l < L - 1, wt = this.bWT[l];
      const cols = l === 0 ? this.bCols : this.bAll, n = l === 0 ? nc : a;
      for (let k = 0; k < a; k++) for (let u = 0; u < b; u++) wt[u * a + k] = p[ow + k * b + u];
      let r = 0;
      for (; r + 4 <= bn; r += 4) {
        const i0 = r * a, i1 = i0 + a, i2 = i1 + a, i3 = i2 + a;
        for (let u = 0; u < b; u++) {
          const wo = u * a;
          let s0 = p[ob + u], s1 = s0, s2 = s0, s3 = s0;
          for (let c = 0; c < n; c++) { const k = cols[c], w = wt[wo + k]; s0 += inp[i0 + k] * w; s1 += inp[i1 + k] * w; s2 += inp[i2 + k] * w; s3 += inp[i3 + k] * w; }
          if (act) { s0 = Math.tanh(s0); s1 = Math.tanh(s1); s2 = Math.tanh(s2); s3 = Math.tanh(s3); }
          out[r * b + u] = s0; out[(r + 1) * b + u] = s1; out[(r + 2) * b + u] = s2; out[(r + 3) * b + u] = s3;
        }
      }
      for (; r < bn; r++) {
        const i0 = r * a;
        for (let u = 0; u < b; u++) {
          const wo = u * a;
          let s0 = p[ob + u];
          for (let c = 0; c < n; c++) { const k = cols[c]; s0 += inp[i0 + k] * wt[wo + k]; }
          out[r * b + u] = act ? Math.tanh(s0) : s0;
        }
      }
    }
    return A[L];
  }
  backwardBatchJs(dOut, grad, bn) {
    const Z = this.sizes, L = Z.length - 1, p = this.p, A = this.bA, D = this.bD, inT = this.bT1, dT = this.bT2;
    D[L].set(dOut.subarray(0, bn * Z[L]));
    for (let l = L - 1; l >= 0; l--) {
      const a = Z[l], b = Z[l + 1], ow = this.offs[l], ob = ow + a * b, inp = A[l], d = D[l + 1], dIn = D[l];
      const cols = l === 0 ? this.bCols : this.bAll, n = l === 0 ? this.bNc : a;
      for (let r = 0; r < bn; r++) for (let u = 0; u < b; u++) dT[u * bn + r] = d[r * b + u];
      for (let c = 0; c < n; c++) { const k = cols[c]; for (let r = 0; r < bn; r++) inT[k * bn + r] = inp[r * a + k]; }
      for (let u = 0; u < b; u++) { const o = u * bn; let g = grad[ob + u]; for (let r = 0; r < bn; r++) g += dT[o + r]; grad[ob + u] = g; }
      for (let c = 0; c < n; c++) {                            // weights: grad[k][u] += sum over rows of input k x delta u
        const k = cols[c], io = k * bn, row = ow + k * b;
        let u = 0;
        for (; u + 4 <= b; u += 4) {
          const o0 = u * bn, o1 = o0 + bn, o2 = o1 + bn, o3 = o2 + bn;
          let g0 = grad[row + u], g1 = grad[row + u + 1], g2 = grad[row + u + 2], g3 = grad[row + u + 3];
          for (let r = 0; r < bn; r++) { const v = inT[io + r]; g0 += v * dT[o0 + r]; g1 += v * dT[o1 + r]; g2 += v * dT[o2 + r]; g3 += v * dT[o3 + r]; }
          grad[row + u] = g0; grad[row + u + 1] = g1; grad[row + u + 2] = g2; grad[row + u + 3] = g3;
        }
        for (; u < b; u++) { const o = u * bn; let g = grad[row + u]; for (let r = 0; r < bn; r++) g += inT[io + r] * dT[o + r]; grad[row + u] = g; }
      }
      if (l === 0) continue;                                   // no deltas needed for the inputs
      let r = 0;
      for (; r + 4 <= bn; r += 4) {
        const d0 = r * b, d1 = d0 + b, d2 = d1 + b, d3 = d2 + b;
        for (let k = 0; k < a; k++) {
          const row = ow + k * b;
          let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
          for (let u = 0; u < b; u++) { const w = p[row + u]; s0 += w * d[d0 + u]; s1 += w * d[d1 + u]; s2 += w * d[d2 + u]; s3 += w * d[d3 + u]; }
          const v0 = inp[r * a + k], v1 = inp[(r + 1) * a + k], v2 = inp[(r + 2) * a + k], v3 = inp[(r + 3) * a + k];
          dIn[r * a + k] = s0 * (1 - v0 * v0); dIn[(r + 1) * a + k] = s1 * (1 - v1 * v1);
          dIn[(r + 2) * a + k] = s2 * (1 - v2 * v2); dIn[(r + 3) * a + k] = s3 * (1 - v3 * v3);
        }
      }
      for (; r < bn; r++) {
        const d0 = r * b;
        for (let k = 0; k < a; k++) {
          const row = ow + k * b;
          let s0 = 0;
          for (let u = 0; u < b; u++) s0 += p[row + u] * d[d0 + u];
          const v = inp[r * a + k];
          dIn[r * a + k] = s0 * (1 - v * v);
        }
      }
    }
  }
}

export class Adam {
  constructor(n, lr) { this.m = new Float64Array(n); this.v = new Float64Array(n); this.t = 0; this.lr = lr; }
  step(p, g, lr = this.lr) {
    this.t++;
    const b1 = 0.9, b2 = 0.999, c1 = 1 - b1 ** this.t, c2 = 1 - b2 ** this.t, m = this.m, v = this.v;
    for (let i = 0; i < p.length; i++) {
      const mi = m[i] = b1 * m[i] + (1 - b1) * g[i], vi = v[i] = b2 * v[i] + (1 - b2) * g[i] * g[i];
      p[i] -= lr * (mi / c1) / (Math.sqrt(vi / c2) + 1e-8);
    }
  }
}

// Running mean and variance of the observations, so every input reaches the networks at a similar
// scale whatever its units.
export class RunningNorm {
  // counts: samples per input. An input that varies for the first time (rivals, dirty air or damage, met
  // after thousands of rounds of zeros) restarts its statistics from that batch, instead of having its
  // variance diluted by every earlier sample (which kept its scale tiny for hundreds of rounds).
  // pick: which columns of a raw row are this driver's inputs (null: the first n)
  constructor(n, pick = null) { this.n = n; this.pick = pick; this.mean = new Float64Array(n); this.var = new Float64Array(n).fill(1); this.count = 1e-4; this.counts = new Float64Array(n).fill(1e-4); }
  update(X, rows, S = this.n, packed = false) {                // S: width of a row of X; packed: its rows hold this driver's inputs only
    const n = this.n, at = (packed ? null : this.pick) ?? Int32Array.from({length: n}, (_, k) => k), bm = new Float64Array(n), bv = new Float64Array(n);
    for (let r = 0; r < rows; r++) for (let k = 0; k < n; k++) bm[k] += X[r * S + at[k]] / rows;
    for (let r = 0; r < rows; r++) for (let k = 0; k < n; k++) { const d = X[r * S + at[k]] - bm[k]; bv[k] += d * d / rows; }
    for (let k = 0; k < n; k++) {
      const c = this.counts[k];
      if (this.var[k] < UNSEEN_VAR && bv[k] >= UNSEEN_VAR) { this.mean[k] = bm[k]; this.var[k] = bv[k]; this.counts[k] = rows; continue; }
      const tot = c + rows, d = bm[k] - this.mean[k];
      this.mean[k] += d * rows / tot;
      this.var[k] = (this.var[k] * c + bv[k] * rows + d * d * c * rows / tot) / tot;
      this.counts[k] = tot;
    }
    this.count += rows;
  }
  // An input that has never varied (variance under UNSEEN_VAR: rivals, dirty air or damage before a driver
  // has met them) passes through unscaled rather than divided by almost nothing, which would send its first
  // non-zero value to the +-5 limit. Inputs are built to be about unit scale (brain.js).
  apply(x, out, xo = 0, oo = 0) {
    const at = this.pick;
    for (let k = 0; k < this.n; k++) {
      const v = this.var[k], sd = v < UNSEEN_VAR ? 1 : Math.sqrt(v + 1e-8);
      out[oo + k] = Math.max(-5, Math.min(5, (x[xo + (at ? at[k] : k)] - this.mean[k]) / sd));
    }
    return out;
  }
  // apply() to n packed rows (this driver's inputs only) of X from row i0, the scales worked out once
  applyMany(X, i0, n, out) {
    const S = this.n, mean = this.mean, sd = Float64Array.from(this.var, v => v < UNSEEN_VAR ? 1 : Math.sqrt(v + 1e-8));
    for (let r = 0, q = 0, x = i0 * S; r < n; r++) for (let k = 0; k < S; k++) out[q++] = Math.max(-5, Math.min(5, (X[x++] - mean[k]) / sd[k]));
    return out;
  }
  unseen() { return [...this.var.keys()].filter(k => this.var[k] < UNSEEN_VAR); }
}
export const UNSEEN_VAR = 1e-6;

export const PPO_DEFAULTS = {
  hidden: [64, 64], vfHidden: null, lr: 3e-4,           // vfHidden: the critic's hidden layers (null: same as the policy's)
  gamma: 0.99, lam: 0.95, clip: 0.2, epochs: 6, minibatch: 256,
  entCoef: 0, vfCoef: 0.5, maxGradNorm: 0.5, logStdInit: -0.5, logStdMin: -3, targetKL: 0.03,
  // klK3: KL estimate (r - 1) - log r, checked per minibatch;
  // retNorm: rewards divided by a running sd of the discounted return; muBound: pulls policy means back into
  // [-1, 1] (a mean past the clip no longer explores).
  klK3: true, retNorm: false, muBound: 0,
  // logStdMinEnd: the noise floor falls from logStdMin to this between updates logStdMinFrom and logStdMinTo (null: fixed)
  logStdMinEnd: null, logStdMinFrom: 0, logStdMinTo: 1,
};

const ALL_NAMES = n => ALL_LABELS.slice(0, n);
const NEAR = 0.3;   // a new layer passes values on through tanh(NEAR x) / NEAR, nearly a straight line

// net enlarged to `sizes` (see PPO.upgrade), with its optimiser's memory; extra: parameters after the network's (log sd).
function growNet(net, sizes, opt, rng, extra = 0) {
  let S = net.sizes.slice(), p = net.p, m = opt.m, v = opt.v;
  if (sizes.length < S.length || sizes.some((s, l) => l < S.length - 1 && s < S[l])) throw new Error(`a network cannot shrink: ${S} to ${sizes}`);
  const avg = Float64Array.from(v).reduce((a, b) => a + b, 0) / v.length, tail = a => a.subarray(a.length - extra);
  while (S.length < sizes.length) {                            // a layer that passes on the last one's values, before the output
    const L = S.length - 1, a = S[L - 1], out = S[L], linear = L === 1, w = linear ? out : a, N = [...S.slice(0, L), w, out], q = new MLP(N, null);
    if (w > sizes[L]) throw new Error(`the new layer needs at least ${w} neurons`);
    const from = q.offs[L - 1], A = q.offs[L - 1], B = q.offs[L], qm = new Float64Array(q.n + extra), qv = new Float64Array(q.n + extra).fill(avg);
    q.p.set(p.subarray(0, from)); qm.set(m.subarray(0, from)); qv.set(v.subarray(0, from));
    if (linear) { for (let i = 0; i < a * out + out; i++) q.p[A + i] = NEAR * p[from + i]; for (let u = 0; u < out; u++) q.p[B + u * out + u] = 1 / NEAR; }
    else { for (let k = 0; k < a; k++) q.p[A + k * w + k] = NEAR; for (let i = 0; i < a * out; i++) q.p[B + i] = p[from + i] / NEAR; for (let u = 0; u < out; u++) q.p[B + a * out + u] = p[from + a * out + u]; }
    if (extra) { tail(qm).set(tail(m)); tail(qv).set(tail(v)); }
    S = N; p = q.p; m = qm; v = qv;
  }
  const src = new MLP(S, null), q = new MLP(sizes, rng, Math.SQRT2), qm = new Float64Array(q.n + extra), qv = new Float64Array(q.n + extra).fill(avg);
  for (let l = 0; l < sizes.length - 1; l++) {
    const a0 = S[l], b0 = S[l + 1], a1 = sizes[l], b1 = sizes[l + 1];
    for (let k = 0; k <= a1; k++) for (let u = 0; u < b1; u++) {     // k = a1: the biases
      const to = q.offs[l] + k * b1 + u, at = u < b0 && (k < a0 || k === a1) ? src.offs[l] + (k === a1 ? a0 : k) * b0 + u : -1;
      if (at >= 0) { q.p[to] = p[at]; qm[to] = m[at]; qv[to] = v[at]; } else if (u < b0) q.p[to] = 0;
    }
  }
  if (extra) { tail(qm).set(tail(m)); tail(qv).set(tail(v)); }
  return {net: q, opt: {m: qm, v: qv, t: opt.t}};
}

export class PPO {
  constructor(obsSize, actSize, opts = {}, seed = 1) {
    const {inputs = null, ...rest} = opts;                     // inputs: labels of brain.js's catalogue (null: the first obsSize)
    this.cfg = {...PPO_DEFAULTS, ...rest};
    const c = this.cfg, rng = this.rng = new Rng(seed);
    if (inputs) obsSize = inputs.length;
    this.inputs = inputs ? [...inputs] : null;
    this.obsSize = obsSize; this.actSize = actSize;
    this.pi = new MLP([obsSize, ...c.hidden, actSize], rng, 0.01);
    this.vf = new MLP([obsSize, ...(c.vfHidden ?? c.hidden), 1], rng, 1);
    this.logStd = new Float64Array(actSize).fill(c.logStdInit);
    this.norm = new RunningNorm(obsSize, inputIndex(this.inputs));
    this.optPi = new Adam(this.pi.n + actSize, c.lr);
    this.optV = new Adam(this.vf.n, c.lr);
    this.updates = 0;
    this._x = new Float64Array(obsSize);
  }
  // Set to zero the first-layer weights (policy and critic) of every input this driver has never seen
  // vary: they were never trained, so they are still random. Before a driver first meets something new
  // (rival cars), so it starts by ignoring it and learns how to react. Returns the inputs cleared.
  clearUnseenInputs() {
    const ks = this.norm.unseen();
    for (const net of [this.pi, this.vf]) { const b = net.sizes[1]; for (const k of ks) net.p.fill(0, k * b, (k + 1) * b); }
    return ks;
  }
  // One decision. raw: observation (read from raw[ro...]). Writes the normalised observation to
  // xn[xo...] if given. Returns {a (sampled, unclipped), mu, logp, v}.
  act(raw, ro = 0, xn = null, xo = 0, deterministic = false) {
    const x = this.norm.apply(raw, this._x, ro, 0);
    if (xn) xn.set(x, xo);
    const mu = Float64Array.from(this.pi.forward(x)), v = this.vf.forward(x)[0];
    const a = new Float64Array(this.actSize);
    let logp = 0;
    for (let j = 0; j < this.actSize; j++) {
      const std = Math.exp(this.logStd[j]), e = deterministic ? 0 : this.rng.normal(0, 1);
      a[j] = mu[j] + std * e;
      logp += -0.5 * e * e - this.logStd[j] - 0.5 * LOG2PI;
    }
    return {a, mu, logp, v};
  }
  // act() for the n observations in rows i0 .. i0 + n - 1 of raw (each obsSize wide), the networks run as one
  // batch: the same numbers as n calls of act() in turn (the same sums in the same order, the same noise draws in
  // the same order), without their allocations. Writes per row the normalised observation to X, the sampled
  // action (unclipped) to A, and the log probability and value to LOGP and V.
  // raw's rows are W wide (more than the driver's inputs when it has a list of its own); packed: they hold those only.
  actMany(raw, X, i0, n, A, LOGP, V, W = this.obsSize, packed = false) {
    const S = this.obsSize, M = this.actSize;
    if (this._rowsN !== n) { this._xb = new Float64Array(n * S); this._rows = Int32Array.from({length: n}, (_, r) => r); this._rowsN = n; }
    const xb = this._xb;
    if (packed) this.norm.applyMany(raw, i0, n, xb); else for (let r = 0; r < n; r++) this.norm.apply(raw, xb, (i0 + r) * W, r * S);
    X.set(xb, i0 * S);
    const STD = this.logStd.map(Math.exp), MU = this.pi.forwardBatch(xb, this._rows, S), VV = this.vf.forwardBatch(xb, this._rows, S);
    for (let r = 0; r < n; r++) {
      const i = i0 + r;
      let logp = 0;
      for (let j = 0; j < M; j++) {
        const std = STD[j], e = this.rng.normal(0, 1);
        A[i * M + j] = MU[r * M + j] + std * e;
        logp += -0.5 * e * e - this.logStd[j] - 0.5 * LOG2PI;
      }
      LOGP[i] = logp; V[i] = VV[r];
    }
  }
  // retNorm: updates the running variance of the discounted return with this round's rewards R (rows t * Ne + e)
  // and returns its sd, by which the rewards are divided.
  returnScale(R, DONE, steps, Ne) {
    const g = this.cfg.gamma, G = new Float64Array(Ne), st = this.ret ??= {var: 0, count: 0};
    let q = 0;
    for (let t = 0; t < steps; t++) for (let e = 0; e < Ne; e++) {
      const i = t * Ne + e;
      G[e] = g * G[e] + R[i]; q += G[e] * G[e];
      if (DONE[i]) G[e] = 0;
    }
    const m = q / (steps * Ne);
    const old = Math.min(st.count, 1e6), tot = old + steps * Ne;     // capped: follows reward changes between phases
    st.var = (st.var * old + m * steps * Ne) / tot; st.count = tot;
    return Math.sqrt(st.var) + 1e-8;
  }
  // the noise floor (log) at this update
  stdFloor() {
    const c = this.cfg;
    if (c.logStdMinEnd == null) return c.logStdMin;
    const f = Math.min(1, Math.max(0, (this.updates - c.logStdMinFrom) / Math.max(1, c.logStdMinTo - c.logStdMinFrom)));
    return c.logStdMin + (c.logStdMinEnd - c.logStdMin) * f;
  }
  // An upgrade: larger hidden layers, more hidden layers and/or more inputs, without losing what was learned. New
  // neurons and inputs start with no influence on what follows them, so the driver acts exactly as before (within
  // about 1% when a layer is added) and training puts them to use. hidden: the policy's new layer sizes, none
  // smaller than today's; inputs: labels, today's included; vfHidden: the critic's. The critic grows with new inputs.
  // explore: raise the exploration noise to at least this (log sd): for a driver whose car or tracks change a lot;
  // relearnScale: how many samples of input statistics to keep, so the scaling follows the new car (null: all).
  upgrade({hidden = this.cfg.hidden, vfHidden = null, inputs = null, explore = null, relearnScale = null} = {}) {
    const old = this.norm, before = this.obsSize;
    const names = inputs && [...(this.inputs ?? ALL_NAMES(before)), ...inputs.filter(l => !(this.inputs ?? ALL_NAMES(before)).includes(l))];
    if (names) {
      this.inputs = names; this.obsSize = names.length; this._x = new Float64Array(names.length); this._rowsN = 0;
      const nm = this.norm = new RunningNorm(names.length, inputIndex(names));
      for (const k of ['mean', 'var', 'counts']) nm[k].set(old[k]);
      nm.count = old.count;
    }
    const M = this.actSize, vh = vfHidden ?? this.cfg.vfHidden ?? this.cfg.hidden, lr = this.cfg.lr;
    const pi = growNet(this.pi, [this.obsSize, ...hidden, M], this.optPi, this.rng, M), vf = growNet(this.vf, [this.obsSize, ...vh, 1], this.optV, this.rng);
    this.pi = pi.net; this.optPi = Object.assign(new Adam(pi.net.n + M, lr), pi.opt);
    this.vf = vf.net; this.optV = Object.assign(new Adam(vf.net.n, lr), vf.opt);
    this.cfg = {...this.cfg, hidden: [...hidden], vfHidden: [...vh]};
    if (explore != null) for (let j = 0; j < M; j++) this.logStd[j] = Math.max(this.logStd[j], explore);
    if (relearnScale != null) for (let k = 0; k < this.obsSize; k++) this.norm.counts[k] = Math.min(this.norm.counts[k], relearnScale);
    return this;
  }
  value(raw, ro = 0) { return this.vf.forward(this.norm.apply(raw, this._x, ro, 0))[0]; }

  // An upgrade of the policy's size by copying: a new network of `hidden` layers is taught to do what today's does on the
  // rows of X (normalised observations, see lessons() in rollout.js), then takes its place. Unlike upgrade(), every
  // neuron takes part from the start. The critic, the noise and the input scaling stay. Returns the copy's mean error.
  copyInto(hidden, X, {epochs = 30, lr = 2e-3} = {}) {
    const S = this.obsSize, M = this.actSize, n = X.length / S, bs = this.cfg.minibatch, rng = this.rng, old = this.pi, all = Int32Array.from({length: n}, (_, i) => i);
    const Y = new Float64Array(n * M);
    for (let b0 = 0; b0 < n; b0 += bs) { const rows = all.subarray(b0, Math.min(n, b0 + bs)); Y.set(old.forwardBatch(X, rows, S).subarray(0, rows.length * M), b0 * M); }
    const net = new MLP([S, ...hidden, M], rng, 0.1), opt = new Adam(net.n, lr), g = new Float64Array(net.n), d = new Float64Array(bs * M);
    const steps = epochs * Math.ceil(n / bs); let k = 0, err = 0;
    for (let ep = 0; ep < epochs; ep++) {
      for (let i = n - 1; i > 0; i--) { const j = rng.int(0, i + 1), a = all[i]; all[i] = all[j]; all[j] = a; }
      err = 0;
      for (let b0 = 0; b0 < n; b0 += bs) {
        const rows = all.subarray(b0, Math.min(n, b0 + bs)), bn = rows.length, out = net.forwardBatch(X, rows, S);
        for (let q = 0; q < bn; q++) for (let j = 0; j < M; j++) { const e = out[q * M + j] - Y[rows[q] * M + j]; err += Math.abs(e) / (n * M); d[q * M + j] = e / bn; }
        g.fill(0); net.backwardBatch(d, g, bn); opt.step(net.p, g, lr * (1 - k++ / steps));
      }
    }
    this.pi = net; this.optPi = new Adam(net.n + M, this.cfg.lr); this.cfg = {...this.cfg, hidden: [...hidden]};
    return err;
  }
  // buf: {X (normalised obs), A (actions), LOGP, ADV, RET, rows}. Returns training statistics.
  update(buf) {
    const c = this.cfg, n = buf.rows, S = this.obsSize, M = this.actSize, nPi = this.pi.n;
    const gPi = new Float64Array(nPi + M), gV = new Float64Array(this.vf.n), dMu = new Float64Array(c.minibatch * M), dV = new Float64Array(c.minibatch), LS = new Float64Array(M), STD = new Float64Array(M), both = new Float64Array(nPi + M);
    const order = Int32Array.from({length: n}, (_, i) => i), rng = this.rng;
    let piLoss = 0, vLoss = 0, kl = 0, clipFrac = 0, count = 0, stopped = false, epochsRun = 0;
    for (let ep = 0; ep < c.epochs && !stopped; ep++) {
      epochsRun++;
      for (let i = n - 1; i > 0; i--) { const j = rng.int(0, i + 1), a = order[i]; order[i] = order[j]; order[j] = a; }
      let epKl = 0, epCount = 0;
      for (let b0 = 0; b0 < n; b0 += c.minibatch) {
        const rows = order.subarray(b0, Math.min(n, b0 + c.minibatch)), bn = rows.length;
        let am = 0, as = 0;                                      // advantage normalisation per minibatch
        for (const r of rows) am += buf.ADV[r] / bn;
        for (const r of rows) as += (buf.ADV[r] - am) ** 2 / bn;
        as = Math.sqrt(as) + 1e-8;
        gPi.fill(0); gV.fill(0);
        for (let j = 0; j < M; j++) { LS[j] = this.logStd[j]; STD[j] = Math.exp(LS[j]); }
        const MU = this.pi.forwardBatch(buf.X, rows, S);
        for (let q = 0; q < bn; q++) {
          const r = rows[q];
          let logp = 0;
          for (let j = 0; j < M; j++) { const z = (buf.A[r * M + j] - MU[q * M + j]) / STD[j]; logp += -0.5 * z * z - LS[j] - 0.5 * LOG2PI; }
          const adv = (buf.ADV[r] - am) / as, ratio = Math.exp(logp - buf.LOGP[r]);
          const clipped = (adv > 0 && ratio > 1 + c.clip) || (adv < 0 && ratio < 1 - c.clip);
          piLoss -= Math.min(ratio * adv, Math.max(1 - c.clip, Math.min(1 + c.clip, ratio)) * adv) / n;
          const lr = logp - buf.LOGP[r], k = c.klK3 ? Math.expm1(lr) - lr : -lr;
          kl += k / n; epKl += k; epCount++;
          if (clipped) clipFrac += 1 / n;
          const dLogp = clipped ? 0 : -ratio * adv / bn;       // d(policy loss)/d(log prob)
          for (let j = 0; j < M; j++) {
            const std = STD[j], z = (buf.A[r * M + j] - MU[q * M + j]) / std, mu = MU[q * M + j];
            dMu[q * M + j] = dLogp * z / std + (c.muBound ? c.muBound * (mu - Math.max(-1, Math.min(1, mu))) / bn : 0);
            gPi[nPi + j] += dLogp * (z * z - 1) - c.entCoef / bn;   // entropy bonus raises log std
          }
          count++;
        }
        this.pi.backwardBatch(dMu, gPi, bn);
        const V = this.vf.forwardBatch(buf.X, rows, S);
        for (let q = 0; q < bn; q++) {
          const r = rows[q], v = V[q];
          vLoss += 0.5 * (v - buf.RET[r]) ** 2 / n;
          dV[q] = c.vfCoef * (v - buf.RET[r]) / bn;
        }
        this.vf.backwardBatch(dV, gV, bn);
        clipNorm(gPi, c.maxGradNorm); clipNorm(gV, c.maxGradNorm);
        both.set(this.pi.p); both.set(this.logStd, nPi);
        this.optPi.step(both, gPi);
        this.pi.p.set(both.subarray(0, nPi));
        const floor = this.stdFloor();
        for (let j = 0; j < M; j++) this.logStd[j] = Math.max(floor, both[nPi + j]);
        this.optV.step(this.vf.p, gV);
        if (c.klK3 && c.targetKL && epKl / epCount > c.targetKL) { stopped = true; break; }   // per minibatch
      }
      if (c.targetKL && epKl / epCount > c.targetKL) stopped = true;   // policy moved enough: stop early
    }
    this.updates++;
    const e = epochsRun || 1;
    return {piLoss: piLoss / e, vLoss: vLoss / e, kl: kl / e, clipFrac: clipFrac / e, epochs: epochsRun, std: Array.from(this.logStd, Math.exp)};
  }

  // Everything needed to carry on later, optimiser memory included. Numbers are kept as Float32Arrays:
  // compact in IndexedDB, in messages to workers and in exported files.
  state() {
    const f = a => Float32Array.from(a), adam = o => ({m: f(o.m), v: f(o.v), t: o.t});
    return {cfg: this.cfg, obsSize: this.obsSize, actSize: this.actSize, ...(this.inputs ? {inputs: [...this.inputs]} : {}), pi: f(this.pi.p), vf: f(this.vf.p), logStd: f(this.logStd),
      norm: {mean: f(this.norm.mean), var: f(this.norm.var), count: this.norm.count, counts: f(this.norm.counts)}, optPi: adam(this.optPi), optV: adam(this.optV),
      updates: this.updates, rng: this.rng.state(), ...(this.ret ? {ret: {...this.ret}} : {})};
  }
  static fromState(s) {
    const p = new PPO(s.obsSize, s.actSize, s.inputs ? {...s.cfg, inputs: s.inputs} : s.cfg);
    p.pi.p.set(s.pi); p.vf.p.set(s.vf); p.logStd.set(s.logStd);
    p.norm.mean.set(s.norm.mean); p.norm.var.set(s.norm.var); p.norm.count = s.norm.count;
    if (s.norm.counts) p.norm.counts.set(s.norm.counts); else p.norm.counts.fill(s.norm.count);   // saved before counts per input
    for (const k of ['optPi', 'optV']) if (s[k]) { p[k].m.set(s[k].m); p[k].v.set(s[k].v); p[k].t = s[k].t; }
    p.updates = s.updates; p.rng = Rng.fromState(s.rng); if (s.ret) p.ret = {...s.ret};
    return p;
  }
}

function clipNorm(g, max) {
  let s = 0; for (let i = 0; i < g.length; i++) s += g[i] * g[i];
  const n = Math.sqrt(s);
  if (n > max) { const k = max / n; for (let i = 0; i < g.length; i++) g[i] *= k; }
}

// Generalised advantage estimation over a rollout of T steps x E environments (index t * E + e).
// R: rewards (with the value of the cut-off state already added on time-limit truncations),
// DONE: 1 where an episode ended after that step, V: values, lastV: value of each env's next state.
export function gae(R, DONE, V, lastV, T, E, gamma, lam) {
  const ADV = new Float64Array(T * E), RET = new Float64Array(T * E);
  for (let e = 0; e < E; e++) {
    let next = lastV[e], acc = 0;
    for (let t = T - 1; t >= 0; t--) {
      const i = t * E + e, live = DONE[i] ? 0 : 1;
      const delta = R[i] + gamma * next * live - V[i];
      acc = delta + gamma * lam * live * acc;
      ADV[i] = acc; RET[i] = acc + V[i]; next = V[i];
    }
  }
  return {ADV, RET};
}
