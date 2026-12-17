// Proximal Policy Optimisation (PPO) for continuous actions, in plain JavaScript (no dependencies,
// runs in browsers, workers and Node).
//
// A driver's mind is two small networks: the policy (observation -> mean steering and pedal, plus a
// learned amount of randomness per action) and the critic (observation -> how much reward to expect
// from here). Each update: drive with the current policy, compute for every decision how much better
// it turned out than the critic expected (the advantage, by GAE), then nudge the policy towards the
// better decisions, never too far in one update (the PPO clip).

import {Rng} from '../rng.js';

const LOG2PI = Math.log(2 * Math.PI);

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
}

export class Adam {
  constructor(n, lr) { this.m = new Float64Array(n); this.v = new Float64Array(n); this.t = 0; this.lr = lr; }
  step(p, g, lr = this.lr) {
    this.t++;
    const b1 = 0.9, b2 = 0.999, c1 = 1 - b1 ** this.t, c2 = 1 - b2 ** this.t;
    for (let i = 0; i < p.length; i++) {
      this.m[i] = b1 * this.m[i] + (1 - b1) * g[i]; this.v[i] = b2 * this.v[i] + (1 - b2) * g[i] * g[i];
      p[i] -= lr * (this.m[i] / c1) / (Math.sqrt(this.v[i] / c2) + 1e-8);
    }
  }
}

// Running mean and variance of the observations, so every input reaches the networks at a similar
// scale whatever its units.
export class RunningNorm {
  constructor(n) { this.n = n; this.mean = new Float64Array(n); this.var = new Float64Array(n).fill(1); this.count = 1e-4; }
  update(X, rows) {
    const n = this.n, bm = new Float64Array(n), bv = new Float64Array(n);
    for (let r = 0; r < rows; r++) for (let k = 0; k < n; k++) bm[k] += X[r * n + k] / rows;
    for (let r = 0; r < rows; r++) for (let k = 0; k < n; k++) { const d = X[r * n + k] - bm[k]; bv[k] += d * d / rows; }
    const tot = this.count + rows;
    for (let k = 0; k < n; k++) {
      const d = bm[k] - this.mean[k];
      this.mean[k] += d * rows / tot;
      this.var[k] = (this.var[k] * this.count + bv[k] * rows + d * d * this.count * rows / tot) / tot;
    }
    this.count = tot;
  }
  apply(x, out, xo = 0, oo = 0) {
    for (let k = 0; k < this.n; k++) out[oo + k] = Math.max(-5, Math.min(5, (x[xo + k] - this.mean[k]) / Math.sqrt(this.var[k] + 1e-8)));
    return out;
  }
}

export const PPO_DEFAULTS = {
  hidden: [64, 64], vfHidden: null, lr: 3e-4,           // vfHidden: the critic's hidden layers (null: same as the policy's)
  gamma: 0.99, lam: 0.95, clip: 0.2, epochs: 6, minibatch: 256,
  entCoef: 0, vfCoef: 0.5, maxGradNorm: 0.5, logStdInit: -0.5, logStdMin: -3, targetKL: 0.03,
};

