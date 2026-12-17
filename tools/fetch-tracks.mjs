// Import real circuit layouts from OpenStreetMap.
//
//   node tools/fetch-tracks.mjs            fetch (cached in tools/.cache) and write web/tracks/circuits.json
//                                          (OpenStreetMap, ODbL) and web/tracks/tum-widths.json (TUM widths, LGPL-3.0)
//
// For each circuit: download the highway=raceway ways in a small bounding box (Overpass API),
// drop pit lanes, split the ways into a graph at junctions, and pick the closed loop whose length is
// closest to the official lap length. Track data (c) OpenStreetMap contributors, ODbL 1.0.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {smoothLoop, resampleClosed, curvature} from '../web/js/track.js';
import {measureSides, edgesFromLines} from './track-sides.mjs';
import {tumTrack, fitTum} from './tum-widths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, 'tools', '.cache');
const OUT = path.join(ROOT, 'web', 'tracks', 'circuits.json');
const TUM_OUT = path.join(ROOT, 'web', 'tracks', 'tum-widths.json');
const ENDPOINT = 'https://overpass-api.de/api/interpreter';

// bbox: [south, west, north, east]; length: official lap (m); cw: true if raced clockwise.
// halfWidth: half the track width (m); runoff: typical run-off before the barrier (m).
// widen (optional): hand corrections, [{at: [lat, lon] of a corner's apex, outside: metres to add on the outside
// of the corner, span: metres along the lap on each side over which it fades out (or before / after the apex
// separately), hold: metres after the apex kept at the full amount}]; the inside edge stays put. Where
// corrections overlap, the larger one counts.
export const CIRCUITS = [
  {id: 'monza', name: 'Monza', country: 'Italy', bbox: [45.603, 9.268, 45.636, 9.302], length: 5793, cw: true, halfWidth: 6.5, runoff: 14},
  {id: 'silverstone', name: 'Silverstone', country: 'United Kingdom', relation: 51160, bbox: [52.055, -1.050, 52.092, -0.995], length: 5891, cw: true, halfWidth: 7.0, runoff: 16},
  {id: 'red-bull-ring', name: 'Red Bull Ring', country: 'Austria', bbox: [47.213, 14.753, 47.231, 14.777], length: 4318, cw: true, halfWidth: 6.5, runoff: 14},
  {id: 'monaco', name: 'Monaco', country: 'Monaco', relation: 148194, bbox: [43.728, 7.410, 43.745, 7.436], length: 3337, cw: true, halfWidth: 4.5, runoff: 1.5,
    // the hairpin: wider on the outside than OSM's lanes give, a little more from mid-corner to the exit (checked by eye on aerial photos)
    widen: [{at: [43.740246, 7.429661], outside: 1.5, span: 30}, {at: [43.740246, 7.429661], outside: 2.25, before: 8, hold: 12, after: 30}]},
  {id: 'baku', name: 'Baku', country: 'Azerbaijan', relation: 11266687, bbox: [40.355, 49.825, 40.382, 49.866], length: 6003, cw: false, halfWidth: 5.0, runoff: 2.5},
  {id: 'mexico-city', name: 'Mexico City', country: 'Mexico', bbox: [19.395, -99.100, 19.413, -99.080], length: 4304, cw: true, halfWidth: 6.5, runoff: 10},
  {id: 'spa', name: 'Spa-Francorchamps', country: 'Belgium', bbox: [50.418, 5.950, 50.450, 5.996], length: 7004, cw: true, halfWidth: 6.5, runoff: 12},
  {id: 'interlagos', name: 'Interlagos', country: 'Brazil', relation: 6781071, bbox: [-23.711, -46.706, -23.696, -46.691], length: 4309, cw: false, halfWidth: 6.5, runoff: 8},
  {id: 'zandvoort', name: 'Zandvoort', country: 'Netherlands', relation: 13545573, bbox: [52.382, 4.534, 52.395, 4.550], length: 4259, cw: true, halfWidth: 5.5, runoff: 6},
  {id: 'montreal', name: 'Montreal', country: 'Canada', bbox: [45.494, -73.533, 45.513, -73.514], length: 4361, cw: true, halfWidth: 6.0, runoff: 4},
];

const PIT = /pit[ _-]?(lane|road|exit|entry|entrance|in|out|straat)\b|^pit$|stands|boxen|garage|paddock|kart/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// kind: '' = the circuit (relation ways, or raceway ways in the bbox); 'raceways' = raceway ways in the
// bbox, pit lanes included; 'roads' = the street network, used to fill holes in a circuit relation;
// 'line' = start/finish nodes (the relation's member nodes, and nodes in the bbox tagged as a finish line);
// 'around' = what lies beside the track: track surface areas, barriers, buildings and ground cover
export async function overpass(c, kind = '') {
  fs.mkdirSync(CACHE, {recursive: true});
  if (kind === 'raceways' && !c.relation) kind = '';
  const file = path.join(CACHE, `${c.id}${kind ? '-' + kind : c.relation ? '-rel' : ''}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const [s, w, n, e] = c.bbox, bb = `${s},${w},${n},${e}`;
  const q = kind === 'roads' ? `[out:json][timeout:90];way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|raceway)(_link)?$"](${bb});out geom;`
    : kind === 'line' ? `[out:json][timeout:90];(${c.relation ? `relation(${c.relation});node(r);` : ''}node[~"."~"finish|start.?line|ziel|traguardo|arriv|d.part",i](${bb}););out;`
    : kind === 'around' ? `[out:json][timeout:180];(way["area:highway"](${bb});relation["area:highway"](${bb});`
      + `way["highway"]["area"="yes"](${bb});way["barrier"](${bb});way["building"](${bb});relation["building"](${bb});`
      + `way["landuse"](${bb});relation["landuse"](${bb});way["natural"](${bb});relation["natural"](${bb});`
      + `way["surface"][!"highway"](${bb});way["leisure"](${bb});way["amenity"="parking"](${bb}););out geom;`
    : c.relation && !kind ? `[out:json][timeout:60];relation(${c.relation});out body;way(r);out geom;`
    : `[out:json][timeout:60];way["highway"="raceway"](${bb});out geom;`;
  for (let attempt = 0, wait = 15; attempt < 10; attempt++, wait = Math.min(wait * 2, 600)) {   // the public server is often full
    const res = await fetch(ENDPOINT, {method: 'POST', body: new URLSearchParams({data: q}),
      headers: {'User-Agent': 'SingleSeaterAI-track-import/0.1'}});
    const text = await res.text();
    if (res.ok && text.trimStart().startsWith('{')) {
      fs.writeFileSync(file, text);
      await sleep(5000);                              // be polite to the public server
      return JSON.parse(text);
    }
    console.log(`  ${c.name}: server busy (${res.status}), retrying in ${wait}s`);
    await sleep(wait * 1000);
  }
  throw new Error(`${c.name}: Overpass unavailable`);
}

