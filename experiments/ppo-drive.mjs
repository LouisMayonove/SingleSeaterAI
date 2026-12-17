// PPO experiment: one team learns to drive alone, from a random network.
//
//   node experiments/ppo-drive.mjs '{"name":"monza-1","tracks":["real:monza"],"iterations":60}'
//
// Every line of output also goes to experiments/logs/<name>.log; the policy is saved to
// experiments/checkpoints/<name>.json after every evaluation.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const T = await load('tracks.js'), E = await load('evolution.js'), {Race} = await load('race.js'), B = await load('brain.js');
const {PPO, gae} = await load('rl/ppo.js'), {DriveEnv} = await load('rl/env.js'), {Rng} = await load('rng.js'), {N_GENES} = await load('genetics.js');
T.setCircuits(JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'tracks', 'circuits.json'), 'utf8')));

const args = {name: 'ppo', tracks: ['real:monza'], evalTracks: null, envs: 32, steps: 256, iterations: 60, evalEvery: 5, seed: 1,
  ppo: {}, env: {}, ...JSON.parse(process.argv[2] || '{}')};
const logFile = path.join(ROOT, 'experiments', 'logs', `${args.name}.log`);
fs.writeFileSync(logFile, '');
const log = s => { console.log(s); fs.appendFileSync(logFile, s + '\n'); };
log(`# ${new Date().toISOString()} ${args.name}: ${JSON.stringify(args)}`);

const tracks = args.tracks.map(k => T.getTrack(k)), evalTracks = (args.evalTracks || args.tracks).map(k => T.getTrack(k));
const rng = new Rng(args.seed), ppo = new PPO(B.OBS_SIZE, 2, args.ppo, args.seed + 7);
const envs = Array.from({length: args.envs}, () => new DriveEnv(tracks, rng, args.env));
const S = B.OBS_SIZE, Ne = args.envs, Tn = args.steps, N = Ne * Tn;

// Deterministic driving (no exploration noise) under the stage-1 time-trial rules: 75 s from 4 start
// points, distance compared with the autopilot's from the same point.
function evaluate() {
  const rc = E.stageRaceConfig('drive', E.trainConfig()), out = [];
  for (const tr of evalTracks) for (const f of [0, 0.25, 0.5, 0.75]) {
    const race = new Race(tr, 1, 1, rc, {genes: [new Float32Array(N_GENES).fill(0.5)], startFrac: f});
    const obs = new Float32Array(S), a = new Float32Array(2);
    while (true) {
      B.observe(race, obs);
      const r = ppo.act(obs, 0, null, 0, true);
      a[0] = Math.max(-1, Math.min(1, r.a[0])); a[1] = Math.max(-1, Math.min(1, r.a[1]));
      if (race.step(a)) break;
    }
    out.push({track: tr.key, pace: race.progress[0] / E.reference(tr, rc, f), impact: race.c.wallImpact[0], stuck: race.stuck[0]});
  }
  return out;
}

const t0 = Date.now();
let total = 0;
for (let it = 1; it <= args.iterations; it++) {
  const X = new Float32Array(N * S), RAW = new Float32Array(N * S), A = new Float64Array(N * 2), LOGP = new Float64Array(N),
    V = new Float64Array(N), R = new Float64Array(N), DONE = new Uint8Array(N);
  const eps = [];
  const tr0 = Date.now();
  for (let t = 0; t < Tn; t++) for (let e = 0; e < Ne; e++) {
    const i = t * Ne + e, env = envs[e];
    RAW.set(env.obs, i * S);
    const d = ppo.act(env.obs, 0, X, i * S);
    A[i * 2] = d.a[0]; A[i * 2 + 1] = d.a[1]; LOGP[i] = d.logp; V[i] = d.v;
    const r = env.step(d.a[0], d.a[1]);
    R[i] = r.reward;
    if (r.done) { DONE[i] = 1; eps.push(r.info); if (r.truncated) R[i] += ppo.cfg.gamma * ppo.value(env.termObs); }
  }
  const lastV = envs.map(env => ppo.value(env.obs));
  const {ADV, RET} = gae(R, DONE, V, lastV, Tn, Ne, ppo.cfg.gamma, ppo.cfg.lam);
  const tu0 = Date.now();
  const st = ppo.update({X, A, LOGP, ADV, RET, rows: N});
  ppo.norm.update(RAW, N);
  total += N;
  const m = (k, f = v => v) => eps.length ? eps.reduce((s, e) => s + f(e[k]), 0) / eps.length : NaN;
  log(`it ${String(it).padStart(3)} steps ${(total / 1e6).toFixed(2)}M  episodes ${String(eps.length).padStart(3)}  return ${m('ret').toFixed(2).padStart(6)}  dist ${m('dist').toFixed(0).padStart(5)} m  lap ${(100 * m('lapShare')).toFixed(0).padStart(3)}%  stuck ${(100 * m('failed', v => +v)).toFixed(0).padStart(3)}%  wall ${m('impact').toFixed(0).padStart(4)}  reward/step ${(R.reduce((a, b) => a + b, 0) / N).toFixed(3)}  std ${st.std.map(v => v.toFixed(2)).join('/')}  kl ${st.kl.toFixed(4)} clip ${st.clipFrac.toFixed(2)} ep ${st.epochs} vloss ${st.vLoss.toFixed(3)}  (${((tu0 - tr0) / 1000).toFixed(1)}+${((Date.now() - tu0) / 1000).toFixed(1)} s)`);
  if (it % args.evalEvery === 0 || it === args.iterations) {
    const ev = evaluate(), byTrack = {};
    for (const r of ev) (byTrack[r.track] ??= []).push(r);
    log(`   eval (75 s, no noise, 4 starts): ${Object.entries(byTrack).map(([k, rs]) => `${k} ${rs.map(r => (100 * r.pace).toFixed(0) + '%' + (r.stuck ? 's' : '')).join(' ')} wall ${(rs.reduce((s, r) => s + r.impact, 0) / rs.length).toFixed(0)}`).join(' | ')}  mean ${(100 * ev.reduce((s, r) => s + r.pace, 0) / ev.length).toFixed(0)}%  · ${((Date.now() - t0) / 60000).toFixed(1)} min`);
    fs.writeFileSync(path.join(ROOT, 'experiments', 'checkpoints', `${args.name}.json`), JSON.stringify(ppo.state()));
  }
}
log(`# done in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
