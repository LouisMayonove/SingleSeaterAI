// The game's own tracks, simplest first: drag strips, a strip with a bend, ovals, two straights with hairpins, small
// circuits. Fictional, so free of the real circuits' data licences and names. Keys 'game:<id>' (tracks.js).
//
// Each is a closed loop given by its corners in order: [x, y, radius] (metres); straights join them. The start line
// is `start` m after the first corner's exit, on the way to the second. `sprint`: the race ends that many metres after
// the start line, once (a strip); the rest of the loop is only there because every track is a loop, and `drawn` says
// how far past the finish to draw it. `runoff`: [narrowest, widest] distance from the edge to the wall.

import {Track, SPACING, resampleClosed} from './track.js';
import {Rng} from './rng.js';

const box = (w, h, r) => [[0, 0, r], [w, 0, r], [w, h, r], [0, h, r]];
export const GAME_TRACKS = {
  drag400: {name: 'Drag strip, 400 m', at: box(1100, 300, 100), start: 60, sprint: 400, drawn: 250, grid: 'line'},
  drag1000: {name: 'Drag strip, 1 km', at: box(1900, 300, 100), start: 60, sprint: 1000, drawn: 350, grid: 'line'},
  bend: {name: 'Strip with a bend', at: [[0, 0, 100], [600, 0, 130], [1420, 574, 100], [1420, 1000, 100], [0, 1000, 100]], start: 60, sprint: 950, drawn: 200},
  kinks: {name: 'Left-right sprint', at: [[0, 0, 100], [500, 0, 90], [760, 200, 90], [1700, 200, 100], [1700, 800, 100], [0, 800, 100]], start: 60, sprint: 1050, drawn: 200},
  oval: {name: 'Oval', at: box(800, 200, 100), start: 200},
  bigoval: {name: 'Long oval', at: box(1500, 500, 250), start: 400},
  hairpins: {name: 'Two straights, wide hairpins', at: box(560, 64, 32), start: 180, width: 12},
  tight: {name: 'Two straights, tight hairpins', at: box(500, 28, 14), start: 180, width: 10, runoff: [1, 6]},
  square: {name: 'Square', at: box(320, 320, 50), start: 90},
  triangle: {name: 'Triangle', at: [[0, 0, 38], [520, 0, 38], [250, 400, 38]], start: 150},
  esses: {name: 'Esses', at: [[0, 0, 50], [330, 0, 50], [450, 130, 45], [600, 0, 45], [900, 0, 50], [900, 340, 60], [0, 340, 60]], start: 90},
  club: {name: 'Club circuit', at: [[0, 0, 45], [520, 0, 30], [560, 190, 25], [380, 230, 30], [400, 400, 35], [150, 420, 30], [120, 240, 28], [-60, 210, 30]], start: 220},
  technical: {name: 'Technical circuit', at: [[0, 0, 40], [620, 0, 22], [600, 130, 16], [330, 110, 20], [300, 260, 25], [560, 300, 18], [540, 460, 30], [140, 440, 20], [170, 250, 14], [-60, 230, 22]], start: 260, width: 11},
};

// The centreline: arcs of the given radii joined by straights, sampled every metre from the start line on.
function outline(at, start) {
  const n = at.length, cor = at.map(([x, y, r], i) => {
    const [px, py] = at[(i - 1 + n) % n], [qx, qy] = at[(i + 1) % n], a = Math.atan2(y - py, x - px), b = Math.atan2(qy - y, qx - x);
    let turn = b - a; if (turn > Math.PI) turn -= 2 * Math.PI; if (turn < -Math.PI) turn += 2 * Math.PI;
    return {x, y, r, a, b, turn, t: r * Math.tan(Math.abs(turn) / 2)};      // t: from the corner point to where its arc starts
  });
  const pts = [], line = (x0, y0, x1, y1) => { const L = Math.hypot(x1 - x0, y1 - y0), m = Math.max(1, Math.round(L)); for (let k = 0; k < m; k++) pts.push([x0 + (x1 - x0) * k / m, y0 + (y1 - y0) * k / m]); };
  const out = c => [c.x + Math.cos(c.b) * c.t, c.y + Math.sin(c.b) * c.t], into = c => [c.x - Math.cos(c.a) * c.t, c.y - Math.sin(c.a) * c.t];
  cor.forEach((c, i) => {
    const d = cor[(i + 1) % n], L = Math.hypot(d.x - c.x, d.y - c.y);
    if (c.t + d.t > L + 1e-6) throw new Error(`corners ${i} and ${(i + 1) % n} overlap: ${(c.t + d.t).toFixed(0)} m of arc on a ${L.toFixed(0)} m side`);
  });
  const [ox, oy] = out(cor[0]), sx = ox + Math.cos(cor[0].b) * start, sy = oy + Math.sin(cor[0].b) * start;
  for (let i = 1; i <= n; i++) {
    const c = cor[i % n], from = i === 1 ? [sx, sy] : out(cor[i - 1]), [ix, iy] = into(c), sg = Math.sign(c.turn), m = Math.max(2, Math.round(Math.abs(c.turn) * c.r));
    if (Math.hypot(ix - from[0], iy - from[1]) > 0.5) line(...from, ix, iy);
    const cx = ix - sg * Math.sin(c.a) * c.r, cy = iy + sg * Math.cos(c.a) * c.r;
    for (let k = 0; k < m; k++) { const h = c.a + c.turn * k / m; pts.push([cx + sg * Math.sin(h) * c.r, cy - sg * Math.cos(h) * c.r]); }
  }
  line(ox, oy, sx, sy);
  return pts;
}

export function buildGameTrack(id) {
  const g = GAME_TRACKS[id];
  if (!g) throw new Error(`unknown game track ${id}`);
  const pts = resampleClosed(outline(g.at, g.start), SPACING), n = pts.length, hw = (g.width ?? 14) / 2;
  const seed = [...id].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7) % 1e6, clr = new Float64Array(n).fill(Infinity);
  // how close another part of the track is, for the walls between them
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const along = Math.min(Math.abs(i - j), n - Math.abs(i - j)) * SPACING, d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
    if (along > 3 * d) clr[i] = Math.min(clr[i], d);
  }
  const [wl, wr] = Track.walls(pts, clr, new Rng(seed), new Float64Array(n).fill(hw), ...(g.runoff ?? [4, 14]));
  return new Track(pts, wl, wr, {id, name: g.name, game: true, halfWidth: hw, sprint: g.sprint, drawn: g.drawn, grid: g.grid});
}
