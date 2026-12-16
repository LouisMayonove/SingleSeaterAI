// Import real circuit layouts from OpenStreetMap.
//
//   node tools/fetch-tracks.mjs            fetch (cached in tools/.cache) and write web/tracks/circuits.json
//
// For each circuit: download the highway=raceway ways in a small bounding box (Overpass API),
// drop pit lanes, split the ways into a graph at junctions, and pick the closed loop whose length is
// closest to the official lap length. Track data (c) OpenStreetMap contributors, ODbL 1.0.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, 'tools', '.cache');
const OUT = path.join(ROOT, 'web', 'tracks', 'circuits.json');
const ENDPOINT = 'https://overpass-api.de/api/interpreter';

// bbox: [south, west, north, east]; length: official lap (m); cw: true if raced clockwise.
// halfWidth: half the track width (m); runoff: typical run-off before the barrier (m).
export const CIRCUITS = [
  {id: 'monza', name: 'Monza', country: 'Italy', bbox: [45.603, 9.268, 45.636, 9.302], length: 5793, cw: true, halfWidth: 6.5, runoff: 14},
  {id: 'silverstone', name: 'Silverstone', country: 'United Kingdom', relation: 51160, bbox: [52.055, -1.050, 52.092, -0.995], length: 5891, cw: true, halfWidth: 7.0, runoff: 16},
  {id: 'red-bull-ring', name: 'Red Bull Ring', country: 'Austria', bbox: [47.213, 14.753, 47.231, 14.777], length: 4318, cw: true, halfWidth: 6.5, runoff: 14},
  {id: 'monaco', name: 'Monaco', country: 'Monaco', relation: 148194, bbox: [43.728, 7.410, 43.745, 7.436], length: 3337, cw: true, halfWidth: 4.5, runoff: 1.5},
  {id: 'baku', name: 'Baku', country: 'Azerbaijan', relation: 11266687, bbox: [40.355, 49.825, 40.382, 49.866], length: 6003, cw: false, halfWidth: 5.0, runoff: 2.5},
  {id: 'mexico-city', name: 'Mexico City', country: 'Mexico', bbox: [19.395, -99.100, 19.413, -99.080], length: 4304, cw: true, halfWidth: 6.5, runoff: 10},
  {id: 'spa', name: 'Spa-Francorchamps', country: 'Belgium', bbox: [50.418, 5.950, 50.450, 5.996], length: 7004, cw: true, halfWidth: 6.5, runoff: 12},
  {id: 'interlagos', name: 'Interlagos', country: 'Brazil', relation: 6781071, bbox: [-23.711, -46.706, -23.696, -46.691], length: 4309, cw: false, halfWidth: 6.5, runoff: 8},
  {id: 'zandvoort', name: 'Zandvoort', country: 'Netherlands', relation: 13545573, bbox: [52.382, 4.534, 52.395, 4.550], length: 4259, cw: true, halfWidth: 5.5, runoff: 6},
  {id: 'montreal', name: 'Montreal', country: 'Canada', bbox: [45.494, -73.533, 45.513, -73.514], length: 4361, cw: true, halfWidth: 6.0, runoff: 4},
];

const PIT = /pit[ _-]?(lane|road|exit|entry|entrance|in|out|straat)\b|^pit$|stands|boxen|garage|paddock|kart/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function overpass(c, roads = false) {
  fs.mkdirSync(CACHE, {recursive: true});
  const file = path.join(CACHE, `${c.id}${roads ? '-roads' : c.relation ? '-rel' : ''}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const [s, w, n, e] = c.bbox;
  // street circuits: the ways of the OSM circuit relation; permanent circuits: raceway ways in the bbox;
  // roads: the street network, used to fill holes in a circuit relation
  const q = roads ? `[out:json][timeout:90];way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|raceway)(_link)?$"](${s},${w},${n},${e});out geom;`
    : c.relation ? `[out:json][timeout:60];relation(${c.relation});out body;way(r);out geom;`
    : `[out:json][timeout:60];way["highway"="raceway"](${s},${w},${n},${e});out geom;`;
  for (let attempt = 0, wait = 10; attempt < 6; attempt++, wait *= 2) {
    const res = await fetch(ENDPOINT, {method: 'POST', body: new URLSearchParams({data: q}),
      headers: {'User-Agent': 'SingleSeaterAI-track-import/0.1'}});
    const text = await res.text();
    if (res.ok && text.trimStart().startsWith('{')) {
      fs.writeFileSync(file, text);
      return JSON.parse(text);
    }
    console.log(`  ${c.name}: server busy (${res.status}), retrying in ${wait}s`);
    await sleep(wait * 1000);
  }
  throw new Error(`${c.name}: Overpass unavailable`);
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
  const w = new Float64Array(pts.length), count = {};
  pts.forEach((p, i) => {
    let best = null, bd = 6;                       // nearest way node within 6 m
    for (const q of nodes) { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < bd) { bd = d; best = q; } }
    const [width, src] = best ? [best[2], best[3]] : [2 * c.halfWidth, 'default'];
    w[i] = width; count[src] = (count[src] || 0) + 1;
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
  return {w: out, sources};
}

const signedArea = pts => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

async function main() {
  const only = process.argv.slice(2);
  const out = [];
  for (const c of CIRCUITS) {
    if (only.length && !only.includes(c.id)) continue;
    const cached = fs.existsSync(path.join(CACHE, `${c.id}${c.relation ? '-rel' : ''}.json`));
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
      const roads = await overpass(c, true);
      const bridges = bridgeGaps(ways, roads.elements.filter(e => e.type === 'way' && e.geometry), 400);
      console.log(`  ${c.name}: filled ${bridges.length} gap(s) along the street network`);
      loop = bestLoop([...ways, ...bridges], c.length, lat0, lon0);
    }
    if (!loop) { console.log(`${c.name}: no closed loop found among ${ways.length} raceway ways`); continue; }
    let pts = loop.pts;
    const ccw = signedArea(pts) > 0;
    if (ccw === c.cw) pts = pts.reverse();          // orient in the racing direction
    const err = (loop.length - c.length) / c.length;
    console.log(`${c.name.padEnd(18)} ${ways.length} ways -> loop ${(loop.length / 1000).toFixed(3)} km (official ${(c.length / 1000).toFixed(3)}, ${(err * 100).toFixed(1)}%)`);
    const widths = widthsAlong(pts, ways, c, lat0, lon0);
    console.log(`  width ${Math.min(...widths.w).toFixed(1)}-${Math.max(...widths.w).toFixed(1)} m, from ${JSON.stringify(widths.sources)}`);
    out.push({id: c.id, name: c.name, country: c.country, halfWidth: c.halfWidth, runoff: c.runoff,
      officialLength: c.length, cw: c.cw, widthSources: widths.sources,
      pts: pts.map((p, i) => [+p[0].toFixed(1), +p[1].toFixed(1), +widths.w[i].toFixed(1)])});
    if (!cached) await sleep(4000);                   // be polite to the public server
  }
  fs.mkdirSync(path.dirname(OUT), {recursive: true});
  const prev = fs.existsSync(OUT) && !only.length ? null : (fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')).circuits : []);
  const merged = prev ? [...prev.filter(p => !out.some(o => o.id === p.id)), ...out] : out;
  fs.writeFileSync(OUT, JSON.stringify({attribution: 'Circuit layouts (c) OpenStreetMap contributors, ODbL 1.0 (openstreetmap.org/copyright)',
    note: 'Centrelines from OSM highway=raceway ways; widths, run-off and start line are approximations.', circuits: merged}));
  console.log(`wrote ${OUT} (${merged.length} circuits)`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
