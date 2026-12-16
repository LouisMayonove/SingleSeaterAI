// Self-check of the simulation engine (runs in Node, no dependencies):  node tools/check.mjs
// Run before publishing; the GitHub Pages workflow runs it too. Takes about half a minute.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const T = await load('tracks.js');
const {Race} = await load('race.js');
const {Autopilot} = await load('bots.js');
const {raceConfig} = await load('config.js');
const B = await load('brain.js');
const {Rng} = await load('rng.js');
const {Breeder, randomGenes, N_GENES} = await load('genetics.js');
const E = await load('evolution.js');

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
  if (!ok) failed++;
};

// 1. real circuits
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'tracks', 'circuits.json'), 'utf8'));
T.setCircuits(data);
const errs = data.circuits.map(c => Math.abs(T.getTrack(`real:${c.id}`).length - c.officialLength) / c.officialLength);
check('real circuits load, lap within 3% of the official length', data.circuits.length >= 10 && errs.every(e => e < 0.03),
  `${data.circuits.length} circuits, worst ${(100 * Math.max(...errs)).toFixed(1)}%`);
check('OpenStreetMap attribution present', /OpenStreetMap contributors/.test(data.attribution));

// 2. the autopilot laps every training track cleanly
const fails = [];
let t0 = performance.now();
for (const key of T.defaultPool()) {
  const tr = T.getTrack(key), race = new Race(tr, 1, 1, raceConfig({nLaps: 2, collisions: false}), {seed: 1});
  const ap = new Autopilot(tr, 1, {centre: true});
  while (!race.step(ap.act(race)));
  if (!race.finished[0]) fails.push(key);
}
check('autopilot laps all training tracks cleanly', !fails.length, fails.length ? 'failed: ' + fails.join(', ') : `${T.defaultPool().length} tracks, ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// 3. determinism: the same race twice gives the same result
const runRace = () => {
  const tr = T.getTrack('gen:1000'), rng = new Rng(9), genes = Array.from({length: 6}, () => randomGenes(rng));
  const race = new Race(tr, 6, 6, raceConfig({nLaps: 1}), {genes, seed: 4});
  const ap = new Autopilot(tr, 6, {seed: 4});
  while (!race.step(ap.act(race)));
  return [race.t, ...race.c.x, ...race.c.y, ...race.penalty];
};
const a = runRace(), b = runRace();
check('races are deterministic', a.every((v, i) => v === b[i]));

// 4. brain: the two network evaluations agree, observations are finite
{
  const tr = T.getTrack('real:monaco'), race = new Race(tr, 4, 4, raceConfig(), {seed: 2});
  const rng = new Rng(1), brains = Array.from({length: 4}, () => B.initParams(rng));
  for (let k = 0; k < 100; k++) race.step(B.act(brains, B.observe(race)));
  const obs = B.observe(race), out = B.act(brains, obs);
  const diff = Math.max(...brains.map((p, i) => {
    const o = B.activations(p, obs.subarray(i * B.OBS_SIZE, (i + 1) * B.OBS_SIZE)).at(-1);
    return Math.max(Math.abs(o[0] - out[2 * i]), Math.abs(o[1] - out[2 * i + 1]));
  }));
  check('brain: observations finite, network evaluations agree', obs.every(Number.isFinite) && diff < 1e-5, `${B.OBS_SIZE} inputs, ${B.N_PARAMS} parameters`);
}

// 5. genetics: children stay in range and record where every gene came from
{
  const rng = new Rng(3), br = new Breeder(B.LAYERS, rng);
  let ok = true;
  for (let k = 0; k < 200; k++) {
    const c = br.child(B.initParams(rng), randomGenes(rng), B.initParams(rng), randomGenes(rng));
    ok &&= c.genes.length === N_GENES && c.genes.every(g => g >= 0 && g <= 1) && c.brain.length === B.N_PARAMS && c.info.source.every(s => s <= 2);
  }
  check('genetics: 200 children valid', ok);
}

// 6. trainer: a tiny population goes through every stage; save/restore is exact
{
  t0 = performance.now();
  const tr = new E.Trainer(E.trainConfig({teams: 2, perTeam: 4, elite: 1, driveTime: 8, stintTime: 8, raceLaps: 1, racesPerGen: 1,
    trialChunk: 4, maxGensDrive: 1, maxGensStint: 1, seed: 1}), T.defaultPool());
  const stages = [];
  for (let g = 0; g < 4; g++) stages.push(tr.complete(tr.jobs().map(j => E.runJob(structuredClone(j), T.getTrack)), 0).stage);
  const copy = E.Trainer.fromState(structuredClone(tr.state()));
  const same = JSON.stringify(copy.jobs().map(j => [j.idx, j.grid])) === JSON.stringify(tr.jobs().map(j => [j.idx, j.grid]));
  check('trainer: drive -> stint -> race, lineage recorded, save/restore exact',
    stages.join() === 'drive,stint,race,race' && tr.lineage.length === 4 && same, `${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
