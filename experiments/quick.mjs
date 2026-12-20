// Short A/B tests of training changes: from a saved run (a season file of the app), every arm trains the
// run's teams for a few rounds with its own settings, then the same greedy tests score them: solo timed runs
// (2 laps, damage 1) and 10-car races from the grid (2 laps, damage 1) on a few tracks. Arms run in parallel
// (one process per arm and seed, at most `parallel` at once).
//
//   node experiments/quick.mjs '{"name":"t1","rounds":15,"seeds":[1,2],"arms":{"base":{},"x":{"env":{"stuckTimeout":2}}}}'
//
// An arm: {"env": {...}, "ppo": {...}, "preseason": {...}} merged into the run's settings, and "unseen":
// "rivals" to make the rival, dirty-air and slipstream inputs unseen again (a run first entering phase 3),
// "obs": {"raceProgress": false} for brain.js's OBS_OPTS, "oldNorm": true to use the input scaling as it was before 7d21492 (one count for every input).
// "phys": physics switches (physics.js PHYS_OPTS); "clearUnseen": true clears the weights of inputs that never varied.
// "setup": {...} turns on staged car setups (SETUP_STAGES in teams.js) with the run's setups as presets.
// "save": true writes each arm's trained run to experiments/checkpoints/quick-<name>-<arm>-s<seed>.json.
// Results: experiments/logs/quick-<name>.json and a table on stdout.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const args = {name: 'q', rounds: 15, seeds: [1, 2], parallel: 8, arms: {base: {}},
  start: path.join(os.homedir(), 'Downloads', 'singleseater-s1-round5769.json.gz'),
  tracks: ['real:monza', 'real:silverstone', 'real:monaco', 'real:spa'], ...JSON.parse(process.argv[2] || '{}')};