// The start/finish line, as an index into the loop `pts` (local metres), and where it came from:
//   1. the circuit relation's finish (or start-finish) node, or a node tagged as a finish line
//      (raceway=start-finish, name=Finish Line, ...); then a start node or the starter's tower;
//      Either must lie within 150 m of the main pit lane, where there is one;
//   2. else the middle of the stretch where the pit lane runs beside the track (race start lines are by the pits).
const PIT_LANE = /pit ?lane|pitstraat|boxenstra|voie des stands|puits/i, NOT_MAIN_PIT = /support|\bnational|exit|sortie|entry|entr[ée]e/i;
// The circuit's main pit lane ways: from the circuit data, else the raceways in the bbox; only ways at least
// 30% as long as the longest.
async function pitLanes(c, data) {
  const isPit = w => w.type === 'way' && w.geometry && (w.tags?.raceway === 'pit_lane' || PIT_LANE.test([w.tags?.name, w.tags?.['name:en'], w.tags?.['name:fr']].join(' ')))
    && !NOT_MAIN_PIT.test(w.tags?.name || '');
  let pit = data.elements.filter(isPit);
  if (!pit.length) pit = (await overpass(c, 'raceways')).elements.filter(isPit);
  // the main pit lane is the long one: a much shorter "pit lane" belongs to something else (Spa's kart track)
  const len = w => w.geometry.reduce((s, q, k) => k ? s + Math.hypot((q.lat - w.geometry[k - 1].lat) * 110540,
    (q.lon - w.geometry[k - 1].lon) * 111320 * Math.cos(q.lat * Math.PI / 180)) : 0, 0);
  const longest = Math.max(0, ...pit.map(len));
  return pit.filter(w => len(w) >= 0.3 * longest);
}

const PIT_REACH = 150;   // m
async function startLine(c, pts, data, lat0, lon0) {
  const nearest = (x, y) => {
    let bi = -1, bd = Infinity;
    pts.forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; bi = i; } });
    return [bi, bd];
  };
  const line = await overpass(c, 'line');
  const rel = data.elements.find(e => e.type === 'relation');
  const roleOf = new Map((rel?.members || []).filter(m => m.type === 'node').map(m => [m.ref, m.role]));
  const marks = line.elements.filter(e => e.type === 'node').map(e => {
    const role = roleOf.get(e.id) || '', name = Object.values(e.tags || {}).join(' ');
    const rank = /finish/.test(role) ? 0 : /finish|ziel|traguardo|arriv[ée]e/i.test(name) ? 1 : /start/.test(role) ? 2
      : /start.?line/i.test(name) ? 3 : /tower/.test(e.tags?.man_made) && /\bd[ée]part\b|\bstart/i.test(name) ? 4 : 9;
    return {e, rank, role: role || (rank === 4 ? `"${e.tags.name}" (starter's tower)` : name)};
  }).filter(m => m.rank < 9).sort((a, b) => a.rank - b.rank);
  // pit lane: ways of the relation if it has them, else the raceways in the bbox
  const pit = await pitLanes(c, data);
  // a start line is on the pit straight: a mark further than PIT_REACH m from the main pit lane is something
  // else (Spa's kart track has its own start/finish line beside the circuit, 1 km from the pits) and is skipped
  const pitPts = pit.flatMap(w => w.geometry.map(q => toLocal(q.lat, q.lon, lat0, lon0)));
  for (const m of marks) {
    const p = toLocal(m.e.lat, m.e.lon, lat0, lon0), [i, d] = nearest(...p);
    if (d >= (m.rank === 4 ? 80 : 30)) continue;
    const toPit = pitPts.length ? Math.min(...pitPts.map(q => Math.hypot(q[0] - p[0], q[1] - p[1]))) : 0;
    if (toPit > PIT_REACH) { console.log(`  start/finish: skipped OSM ${m.role} ${m.e.id}, ${toPit.toFixed(0)} m from the pit lane`); continue; }
    return {i, source: `OSM ${m.role}${m.rank === 4 ? '' : ' node'}`};
  }
  // sample the pit lane every 2 m; a track point is "beside the pits" when a stretch of pit lane runs
  // parallel to it 8-60 m away (closer is an entry or exit lane merging); the line is put in the middle
  // of the longest run of such points
  const n = pts.length, samples = [];
  for (const w of pit) {
    const g = w.geometry.map(q => toLocal(q.lat, q.lon, lat0, lon0));
    for (let k = 1; k < g.length; k++) {
      const dx = g[k][0] - g[k - 1][0], dy = g[k][1] - g[k - 1][1], len = Math.hypot(dx, dy);
      if (len < 0.1) continue;
      for (let t = 0; t < len; t += 2) samples.push([g[k - 1][0] + dx * t / len, g[k - 1][1] + dy * t / len, dx / len, dy / len]);
    }
  }
  // on the loop resampled every 2 m, so runs count metres: a point is beside the pits when a pit lane runs
  // parallel to it 8-60 m away, and on a straight when the track turns less than 8 degrees within 30 m each way
  // (Spa's pit lane also runs beside the Bus Stop chicane, which it bypasses)
  const R = resampleClosed(pts, 2), m = R.length;
  const beside = R.map((p, i) => {
    const q = R[(i + 1) % m], tx = q[0] - p[0], ty = q[1] - p[1], tl = Math.hypot(tx, ty) || 1;
    const a = R[(i - 15 + m) % m], b = R[(i + 15) % m];
    const h1 = Math.atan2(p[1] - a[1], p[0] - a[0]), h2 = Math.atan2(b[1] - p[1], b[0] - p[0]);
    const straight = Math.abs(Math.atan2(Math.sin(h2 - h1), Math.cos(h2 - h1))) < 8 * Math.PI / 180;
    return straight && samples.some(([x, y, ux, uy]) => {
      const d = Math.hypot(x - p[0], y - p[1]);
      return d >= 8 && d <= 60 && Math.abs((ux * tx + uy * ty) / tl) > 0.94;
    });
  });
  let best = 0, bestEnd = -1, run = 0;
  for (let i = 0; i < 2 * m; i++) {
    if (beside[i % m]) { run++; if (run > best && run <= m) { best = run; bestEnd = i; } } else run = 0;
  }
  if (best >= 10) {
    const mid = R[((bestEnd - Math.floor(best / 2)) % m + m) % m];
    return {i: nearest(mid[0], mid[1])[0], source: 'pit straight'};
  }
  return {i: 0, source: 'unknown'};
}

