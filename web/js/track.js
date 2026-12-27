// Closed race tracks: procedurally generated, or real circuits loaded from data.
//
// A track is a closed centreline sampled every ~4 m, a half-width per point (hw), and per-point wall offsets
// on each side (run-off between the track edge and the barrier). Cars are located with a local
// projection onto the centreline: distance along the lap (s) and lateral offset (d, left +).

import {Rng} from './rng.js';

export const SPACING = 4.0;
export const HALF_WIDTH = 7.0;
export const KERB_WIDTH = 1.0;
// Run-off surfaces (beyond the kerb, up to the wall). grip: share of the tyres' grip; drag: extra
// resistance in g. Grass lets a car slide on; gravel stops it.
export const SURFACES = [
  {name: 'tarmac', grip: 0.75, drag: 0.03, color: '#3a3d44'},
  {name: 'grass', grip: 0.5, drag: 0.12, color: '#1f3a26'},
  {name: 'gravel', grip: 0.55, drag: 0.45, color: '#4d4535'},
];
const MIN_RADIUS = 18.0;               // the flowing base layout of a generated track
const HAIRPIN_R = [5.5, 25];             // drawn radius; measured about 1 m wider after smoothing, so the tightest are just under Monaco's 7.7 m
const CHICANE_R = [10, 40];
const FAR_SEPARATION = 220.0;
const MIN_CLEARANCE = 2 * HALF_WIDTH + 12.0;
// Width of generated tracks (full width, m): each track gets its own range inside these bounds and
// changes width every 150-600 m, like real circuits (Monaco 7.5-9 m, most circuits 12-15 m).
const GEN_WIDTH = [7.5, 15];
const STREET_SHARE = 0.4;               // share of generated tracks with street run-off: walls 0-2 m from the edge, tarmac
const STREET_RUNOFF = [0, 2];

// ------------------------------------------------------------------ geometry helpers (arrays of [x, y])
function catmullRomClosed(ctrl, samples = 40) {
  const n = ctrl.length, out = [];
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n];
    for (let k = 0; k < samples; k++) {
      const u = k / samples, u2 = u * u, u3 = u2 * u;
      out.push([0, 1].map(j => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * u + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * u2
        + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * u3)));
    }
  }
  return out;
}

export function resampleClosed(pts, spacing) {
  const n = pts.length, cum = [0];
  for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const total = cum[n], m = Math.max(16, Math.round(total / spacing)), out = [];
  let j = 0;
  for (let k = 0; k < m; k++) {
    const s = total * k / m;
    while (cum[j + 1] < s) j++;
    const a = pts[j], b = pts[(j + 1) % n], u = (s - cum[j]) / Math.max(cum[j + 1] - cum[j], 1e-12);
    out.push(a.map((v, d) => v + (b[d] - v) * u));
  }
  return out;
}

// OSM centrelines are polylines: smooth out the kinks where segments meet and resample every SPACING m.
// pts: [[x, y, full width?], ...]; returns [[x, y, half-width], ...]. Shared with tools/fetch-tracks.mjs, which
// measures what lies beside exactly this centreline.
export function smoothLoop(raw, hw0 = HALF_WIDTH, passes = 3) {
  let pts = resampleClosed(raw.map(p => [p[0], p[1], p.length > 2 ? p[2] / 2 : hw0]), 2);
  for (let pass = 0; pass < passes; pass++) {
    const cols = [0, 1, 2].map(k => smoothCircular(Float64Array.from(pts, p => p[k]), 4));
    pts = pts.map((_, i) => [cols[0][i], cols[1][i], cols[2][i]]);
  }
  return resampleClosed(pts, SPACING);
}

const wrap = a => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };

export function curvature(pts) {
  const n = pts.length, k = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = pts[(i - 1 + n) % n], c = pts[i], q = pts[(i + 1) % n];
    const h1 = Math.atan2(c[1] - p[1], c[0] - p[0]), h2 = Math.atan2(q[1] - c[1], q[0] - c[0]);
    const ds = 0.5 * (Math.hypot(q[0] - c[0], q[1] - c[1]) + Math.hypot(c[0] - p[0], c[1] - p[1]));
    k[i] = wrap(h2 - h1) / ds;
  }
  return k;
}

