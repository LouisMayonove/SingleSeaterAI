// Track library: every track has a short key, so workers can rebuild it cheaply.
//   'real:monza'   a real circuit from web/tracks/circuits.json (call setCircuits first)
//   'gen:1003'     a generated track from a seed

import {Track} from './track.js';

let circuits = [];
let attribution = '';
const cache = new Map();

export function setCircuits(data) {
  circuits = data.circuits || [];
  attribution = data.attribution || '';
  for (const k of [...cache.keys()]) if (k.startsWith('real:')) cache.delete(k);
}
export const circuitList = () => circuits.map(c => ({key: `real:${c.id}`, name: c.name, country: c.country}));
export const circuitAttribution = () => attribution;

export function getTrack(key) {
  if (cache.has(key)) return cache.get(key);
  const [kind, id] = key.split(':');
  let tr;
  if (kind === 'real') {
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
