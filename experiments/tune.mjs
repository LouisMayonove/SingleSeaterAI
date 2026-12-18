// Settings search: random sets of training settings, each trained from scratch with a few seeds, ranked by
// how often the timed runs complete a lap. Runs experiments/ppo-drive.mjs, at most `parallel` at once.
//
//   node experiments/tune.mjs '{"name":"r1","configs":16,"seeds":[1,2],"iterations":400}'
//   node experiments/tune.mjs '{"name":"r2","configs":[...settings from round 1...],"seeds":[1,2,3,4],"iterations":600}'
//
// "configs": a number draws that many sets at random (the first is always the current settings, "base"),
// or a list of {"id", "ppo": {...}, "env": {...}, "run": {...}} to train exactly those ("env": options of
// the training environment, "run": other ppo-drive.mjs options such as "probeEvery"; all optional). A run whose log already ends with "# done" is not
// run again, and a stopped one resumes from its last timed run, so a stopped search picks up where it
// was. Results: experiments/logs/tune-<name>.md (ranked table) and tune-<name>.json (every set with its
// scores).
//
// Score of one run: over the timed runs in the second half of training, the share that complete at least
// one lap, averaged over the timed tracks. A set's score is the mean over its seeds, so a seed that never
// laps counts fully against it. Ties are broken by the mean share of the first lap driven.

import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOGS = path.join(ROOT, 'experiments', 'logs');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const T = await load('tracks.js'), {Rng} = await load('rng.js'), {teamsConfig} = await load('rl/teams.js');
const readJson = f => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
T.setCircuits(T.withTum(readJson(path.join(ROOT, 'web', 'tracks', 'circuits.json')), readJson(path.join(ROOT, 'web', 'tracks', 'tum-widths.json'))));

const args = {
  name: 'r1', configs: 16, seeds: [1, 2], iterations: 400, evalEvery: 10, parallel: 8, searchSeed: 1,
  // Drivers train on every track of the pool, as the app's teams do: knowing the track is part of driving it
  // fast, so held-out tracks are not the measure (list some in heldOut to measure tracks never seen).
  heldOut: [],
  evalTracks: ['real:zandvoort', 'real:silverstone', 'real:monaco', 'real:spa', 'gen:1008'],
  ...JSON.parse(process.argv[2] || '{}'),
};
const tracks = T.defaultPool().filter(k => !args.heldOut.includes(k));
const base = teamsConfig().ppo;

// The search space: the settings most likely to matter (exploration, learning rate, horizon, step size).
const SPACE = {
  lr:        r => 10 ** (-4 + r.random()),                          // 1e-4 .. 1e-3, log scale
  entCoef:   r => r.random() < 0.5 ? 0 : 10 ** (-4 + 2 * r.random()), // half none, else 1e-4 .. 1e-2
  logStdMin: r => -3 + 2 * r.random(),                               // -3 .. -1: floor on the exploration noise
  gamma:     r => 0.98 + 0.015 * r.random(),                         // 0.98 .. 0.995
  targetKL:  r => 10 ** (-2 + Math.log10(5) * r.random()),           // 0.01 .. 0.05, log scale
};
const round3 = v => +v.toPrecision(3);
let configs;
if (Array.isArray(args.configs)) configs = args.configs.map((c, i) => ({id: c.id ?? `c${String(i).padStart(2, '0')}`, ppo: c.ppo ?? {}, env: c.env, run: c.run}));
else {
  const r = new Rng(args.searchSeed);
  configs = [{id: 'base', ppo: Object.fromEntries(Object.keys(SPACE).map(k => [k, base[k]]))}];
  for (let i = 1; i < args.configs; i++)
    configs.push({id: `c${String(i).padStart(2, '0')}`, ppo: Object.fromEntries(Object.entries(SPACE).map(([k, f]) => [k, round3(f(r))]))});
}

const runName = (c, s) => `tune-${args.name}-${c.id}-s${s}`;
const logOf = n => path.join(LOGS, `${n}.log`);
const isDone = n => fs.existsSync(logOf(n)) && /# done/.test(fs.readFileSync(logOf(n), 'utf8').slice(-300));