function toLocal(lat, lon, lat0, lon0) {
  return [(lon - lon0) * Math.cos(lat0 * Math.PI / 180) * 111320, (lat - lat0) * 110540];
}

// Split ways at junctions into edges, then find the closed loop closest to the target length.
function bestLoop(ways, target, lat0, lon0) {
  const count = new Map();
  for (const w of ways) w.nodes.forEach((id, k) => count.set(id, (count.get(id) || 0) + (k === 0 || k === w.nodes.length - 1 ? 2 : 1)));
  const pos = new Map();
  for (const w of ways) w.nodes.forEach((id, k) => pos.set(id, toLocal(w.geometry[k].lat, w.geometry[k].lon, lat0, lon0)));
  const edges = [];
  for (const w of ways) {
    let start = 0;
    for (let k = 1; k < w.nodes.length; k++) {
      if (count.get(w.nodes[k]) > 1 || k === w.nodes.length - 1) {
        const ids = w.nodes.slice(start, k + 1);
        let len = 0;
        for (let j = 1; j < ids.length; j++) { const a = pos.get(ids[j - 1]), b = pos.get(ids[j]); len += Math.hypot(b[0] - a[0], b[1] - a[1]); }
        if (ids[0] !== ids[ids.length - 1] || ids.length > 2) edges.push({a: ids[0], b: ids[ids.length - 1], ids, len});
        start = k;
      }
    }
  }
  const adj = new Map();
  edges.forEach((e, i) => { for (const v of [e.a, e.b]) { if (!adj.has(v)) adj.set(v, []); adj.get(v).push(i); } });
  let best = null;
  const limit = target * 1.4;
  let budget = 2e6;
  // DFS for simple cycles (graphs here are small)
  for (const startV of adj.keys()) {
    const used = new Set(), visited = new Set([startV]);
    const dfs = (v, len, path) => {
      if (--budget < 0) return;
      for (const ei of adj.get(v)) {
        if (used.has(ei)) continue;
        const e = edges[ei], w = e.a === v ? e.b : e.a, L = len + e.len;
        if (L > limit) continue;
        if (w === startV) {
          if (L < 0.6 * target) continue;
          const err = Math.abs(L - target);
          if (!best || err < best.err) best = {err, len: L, path: [...path, [ei, v]]};
          continue;
        }
        if (visited.has(w)) continue;
        used.add(ei); visited.add(w);
        dfs(w, L, [...path, [ei, v]]);
        used.delete(ei); visited.delete(w);
      }
    };
    dfs(startV, 0, []);
  }
  if (!best) return null;
  const pts = [];
  for (const [ei, from] of best.path) {
    const e = edges[ei], ids = e.a === from ? e.ids : [...e.ids].reverse();
    ids.slice(0, -1).forEach(id => pts.push(pos.get(id)));
  }
  return {pts, length: best.len};
}