if (process.argv[3] === '--arm') {
  const [armName, seed] = [process.argv[4], +process.argv[5]], arm = args.arms[armName];
  const T = await load('tracks.js'), {TeamTrainer, runTeamJob} = await load('rl/teams.js'), {evaluate} = await load('rl/rollout.js');
  const {raceRun} = await load('rl/pack.js'), PPOm = await load('rl/ppo.js'), {OBS_LABELS, OBS_OPTS} = await load('brain.js');
  if (arm.obs) Object.assign(OBS_OPTS, arm.obs);
  if (arm.phys) Object.assign((await load('physics.js')).PHYS_OPTS, arm.phys);   // physics switches, e.g. {"autoReverse": true}
  const rj = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'tracks', f), 'utf8'));
  T.setCircuits(T.withTum(rj('circuits.json'), rj('tum-widths.json')));
  if (arm.oldNorm) PPOm.RunningNorm.prototype.update = function (X, rows) {
    const n = this.n, bm = new Float64Array(n), bv = new Float64Array(n);
    for (let r = 0; r < rows; r++) for (let k = 0; k < n; k++) bm[k] += X[r * n + k] / rows;
    for (let r = 0; r < rows; r++) for (let k = 0; k < n; k++) { const d = X[r * n + k] - bm[k]; bv[k] += d * d / rows; }
    const tot = this.count + rows;
    for (let k = 0; k < n; k++) { const d = bm[k] - this.mean[k]; this.mean[k] += d * rows / tot; this.var[k] = (this.var[k] * this.count + bv[k] * rows + d * d * this.count * rows / tot) / tot; }
    this.count = tot;
  };
  const TY = {f32: Float32Array, f64: Float64Array, i32: Int32Array};
  const rev = (k, v) => { if (v && typeof v === 'object') for (const [t, C] of Object.entries(TY)) if ('__' + t in v) { const b = Buffer.from(v['__' + t], 'base64'); return new C(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); } return v; };
  const raw = fs.readFileSync(args.start), s = JSON.parse((args.start.endsWith('.gz') ? zlib.gunzipSync(raw) : raw).toString(), rev);
  const tt = TeamTrainer.fromState(s.pre ?? s);
  for (const k of ['env', 'ppo', 'preseason']) if (arm[k]) Object.assign(tt.cfg[k], arm[k]);
  if (arm.setup) tt.cfg.setup = {...arm.setup};   // staged setups (teams.js SETUP_STAGES); the run's setups are the presets
  const setup0 = tt.teams.map(t => Array.from(t.genes.slice(0, 5)));
  tt.teams.forEach(t => { t.envSeed += 1000 * seed; Object.assign(t.ppo.cfg, arm.ppo || {}); });
  if (arm.unseen === 'rivals') {
    const ks = OBS_LABELS.map((l, k) => /^(opp|dirty|slip)/.test(l) ? k : -1).filter(k => k >= 0);
    for (const t of tt.teams) { for (const k of ks) { t.ppo.norm.var[k] = 0; t.ppo.norm.mean[k] = 0; t.ppo.norm.counts && (t.ppo.norm.counts[k] = t.ppo.norm.count); } t.ppo.clearUnseenInputs(); }
  }
  if (arm.clearUnseen) for (const t of tt.teams) t.ppo.clearUnseenInputs();   // inputs that never varied start ignored (e.g. new obs slots)
  const train = [];
  for (let r = 0; r < args.rounds; r++) {
    const res = tt.jobs().map(j => runTeamJob(structuredClone(j), T.getTrack));
    const rec = tt.complete(res, 0), rows = rec.teams;
    const m = f => rows.reduce((a, x) => a + f(x), 0) / rows.length;
    train.push({out: m(x => x.race?.out ?? 0), stops: m(x => x.epStuck), kl: m(x => x.kl)});
  }
  if (args.save) {   // the trained run, in the app's file format (typed arrays as base64), for setup-check.mjs
    const rep = (k, v) => { for (const [t, C] of Object.entries(TY)) if (v instanceof C) return {['__' + t]: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64')}; return v; };
    fs.writeFileSync(path.join(ROOT, 'experiments', 'checkpoints', `quick-${args.name}-${armName}-s${seed}.json`), JSON.stringify(tt.state(), rep));
  }
  const solo = [], race = [];
  for (const key of args.tracks) {
    const tr = T.getTrack(key);
    for (const t of tt.teams) solo.push(evaluate(t.ppo, tr, t.genes, {laps: 2, timeCap: 300, stuckTimeout: 6, repeat: 2, damage: 1}));
    race.push(...raceRun(tr, tt.teams.map(t => ({ppo: t.ppo, genes: t.genes}))));
  }
  const mean = (a, f) => a.reduce((s, x) => s + +f(x), 0) / a.length, last = train.slice(-5);
  console.log(JSON.stringify({arm: armName, seed, soloLaps: mean(solo, e => e.laps.length >= 2), soloStuck: mean(solo, e => e.stuck),
    soloDist: mean(solo, e => e.dist), raceFinish: mean(race, c => c.finished), raceRetired: mean(race, c => c.retired), raceStuck: mean(race, c => c.stuckOut),
    raceDist: mean(race, c => c.dist), contact: mean(race, c => c.contact), trainOut: mean(last, x => x.out), trainStops: mean(last, x => x.stops),
    setupMove: mean(tt.teams.flatMap((t, i) => setup0[i].map((v, g) => Math.abs(t.genes[g] - v))), v => v),
    setup0, setup: tt.teams.map(t => Array.from(t.genes.slice(0, 5), v => +v.toFixed(3)))}));
  process.exit(0);
}

// parent: one process per arm and seed
const tasks = Object.keys(args.arms).flatMap(a => args.seeds.map(s => [a, s])), results = [];
let next = 0;
await new Promise(done => {
  let running = 0;
  const feed = () => {
    if (next >= tasks.length && !running) return done();
    while (running < args.parallel && next < tasks.length) {
      const [a, s] = tasks[next++]; running++;
      let out = '';
      const p = spawn(process.execPath, [fileURLToPath(import.meta.url), JSON.stringify(args), '--arm', a, String(s)]);
      p.stdout.on('data', d => out += d); p.stderr.on('data', d => process.stderr.write(d));
      p.on('close', () => { running--; try { results.push(JSON.parse(out.trim().split('\n').pop())); } catch { console.error('arm failed', a, s); } feed(); });
    }
  };
  feed();
});
const keys = ['setupMove', 'soloLaps', 'soloStuck', 'soloDist', 'raceFinish', 'raceRetired', 'raceStuck', 'raceDist', 'contact', 'trainOut', 'trainStops'];
console.log('arm'.padEnd(14) + keys.map(k => k.padStart(11)).join(''));
const table = {};
for (const a of Object.keys(args.arms)) {
  const rs = results.filter(r => r.arm === a);
  table[a] = Object.fromEntries(keys.map(k => [k, rs.reduce((s, r) => s + r[k], 0) / rs.length]));
  console.log(a.padEnd(14) + keys.map(k => table[a][k].toFixed(k.endsWith('Dist') || k === 'contact' ? 0 : 3).padStart(11)).join(''));
}
fs.writeFileSync(path.join(ROOT, 'experiments', 'logs', `quick-${args.name}.json`), JSON.stringify({args, results, table}, null, 1));
