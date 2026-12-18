// PPO experiment: one team learns to drive alone, from a random network, with the app's code.
//
//   node experiments/ppo-drive.mjs '{"name":"monza-1","tracks":["real:monza"],"iterations":60}'
//
// Options default to the app's team settings (web/js/rl/teams.js); "ppo" and "env" override parts.
// "wallRamp": [a, b, from] ramps the wall cost: `from` (default 0) until update a, rising steadily to
// env.wallCost at update b (e.g. [0, 200, 0.3] with wallCost 1 raises it alongside a damage ramp).
// "randomSetup": true gives the car a random setup drawn from the seed, as the app's teams get (tyres stay mediums).
// "init": "<name>" starts from a saved driver (experiments/checkpoints/<name>.resume.json, only read):
// its network, optimiser and settings, and by default its seed and car setup (a driver is tied to its car).
// "damageRamp": [a, b, max] ramps damage in practice: none until update a, rising steadily to max (1 = a
// race's) at update b. "evalDamage": damage in the timed runs (default 0); a retirement shows as "retired".
// Targeted practice: with "env": {"ownShare": x}, a share x of the corner starts begins 20-150 m before
// a place where this driver stopped in its timed runs, past its first 100 m (the last "ownMax", default 20; a track's places
// are dropped once it laps that track fully). Only training tracks count, never held-out ones.
// "probeEvery": n adds a timed run every n updates on the next training track in turn (as the app
// times each round on the next track of its pool), to find such places on every track.
// Every line of output also goes to experiments/logs/<name>.log; the policy is saved to
// experiments/checkpoints/<name>.json after every timed run.
//
// Resume: '{"name":"my-run","resume":true}' carries on a stopped run from its last timed run, with the
// settings it was started with; give "iterations" too to extend a finished run. The network, its
// optimiser and its random numbers come back exactly (experiments/checkpoints/<name>.resume.json); the
// cars start fresh episodes, so the run is not bit-for-bit the one that was never stopped. The log
// keeps everything up to that timed run and continues from there.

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
const CKPT = path.join(ROOT, 'experiments', 'checkpoints'), resumeFile = path.join(CKPT, `${given.name}.resume.json`);
const saved = given.resume ? readJson(resumeFile) : null;
if (given.resume && !saved) { console.error(`no resume point for ${given.name}: ${resumeFile}`); process.exit(1); }
const base = !saved && given.init ? readJson(path.join(CKPT, `${given.init}.resume.json`)) : null;
if (given.init && !saved && !base) { console.error(`no saved driver ${given.init} in ${CKPT}`); process.exit(1); }
const args = saved ? {...saved.args, ...(given.iterations ? {iterations: given.iterations} : {})}
  : {name: 'ppo', tracks: ['real:monza'], evalTracks: null, envs: app.envs, steps: app.steps, iterations: 60, evalEvery: 5, seed: 1,
    ...(base ? {seed: base.args.seed, randomSetup: base.args.randomSetup} : {}),
    ...given, ppo: base ? base.ppo.cfg : {...app.ppo, ...given.ppo}, env: {...app.env, ...given.env}};
delete args.resume;
const logFile = path.join(ROOT, 'experiments', 'logs', `${args.name}.log`);
const log = s => { console.log(s); fs.appendFileSync(logFile, s + '\n'); };
if (saved) {
  // keep the log up to the timed run of the resume point (same file, so its creation time stays the run's start)
  const lines = fs.readFileSync(logFile, 'utf8').split('\n');
  let cut = lines.length, it = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^it +(\d+)/);
    if (m) { it = +m[1]; if (it > saved.it) { cut = i; break; } }
    else if (lines[i].startsWith('# done')) { cut = i; break; }
  }
  fs.writeFileSync(logFile, lines.slice(0, cut).filter(l => l !== '').join('\n') + '\n');
  log(`# resumed at update ${saved.it} of ${args.iterations} (${new Date().toISOString()})`);
} else {
  fs.rmSync(logFile, {force: true}); fs.writeFileSync(logFile, '');   // a fresh file, so its creation time is the run's start
  log(`# ${new Date().toISOString()} ${args.name}: ${JSON.stringify(args)}`);
}

