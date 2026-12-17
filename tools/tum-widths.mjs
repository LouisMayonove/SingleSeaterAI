// Track widths from the TUM racetrack database (github.com/TUMFTM/racetrack-database, LGPL-3.0): centrelines
// from OpenStreetMap with the width to each edge measured on satellite images, in local metres with no
// geographic reference. Each track is fitted onto our centreline (rotation, shift and scale), and its two
// edges are returned in our frame.

import fs from 'node:fs';
import path from 'node:path';

const URL = 'https://raw.githubusercontent.com/TUMFTM/racetrack-database/master/tracks/';

// rows [[x, y, wRight, wLeft], ...] of a track (cached in `cache`), or null if it is not in the database
export async function tumTrack(name, cache) {
  const file = path.join(cache, `tum-${name}.csv`);
  if (!fs.existsSync(file)) {
    const res = await fetch(URL + name + '.csv', {headers: {'User-Agent': 'SingleSeaterAI-track-import/0.1'}});
    if (!res.ok) return null;
    fs.mkdirSync(cache, {recursive: true});
    fs.writeFileSync(file, await res.text());
  }
  return fs.readFileSync(file, 'utf8').split('\n').filter(l => l.trim() && !l.startsWith('#')).map(l => l.split(',').map(Number));
}

function nearest(p, pts) {
  let bd = Infinity, b = null;
  for (const q of pts) { const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2; if (d < bd) { bd = d; b = q; } }
  return [b, bd];
}
// best similarity transform (scale s, rotation c/sn, shift) taking points a onto b (Umeyama, 2D)
function similarity(a, b) {
  const n = a.length, ma = [0, 0], mb = [0, 0];
  for (let i = 0; i < n; i++) { ma[0] += a[i][0] / n; ma[1] += a[i][1] / n; mb[0] += b[i][0] / n; mb[1] += b[i][1] / n; }
  let sxx = 0, sxy = 0, va = 0;
  for (let i = 0; i < n; i++) {
    const ax = a[i][0] - ma[0], ay = a[i][1] - ma[1], bx = b[i][0] - mb[0], by = b[i][1] - mb[1];
    sxx += ax * bx + ay * by; sxy += ax * by - ay * bx; va += ax * ax + ay * ay;
  }
  const r = Math.hypot(sxx, sxy), c = sxx / r, sn = sxy / r, s = r / va;
  return {s, c, sn, tx: mb[0] - s * (c * ma[0] - sn * ma[1]), ty: mb[1] - s * (sn * ma[0] + c * ma[1])};
}
const apply = (T, p) => [T.s * (T.c * p[0] - T.sn * p[1]) + T.tx, T.s * (T.sn * p[0] + T.c * p[1]) + T.ty];
const compose = (A, B) => ({s: A.s * B.s, c: A.c * B.c - A.sn * B.sn, sn: A.sn * B.c + A.c * B.sn,   // A after B
  tx: A.s * (A.c * B.tx - A.sn * B.ty) + A.tx, ty: A.s * (A.sn * B.tx + A.c * B.ty) + A.ty});

// Iterative closest point from transform T, matching every `step`-th point of src to the nearest of dst.
function icp(src, dst, T, iters, step) {
  for (let it = 0; it < iters; it++) {
    const a = [], b = [];
    for (let i = 0; i < src.length; i += step) { const p = apply(T, src[i]); a.push(p); b.push(nearest(p, dst)[0]); }
    T = compose(similarity(a, b), T);
  }
  let sum = 0, worst = 0;
  for (const p of src) { const d = Math.sqrt(nearest(apply(T, p), dst)[1]); sum += d * d; worst = Math.max(worst, d); }
  return {T, rms: Math.sqrt(sum / src.length), worst};
}

// Fit a TUM track onto `pts` (our centreline, [[x, y], ...]). Returns {rms, worst, scale, edges: [left, right], centre}
// with the edges as closed polylines and the centreline in our frame.
export function fitTum(rows, pts) {
  const src = rows.map(r => [r[0], r[1]]);
  const mean = q => q.reduce((m, p) => [m[0] + p[0] / q.length, m[1] + p[1] / q.length], [0, 0]);
  const ms = mean(src), md = mean(pts);
  const coarse = pts.filter((_, i) => i % 3 === 0);
  let best = null;
  for (let deg = 0; deg < 360; deg += 10) {
    const a = deg * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
    const T0 = {s: 1, c, sn, tx: md[0] - (c * ms[0] - sn * ms[1]), ty: md[1] - (sn * ms[0] + c * ms[1])};
    const f = icp(src, coarse, T0, 6, 8);
    if (!best || f.rms < best.rms) best = f;
  }
  const f = icp(src, pts, best.T, 20, 2);
  // edges: the TUM centreline offset by each width along its own normal
  const n = rows.length, left = [], right = [];
  for (let i = 0; i < n; i++) {
    const p = rows[(i - 1 + n) % n], q = rows[(i + 1) % n], tx = q[0] - p[0], ty = q[1] - p[1], tl = Math.hypot(tx, ty);
    const nx = -ty / tl, ny = tx / tl, [x, y, wr, wl] = rows[i];
    left.push(apply(f.T, [x + nx * wl, y + ny * wl])); right.push(apply(f.T, [x - nx * wr, y - ny * wr]));
  }
  left.push(left[0]); right.push(right[0]);
  return {rms: f.rms, worst: f.worst, scale: f.T.s, edges: [left, right], centre: rows.map(r => apply(f.T, r))};
}