// Street/permanent circuits with an OSM circuit relation: chain its member ways in order,
// flipping each so it starts where the previous one ended (bridges small mapping gaps).
function chainRelation(rel, elements, lat0, lon0) {
  const byId = new Map(elements.filter(e => e.type === 'way' && e.geometry).map(w => [w.id, w]));
  const seen = new Set(), segs = [];
  for (const m of rel.members) {
    if (m.type !== 'way' || seen.has(m.ref) || !byId.has(m.ref) || PIT.test(m.role || '')) continue;
    const w = byId.get(m.ref);
    if (PIT.test(w.tags?.name || '') || w.tags?.highway === 'service') continue;
    seen.add(m.ref);
    segs.push(w.geometry.map(g => toLocal(g.lat, g.lon, lat0, lon0)));
  }
  if (segs.length < 2) return null;
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  // greedy: attach the unused way whose end is closest to either end of the chain
  let pts = [...segs.shift()];
  let maxGap = 0;
  while (segs.length) {
    const head = pts[0], tail = pts[pts.length - 1];
    let best = null;
    segs.forEach((sg, k) => {
      for (const [atTail, ref] of [[true, tail], [false, head]])
        for (const rev of [false, true]) {
          const e = rev ? sg[sg.length - 1] : sg[0], d = dist(e, ref);
          if (!best || d < best.d) best = {k, atTail, rev, d};
        }
    });
    let sg = segs.splice(best.k, 1)[0];
    // appended at the tail: the way's first point meets the tail; at the head: its last point meets it
    if (best.atTail) { if (best.rev) sg = [...sg].reverse(); pts.push(...(best.d < 0.5 ? sg.slice(1) : sg)); }
    else { if (!best.rev) sg = [...sg].reverse(); pts = [...(best.d < 0.5 ? sg.slice(0, -1) : sg), ...pts]; }
    maxGap = Math.max(maxGap, best.d);
  }
  if (dist(pts[0], pts[pts.length - 1]) < 0.5) pts.pop();
  maxGap = Math.max(maxGap, dist(pts[0], pts[pts.length - 1]));
  let len = 0;
  for (let i = 0; i < pts.length; i++) len += dist(pts[i], pts[(i + 1) % pts.length]);
  if (maxGap > 80) { console.log(`  relation has a ${maxGap.toFixed(0)} m hole`); return null; }
  return {pts, length: len};
}

// For every dead end of the circuit graph, find the shortest street path (Dijkstra) to another
// dead end and add it as a synthetic way.
function bridgeGaps(ways, roads, maxLen) {
  const key = g => `${g.lat.toFixed(7)},${g.lon.toFixed(7)}`;
  const deg = new Map();
  for (const w of ways) w.nodes.forEach((k, i) => deg.set(k, (deg.get(k) || 0) + (i === 0 || i === w.nodes.length - 1 ? 1 : 2)));
  const dead = [...deg].filter(([, d]) => d === 1).map(([k]) => k);
  const coord = new Map(), adj = new Map();
  const link = (a, b) => {
    const [pa, pb] = [coord.get(a), coord.get(b)];
    const d = Math.hypot((pb.lon - pa.lon) * 111320 * Math.cos(pa.lat * Math.PI / 180), (pb.lat - pa.lat) * 110540);
    for (const [u, v] of [[a, b], [b, a]]) { if (!adj.has(u)) adj.set(u, []); adj.get(u).push([v, d]); }
  };
  for (const w of [...roads, ...ways]) {
    const ks = w.geometry.map(key);
    w.geometry.forEach((g, i) => coord.set(ks[i], g));
    for (let i = 1; i < ks.length; i++) link(ks[i - 1], ks[i]);
  }
  const deadSet = new Set(dead), out = [], done = new Set();
  for (const src of dead) {
    if (done.has(src) || !adj.has(src)) continue;
    const dist = new Map([[src, 0]]), prev = new Map(), q = [[0, src]];
    let hit = null;
    while (q.length) {
      q.sort((a, b) => b[0] - a[0]);
      const [d, u] = q.pop();
      if (d > dist.get(u)) continue;
      if (u !== src && deadSet.has(u) && !done.has(u)) { hit = u; break; }
      if (d > maxLen) break;
      for (const [v, w] of adj.get(u) || []) {
        if (d + w < (dist.get(v) ?? Infinity)) { dist.set(v, d + w); prev.set(v, u); q.push([d + w, v]); }
      }
    }
    if (!hit) continue;
    const path = [hit];
    while (path[path.length - 1] !== src) path.push(prev.get(path[path.length - 1]));
    done.add(src); done.add(hit);
    const geometry = path.reverse().map(k => coord.get(k));
    out.push({type: 'way', id: `bridge-${out.length}`, tags: {}, geometry, nodes: path});
  }
  return out;
}

// Join way ends that stop within 3 m of another way's node (mapping gaps).
function snapEnds(ways) {
  const all = [];
  for (const w of ways) w.geometry.forEach((g, k) => all.push({key: w.nodes[k], lat: g.lat, lon: g.lon, w}));
  for (const w of ways) for (const k of [0, w.nodes.length - 1]) {
    const g = w.geometry[k];
    let best = null, bd = 3;
    for (const o of all) {
      if (o.w === w || o.key === w.nodes[k]) continue;
      const d = Math.hypot((o.lon - g.lon) * 111320 * Math.cos(g.lat * Math.PI / 180), (o.lat - g.lat) * 110540);
      if (d < bd) { bd = d; best = o; }
    }
    if (best) w.nodes[k] = best.key;
  }
}

// Track width (m) at every loop point, from the OSM way it lies on:
//   width=* tag (trusted if >= 9 m on a raceway, >= 6 m on a street), else
//   lanes=* on street circuits (3.5 m a lane, at least 7.5 m), else the circuit's default.
function wayWidth(w, c) {
  const t = w.tags || {}, raceway = t.highway === 'raceway';
  const tagged = parseFloat(t.width ?? t.est_width);
  if (Number.isFinite(tagged) && tagged >= (raceway ? 9 : 6) && tagged <= 30) return [tagged, 'width tag'];
  const lanes = parseInt(t.lanes);
  if (!raceway && Number.isFinite(lanes) && lanes > 0) return [Math.min(Math.max(lanes * 3.5, 7.5), 22), 'lanes'];
  return [2 * c.halfWidth, 'default'];
}

