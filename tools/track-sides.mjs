// What lies beside a circuit, measured from OpenStreetMap: for every centreline point, a ray along the
// normal on each side finds
//   - the track edge: where the ray leaves a mapped track surface area (area:highway=raceway, or a
//     raceway drawn as an area);
//   - the barrier: the first wall, guard rail, fence, tyre wall, building or water's edge beyond the edge
//     (or the pit wall, where a pit lane runs beside the track);
//   - the run-off surface: the ground cover the ray crosses between the edge and the barrier
//     (tarmac, grass or gravel, the app's SURFACES).
// Anything OSM does not have is left unknown (NaN, or -1 for a surface) for the import to fill in.

const BARRIERS = /^(wall|retaining_wall|guard_rail|jersey_barrier|fence|tyres|cable_barrier|city_wall|block|concrete_block|debris_fence|crash_barrier)$/;
// run-off surfaces: 0 tarmac, 1 grass, 2 gravel (indices into SURFACES in web/js/track.js)
function surfaceOf(t) {
  if (t['area:highway'] && t['area:highway'] !== 'raceway') return 0;
  if (t.highway && t.area === 'yes') return 0;
  if (t.amenity === 'parking') return 0;
  const s = t.surface;
  if (/^(asphalt|concrete|concrete:plates|paved|paving_stones|sett|chipseal)$/.test(s)) return 0;
  if (/^(gravel|fine_gravel|pebblestone|sand|shells|rock|compacted)$/.test(s)) return 2;
  if (/^(grass|grass_paver|ground|dirt|earth|unpaved)$/.test(s)) return 1;
  if (/^(sand|shingle|scree|beach)$/.test(t.natural)) return 2;
  if (/^(grassland|heath|scrub)$/.test(t.natural)) return 1;
  if (/^(grass|meadow|village_green|flowerbed)$/.test(t.landuse)) return 1;
  return -1;
}
const PIT_WALL = 6;                  // m from a pit lane's centreline to the pit wall beside the track
const MAX_COVER_AREA = 1e6;           // m²; bigger ground-cover areas are land use around the circuit, not run-off
const isTrackArea = t => t['area:highway'] === 'raceway' || (t.highway === 'raceway' && t.area === 'yes');
const isBarrier = t => BARRIERS.test(t.barrier || '') || (!!t.building && t.building !== 'roof') || t.natural === 'water'
  || t.natural === 'coastline' || t.waterway === 'riverbank';

// Lines of an element in local metres: a way's geometry, or every member way of a relation.
function lines(e, toLocal) {
  if (e.type === 'way' && e.geometry) return [e.geometry.map(g => toLocal(g.lat, g.lon))];
  if (e.type === 'relation') return (e.members || []).filter(m => m.type === 'way' && m.geometry).map(m => m.geometry.map(g => toLocal(g.lat, g.lon)));
  return [];
}
// A closed shape (area) from its lines: segments for point-in-polygon by crossings (works for multipolygons
// without assembling their rings), bounding box and area.
function shape(ls) {
  const seg = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, area = 0;
  for (const l of ls) for (let k = 1; k < l.length; k++) {
    const [ax, ay] = l[k - 1], [bx, by] = l[k];
    seg.push(ax, ay, bx, by); area += ax * by - bx * ay;
    x0 = Math.min(x0, ax, bx); x1 = Math.max(x1, ax, bx); y0 = Math.min(y0, ay, by); y1 = Math.max(y1, ay, by);
  }
  return {seg, x0, y0, x1, y1, area: Math.abs(area / 2)};
}
const closed = ls => ls.length > 1 || (ls.length === 1 && ls[0].length > 3 && ls[0][0][0] === ls[0].at(-1)[0] && ls[0][0][1] === ls[0].at(-1)[1]);
function inside(sh, x, y) {
  if (x < sh.x0 || x > sh.x1 || y < sh.y0 || y > sh.y1) return false;
  let c = false;
  const s = sh.seg;
  for (let k = 0; k < s.length; k += 4) {
    const ay = s[k + 1], by = s[k + 3];
    if ((ay > y) !== (by > y) && x < s[k] + (y - ay) * (s[k + 2] - s[k]) / (by - ay)) c = !c;
  }
  return c;
}

