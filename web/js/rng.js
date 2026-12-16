// Small, fast, seedable random number generator (sfc32 seeded with splitmix32).
// Every random choice in the simulation and in evolution goes through one of these, so a run
// can be reproduced from its seed.

function splitmix32(a) {
  return () => {
    a |= 0; a = (a + 0x9e3779b9) | 0;
    let t = a ^ (a >>> 16); t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15; t = Math.imul(t, 0x735a2d97);
    return ((t ^ (t >>> 15)) >>> 0);
  };
}

export class Rng {
  constructor(seed = 0) {
    const sm = splitmix32(seed >>> 0 || 0x1234567);
    this.s = [sm(), sm(), sm(), sm()];
    this._spare = null;
  }
  // uint32
  u32() {
    let [a, b, c, d] = this.s;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    this.s = [a, b, c, d];
    return t >>> 0;
  }
  random() { return this.u32() / 4294967296; }
  uniform(lo, hi) { return lo + (hi - lo) * this.random(); }
  int(lo, hi) { return lo + Math.floor(this.random() * (hi - lo)); }   // [lo, hi)
  normal(mu = 0, sigma = 1) {
    if (this._spare !== null) { const v = this._spare; this._spare = null; return mu + sigma * v; }
    let u, v, s;
    do { u = 2 * this.random() - 1; v = 2 * this.random() - 1; s = u * u + v * v; } while (s >= 1 || s === 0);
    const k = Math.sqrt(-2 * Math.log(s) / s);
    this._spare = v * k;
    return mu + sigma * u * k;
  }
  permutation(n) {
    const p = Array.from({length: n}, (_, i) => i);
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(this.random() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
    return p;
  }
  choice(arr) { return arr[Math.floor(this.random() * arr.length)]; }
  state() { return this.s.slice(); }
  static fromState(s) { const r = new Rng(1); r.s = s.slice(); return r; }
}