function widthsAlong(pts, ways, c, lat0, lon0) {
  const nodes = [];
  for (const w of ways) {
    const [width, src] = wayWidth(w, c);
    for (const g of w.geometry) nodes.push([...toLocal(g.lat, g.lon, lat0, lon0), width, src]);
  }
  const w = new Float64Array(pts.length), count = {}, srcs = [];
  pts.forEach((p, i) => {
    let best = null, bd = 6;                       // nearest way node within 6 m
    for (const q of nodes) { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < bd) { bd = d; best = q; } }
    const [width, src] = best ? [best[2], best[3]] : [2 * c.halfWidth, 'default'];
    w[i] = width; srcs[i] = src; count[src] = (count[src] || 0) + 1;
  });
  // carry each value along the polyline to points between distant nodes, then blend over ~60 m
  const n = pts.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0, wsum = 0;
    for (let k = -Math.min(60, n >> 1); k <= Math.min(60, n >> 1); k++) {
      const j = ((i + k) % n + n) % n;
      const d = Math.hypot(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]);
      if (d > 60) continue;
      const wt = 1 - d / 60; sum += wt * w[j]; wsum += wt;
    }
    out[i] = wsum ? sum / wsum : w[i];
  }
  const total = Object.values(count).reduce((a, b) => a + b, 0);
  const sources = Object.fromEntries(Object.entries(count).map(([k, v]) => [k, Math.round(100 * v / total) + '%']));
  return {w: out, sources, srcs};
}

const signedArea = pts => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

// ---------------------------------------------------------------- beside the track (tools/track-sides.mjs)
// Circular helpers over per-point values; NaN = unknown.
function medianValid(a, half) {
  const n = a.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(a[i])) { out[i] = NaN; continue; }
    const v = [];
    for (let k = -half; k <= half; k++) { const x = a[((i + k) % n + n) % n]; if (Number.isFinite(x)) v.push(x); }
    v.sort((p, q) => p - q); out[i] = v[v.length >> 1];
  }
  return out;
}
// fill unknown stretches up to maxGap points long by linear interpolation between their known ends
function fillGaps(a, maxGap) {
  const n = a.length, out = Float64Array.from(a), start = a.findIndex(Number.isFinite);
  if (start < 0) return out;
  for (let j = 0; j < n;) {
    const i = (start + j) % n;
    if (Number.isFinite(a[i])) { j++; continue; }
    let len = 0;
    while (len < n && !Number.isFinite(a[(i + len) % n])) len++;
    if (len <= maxGap) {
      const a0 = a[(i - 1 + n) % n], a1 = a[(i + len) % n];
      for (let q = 0; q < len; q++) out[(i + q) % n] = a0 + (a1 - a0) * (q + 1) / (len + 1);
    }
    j += len;
  }
  return out;
}
function blend(a, half) {
  const n = a.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, ws = 0;
    for (let k = -half; k <= half; k++) { const w = 1 - Math.abs(k) / (half + 1); s += w * a[((i + k) % n + n) % n]; ws += w; }
    out[i] = s / ws;
  }
  return out;
}
const share = (mask, n) => Math.round(100 * mask.filter(Boolean).length / n) + '%';

// TUM racetrack database names of our circuits (tools/tum-widths.mjs)
const TUM = {monza: 'Monza', silverstone: 'Silverstone', 'red-bull-ring': 'Spielberg', spa: 'Spa', 'mexico-city': 'MexicoCity',
  montreal: 'Montreal', interlagos: 'SaoPaulo', zandvoort: 'Zandvoort'};
const AGREE = 2;          // m: widths of the two sources further apart than this are flagged
const SAME_LAYOUT = 6;    // m: TUM is only used where its centreline is this close to ours (the fit itself is good to 1.4-3 m)
const MIN_PERMANENT = 10; // m: a narrower measured width on a permanent circuit (FIA asks for about 12 m) is not used

const isStreet = c => c.runoff <= 3;
const plausible = (c, l, r) => l >= 2 && r >= 2 && l + r >= (isStreet(c) ? 6 : MIN_PERMANENT) && l + r <= 24;
const tooNarrow = (c, l, r) => !isStreet(c) && l >= 2 && r >= 2 && l + r < MIN_PERMANENT;

// Stretches of at least 40 m flagged with the same kind (gaps of up to 12 m bridged): flag[i] = {kind, osm?, tum?} or null.
function flagStretches(pts, flag) {
  const n = pts.length, flags = [], cum = [0];
  for (let i = 1; i <= n; i++) cum.push(cum[i - 1] + Math.hypot(pts[i % n][0] - pts[i - 1][0], pts[i % n][1] - pts[i - 1][1]));
  for (let i = 0; i < n;) {
    const k = flag[i]?.kind;
    if (!k) { i++; continue; }
    let last = i;
    for (let j = i + 1; j < n && j - last <= 3; j++) if (flag[j]?.kind === k) last = j;
    const run = flag.slice(i, last + 1).filter(f => f?.kind === k), mean = key => run.reduce((s, f) => s + (f[key] ?? NaN), 0) / run.length;
    if (cum[last + 1] - cum[i] >= 40) flags.push({from: +(cum[i] / 1000).toFixed(2), to: +(cum[last + 1] / 1000).toFixed(2), kind: k,
      ...(Number.isFinite(mean('osm')) ? {osm: +mean('osm').toFixed(1)} : {}), ...(Number.isFinite(mean('tum')) ? {tum: +mean('tum').toFixed(1)} : {})});
    i = last + 1;
  }
  return flags;
}
const sourcesShare = src => {
  const count = {};
  src.forEach(s => { count[s] = (count[s] || 0) + 1; });
  return Object.fromEntries(Object.entries(count).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, Math.round(100 * v / src.length) + '%']));
};
// move points along their normal (left +) by shift[i]
function shiftAlong(pts, shift) {
  const n = pts.length;
  return pts.map((p, i) => {
    const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n], tx = b[0] - a[0], ty = b[1] - a[1], tl = Math.hypot(tx, ty);
    return [p[0] - ty / tl * shift[i], p[1] + tx / tl * shift[i], ...p.slice(2)];
  });
}
// a per-point offset from measured values (NaN = none): median-filtered, short gaps filled, clamped to 4 m, blended
const smoothShift = off => blend(Float64Array.from(fillGaps(medianValid(off, 3), 10), v => Number.isFinite(v) ? Math.max(-4, Math.min(4, v)) : 0), 5);

