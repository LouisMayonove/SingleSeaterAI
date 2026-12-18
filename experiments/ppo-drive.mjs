// PPO experiment: one team learns to drive alone, from a random network, with the app's code.
//
//   node experiments/ppo-drive.mjs '{"name":"monza-1","tracks":["real:monza"],"iterations":60}'
//
// Options default to the app's team settings (web/js/rl/teams.js); "ppo" and "env" override parts.
// "wallRamp": [a, b] ramps the wall cost: none until update a, rising steadily to env.wallCost at update b.
// "randomSetup": true gives the car a random setup drawn from the seed, as the app's teams get (tyres stay mediums).
// Every line of output also goes to experiments/logs/<name>.log; the policy is saved to
// experiments/checkpoints/<name>.json after every timed run.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const T = await load('tracks.js'), {OBS_SIZE, N_ACT} = await load('brain.js'), {teamsConfig} = await load('rl/teams.js');
const {PPO} = await load('rl/ppo.js'), {DriveEnv} = await load('rl/env.js'), {trainRound, evaluate} = await load('rl/rollout.js');
const {Rng} = await load('rng.js'), {N_GENES, IDX, randomGenes} = await load('setup.js');
const readJson = f => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
T.setCircuits(T.withTum(readJson(path.join(ROOT, 'web', 'tracks', 'circuits.json')), readJson(path.join(ROOT, 'web', 'tracks', 'tum-widths.json'))));

const app = teamsConfig(), given = JSON.parse(process.argv[2] || '{}');
const args = {name: 'ppo', tracks: ['real:monza'], evalTracks: null, envs: app.envs, steps: app.steps, iterations: 60, evalEvery: 5, seed: 1,
  ...given, ppo: {...app.ppo, ...given.ppo}, env: {...app.env, ...given.env}};
const logFile = path.join(ROOT, 'experiments', 'logs', `${args.name}.log`);
fs.rmSync(logFile, {force: true}); fs.writeFileSync(logFile, '');   // a fresh file, so its creation time is the run's start
const log = s => { console.log(s); fs.appendFileSync(logFile, s + '\n'); };
log(`# ${new Date().toISOString()} ${args.name}: ${JSON.stringify(args)}`);

// "all" = every training track; timed runs then on 4 of them unless evalTracks says otherwise
const keys = args.tracks.flatMap(k => k === 'all' ? T.defaultPool() : [k]);
const tracks = keys.map(k => T.getTrack(k)), evalTracks = (args.evalTracks || (args.tracks.includes('all') ? ['real:monza', 'real:monaco', 'real:spa', 'gen:1001'] : keys)).map(k => T.getTrack(k));
const rng = new Rng(args.seed), ppo = new PPO(OBS_SIZE, N_ACT, args.ppo, args.seed + 7), genes = new Float32Array(N_GENES).fill(0.5);
if (args.randomSetup) { genes.set(randomGenes(new Rng(args.seed + 13))); genes[IDX.tyre1] = 0.5; }
const envs = Array.from({length: args.envs}, () => new DriveEnv(tracks, rng, args.env, genes));
const fmtLap = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
const plain = x => JSON.stringify(x, (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v);

const t0 = Date.now();
let total = 0;
const wallCostAt = it => { if (!args.wallRamp) return args.env.wallCost; const [a, b] = args.wallRamp; return args.env.wallCost * Math.min(1, Math.max(0, (it - a) / (b - a))); };
for (let it = 1; it <= args.iterations; it++) {
  for (const e of envs) e.cfg.wallCost = wallCostAt(it);
  const ti = Date.now(), st = trainRound(ppo, envs, args.steps);
  total += st.decisions;
  log(`it ${String(it).padStart(3)} ${(total / 1e6).toFixed(2)}M decisions  episodes ${String(st.episodes).padStart(3)}  dist ${st.epDist.toFixed(0).padStart(5)} m  stuck ${(100 * st.epStuck).toFixed(0).padStart(3)}%  wall ${st.epWall.toFixed(0).padStart(4)}  reward/step ${st.rewardPerStep.toFixed(3)}  std ${st.std.map(v => v.toFixed(2)).join('/')}  kl ${st.kl.toFixed(4)} clip ${st.clipFrac.toFixed(2)} vloss ${st.vLoss.toFixed(3)}  (${((Date.now() - ti) / 1000).toFixed(1)} s)${args.wallRamp ? `  wall cost ${wallCostAt(it).toFixed(3)}` : ''}`);
  if (it % args.evalEvery === 0 || it === args.iterations) {
    const res = evalTracks.map(tr => ({tr, ...evaluate(ppo, tr, genes, {laps: app.evalLaps, timeCap: app.evalCap, stuckTimeout: args.env.stuckTimeout, repeat: args.env.repeat})}));
    log(`   timed run (start line, no noise, ${app.evalLaps} laps max): ` + res.map(r => `${r.tr.key} ${r.laps.length ? r.laps.map(fmtLap).join(' / ') : `${(r.dist / 1000).toFixed(2)} km${r.stuck ? ' stopped' : ''}`} wall ${r.wall}`).join(' | ')
      + `  · ${((Date.now() - t0) / 60000).toFixed(1)} min`);
    fs.writeFileSync(path.join(ROOT, 'experiments', 'checkpoints', `${args.name}.json`), plain(ppo.state()));
  }
}
log(`# done in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
