// Knowledge check, not training: can a 32-32 network, seeing only the driver's 103 inputs, drive like
// the hand-written test driver (tools/testdriver.mjs)? If a copy of it laps every track, the inputs and
// the network size are enough, and drivers that fail are a learning problem. Never used to train the
// app's drivers.
//
// Method (DAgger): the copy drives (at first partly the test driver), the test driver says what it would
// do in every state the copy visits, and the copy is retrained on everything gathered so far. After each
// round the copy drives alone from the start line of every track, like a timed run.
//
//   node experiments/imitation-check.mjs [rounds, default 6]
// Log: experiments/logs/imitation-check.txt

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const T = await load('tracks.js'), {OBS_SIZE, N_ACT, observe} = await load('brain.js'), {Race} = await load('race.js');
const {raceConfig} = await load('config.js'), {PPO, Adam} = await load('rl/ppo.js'), {evaluate} = await load('rl/rollout.js');
const {Rng} = await load('rng.js'), {N_GENES} = await load('setup.js'), {teamsConfig} = await load('rl/teams.js');
const {TestDriver} = await import(pathToFileURL(path.join(ROOT, 'tools', 'testdriver.mjs')).href);
const readJson = f => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
T.setCircuits(T.withTum(readJson(path.join(ROOT, 'web', 'tracks', 'circuits.json')), readJson(path.join(ROOT, 'web', 'tracks', 'tum-widths.json'))));

const ROUNDS = +(process.argv[2] || 6), app = teamsConfig(), REPEAT = app.env.repeat, STUCK = app.env.stuckTimeout;
const keys = T.defaultPool(), tracks = keys.map(k => T.getTrack(k)), genes = new Float32Array(N_GENES).fill(0.5);
const logFile = path.join(ROOT, 'experiments', 'logs', 'imitation-check.txt');
fs.writeFileSync(logFile, '');
const log = s => { console.log(s); fs.appendFileSync(logFile, s + '\n'); };
const rc = raceConfig({mode: 'laps', nLaps: 2, timeLimit: 300, collisions: false, dirtyAir: false, tyreWear: 0, fuelKg: 0,
  pitstops: false, damageScale: 0, stuckTimeout: STUCK});
const fmt = r => r.laps.length ? r.laps.map(t => t.toFixed(1)).join('/') + (r.wall ? ` w${r.wall.toFixed(0)}` : '') : `stop ${(r.dist / 1000).toFixed(2)}km`;

// One drive on a track: every decision (10 a second) the observation is recorded with the test driver's
// action; the car is driven by the test driver with probability beta, else by the copy (its mean).
// From the start line for 2 laps, or from a random point for `limit` decisions.
const data = {X: [], Y: []};
function drive(tr, ppo, beta, rng, startFrac = 0, limit = Infinity) {
  const race = new Race(tr, 1, 1, rc, {genes: [genes], seed: rng.int(0, 1e9), startFrac});
  const td = new TestDriver(tr, 1, {centre: true}), obs = new Float32Array(OBS_SIZE), a = new Float32Array(N_ACT);
  let done = false, laps = [], n = 0;
  while (!done && n++ < limit) {
    observe(race, obs);
    const teacher = td.act(race);
    data.X.push(Float32Array.from(obs)); data.Y.push(Float32Array.from(teacher.subarray(0, N_ACT)));
    if (!ppo || rng.random() < beta) a.set(teacher.subarray(0, N_ACT));
    else { const d = ppo.act(obs, 0, null, 0, true); for (let j = 0; j < N_ACT; j++) a[j] = Math.max(-1, Math.min(1, d.a[j])); }
    for (let k = 0; k < REPEAT && !done; k++) { done = race.step(a); if (race.laps[0] > laps.length) laps.push(race.lastLap[0]); }
  }
  return {laps, dist: Math.max(0, race.progress[0]), wall: race.c.wallImpact[0]};
}

// Supervised training of the policy's mean on everything gathered (mean squared error per action).
function train(ppo, epochs, rng) {
  const n = data.X.length, S = OBS_SIZE, X = new Float32Array(n * S), Y = new Float32Array(n * N_ACT);
  data.X.forEach((x, i) => X.set(x, i * S)); data.Y.forEach((y, i) => Y.set(y, i * N_ACT));
  ppo.norm = new (ppo.norm.constructor)(S); ppo.norm.update(X, n);
  const XN = new Float64Array(n * S);
  for (let i = 0; i < n; i++) ppo.norm.apply(X, XN, i * S, i * S);
  const opt = new Adam(ppo.pi.n, 1e-3), g = new Float64Array(ppo.pi.n), dOut = new Float64Array(N_ACT), order = Int32Array.from({length: n}, (_, i) => i);
  let loss = 0;
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = n - 1; i > 0; i--) { const j = rng.int(0, i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    loss = 0;
    for (let b0 = 0; b0 < n; b0 += 256) {
      const rows = order.subarray(b0, Math.min(n, b0 + 256));
      g.fill(0);
      for (const r of rows) {
        const mu = ppo.pi.forward(XN, r * S);
        for (let j = 0; j < N_ACT; j++) { const e = mu[j] - Y[r * N_ACT + j]; dOut[j] = e / rows.length; loss += e * e / n; }
        ppo.pi.backward(dOut, g);
      }
      opt.step(ppo.pi.p, g);
    }
  }
  return loss;
}

const timed = (ppo, tr) => evaluate(ppo, tr, genes, {laps: 2, timeCap: 300, stuckTimeout: STUCK, repeat: REPEAT});
const t0 = Date.now(), rng = new Rng(1);
log(`# ${new Date().toISOString()} imitation check: ${ROUNDS} rounds, network ${app.ppo.hidden.join('-')}, ${20 / REPEAT} decisions a second, ${keys.length} tracks`);
log('# cells: 2-lap timed run from the start line (lap times in s, w = wall impact), or where it stopped');

// The teacher itself at 10 decisions a second (the check runs it at 20).
const teacher = tracks.map(tr => drive(tr, null, 1, rng));
log('\nteacher (test driver, 10/s): ' + keys.map((k, i) => `${k} ${fmt(teacher[i])}`).join(' | '));
for (const tr of tracks) for (let q = 0; q < 8; q++) drive(tr, null, 1, rng, rng.random(), 300);

const ppo = new PPO(OBS_SIZE, N_ACT, app.ppo, 7);
for (let round = 1; round <= ROUNDS; round++) {
  const loss = train(ppo, 15, rng);
  const res = tracks.map(tr => timed(ppo, tr)), lapped = res.filter(r => r.laps.length === 2).length;
  log(`\nround ${round}: ${data.X.length} samples, fit error ${loss.toFixed(4)}, ${lapped}/${tracks.length} tracks with 2 laps · ${((Date.now() - t0) / 60000).toFixed(1)} min`);
  log('  ' + keys.map((k, i) => `${k} ${fmt(res[i])}`).join(' | '));
  if (round === ROUNDS) break;
  // gather more: the copy drives (partly the teacher in early rounds), the teacher labels every state
  const beta = 0.5 ** round;
  for (const tr of tracks) { drive(tr, ppo, beta, rng); for (let q = 0; q < 6; q++) drive(tr, ppo, beta, rng, rng.random(), 300); }
}
fs.writeFileSync(path.join(ROOT, 'experiments', 'checkpoints', 'imitation-check.json'), JSON.stringify(ppo.state(), (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v));
log(`# done in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