export class PPO {
  constructor(obsSize, actSize, opts = {}, seed = 1) {
    this.cfg = {...PPO_DEFAULTS, ...opts};
    const c = this.cfg, rng = this.rng = new Rng(seed);
    this.obsSize = obsSize; this.actSize = actSize;
    this.pi = new MLP([obsSize, ...c.hidden, actSize], rng, 0.01);
    this.vf = new MLP([obsSize, ...(c.vfHidden ?? c.hidden), 1], rng, 1);
    this.logStd = new Float64Array(actSize).fill(c.logStdInit);
    this.norm = new RunningNorm(obsSize);
    this.optPi = new Adam(this.pi.n + actSize, c.lr);
    this.optV = new Adam(this.vf.n, c.lr);
    this.updates = 0;
    this._x = new Float64Array(obsSize);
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
  value(raw, ro = 0) { return this.vf.forward(this.norm.apply(raw, this._x, ro, 0))[0]; }

  // buf: {X (normalised obs), A (actions), LOGP, ADV, RET, rows}. Returns training statistics.
  update(buf) {
    const c = this.cfg, n = buf.rows, S = this.obsSize, M = this.actSize, nPi = this.pi.n;
    const gPi = new Float64Array(nPi + M), gV = new Float64Array(this.vf.n), dMu = new Float64Array(M), dV = new Float64Array(1);
    const order = Int32Array.from({length: n}, (_, i) => i), rng = this.rng;
    let piLoss = 0, vLoss = 0, kl = 0, clipFrac = 0, count = 0, stopped = false, epochsRun = 0;
    for (let ep = 0; ep < c.epochs && !stopped; ep++) {
      epochsRun++;
      for (let i = n - 1; i > 0; i--) { const j = rng.int(0, i + 1); [order[i], order[j]] = [order[j], order[i]]; }
      let epKl = 0, epCount = 0;
      for (let b0 = 0; b0 < n; b0 += c.minibatch) {
        const rows = order.subarray(b0, Math.min(n, b0 + c.minibatch)), bn = rows.length;
        let am = 0, as = 0;                                      // advantage normalisation per minibatch
        for (const r of rows) am += buf.ADV[r] / bn;
        for (const r of rows) as += (buf.ADV[r] - am) ** 2 / bn;
        as = Math.sqrt(as) + 1e-8;
        gPi.fill(0); gV.fill(0);
        for (const r of rows) {
          const mu = this.pi.forward(buf.X, r * S);
          let logp = 0, sq = 0;
          for (let j = 0; j < M; j++) { const std = Math.exp(this.logStd[j]), z = (buf.A[r * M + j] - mu[j]) / std; logp += -0.5 * z * z - this.logStd[j] - 0.5 * LOG2PI; sq += z * z; }
          const adv = (buf.ADV[r] - am) / as, ratio = Math.exp(logp - buf.LOGP[r]);
          const clipped = (adv > 0 && ratio > 1 + c.clip) || (adv < 0 && ratio < 1 - c.clip);
          piLoss -= Math.min(ratio * adv, Math.max(1 - c.clip, Math.min(1 + c.clip, ratio)) * adv) / n;
          kl += (buf.LOGP[r] - logp) / n; epKl += buf.LOGP[r] - logp; epCount++;
          if (clipped) clipFrac += 1 / n;
          const dLogp = clipped ? 0 : -ratio * adv / bn;       // d(policy loss)/d(log prob)
          for (let j = 0; j < M; j++) {
            const std = Math.exp(this.logStd[j]), z = (buf.A[r * M + j] - mu[j]) / std;
            dMu[j] = dLogp * z / std;
            gPi[nPi + j] += dLogp * (z * z - 1) - c.entCoef / bn;   // entropy bonus raises log std
          }
          this.pi.backward(dMu, gPi);
          const v = this.vf.forward(buf.X, r * S)[0];
          vLoss += 0.5 * (v - buf.RET[r]) ** 2 / n;
          dV[0] = c.vfCoef * (v - buf.RET[r]) / bn;
          this.vf.backward(dV, gV);
          count++;
        }
        clipNorm(gPi, c.maxGradNorm); clipNorm(gV, c.maxGradNorm);
        const both = new Float64Array(nPi + M); both.set(this.pi.p); both.set(this.logStd, nPi);
        this.optPi.step(both, gPi);
        this.pi.p.set(both.subarray(0, nPi));
        for (let j = 0; j < M; j++) this.logStd[j] = Math.max(c.logStdMin, both[nPi + j]);
        this.optV.step(this.vf.p, gV);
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
    return {cfg: this.cfg, obsSize: this.obsSize, actSize: this.actSize, pi: f(this.pi.p), vf: f(this.vf.p), logStd: f(this.logStd),
      norm: {mean: f(this.norm.mean), var: f(this.norm.var), count: this.norm.count}, optPi: adam(this.optPi), optV: adam(this.optV),
      updates: this.updates, rng: this.rng.state()};
  }
  static fromState(s) {
    const p = new PPO(s.obsSize, s.actSize, s.cfg);
    p.pi.p.set(s.pi); p.vf.p.set(s.vf); p.logStd.set(s.logStd);
    p.norm.mean.set(s.norm.mean); p.norm.var.set(s.norm.var); p.norm.count = s.norm.count;
    for (const k of ['optPi', 'optV']) if (s[k]) { p[k].m.set(s[k].m); p[k].v.set(s[k].v); p[k].t = s[k].t; }
    p.updates = s.updates; p.rng = Rng.fromState(s.rng);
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