// Hand corrections of a circuit (CIRCUITS[].widen) on the centreline pts: null, or per point the extra width
// delta (m) and the side of the outside (+1 left, -1 right), fading out (cosine) over `before` / `after` m
// (default `span`) from the apex, after holding the full amount `hold` m past it.
function handWidening(c, pts, lat0, lon0) {
  if (!c.widen?.length) return null;
  const n = pts.length, delta = new Float64Array(n), side = new Float64Array(n), k = curvature(pts.map(p => [p[0], p[1]]));
  for (const w of c.widen) {
    const [ax, ay] = toLocal(w.at[0], w.at[1], lat0, lon0);
    let i0 = 0, bd = Infinity;
    pts.forEach((p, i) => { const d = (p[0] - ax) ** 2 + (p[1] - ay) ** 2; if (d < bd) { bd = d; i0 = i; } });
    let turn = 0;
    for (let q = -3; q <= 3; q++) turn += k[(i0 + q + n) % n];
    const out = turn > 0 ? -1 : 1;          // turning left: the outside is on the right
    const pre = Math.round((w.before ?? w.span) / 4), hold = Math.round((w.hold ?? 0) / 4), post = Math.round((w.after ?? w.span) / 4);
    console.log(`  hand correction: ${w.outside} m wider on the ${out > 0 ? 'left' : 'right'} at ${(i0 * 4 / 1000).toFixed(2)} km (${Math.sqrt(bd).toFixed(1)} m from the given point)`);
    for (let q = -pre; q <= hold + post; q++) {   // points in the racing direction: + is towards the exit
      const i = (i0 + q + n) % n, x = q < 0 ? -q / (pre + 1) : q <= hold ? 0 : (q - hold) / (post + 1), f = 0.5 * (1 + Math.cos(Math.PI * x));
      if (w.outside * f > delta[i]) { delta[i] = w.outside * f; side[i] = out; }
    }
  }
  return {delta, side};
}

// OpenStreetMap only (written to circuits.json, ODbL): the final centreline (every 4 m, as web/js/track.js
// would smooth it, moved to the middle of the track outline where OSM maps one), its widths (the outline,
// else width tags, lanes or the circuit's default), and what lies beside it: the distance from the
// centreline to the first barrier (null where OSM has none) and the run-off surface ('.' where unknown).
function osmSides(c, raw, widths, around, pit, lat0, lon0) {
  const toL = (lat, lon) => toLocal(lat, lon, lat0, lon0), els = around.elements;
  const pitLines = pit.map(w => w.geometry.map(g => toL(g.lat, g.lon)));
  // width source of the nearest raw point (width tag, lanes or default)
  const srcAt = p => { let bd = Infinity, b = 0; raw.forEach((q, j) => { const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2; if (d < bd) { bd = d; b = j; } }); return widths.srcs[b]; };
  const measure = pts => measureSides(pts.map(p => [p[0], p[1]]), els, toL, pts.map(p => p[2]), {pitLines});
  let pts = smoothLoop(raw.map((p, i) => [p[0], p[1], widths.w[i]]), c.halfWidth), m = measure(pts);
  const outline = i => plausible(c, m.edge[0][i], m.edge[1][i]);
  const shift = smoothShift(Float64Array.from({length: pts.length}, (_, i) => outline(i) ? (m.edge[0][i] - m.edge[1][i]) / 2 : NaN));
  if (shift.some(v => Math.abs(v) > 0.05)) { pts = resampleClosed(shiftAlong(pts, shift), 4); m = measure(pts); }
  const n = pts.length, src = [], flag = [];
  const measured = fillGaps(medianValid(Float64Array.from({length: n}, (_, i) => {
    src[i] = outline(i) ? 'OSM outline' : srcAt(pts[i]);
    flag[i] = tooNarrow(c, m.edge[0][i], m.edge[1][i]) ? {kind: `OSM outline under ${MIN_PERMANENT} m, not used`, osm: m.edge[0][i] + m.edge[1][i]} : null;
    return outline(i) ? m.edge[0][i] + m.edge[1][i] : NaN;
  }), 2), 5);
  const hw = blend(Float64Array.from(measured, (v, i) => Number.isFinite(v) ? v / 2 : pts[i][2]), 5);
  // barriers: distance from the centreline; gaps up to 40 m are bridged, longer ones left unknown
  const wall = [0, 1].map(side => fillGaps(medianValid(m.wall[side], 3), 10));
  // hand corrections: the centreline moves half the extra width towards the outside, the width grows by all of
  // it, and the barriers (measured from the old centreline) are moved by the same half
  const extra = handWidening(c, pts, lat0, lon0);
  if (extra) {
    for (let i = 0; i < n; i++) if (extra.delta[i]) src[i] = 'hand correction';
    pts = shiftAlong(pts, Float64Array.from(extra.delta, (dl, i) => extra.side[i] * dl / 2));
    for (let i = 0; i < n; i++) {
      const h = extra.side[i] * extra.delta[i] / 2;              // shift, left +
      hw[i] += extra.delta[i] / 2; wall[0][i] += -h; wall[1][i] += h;
    }
  }
  const surf = m.surf.map(a => Array.from(a, v => v < 0 ? '.' : String(v)).join(''));
  const fallback = Array.from({length: n}, (_, i) => srcAt(pts[i]));
  return {pts, hw, m, fallback, extra, widthSources: sourcesShare(src), flags: flagStretches(pts, flag),
    runoffSources: {barriers: share([...wall[0], ...wall[1]].map(Number.isFinite), 2 * n), surfaces: share([...surf[0], ...surf[1]].map(ch => ch !== '.'), 2 * n)},
    // 1 cm: coarser rounding at 4 m spacing shows up as curvature (0.1 m adds bends tighter than 150 m)
    out: {pts: pts.map((p, i) => [+p[0].toFixed(2), +p[1].toFixed(2), +(2 * hw[i]).toFixed(1)]),
      sides: {wallL: Array.from(wall[0], v => Number.isFinite(v) ? +v.toFixed(1) : null), wallR: Array.from(wall[1], v => Number.isFinite(v) ? +v.toFixed(1) : null),
        surfL: surf[0], surfR: surf[1]}}};
}