// Segments in a grid, to find the ones near a ray quickly.
export class Grid {
  constructor(cell = 20) { this.cell = cell; this.map = new Map(); }
  add(ax, ay, bx, by, tag) {
    const c = this.cell, n = Math.ceil(Math.hypot(bx - ax, by - ay) / (c / 2)) + 1, seen = new Set();
    for (let t = 0; t <= n; t++) {
      const key = `${Math.floor((ax + (bx - ax) * t / n) / c)},${Math.floor((ay + (by - ay) * t / n) / c)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!this.map.has(key)) this.map.set(key, []);
      this.map.get(key).push([ax, ay, bx, by, tag]);
    }
  }
  // distances along the ray (x, y) + t (ux, uy), 0 < t < len, where it crosses a segment, with their tags
  hits(x, y, ux, uy, len) {
    const c = this.cell, out = [], done = new Set();
    for (let t = 0; t <= len + c; t += c / 2) {
      const cx = Math.floor((x + ux * t) / c), cy = Math.floor((y + uy * t) / c);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const key = `${cx + i},${cy + j}`;
        if (done.has(key)) continue;
        done.add(key);
        for (const s of this.map.get(key) || []) {
          const [ax, ay, bx, by, tag] = s, ex = bx - ax, ey = by - ay, den = ux * ey - uy * ex;
          if (Math.abs(den) < 1e-9) continue;
          const qx = ax - x, qy = ay - y, tt = (qx * ey - qy * ex) / den, u = (qx * uy - qy * ux) / den;
          if (tt > 0 && tt < len && u >= 0 && u <= 1) out.push([tt, tag, s]);
        }
      }
    }
    // a segment registered in several cells is found once per cell
    const uniq = new Map();
    for (const h of out) uniq.set(h[2], h);
    return [...uniq.values()].sort((a, b) => a[0] - b[0]);
  }
}

// pts: closed centreline [[x, y], ...] in local metres (racing direction); elements: Overpass elements;
// toLocal(lat, lon) -> [x, y]; hw: the half-width to assume where no track area is mapped. Returns per point
// and side (index 0 left, 1 right): edge (distance from the centreline to the mapped track edge, NaN if none),
// wall (to the barrier, NaN if none within `reach`), surf (0 tarmac, 1 grass, 2 gravel, -1 unknown).
// pitLines: pit lane centrelines ([[x, y], ...] local); the pit wall is taken to stand PIT_WALL m before one.
export function measureSides(pts, elements, toLocal, hw, {reach = 80, pitLines = []} = {}) {
  const edges = new Grid(), walls = new Grid(), covers = [];
  for (const l of pitLines) for (let k = 1; k < l.length; k++) walls.add(...l[k - 1], ...l[k], 'pit lane');
  for (const e of elements) {
    const t = e.tags || {}, ls = lines(e, toLocal);
    if (!ls.length) continue;
    if (isTrackArea(t) && closed(ls)) for (const l of ls) for (let k = 1; k < l.length; k++) edges.add(...l[k - 1], ...l[k]);
    if (isBarrier(t)) for (const l of ls) for (let k = 1; k < l.length; k++) walls.add(...l[k - 1], ...l[k], t.barrier || (t.building ? 'building' : 'water'));
    const s = surfaceOf(t);
    if (s >= 0 && closed(ls)) {
      const sh = shape(ls);
      if (sh.area < MAX_COVER_AREA) covers.push({...sh, s});
    }
  }
  covers.sort((a, b) => a.area - b.area);          // the smallest area containing a point says what is there
  const cover = (x, y) => { for (const c of covers) if (inside(c, x, y)) return c.s; return -1; };
  const trackAreas = elements.filter(e => isTrackArea(e.tags || {})).map(e => lines(e, toLocal)).filter(closed).map(shape);
  const onTrackArea = (x, y) => trackAreas.some(sh => inside(sh, x, y));

  const n = pts.length, out = {edge: [new Float64Array(n), new Float64Array(n)], wall: [new Float64Array(n), new Float64Array(n)],
    surf: [new Int8Array(n), new Int8Array(n)], barrier: [[], []]};
  for (let i = 0; i < n; i++) {
    const p = pts[(i - 1 + n) % n], q = pts[(i + 1) % n], tx = q[0] - p[0], ty = q[1] - p[1], tl = Math.hypot(tx, ty);
    const [x, y] = pts[i], inArea = onTrackArea(x, y);
    for (const side of [0, 1]) {
      const sg = side ? -1 : 1, ux = -ty / tl * sg, uy = tx / tl * sg;   // left = +normal
      // track edge: the first crossing of a track area's outline, if the centreline lies on a track area
      let edge = NaN;
      if (inArea) { const h = edges.hits(x, y, ux, uy, 25); if (h.length) edge = h[0][0]; }
      // barrier: the first one beyond (or at) the edge; a barrier well inside the track is a mapping error
      const e0 = Number.isFinite(edge) ? edge : hw[i], from = e0 - 0.5;
      const wh = walls.hits(x, y, ux, uy, reach).map(h => h[1] === 'pit lane' ? [Math.max(e0 + 1, h[0] - PIT_WALL), ...h.slice(1)] : h)
        .sort((a, b) => a[0] - b[0]).find(h => h[0] >= from);
      const wall = wh ? wh[0] : NaN;
      // surface: the most common ground cover from 1.5 m past the edge (after the kerb) to the barrier, up to 20 m
      let surf = -1;
      {
        const stop = Math.min(Number.isFinite(wall) ? wall - 0.5 : Infinity, e0 + 20), count = [0, 0, 0];
        for (let d = e0 + 1.5; d <= stop; d += 1.5) { const s = cover(x + ux * d, y + uy * d); if (s >= 0) count[s]++; }
        const best = count.indexOf(Math.max(...count));
        if (count[best] > 0) surf = best;
      }
      out.edge[side][i] = edge; out.wall[side][i] = wall; out.surf[side][i] = surf;
      out.barrier[side].push(wh ? wh[1] : null);
    }
  }
  return out;
}

// Distance from each centreline point to the first of `lines` (polylines [[x, y], ...]) along the normal on
// each side (index 0 left, 1 right), NaN if none within `reach`.
export function edgesFromLines(pts, lines, reach = 25) {
  const g = new Grid();
  for (const l of lines) for (let k = 1; k < l.length; k++) g.add(...l[k - 1], ...l[k], 'edge');
  const n = pts.length, out = [new Float64Array(n), new Float64Array(n)];
  for (let i = 0; i < n; i++) {
    const p = pts[(i - 1 + n) % n], q = pts[(i + 1) % n], tx = q[0] - p[0], ty = q[1] - p[1], tl = Math.hypot(tx, ty);
    for (const side of [0, 1]) {
      const sg = side ? -1 : 1, h = g.hits(pts[i][0], pts[i][1], -ty / tl * sg, tx / tl * sg, reach);
      out[side][i] = h.length ? h[0][0] : NaN;
    }
  }
  return out;
}
