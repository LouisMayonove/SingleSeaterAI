// The learning's inner loop in WebAssembly SIMD: C += A x B for matrices of 64-bit numbers, two numbers per
// instruction. Every sum adds the same products in the same order as the plain JavaScript in ppo.js (it is the cells of
// C that are worked on side by side, never the terms of one sum), so the results are the same bit for bit.
// The module (under 2 KB) is assembled here, by the code below, so there is nothing to build or download.
//
// gemm(A, rsA, csA, B, rsB, C, rsC, m, K, n): for i < m, j < n: C[i][j] += sum over k < K, in order, of A[i][k] B[k][j].
// A, B, C: addresses; rs: bytes from a row to the next; csA: bytes from a column of A to the next (so A can be read
// transposed); B's and C's columns are contiguous.

function assemble() {
  const leb = v => { const o = []; for (;;) { const b = v & 127; v >>= 7; if ((v === 0 && !(b & 64)) || (v === -1 && (b & 64))) return [...o, b]; o.push(b | 128); } };
  const uleb = v => { const o = []; do { const b = v & 127; v >>>= 7; o.push(v ? b | 128 : b); } while (v); return o; };
  const [A, rsA, csA, B, rsB, C, rsC, m, K, n, j, i, k, pa, pb, pc, q] = Array.from({length: 17}, (_, x) => x), ACC = 17, SA = 25, SB = 27;
  const get = x => [0x20, x], set = x => [0x21, x], num = v => [0x41, ...leb(v)], ADD = 0x6a, MUL = 0x6c;
  const simd = (op, ...rest) => [0xfd, ...uleb(op), ...rest], mem = off => [3, ...uleb(off)];
  const inc = (x, by) => [...get(x), ...by, ADD, ...set(x)];
  // while (limit - x >= step) { body; x += step }
  const loop = (x, limit, step, body) => [0x02, 0x40, 0x03, 0x40, ...get(limit), ...get(x), 0x6b, ...num(step), 0x48, 0x0d, 1, ...body, ...inc(x, num(step)), 0x0c, 0, 0x0b, 0x0b];
  // mr rows by nr columns of C at a time, held in registers while k runs
  const block = (mr, nr) => {
    const nv = Math.max(1, nr / 2), one = nr === 1, c = [], at = (r, v) => ACC + r * nv + v;
    const cells = f => { for (let r = 0; r < mr; r++) { c.push(...get(pc)); if (r) c.push(...get(rsC), ADD); c.push(...set(q)); for (let v = 0; v < nv; v++) f(r, v); } };
    c.push(...get(C), ...get(i), ...get(rsC), MUL, ADD, ...get(j), ...num(8), MUL, ADD, ...set(pc));
    c.push(...get(A), ...get(i), ...get(rsA), MUL, ADD, ...set(pa), ...get(B), ...get(j), ...num(8), MUL, ADD, ...set(pb));
    cells((r, v) => c.push(...get(q), ...simd(one ? 93 : 0, ...mem(16 * v)), ...set(at(r, v))));
    c.push(...num(0), ...set(k));
    const b = [];
    for (let r = 0; r < mr; r++) { b.push(...get(pa)); if (r) b.push(...get(rsA), ADD); b.push(...simd(10, ...mem(0)), ...set(SA + r)); }
    for (let v = 0; v < nv; v++) {
      b.push(...get(pb), ...simd(one ? 93 : 0, ...mem(16 * v)), ...set(SB));
      for (let r = 0; r < mr; r++) b.push(...get(at(r, v)), ...get(SA + r), ...get(SB), ...simd(242), ...simd(240), ...set(at(r, v)));
    }
    b.push(...inc(pa, get(csA)), ...inc(pb, get(rsB)));
    c.push(...loop(k, K, 1, b));
    cells((r, v) => c.push(...get(q), ...get(at(r, v)), ...(one ? simd(91, ...mem(0), 0) : simd(11, ...mem(16 * v)))));
    return c;
  };
  const body = [8, 4, 2, 1].flatMap(nr => loop(j, n, nr, [...num(0), ...set(i), ...[2, 1].flatMap(mr => loop(i, m, mr, block(mr, nr)))]));
  const code = [2, 7, 0x7f, 11, 0x7b, ...body, 0x0b], sec = (id, c) => [id, ...uleb(c.length), ...c], str = s => [s.length, ...[...s].map(x => x.charCodeAt(0))];
  return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...sec(1, [1, 0x60, 10, ...Array(10).fill(0x7f), 0]), ...sec(2, [1, ...str('e'), ...str('m'), 2, 0, 1]),
    ...sec(3, [1, 0]), ...sec(7, [1, ...str('gemm'), 0, 0]), ...sec(10, [1, ...uleb(code.length), ...code])]);
}

let mod;   // undefined: not tried yet; null: no WebAssembly SIMD here (ppo.js then uses its JavaScript loops)
export function kernelModule() {
  if (mod === undefined) try { mod = new WebAssembly.Module(assemble()); } catch { mod = null; }
  return mod;
}

// The arrays of one network's batch passes, in a WebAssembly memory of their own, for up to `cap` rows.
export class NetKernel {
  constructor(sizes, cap) {
    let at = 0; const take = len => { const o = at; at += len * 8; return o; };
    const L = sizes.length - 1, spots = [];
    const plan = len => { const s = {at: take(len), len}; spots.push(s); return s; };
    this.A = sizes.map(s => plan(cap * s)); this.D = sizes.map((s, l) => plan(l ? cap * s : 0));
    this.W = sizes.slice(1).map((b, l) => plan(sizes[l] * b)); this.B = sizes.slice(1).map(b => plan(b));
    this.T = plan(Math.max(0, ...sizes.slice(1, L).map((a, l) => a * sizes[l + 2]))); this.G = plan(Math.max(...this.W.map(w => w.len)));
    const memory = new WebAssembly.Memory({initial: Math.ceil(at / 65536) + 1});
    for (const s of spots) s.v = new Float64Array(memory.buffer, s.at, s.len);
    this.cap = cap; this.cols = new Int32Array(sizes[0]); this.nc = 0;
    this.gemm = new WebAssembly.Instance(kernelModule(), {e: {m: memory}}).exports.gemm;
  }
}