function windowMin(a, half) {
  const n = a.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) { let m = a[i]; for (let k = 1; k <= half; k++) m = Math.min(m, a[(i + k) % n], a[(i - k + n) % n]); out[i] = m; }
  return out;
}
function smoothCircular(a, half) {
  const n = a.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = -half; k <= half; k++) s += a[(i + k + n) % n]; out[i] = s / (2 * half + 1); }
  return out;
}
const perimeter = pts => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + Math.hypot(q[0] - p[0], q[1] - p[1]); }, 0);

// Distance to the nearest point that is far away along the track (detects near self-intersections).
// A pair is measured exactly (hypot) only when its squared distance, with a margin for rounding, could
// beat what either point has so far; the result is the same to the last bit, several times faster.
function clearance(pts, farDist = FAR_SEPARATION) {
  const n = pts.length, out = new Float64Array(n).fill(Infinity), far = Math.round(farDist / SPACING);
  for (let i = 0; i < n; i++) for (let j = i + far; j < n; j++) {
    if (n - (j - i) < far) continue;
    const dx = pts[i][0] - pts[j][0], dy = pts[i][1] - pts[j][1], m = Math.max(out[i], out[j]);
    if (dx * dx + dy * dy > m * m * 1.000001) continue;
    const d = Math.hypot(dx, dy);
    if (d < out[i]) out[i] = d;
    if (d < out[j]) out[j] = d;
  }
  return out;
}
// min(clearance(pts)) >= min, without the whole array: stops at the first pair that is too close.
function clearAtLeast(pts, min, farDist = FAR_SEPARATION) {
  const n = pts.length, far = Math.round(farDist / SPACING), m2 = min * min * 1.000001;
  for (let i = 0; i < n; i++) for (let j = i + far; j < n; j++) {
    if (n - (j - i) < far) continue;
    const dx = pts[i][0] - pts[j][0], dy = pts[i][1] - pts[j][1];
    if (dx * dx + dy * dy <= m2 && Math.hypot(dx, dy) < min) return false;
  }
  return true;
}

