// Track library: every track has a short key, so workers can rebuild it cheaply.
//   'real:monza'   a real circuit from web/tracks/circuits.json (call setCircuits first), with the widths of
//                  web/tracks/tum-widths.json where that file has them (withTum)
//   'gen:1003'     a generated track from a seed
//   'real:monza~m' a real circuit mirrored (~m), driven the other way (~r) or both (~mr); for experiments

import {Track} from './track.js';
import {GAME_TRACKS, buildGameTrack} from './gametracks.js';

let circuits = [];
const cache = new Map();

// The circuits of circuits.json (OpenStreetMap, ODbL) with the widths of tum-widths.json (TUM racetrack
// database, LGPL-3.0) merged in, as `tum` on each circuit it covers. The files stay separate because of
// their licences; without tum-widths.json (tum null) the circuits use OSM widths only.
export function withTum(data, tum) {
  if (!tum?.circuits?.length) return data;
  const byId = new Map(tum.circuits.map(t => [t.id, t]));
  return {...data, attribution: `${data.attribution}. ${tum.attribution}`,
    circuits: data.circuits.map(c => byId.has(c.id) ? {...c, tum: byId.get(c.id)} : c)};
}

export function setCircuits(data) {
  circuits = data.circuits || [];
  for (const k of [...cache.keys()]) if (k.startsWith('real:')) cache.delete(k);
}
// In the page: fetches circuits.json and, if it is there, tum-widths.json from `base`, and sets them.
export async function loadCircuits(base) {
  const tum = await fetch(`${base}tum-widths.json`).then(r => r.ok ? r.json() : null).catch(() => null);
  const data = withTum(await (await fetch(`${base}circuits.json`)).json(), tum);
  setCircuits(data);
  return data;
}
// A track's name for people: the circuit's name, or 'Generated #1003'; the short form drops '-Francorchamps'.
export const trackName = key => {
  const [kind, id] = key.split(':');
  if (kind === 'game') return GAME_TRACKS[id]?.name ?? id;
  return kind === 'real' ? (circuits.find(c => c.id === id)?.name ?? id) : `Generated #${id}`;
};
export const shortTrackName = key => trackName(key).replace('-Francorchamps', '');
export const circuitList = () => circuits.map(c => ({key: `real:${c.id}`, name: c.name, country: c.country}));

export function getTrack(key) {
  if (cache.has(key)) return cache.get(key);
  const [kind, id] = key.split(':');
  let tr;
  if (id.includes('~')) { const [base, how] = id.split('~'); tr = getTrack(`${kind}:${base}`).transformed(how); }
  else if (kind === 'game') tr = buildGameTrack(id);
  else if (kind === 'real') {
    const d = circuits.find(c => c.id === id);
    if (!d) throw new Error(`unknown circuit ${id} (circuits not loaded?)`);
    tr = Track.fromData(d);
  } else if (kind === 'gen') tr = Track.generate(Number(id));
  else throw new Error(`bad track key ${key}`);
  tr.key = key;
  cache.set(key, tr);
  return tr;
}

// Default training pool: every real circuit plus 10 generated tracks (with hairpins and chicanes).
export function defaultPool(generated = 10) {
  return [...circuits.map(c => `real:${c.id}`), ...Array.from({length: generated}, (_, i) => `gen:${1000 + i}`)];
}