// The TUM racetrack database on top (written to tum-widths.json, LGPL-3.0): the width to use at every point
// of the OSM centreline. From the OSM outline's width and TUM's: both within 2 m: their mean; further apart:
// the OSM outline (traced by hand, kept up to date), flagged; only TUM: TUM, flagged where an OSM width tag
// or lanes differ by over 2 m; neither: the OSM width. Widths only: TUM's position is known only as well as
// its fit (1.4-3 m), so the centreline stays where OSM puts it. TUM is only used where its centreline is
// within 6 m of ours, and a measured width under 10 m on a permanent circuit is not used (flagged).
async function tumSides(c, osm) {
  if (!TUM[c.id]) return null;
  const rows = await tumTrack(TUM[c.id], CACHE);
  if (!rows) return null;
  const xy = osm.pts.map(p => [p[0], p[1]]), n = xy.length, m = osm.m;
  const fit = fitTum(rows, xy), te = edgesFromLines(xy, fit.edges);
  console.log(`  TUM ${TUM[c.id]}: fitted within ${fit.rms.toFixed(1)} m (rms, worst ${fit.worst.toFixed(0)} m, scale ${fit.scale.toFixed(3)})`);
  const near = xy.map(p => { let bd = Infinity; for (const q of fit.centre) bd = Math.min(bd, (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2); return Math.sqrt(bd); });
  const W = new Float64Array(n).fill(NaN), src = [], flag = [];
  for (let i = 0; i < n; i++) {
    const o = plausible(c, m.edge[0][i], m.edge[1][i]) ? [m.edge[0][i], m.edge[1][i]] : null;
    const same = near[i] <= SAME_LAYOUT, t = same && plausible(c, te[0][i], te[1][i]) ? [te[0][i], te[1][i]] : null;
    const fb = osm.fallback[i];
    flag[i] = !same ? {kind: 'layout differs from TUM'}
      : tooNarrow(c, te[0][i], te[1][i]) ? {kind: `TUM under ${MIN_PERMANENT} m, not used`, osm: o ? o[0] + o[1] : fb === 'default' ? NaN : 2 * osm.hw[i], tum: te[0][i] + te[1][i]} : null;
    const wo = o && o[0] + o[1], wt = t && t[0] + t[1];
    if (o && t) {
      if (Math.abs(wo - wt) <= AGREE) { W[i] = (wo + wt) / 2; src[i] = 'OSM outline + TUM'; }
      else { W[i] = wo; src[i] = 'OSM outline'; flag[i] = {kind: 'OSM outline vs TUM', osm: wo, tum: wt}; }
    } else if (t) {
      W[i] = wt; src[i] = 'TUM';
      if (!flag[i] && fb !== 'default' && Math.abs(t[0] + t[1] - 2 * osm.hw[i]) > AGREE) flag[i] = {kind: `OSM ${fb} vs TUM`, osm: 2 * osm.hw[i], tum: t[0] + t[1]};
    } else if (o) { W[i] = wo; src[i] = 'OSM outline'; }
    else src[i] = fb;
  }
  const measured = fillGaps(medianValid(W, 2), 5);
  const w = blend(Float64Array.from(measured, (v, i) => Number.isFinite(v) ? v : 2 * osm.hw[i]), 5);
  // hand corrections: osm.hw already has them; measured widths get them added (the centreline moved half of it)
  if (osm.extra) for (let i = 0; i < n; i++) if (Number.isFinite(measured[i])) { w[i] += osm.extra.delta[i]; if (osm.extra.delta[i]) src[i] = 'hand correction'; }
  return {id: c.id, tum: TUM[c.id], fit: {rms: +fit.rms.toFixed(1), worst: +fit.worst.toFixed(0), scale: +fit.scale.toFixed(4)},
    widthSources: sourcesShare(src), widthFlags: flagStretches(xy, flag),
    widths: Array.from(w, v => +v.toFixed(1)),
    // TUM's own edges, from the centreline (m; null where TUM has none or the layouts differ), to show in the Tracks tab
    tumL: Array.from(te[0], (v, i) => Number.isFinite(v) && near[i] <= SAME_LAYOUT ? +v.toFixed(1) : null),
    tumR: Array.from(te[1], (v, i) => Number.isFinite(v) && near[i] <= SAME_LAYOUT ? +v.toFixed(1) : null)};
}

async function main() {
  const only = process.argv.slice(2);
  const out = [], tumOut = [];
  for (const c of CIRCUITS) {
    if (only.length && !only.includes(c.id)) continue;
    const data = await overpass(c);
    const ways = data.elements.filter(e => e.type === 'way' && e.geometry && !PIT.test(e.tags?.name || '')
      && !PIT.test(e.tags?.raceway || '') && !PIT.test(e.tags?.service || ''));
    // identify nodes by their coordinates (works whether or not the response carried node ids)
    for (const w of ways) w.nodes = w.geometry.map(g => `${g.lat.toFixed(7)},${g.lon.toFixed(7)}`);
    snapEnds(ways);
    const lat0 = (c.bbox[0] + c.bbox[2]) / 2, lon0 = (c.bbox[1] + c.bbox[3]) / 2;
    const rel = data.elements.find(e => e.type === 'relation');
    let loop = rel ? chainRelation(rel, data.elements, lat0, lon0) : null;
    if (loop && Math.abs(loop.length - c.length) / c.length > 0.05) {
      console.log(`  ${c.name}: relation chain is ${(loop.length / 1000).toFixed(3)} km, trying the loop search instead`);
      loop = null;
    }
    loop = loop || bestLoop(ways, c.length, lat0, lon0);
    if (!loop && c.relation) {
      // fill holes in the relation along the real street network, then search again
      const roads = await overpass(c, 'roads');
      const bridges = bridgeGaps(ways, roads.elements.filter(e => e.type === 'way' && e.geometry), 400);
      console.log(`  ${c.name}: filled ${bridges.length} gap(s) along the street network`);
      loop = bestLoop([...ways, ...bridges], c.length, lat0, lon0);
    }
    if (!loop) { console.log(`${c.name}: no closed loop found among ${ways.length} raceway ways`); continue; }
    let pts = loop.pts;
    const ccw = signedArea(pts) > 0;
    if (ccw === c.cw) pts = pts.reverse();          // orient in the racing direction
    const start = await startLine(c, pts, data, lat0, lon0);
    pts = [...pts.slice(start.i), ...pts.slice(0, start.i)];   // the lap starts at the start/finish line
    const err = (loop.length - c.length) / c.length;
    console.log(`${c.name.padEnd(18)} ${ways.length} ways -> loop ${(loop.length / 1000).toFixed(3)} km (official ${(c.length / 1000).toFixed(3)}, ${(err * 100).toFixed(1)}%)`);
    const widths = widthsAlong(pts, ways, c, lat0, lon0);
    const osm = osmSides(c, pts, widths, await overpass(c, 'around'), await pitLanes(c, data), lat0, lon0);
    const tum = await tumSides(c, osm);
    console.log(`  start/finish line: ${start.source}`);
    const report = (label, w, sources, flags) => {
      console.log(`  ${label}: width ${Math.min(...w).toFixed(1)}-${Math.max(...w).toFixed(1)} m, from ${JSON.stringify(sources)}`);
      for (const f of flags) console.log(`    FLAG ${f.from.toFixed(2)}-${f.to.toFixed(2)} km: ${f.kind}${f.osm || f.tum ? ` (OSM ${f.osm ?? '-'} m, TUM ${f.tum ?? '-'} m)` : ''}`);
    };
    report('OSM', osm.out.pts.map(p => p[2]), osm.widthSources, osm.flags);
    if (tum) report('with TUM', tum.widths, tum.widthSources, tum.widthFlags);
    console.log(`  run-off from OSM: ${JSON.stringify(osm.runoffSources)}`);
    out.push({id: c.id, name: c.name, country: c.country, halfWidth: c.halfWidth, runoff: c.runoff,
      origin: [lat0, lon0],          // latitude, longitude of x = y = 0; x = east, y = north (m), as toLocal
      officialLength: c.length, cw: c.cw, widthSources: osm.widthSources, runoffSources: osm.runoffSources, widthFlags: osm.flags,
      startSource: start.source, ...osm.out});
    if (tum) tumOut.push(tum);
  }
  // merge with the circuits not imported this time
  const merge = (file, fresh, ids) => {
    const prev = only.length && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).circuits : [];
    return [...prev.filter(p => !ids.includes(p.id)), ...fresh];
  };
  const ids = out.map(o => o.id), merged = merge(OUT, out, ids);
  fs.mkdirSync(path.dirname(OUT), {recursive: true});
  fs.writeFileSync(OUT, JSON.stringify({attribution: 'Circuit layouts (c) OpenStreetMap contributors, ODbL 1.0 (openstreetmap.org/copyright)',
    licence: 'This file is a database derived from OpenStreetMap, available under the Open Database Licence 1.0 (opendatacommons.org/licenses/odbl/1-0/).',
    note: 'Centrelines from OSM highway=raceway ways, smoothed. Widths, barriers and run-off surfaces from OSM where mapped (see widthSources and runoffSources); the rest, and some start lines, are approximations. Barriers (wallL, wallR) are distances from the centreline, null where OSM has none.',
    circuits: merged}));
  console.log(`wrote ${OUT} (${merged.length} circuits)`);
  const tumMerged = merge(TUM_OUT, tumOut, ids);
  fs.writeFileSync(TUM_OUT, JSON.stringify({attribution: 'Track widths partly from the TUM racetrack database (github.com/TUMFTM/racetrack-database), LGPL-3.0',
    licence: 'Derived from the TUM racetrack database (Technical University of Munich, Institute of Automotive Technology), '
      + 'licensed under the GNU Lesser General Public License 3.0 (see LICENSE-TUM-widths.md beside this file); this file is under the same licence.',
    changes: 'Each TUM track was fitted onto the OpenStreetMap centreline of circuits.json (rotation, shift, scale) and its edges measured along that '
      + 'centreline every 4 m; where OSM maps the track outline the two widths were combined (see tools/fetch-tracks.mjs, tumSides). '
      + 'widths: the track width (m) at every point of the circuits.json centreline; tumL, tumR: TUM\'s own edges measured from it (m).',
    circuits: tumMerged}));
  console.log(`wrote ${TUM_OUT} (${tumMerged.length} circuits)`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e.message); process.exit(1); });