// Run-off surface per point and side: grass on the inside of corners, gravel or tarmac on the
// outside (chosen per corner), mostly grass along straights. Street circuits are tarmac all round.
function runoffSurfaces(curv, rng, street) {
  const n = curv.length, k = smoothCircular(curv, 3), out = [];
  for (const side of [1, -1]) {
    const s = new Uint8Array(n);
    out.push(s);
    if (street) continue;
    // 0 straight, 1 inside, 2 outside; the outside zone runs on 60 m past the corner (where cars run wide)
    const raw = Int8Array.from(k, v => side * v > 1 / 150 ? 1 : side * v < -1 / 150 ? 2 : 0), zone = Int8Array.from(raw);
    for (let i = 0; i < n; i++) if (raw[i] === 2) for (let q = 1; q <= 15 && raw[(i + q) % n] === 0; q++) zone[(i + q) % n] = 2;
    const kind = i => zone[i];
    let start = 0;
    while (start < n && kind(start) === kind((start - 1 + n) % n)) start++;
    if (start === n) start = 0;
    for (let j = 0; j < n;) {
      const i0 = (start + j) % n, kd = kind(i0);
      let len = 1;
      while (j + len < n && kind((start + j + len) % n) === kd) len++;
      const code = kd === 1 ? 1 : kd === 2 ? (rng.random() < 0.6 ? 2 : 0) : (rng.random() < 0.75 ? 1 : 0);
      for (let q = 0; q < len; q++) s[(i0 + q) % n] = code;
      j += len;
    }
  }
  return out;
}
const hashSeed = str => { let h = 2166136261; for (const ch of String(str)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return h % 1e9; };

// ------------------------------------------------------------------ corner features for generated tracks
// A feature is a short path in a local frame: it starts at the origin heading +x and ends back on the
// x axis heading +x, so it can replace a straight of the same length. Built from lines and arcs.
function turtle(steps) {
  let x = 0, y = 0, h = 0;
  const pts = [[0, 0]];
  for (const st of steps) {
    if (st.line) {
      const n = Math.max(1, Math.ceil(st.line));
      for (let k = 1; k <= n; k++) pts.push([x + Math.cos(h) * st.line * k / n, y + Math.sin(h) * st.line * k / n]);
      x += Math.cos(h) * st.line; y += Math.sin(h) * st.line;
    } else {                               // arc: radius r, signed angle a (+ = left)
      const n = Math.max(2, Math.ceil(Math.abs(st.a) * st.r)), sg = Math.sign(st.a);
      const cx = x - sg * Math.sin(h) * st.r, cy = y + sg * Math.cos(h) * st.r, h0 = h;
      for (let k = 1; k <= n; k++) {
        const hk = h0 + st.a * k / n;
        pts.push([cx + sg * Math.sin(hk) * st.r, cy - sg * Math.cos(hk) * st.r]);
      }
      h = h0 + st.a; [x, y] = pts[pts.length - 1];
    }
  }
  return pts;
}
const DEG = Math.PI / 180;
// Teardrop hairpin to one side: turn out, a leg, the hairpin (radius r), a leg, turn back.
// Half-width per point of a generated track: stretches of 150-600 m, each at the narrowest or widest
// width of the track's range or in between, blended over about 60 m. The narrowest width leans towards
// Monaco's, which the drivers otherwise never meet.
function widthProfile(n, rng) {
  const lo = GEN_WIDTH[0] + 3.5 * rng.random() ** 2, hi = Math.min(GEN_WIDTH[1], lo + rng.uniform(2, 6)), w = new Float64Array(n);
  for (let i = 0; i < n;) {
    const len = Math.round(rng.uniform(150, 600) / SPACING), u = rng.random();
    const v = (u < 0.3 ? lo : u < 0.6 ? hi : rng.uniform(lo, hi)) / 2;
    for (let q = 0; q < len && i < n; q++) w[i++] = v;
  }
  return smoothCircular(w, 7);
}

function hairpin(rng, side) {
  const r = rng.uniform(...HAIRPIN_R), a = rng.uniform(15, 35), th = rng.uniform(10, 30) * DEG, D = rng.uniform(25, 70);
  return {r, pts: turtle([{r: a, a: side * (90 * DEG - th)}, {line: D}, {r, a: -side * (180 * DEG - 2 * th)}, {line: D}, {r: a, a: side * (90 * DEG - th)}])};
}
// Chicane: three bends, left-right-left or the mirror (the middle bend turns twice as far).
function chicane(rng, side) {
  const r1 = rng.uniform(...CHICANE_R), r2 = rng.uniform(...CHICANE_R), al = rng.uniform(30, 65) * DEG, gap = rng.uniform(0, 15);
  return {r: Math.min(r1, r2), pts: turtle([{r: r1, a: side * al}, {line: gap}, {r: r2, a: -side * 2 * al}, {line: gap}, {r: r1, a: side * al}])};
}
// Put a feature in place of a random straight stretch of the track; null if no straight is long enough.
function insertFeature(pts, feat, rng) {
  const n = pts.length, k = curvature(pts), W = feat.pts[feat.pts.length - 1][0];
  const need = Math.ceil((W + 60) / SPACING), runs = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const straight = i < n && Math.abs(k[i]) < 1 / 300;
    if (straight && start < 0) start = i;
    if (!straight && start >= 0) { if (i - start >= need) runs.push([start, i]); start = -1; }
  }
  if (!runs.length) return null;
  const [a, b] = rng.choice(runs), span = Math.round(W / SPACING);
  const i0 = rng.int(a + 7, b - span - 7 + 1), i1 = i0 + span;
  const p0 = pts[i0], p1 = pts[i1], hx = p1[0] - p0[0], hy = p1[1] - p0[1], C = Math.hypot(hx, hy), cx = hx / C, cy = hy / C, sx = C / W;
  const placed = feat.pts.slice(1, -1).map(([x, y]) => [p0[0] + cx * x * sx - cy * y, p0[1] + cy * x * sx + cx * y]);
  return [...pts.slice(0, i0 + 1), ...placed, ...pts.slice(i1)];
}