// "all" = every training track; timed runs then on 4 of them unless evalTracks says otherwise
const keys = args.tracks.flatMap(k => k === 'all' ? T.defaultPool() : [k]);
const tracks = keys.map(k => T.getTrack(k)), evalTracks = (args.evalTracks || (args.tracks.includes('all') ? ['real:monza', 'real:monaco', 'real:spa', 'gen:1001'] : keys)).map(k => T.getTrack(k));
const rng = saved ? Rng.fromState(saved.envRng) : new Rng(args.seed), ppo = saved ? PPO.fromState(saved.ppo) : base ? PPO.fromState(base.ppo) : new PPO(OBS_SIZE, N_ACT, args.ppo, args.seed + 7), genes = new Float32Array(N_GENES).fill(0.5);
if (args.randomSetup) { genes.set(randomGenes(new Rng(args.seed + 13))); genes[IDX.tyre1] = 0.5; }
const envs = Array.from({length: args.envs}, () => new DriveEnv(tracks, rng, args.env, genes));
// the driver's own stopping places on training tracks, shared by all the envs (targeted practice)
const ownMax = args.ownMax ?? 20, ownPoints = (saved?.own ?? []).map(p => ({tr: tracks.find(t => t.key === p.key), s: p.s})).filter(p => p.tr);
for (const e of envs) e.ownPoints = ownPoints;
let probes = saved?.probes ?? 0;
function recordStop(tr, r) {
  if (!tracks.includes(tr)) return;                                  // held-out tracks never feed practice
  // a stop in the first 100 m means not getting going at all: not a place to practise
  if (r.stuck && r.dist >= 100) { ownPoints.push({tr, s: r.dist % tr.length}); if (ownPoints.length > ownMax) ownPoints.shift(); }
  else if (r.laps.length >= app.evalLaps) for (let i = ownPoints.length - 1; i >= 0; i--) if (ownPoints[i].tr === tr) ownPoints.splice(i, 1);
}
const timedOpts = {laps: app.evalLaps, timeCap: app.evalCap, stuckTimeout: args.env.stuckTimeout, repeat: args.env.repeat, damage: args.evalDamage ?? 0};
// lap times, and if it did not complete them all the total distance it covered ("1:35.70, then 6.62 km
// stopped"); "retired": race-ending damage
const fmtEnd = r => `${(r.dist / 1000).toFixed(2)} km${r.dnf ? ' retired' : r.stuck ? ' stopped' : ''}`;
const fmtRun = r => r.laps.length >= app.evalLaps ? r.laps.map(fmtLap).join(' / ') : r.laps.length ? `${r.laps.map(fmtLap).join(' / ')}, then ${fmtEnd(r)}` : fmtEnd(r);
const damageAt = it => { if (!args.damageRamp) return args.env.damage ?? 0; const [a, b, max = 1] = args.damageRamp; return max * Math.min(1, Math.max(0, (it - a) / (b - a))); };
const fmtLap = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
const plain = x => JSON.stringify(x, (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v);

const t0 = Date.now() - (saved?.elapsed ?? 0);
let total = saved?.total ?? 0;
const wallCostAt = it => { if (!args.wallRamp) return args.env.wallCost; const [a, b, from = 0] = args.wallRamp; return from + (args.env.wallCost - from) * Math.min(1, Math.max(0, (it - a) / (b - a))); };
for (let it = (saved?.it ?? 0) + 1; it <= args.iterations; it++) {
  for (const e of envs) { e.cfg.wallCost = wallCostAt(it); e.rc.damageScale = damageAt(it); }
  const ti = Date.now(), st = trainRound(ppo, envs, args.steps);
  total += st.decisions;
  log(`it ${String(it).padStart(3)} ${(total / 1e6).toFixed(2)}M decisions  episodes ${String(st.episodes).padStart(3)}  dist ${st.epDist.toFixed(0).padStart(5)} m  stuck ${(100 * st.epStuck).toFixed(0).padStart(3)}%  wall ${st.epWall.toFixed(0).padStart(4)}  reward/step ${st.rewardPerStep.toFixed(3)}  std ${st.std.map(v => v.toFixed(2)).join('/')}  kl ${st.kl.toFixed(4)} clip ${st.clipFrac.toFixed(2)} vloss ${st.vLoss.toFixed(3)}  (${((Date.now() - ti) / 1000).toFixed(1)} s)${args.wallRamp ? `  wall cost ${wallCostAt(it).toFixed(3)}` : ''}${args.damageRamp ? `  damage ${damageAt(it).toFixed(2)}` : ''}`);
  if (args.probeEvery && it % args.probeEvery === 0) {
    const tr = tracks[probes++ % tracks.length], r = evaluate(ppo, tr, genes, timedOpts);
    recordStop(tr, r);
    log(`   practice probe: ${tr.key} ${fmtRun(r)}`);
  }
  if (it % args.evalEvery === 0 || it === args.iterations) {
    const res = evalTracks.map(tr => ({tr, ...evaluate(ppo, tr, genes, timedOpts)}));
    for (const r of res) recordStop(r.tr, r);
    log(`   timed run (start line, no noise, ${app.evalLaps} laps max${timedOpts.damage ? `, damage ${timedOpts.damage}` : ''}): ` + res.map(r => `${r.tr.key} ${fmtRun(r)} wall ${r.wall}`).join(' | ')
      + `  · ${((Date.now() - t0) / 60000).toFixed(1)} min`);
    if (args.env.ownShare > 0) log(`   own stopping places (${ownPoints.length}): ` + (ownPoints.length ? ownPoints.map(p => `${p.tr.key} ${(p.s / 1000).toFixed(2)}`).join(', ') + ' km' : 'none'));
    const st = plain(ppo.state());
    fs.writeFileSync(path.join(CKPT, `${args.name}.json`), st);
    // the resume point; written to a temporary file first so a run stopped mid-write leaves the previous one intact
    fs.writeFileSync(resumeFile + '.tmp', `{"it":${it},"total":${total},"elapsed":${Date.now() - t0},"probes":${probes},"own":${JSON.stringify(ownPoints.map(p => ({key: p.tr.key, s: p.s})))},"envRng":${plain(rng.state())},"args":${JSON.stringify(args)},"ppo":${st}}`);
    fs.renameSync(resumeFile + '.tmp', resumeFile);
  }
}
log(`# done in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
