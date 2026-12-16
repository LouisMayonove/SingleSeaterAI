// Build the imitation start: train candidate brains to copy the autopilot (web/js/imitate.js),
// score each on a benchmark of tracks and start points, and keep the best ones, one per team, in
// web/brains/imitation.json. Rerun after changing the brain's inputs or size.
//
//   node tools/imitate.mjs [candidates=24] [keep=10]

import fs from 'node:fs';
import os from 'node:os';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';

const root = new URL('../', import.meta.url);
const T = await import(new URL('web/js/tracks.js', root));
const I = await import(new URL('web/js/imitate.js', root));
const B = await import(new URL('web/js/brain.js', root));
T.setCircuits(JSON.parse(fs.readFileSync(new URL('web/tracks/circuits.json', root), 'utf8')));
const BENCH = ['real:monza', 'real:monaco', 'real:spa', 'real:silverstone', 'real:baku', 'gen:1001', 'gen:1003'];
const OPTS = {episodes: 4, epochs: 8, rounds: [1, 0.5, 0.2, 0, 0], overWeight: 2};

if (isMainThread) {
  const candidates = +(process.argv[2] || 24), keep = +(process.argv[3] || 10);
  const threads = Math.max(1, Math.min(candidates, os.availableParallelism() - 1));
  const t0 = Date.now(), done = [];
  let next = 0;
  await new Promise(resolve => {
    const launch = () => {
      if (next >= candidates) { if (done.length === candidates) resolve(); return; }
      const seed = 1000 + next++;
      const w = new Worker(new URL(import.meta.url), {workerData: {seed}});
      w.on('message', r => {
        done.push(r);
        console.log(`candidate ${done.length}/${candidates} (seed ${r.seed}): mean ${(100 * r.mean).toFixed(0)}%, worst ${(100 * r.min).toFixed(0)}%, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
        launch(); if (done.length === candidates) resolve();
      });
      w.on('error', e => { console.error(e); process.exit(1); });
    };
    for (let k = 0; k < threads; k++) launch();
  });
  // rank by benchmark score: mean pace, with failed starts (under 50%) counting extra
  const score = r => r.mean - 0.5 * r.paces.filter(p => p < 0.5).length / r.paces.length;
  done.sort((a, b) => score(b) - score(a));
  const best = done.slice(0, keep);
  const out = {
    about: 'Brains trained to copy the autopilot (behaviour cloning with DAgger), the best of ' + candidates + ' candidates. Built by tools/imitate.mjs.',
    obsSize: B.OBS_SIZE, nParams: B.N_PARAMS, layers: B.LAYERS, bench: BENCH, options: OPTS,
    scores: best.map(r => ({seed: r.seed, mean: +r.mean.toFixed(3), worst: +r.min.toFixed(3)})),
    brains: best.map(r => r.packed),
  };
  fs.mkdirSync(new URL('web/brains/', root), {recursive: true});
  fs.writeFileSync(new URL('web/brains/imitation.json', root), JSON.stringify(out));
  console.log(`kept ${best.length}: mean pace ${best.map(r => (100 * r.mean).toFixed(0) + '%').join(' ')}`);
} else {
  const tracks = T.defaultPool().map(k => T.getTrack(k));
  const {brain} = I.imitationBrain(tracks, workerData.seed, OPTS);
  const paces = I.benchmark(brain, BENCH.map(k => T.getTrack(k)));
  parentPort.postMessage({seed: workerData.seed, paces, mean: paces.reduce((a, b) => a + b, 0) / paces.length,
    min: Math.min(...paces), packed: I.packBrains([brain])[0]});
}