// ------------------------------------------------------------------ the track
export class Track {
  constructor(pts, wallL, wallR, meta = {}) {
    const n = this.n = pts.length;
    this.name = meta.name || `Track ${meta.seed ?? ''}`.trim();
    this.seed = meta.seed ?? null;
    this.real = !!meta.real;
    this.meta = meta;
    this.sprint = meta.sprint ?? null;  // m from the start line to a finish line before the end of the lap: raced once, start to finish
    // half-width per point (real circuits vary along the lap); halfWidth is the lap average
    this.hw = meta.widths ? Float64Array.from(meta.widths) : new Float64Array(n).fill(meta.halfWidth || HALF_WIDTH);
    this.halfWidth = this.hw.reduce((a, b) => a + b, 0) / n;
    this.px = new Float64Array(n); this.py = new Float64Array(n);
    pts.forEach((p, i) => { this.px[i] = p[0]; this.py[i] = p[1]; });
    this.segLen = new Float64Array(n); this.tx = new Float64Array(n); this.ty = new Float64Array(n);
    this.nx = new Float64Array(n); this.ny = new Float64Array(n); this.heading = new Float64Array(n);
    this.cum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, dx = this.px[j] - this.px[i], dy = this.py[j] - this.py[i], L = Math.hypot(dx, dy);
      this.segLen[i] = L; this.tx[i] = dx / L; this.ty[i] = dy / L; this.nx[i] = -dy / L; this.ny[i] = dx / L;
      this.heading[i] = Math.atan2(dy, dx); this.cum[i + 1] = this.cum[i] + L;
    }
    this.length = this.cum[n];
    this.curv = curvature(pts);
    this.wallL = Float64Array.from(wallL); this.wallR = Float64Array.from(wallR);
    if (meta.surfL) { this.surfL = Uint8Array.from(meta.surfL); this.surfR = Uint8Array.from(meta.surfR); }
    else [this.surfL, this.surfR] = runoffSurfaces(this.curv, new Rng(hashSeed(meta.seed ?? meta.id ?? this.name) + 101), !!meta.street);
    this.vnx = new Float64Array(n); this.vny = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = (i - 1 + n) % n, x = this.nx[i] + this.nx[p], y = this.ny[i] + this.ny[p], L = Math.hypot(x, y);
      this.vnx[i] = x / L; this.vny[i] = y / L;
    }
  }

  // Random track from a seed (same idea as the original Python generator).
  static generate(seed, targetLength = null) {
    const rng = new Rng(seed * 7919 + 17);
    for (let attempt = 0; attempt < 200; attempt++) {
      const length = targetLength || rng.uniform(3600, 4800);
      const nCtrl = rng.int(9, 16), sx = rng.uniform(0.7, 1.3), sy = rng.uniform(0.7, 1.3);
      const ctrl = [];
      for (let i = 0; i < nCtrl; i++) {
        const ang = 2 * Math.PI * i / nCtrl + rng.uniform(-0.35, 0.35) * 2 * Math.PI / nCtrl, rad = rng.uniform(0.35, 1.0);
        ctrl.push([Math.cos(ang) * rad * sx, Math.sin(ang) * rad * sy]);
      }
      let pts = resampleClosed(catmullRomClosed(ctrl), 0.002);
      const per = perimeter(pts);
      pts = resampleClosed(pts.map(p => [p[0] * length / per, p[1] * length / per]), SPACING);
      let ok = false;
      for (let it = 0; it < 400; it++) {
        const k = curvature(pts);
        let kmax = 0; for (const v of k) kmax = Math.max(kmax, Math.abs(v));
        if (kmax < 1 / MIN_RADIUS) { ok = true; break; }
        const tight = windowMin(Float64Array.from(k, v => Math.abs(v) > 1 / MIN_RADIUS ? -1 : 0), 3);
        pts = pts.map((p, i) => {
          if (tight[i] >= 0) return p;
          const a = pts[(i - 1 + pts.length) % pts.length], b = pts[(i + 1) % pts.length];
          return [p[0] + 0.5 * ((a[0] + b[0]) / 2 - p[0]), p[1] + 0.5 * ((a[1] + b[1]) / 2 - p[1])];
        });
      }
      if (!ok) continue;
      pts = resampleClosed(pts, SPACING);
      if (Math.max(...curvature(pts).map(Math.abs)) > 1.15 / MIN_RADIUS) continue;
      // tight corners: 1-2 hairpins and 1-3 chicanes in place of straights, radii drawn per feature
      const feats = [...Array(rng.int(1, 3)).fill(hairpin), ...Array(rng.int(1, 4)).fill(chicane)];
      let placedAll = true;
      for (const make of feats) {
        let done = false;
        for (let t = 0; t < 6 && !done; t++) {
          const next = insertFeature(pts, make(rng, rng.random() < 0.5 ? 1 : -1), rng);
          if (next && clearAtLeast(next, MIN_CLEARANCE)) { pts = next; done = true; }
        }
        if (!done) { placedAll = false; break; }
      }
      if (!placedAll) continue;
      pts = resampleClosed(pts, SPACING);
      let clr = clearance(pts);
      if (Math.min(...clr) < MIN_CLEARANCE) continue;
      if (rng.random() < 0.5) { pts.reverse(); clr = clr.reverse(); }
      [pts, clr] = Track.placeStart(pts, clr);
      // width and street run-off from their own generator, so the layout of a seed does not depend on them
      const wrng = new Rng(seed * 7919 + 29), street = wrng.random() < STREET_SHARE, hw = widthProfile(pts.length, wrng);
      const [wl, wr] = Track.walls(pts, Float64Array.from(clearance(pts, 40), (v, i) => Math.min(v, clr[i])), rng, hw,
        ...(street ? STREET_RUNOFF : []));
      return new Track(pts, wl, wr, {seed, name: `Track ${seed}`, widths: Array.from(hw), street});
    }
    throw new Error('could not generate a valid track');
  }

  // Roll the arrays so index 0 sits ~60% of the way down the longest straight.
  static placeStart(pts, clr) {
    const n = pts.length, k = smoothCircular(curvature(pts).map(Math.abs), 3);
    let bestLen = 0, bestStart = 0, run = 0, start = 0;
    for (let i = 0; i < 2 * n; i++) {
      if (k[i % n] < 1 / 400) { if (run === 0) start = i; run++; if (run > bestLen && run <= n) { bestLen = run; bestStart = start; } }
      else run = 0;
    }
    const shift = (bestStart + Math.floor(bestLen * 0.6)) % n;
    const roll = a => a.slice(shift).concat(a.slice(0, shift));
    return [roll(pts), Float64Array.from(roll(Array.from(clr)))];
  }

  // Distance from the centreline to the wall on each side; hw: half-width per point.
  static walls(pts, clr, rng, hw, runoffMin = 3, runoffMax = 19) {
    const n = pts.length, L = n * SPACING, k = curvature(pts), out = [];
    for (const side of [1, -1]) {
      const noise = new Float64Array(n);
      for (let f = 1; f <= 5; f++) {
        const a = rng.normal(0, 1 / f), ph = rng.uniform(0, 2 * Math.PI);
        for (let i = 0; i < n; i++) noise[i] += a * Math.sin(2 * Math.PI * f * i * SPACING / L + ph);
      }
      let runoff = noise.map(v => runoffMin + (runoffMax - runoffMin) * Math.min(1, Math.max(0, 0.5 + 0.45 * v)));
      let limit = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const inside = side * k[i] > 1e-6;
        const rl = inside ? 0.7 / (side * k[i]) - hw[i] : Infinity;
        limit[i] = Math.min(rl, clr[i] / 2 - hw[i] - 1);
      }
      limit = windowMin(limit, 8);
      runoff = runoff.map((v, i) => Math.max(Math.min(1.5, runoffMin), Math.min(v, limit[i])));
      runoff = smoothCircular(windowMin(runoff, 2), 3);
      out.push(runoff.map((v, i) => hw[i] + v));
    }
    return out;
  }

  // Real circuit from data: {name, country, pts: [[x, y, width?], ...] metres, halfWidth (default), runoff,
  // sides?, tum?}. With `sides` (from tools/fetch-tracks.mjs, web/tracks/circuits.json), pts is already the
  // smoothed centreline every 4 m and sides holds what OpenStreetMap says lies beside it: the distance from
  // the centreline to the barrier on each side (null where unknown) and the run-off surface (a string, one
  // character per point: 0 tarmac, 1 grass, 2 gravel, . unknown). `tum` (web/tracks/tum-widths.json, merged in
  // by tracks.js) sets the width at every point. Whatever is unknown follows the rules used for generated tracks.
  static fromData(d) {
    const hw0 = d.halfWidth || HALF_WIDTH;
    let pts = d.sides ? d.pts.map(p => [p[0], p[1], p.length > 2 ? p[2] / 2 : hw0]) : smoothLoop(d.pts, hw0, d.smooth);
    if (d.sides && d.tum?.widths?.length === pts.length) pts = pts.map((p, i) => [p[0], p[1], d.tum.widths[i] / 2]);
    const hws = pts.map(p => p[2]);
    pts = pts.map(p => [p[0], p[1]]);
    const n = pts.length;
    const clr = clearance(pts);
    const k = curvature(pts);
    const out = [];
    const street = (d.runoff ?? 8) <= 3;
    for (const side of [1, -1]) {
      const base = d.runoff ?? 8, wall = d.sides?.[side > 0 ? 'wallL' : 'wallR'];
      let w = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const inside = side * k[i] > 1e-6;
        const rl = inside ? 0.7 / (side * k[i]) - hws[i] : Infinity;
        const m = wall?.[i] == null ? null : wall[i] - hws[i];        // run-off: from the edge to the barrier
        const runoff = m == null ? base : street ? Math.min(base, m) : m;
        w[i] = Math.max(1.0, Math.min(runoff, rl, clr[i] / 2 - hws[i] - 0.5));
      }
      w = smoothCircular(windowMin(w, 4), 2);
      out.push(Array.from(w, (v, i) => hws[i] + v));
    }
    const meta = {...d.meta, name: d.name, real: true, widths: hws, country: d.country, id: d.id, street};
    if (d.sides && !street) {
      // the rules' surfaces, replaced wherever OSM says what is there
      const rule = runoffSurfaces(k, new Rng(hashSeed(d.id ?? d.name) + 101), false);
      [meta.surfL, meta.surfR] = [d.sides.surfL, d.sides.surfR].map((str, q) => Array.from(rule[q], (v, i) => str[i] >= '0' && str[i] <= '2' ? +str[i] : v));
    }
    return new Track(pts, out[0], out[1], meta);
  }

  // A copy of this track mirrored (m: left turns become right turns) and/or driven the other way (r),
  // keeping each side's width, barrier and run-off surface with that side. The start line stays where it is.
  transformed(how) {
    const n = this.n, mirror = how.includes('m'), reverse = how.includes('r');
    const idx = Array.from({length: n}, (_, i) => reverse ? (n - i) % n : i);
    const swap = mirror !== reverse;                       // either one alone puts each side on the other hand
    const pts = idx.map(i => [this.px[i], mirror ? -this.py[i] : this.py[i]]);
    const pick = (a, b) => idx.map(i => (swap ? b : a)[i]);
    const tag = [mirror && 'mirrored', reverse && 'reversed'].filter(Boolean).join(', ');
    return new Track(pts, pick(this.wallL, this.wallR), pick(this.wallR, this.wallL), {...this.meta, name: `${this.name} (${tag})`,
      widths: idx.map(i => this.hw[i]), surfL: pick(this.surfL, this.surfR), surfR: pick(this.surfR, this.surfL), transform: how});
  }

  // Project point (x, y) onto the centreline searching around segment `seg`. Writes into `o`.
  project(x, y, seg, o, back = 3, ahead = 10) {
    const n = this.n, px = this.px, py = this.py, tx = this.tx, ty = this.ty, segLen = this.segLen;
    let best = Infinity, bi = seg, bt = 0, bd = 0;
    for (let k = -back, i = ((seg - back) % n + n) % n; k <= ahead; k++, i = i + 1 === n ? 0 : i + 1) {
      const ux = tx[i], uy = ty[i], len = segLen[i], ax = x - px[i], ay = y - py[i];
      let t = ax * ux + ay * uy;
      t = t < 0 ? 0 : t > len ? len : t;
      const cx = ax - ux * t, cy = ay - uy * t, d2 = cx * cx + cy * cy;
      if (d2 < best) { best = d2; bi = i; bt = t; bd = ux * ay - uy * ax; }
    }
    const frac = bt / this.segLen[bi], j = (bi + 1) % n;
    o.seg = bi; o.s = this.cum[bi] + bt; o.d = bd;
    o.hw = this.hw[bi] * (1 - frac) + this.hw[j] * frac;
    const near = frac < 0.5 ? bi : j;
    o.sl = this.surfL[near]; o.sr = this.surfR[near];
    o.wl = this.wallL[bi] * (1 - frac) + this.wallL[j] * frac;
    o.wr = this.wallR[bi] * (1 - frac) + this.wallR[j] * frac;
    return o;
  }

  // The segment pointAt(s) lands on, found by walking forward from segment `from` (when s lies ahead of it, as
  // for points ahead of a car) instead of searching the whole lap: the same segment, much cheaper.
  segAt(s, from = 0) {
    s %= this.length; if (s < 0) s += this.length;
    const cum = this.cum, n = this.n;
    let i = from >= 0 && from < n && cum[from] <= s ? from : 0;
    while (i + 1 < n && cum[i + 1] <= s) i++;
    return i;
  }
  // Position and heading at distance s along the lap, lateral offset d.
  pointAt(s, d = 0) {
    s %= this.length; if (s < 0) s += this.length;
    let lo = 0, hi = this.n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.cum[m] <= s) lo = m; else hi = m - 1; }
    const i = lo, t = s - this.cum[i];
    return {x: this.px[i] + this.tx[i] * t + this.nx[i] * d, y: this.py[i] + this.ty[i] * t + this.ny[i] * d, heading: this.heading[i], i};
  }
}
