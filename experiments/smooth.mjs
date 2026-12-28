// How smoothly do saved drivers drive? Timed runs without noise (2 laps from the start line, a race's damage and
// tyre wear) of drivers saved by ppo-drive.mjs, on every training track, grouped by arm.
//
//   node experiments/smooth.mjs [--ease 2] mem-base mem-hist      (every experiments/checkpoints/<arm>-s<seed>.resume.json)
//
// Per arm, then per seed: runs completed, retired, stopped; median lap (completed runs); mean change of the
// steering and pedal request per decision (dSteer, dPedal; 2 = full swing); times a second the steering turns back
// by more than 0.1 (sRev) and the pedal goes between throttle and brake (pFlip), mean change of the
// car's forward acceleration per control step (jolt, m/s2) and of its yaw rate (dYaw, rad/s), wall impact (m/s per km).
// --ease n: drive them all with this easing instead of the one they were trained with.
// Drivers trained with the memory branch's own past inputs (args.memory) are skipped: this code has other ones.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const T = await load('tracks.js'), {PPO} = await load('rl/ppo.js'), {Race} = await load('race.js');
const {timedRunConfig, DrivenRace} = await load('rl/rollout.js'), {N_GENES, IDX, randomGenes} = await load('setup.js'), {Rng} = await load('rng.js');
const rj = f => JSON.parse(fs.readFileSync(f, 'utf8')), web = f => path.join(ROOT, 'web', 'tracks', f);
T.setCircuits(T.withTum(rj(web('circuits.json')), rj(web('tum-widths.json'))));
const DIR = path.join(ROOT, 'experiments', 'checkpoints'), tracks = T.defaultPool().map(k => T.getTrack(k));

// one run; the requests are read after every decision
const argv = process.argv.slice(2), forced = argv[0] === '--ease' ? +argv.splice(0, 2)[1] : null;
export function drive(ppo, genes, track, repeat, ease) {
  const race = new Race(track, 1, 1, timedRunConfig({laps: 2, timeCap: 300, damage: 1, tyreWear: 1, stuckTimeout: 6, ease}), {genes: [genes], seed: 1});
  const dr = new DrivenRace(race, [ppo], repeat), m = {n: 0, dS: 0, dP: 0, sRev: 0, pFlip: 0, t: 0, jolt: 0, dYaw: 0};
  let v = 0, acc = 0, yaw = 0;
  let s = 0, p = 0, dir = 0, turn = 0, side = 0, over = false;
  while (!over) {
    for (let k = 0; k < repeat && !over; k++) {
      over = dr.step();
      const c = race.c, a1 = (c.vx[0] - v) * 20;
      m.t++; m.jolt += Math.abs(a1 - acc); m.dYaw += Math.abs(c.r[0] - yaw); acc = a1; v = c.vx[0]; yaw = c.r[0];
    }
    const s1 = race.c.steer[0], p1 = race.c.pedal[0];
    m.n++; m.dS += Math.abs(s1 - s); m.dP += Math.abs(p1 - p); s = s1; p = p1;
    // steering reversals: turn is the furthest point in the present direction
    if (dir >= 0 ? s1 > turn : s1 < turn) turn = s1;
    else if (Math.abs(s1 - turn) > 0.1) { m.sRev++; dir = s1 > turn ? 1 : -1; turn = s1; }
    const now = p1 > 0.2 ? 1 : p1 < -0.2 ? -1 : side;
    if (side && now !== side) m.pFlip++;
    side = now;
  }
  const laps = dr.lapTimes(0, 2);
  return {...m, done: laps.length >= 2, lap: laps.length >= 2 ? laps[1] : null, dnf: !!race.c.dnf[0], stuck: !!race.stuck[0], sec: race.t, wall: race.c.wallImpact[0], km: Math.max(0.05, race.progress[0] / 1000), track: track.key};
}
const med = a => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
const sum = (rs, f) => rs.reduce((a, r) => a + +f(r), 0);
const row = (name, rs) => { const n = sum(rs, r => r.n), sec = sum(rs, r => r.sec);
  console.log([name.padEnd(18), `${sum(rs, r => r.done)}/${rs.length}`, sum(rs, r => r.dnf), sum(rs, r => r.stuck), med(rs.filter(r => r.done).map(r => r.lap)).toFixed(1),
    (sum(rs, r => r.dS) / n).toFixed(3), (sum(rs, r => r.dP) / n).toFixed(3), (sum(rs, r => r.sRev) / sec).toFixed(2), (sum(rs, r => r.pFlip) / sec).toFixed(2), (sum(rs, r => r.jolt) / sum(rs, r => r.t)).toFixed(2), (sum(rs, r => r.dYaw) / sum(rs, r => r.t)).toFixed(4), (sum(rs, r => r.wall) / sum(rs, r => r.km)).toFixed(1)].map((x, i) => i ? String(x).padStart(8) : x).join('')); };
console.log('arm'.padEnd(18) + ['done', 'retired', 'stopped', 'lap', 'dSteer', 'dPedal', 'sRev/s', 'pFlip/s', 'jolt', 'dYaw', 'wall/km'].map(x => x.padStart(8)).join(''));
const arms = {};
for (const arm of argv) {
  const files = fs.readdirSync(DIR).filter(f => f.startsWith(arm + '-s') && /^\d+\.resume\.json$/.test(f.slice(arm.length + 2))).sort();
  const all = arms[arm] = [], seeds = [];
  for (const f of files) {
    const s = rj(path.join(DIR, f)), a = s.args;
    if (a.memory) { console.log(`${f}: skipped, trained with the memory branch's inputs`); continue; }
    const ppo = PPO.fromState(s.ppo), g = new Float32Array(N_GENES).fill(0.5);
    if (a.randomSetup) { g.set(randomGenes(new Rng(a.seed + 13))); g[IDX.tyre1] = 0.5; }
    const rs = tracks.map(t => drive(ppo, g, t, a.env.repeat, forced ?? a.env.ease ?? 0));
    seeds.push([`  s${a.seed} (${s.it})`, rs]); all.push(...rs);
  }
  if (!all.length) { console.log(`${arm}: no saved driver`); continue; }
  row(arm, all); for (const [n, rs] of seeds) row(n, rs);
}
// the same tracks on which every arm completed at least one run, so lap times compare like with like
const names = Object.keys(arms).filter(a => arms[a].length), common = tracks.map(t => t.key).filter(k => names.every(a => arms[a].some(r => r.track === k && r.done)));
if (names.length > 1) for (const a of names) console.log(`${a}: mean of median laps on the ${common.length} tracks every arm completed: ${(common.reduce((s, k) => s + med(arms[a].filter(r => r.track === k && r.done).map(r => r.lap)), 0) / common.length).toFixed(1)} s`);
