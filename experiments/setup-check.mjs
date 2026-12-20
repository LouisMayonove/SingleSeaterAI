// Setup sensitivity: every team of a saved run drives solo 2-lap runs (no damage, no noise) on one track with
// its own setup, each setup value set alone to 0, 0.25, 0.5, 0.75, 1, and 5 random setups. Prints JSON.
//   node experiments/setup-check.mjs real:monza [run file]
import fs from 'fs'; import zlib from 'zlib'; import path from 'path'; import {pathToFileURL} from 'url';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), load = m => import(pathToFileURL(path.join(ROOT, 'web/js', m)).href);
const T = await load('tracks.js'), {TeamTrainer} = await load('rl/teams.js'), {evaluate} = await load('rl/rollout.js'), {SETUP} = await load('setup.js'), {Rng} = await load('rng.js');
const rj = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'web/tracks', f), 'utf8'));
T.setCircuits(T.withTum(rj('circuits.json'), rj('tum-widths.json')));
const TY = {f32: Float32Array, f64: Float64Array, i32: Int32Array};
const rev = (k, v) => { if (v && typeof v === 'object') for (const [t, C] of Object.entries(TY)) if ('__' + t in v) { const b = Buffer.from(v['__' + t], 'base64'); return new C(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); } return v; };
const file = (process.argv[3] || process.env.HOME + '/Downloads/singleseater-s1-round5769.json.gz'), raw = fs.readFileSync(file);
const s = JSON.parse((file.endsWith('.gz') ? zlib.gunzipSync(raw) : raw).toString(), rev);
const tt = TeamTrainer.fromState(s.pre ?? s), key = process.argv[2], tr = T.getTrack(key), rng = new Rng(7);
const run = (t, g) => { const e = evaluate(t.ppo, tr, g, {laps: 2, timeCap: 300, stuckTimeout: 6, repeat: 2, damage: 0}); return e.laps.length >= 2 ? e.laps[1] : null; };
const rnd = Array.from({length: 5}, () => Array.from({length: SETUP.length}, () => rng.random()));
const out = [];
for (const t of tt.teams) {
  const row = {team: t.id, own: Array.from(t.genes.slice(0, 5), v => +v.toFixed(2)), base: run(t, t.genes), one: {}, rand: []};
  SETUP.forEach((sg, i) => row.one[sg.name] = [0, 0.25, 0.5, 0.75, 1].map(v => { const g = Float32Array.from(t.genes); g[i] = v; return run(t, g); }));
  for (const r of rnd) { const g = Float32Array.from(t.genes); g.set(r, 0); row.rand.push(run(t, g)); }
  out.push(row);
}
console.log(JSON.stringify({track: key, rows: out}));