// Timed-run lines, as ppo-drive.mjs writes them: "key 1:32.10 / 1:30.02 wall 12" or "key 1.21 km stopped wall 80".
function score(name) {
  const lines = fs.readFileSync(logOf(name), 'utf8').split('\n');
  let it = 0;
  const per = Object.fromEntries(args.evalTracks.map(k => [k, {runs: 0, lapped: 0, share: 0, firstLaps: []}]));
  for (const line of lines) {
    const m = line.match(/^it +(\d+)/);
    if (m) { it = +m[1]; continue; }
    if (!line.includes('timed run') || it <= args.iterations / 2) continue;
    const body = line.slice(line.indexOf('): ') + 3).replace(/ +· [\d.]+ min$/, '');
    for (const seg of body.split(' | ')) {
      const key = seg.split(' ')[0], p = per[key];
      if (!p) continue;
      const laps = seg.match(/\d+:\d\d\.\d\d/g) || [];
      p.runs++;
      if (laps.length) { p.lapped++; p.share++; const [mm, ss] = laps[0].split(':'); p.firstLaps.push(60 * mm + +ss); }
      else p.share += Math.min(1, +seg.match(/([\d.]+) km/)[1] * 1000 / T.getTrack(key).length);
    }
  }
  const tr = Object.fromEntries(Object.entries(per).map(([k, p]) => [k, {lap: p.runs ? p.lapped / p.runs : 0, share: p.runs ? p.share / p.runs : 0,
    firstLap: p.firstLaps.length ? p.firstLaps.sort((a, b) => a - b)[p.firstLaps.length >> 1] : null}]));
  const mean = f => Object.values(tr).reduce((s, v) => s + f(v), 0) / args.evalTracks.length;
  return {tracks: tr, lap: mean(v => v.lap), share: mean(v => v.share)};
}

function run(c, seed) {
  const name = runName(c, seed);
  const resume = fs.existsSync(path.join(ROOT, 'experiments', 'checkpoints', `${name}.resume.json`)) && fs.existsSync(logOf(name));
  const opts = resume ? {name, resume: true, iterations: args.iterations}       // a stopped run carries on from its last timed run
    : {name, tracks, evalTracks: args.evalTracks, iterations: args.iterations, evalEvery: args.evalEvery, seed, randomSetup: true, ppo: c.ppo, env: c.env, ...c.run};
  return new Promise(resolve => {
    const t0 = Date.now(), p = spawn(process.execPath, [path.join(ROOT, 'experiments', 'ppo-drive.mjs'), JSON.stringify(opts)], {stdio: 'ignore'});
    p.on('exit', code => { console.log(`${new Date().toTimeString().slice(0, 8)}  ${name} ${code === 0 ? 'done' : `failed (${code})`} in ${((Date.now() - t0) / 60000).toFixed(1)} min`); resolve(); });
  });
}

const jobs = configs.flatMap(c => args.seeds.map(s => [c, s])).filter(([c, s]) => !isDone(runName(c, s)));
console.log(`search ${args.name}: ${configs.length} sets x ${args.seeds.length} seeds, ${jobs.length} runs to do, ${args.parallel} at once, ${args.iterations} updates each`);
const t0 = Date.now();
await Promise.all(Array.from({length: Math.min(args.parallel, jobs.length)}, async () => { while (jobs.length) await run(...jobs.shift()); }));

// Rank the sets and write the report.
const results = configs.map(c => {
  const runs = args.seeds.map(s => runName(c, s)).filter(isDone).map(n => ({name: n, ...score(n)}));
  const avg = f => runs.length ? runs.reduce((s, r) => s + f(r), 0) / runs.length : 0;
  return {...c, runs, lap: avg(r => r.lap), share: avg(r => r.share)};
}).sort((a, b) => b.lap - a.lap || b.share - a.share);

const pct = v => `${Math.round(100 * v)}%`, keys = Object.keys(SPACE);
const short = k => k.replace('real:', '');
const md = [
  `# Settings search ${args.name} (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`, '',
  `${configs.length} sets x seeds ${args.seeds.join(', ')}, ${args.iterations} updates, random car setup per seed, ${((Date.now() - t0) / 60000).toFixed(0)} min.`,
  `Trained on ${args.heldOut.length ? `the pool without ${args.heldOut.map(short).join(' and ')} (held out)` : 'the whole pool'}. Timed tracks: ${args.evalTracks.map(short).join(', ')}.`,
  `Score: share of the timed runs after update ${args.iterations / 2} with at least one lap, mean over tracks and seeds; tie-break: share of the first lap driven.`, '',
  `| Rank | Set | Laps | Lap share | ${args.evalTracks.map(short).join(' | ')} | Per seed | ${keys.join(' | ')} | Other |`,
  `|${'---|'.repeat(6 + args.evalTracks.length + keys.length)}`,
  ...results.map((r, i) => `| ${i + 1} | ${r.id} | ${pct(r.lap)} | ${pct(r.share)} | `
    + args.evalTracks.map(k => pct(r.runs.reduce((s, x) => s + x.tracks[k].lap, 0) / (r.runs.length || 1))).join(' | ')
    + ` | ${r.runs.map(x => pct(x.lap)).join(', ')} | ${keys.map(k => ({...base, ...r.ppo})[k]).join(' | ')} | ${[r.env && `env ${JSON.stringify(r.env)}`, r.run && JSON.stringify(r.run)].filter(Boolean).join(' ') || '-'} |`),
];
fs.writeFileSync(path.join(LOGS, `tune-${args.name}.md`), md.join('\n') + '\n');
fs.writeFileSync(path.join(LOGS, `tune-${args.name}.json`), JSON.stringify({args, results}, null, 1));
console.log(md.join('\n'));
