// Drivers learning to race: a driver that can lap (career.mjs, "save") goes on training with a share of its practice in
// races against copies of itself, then races are run and the cars that finish counted.
//
//   node experiments/racing.mjs '{"name":"r1","seed":1,"init":"scr-L4-s1","car":2,"tracks":["club"],"n":100}'
//
// pack: PackEnv's options (rl/pack.js) plus envShare, the share of practice cars in races; rivals are the learner's own
// latest network and some older ones (`old` of the rivals), in cars a few per cent stronger or weaker (`spread`).
// hidden: first copy the driver into a network of this size; soloDamage: damage for the cars practising alone;
// keepBest: go back to the best tested driver at the end (cars finishing + finishing alone), then judge it on other races.
// Tests, every `every` updates: races of 2, 4 and 10 cars (`fields`), `laps` laps, on every track, `races` grids each;
// (or on `testTracks`); per field: share of cars that finish, retired, stuck, contact (m/s) per car and km, winner's time over a lone run's.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CAR, GAME_RACE, makeCar} from '../web/js/config.js';
import {inputsFor} from '../web/js/parts.js';
import {getTrack} from '../web/js/tracks.js';
import {PPO} from '../web/js/rl/ppo.js';
import {teamsConfig} from '../web/js/rl/teams.js';
import {DriveEnv} from '../web/js/rl/env.js';
import {PackEnv, driverState, driverFrom, raceRun} from '../web/js/rl/pack.js';
import {trainRound, lessons} from '../web/js/rl/rollout.js';
import {N_GENES} from '../web/js/setup.js';
import {Rng} from '../web/js/rng.js';
import {carOf, keysOf, timed, testAll, plain} from './career.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), GENES = new Float32Array(N_GENES).fill(0.5);
const load = n => PPO.fromState(JSON.parse(fs.readFileSync(path.join(ROOT, `experiments/checkpoints/career-${n}.json`), 'utf8')));
export const varied = (car, rng, by) => { const u = () => 1 + by * (2 * rng.random() - 1); return makeCar({...Object.fromEntries(Object.keys(CAR).filter(k => !['a', 'b', 'wheelbase', 'length', 'width'].includes(k)).map(k => [k, car[k]])), power: car.power * u(), mu: car.mu * u()}); };
// drivers: a list of ppo to fill the grid with, in turn
export function fieldTest(drivers, car, keys, {fields = [2, 4, 10], laps = 3, races = 2, damage = 1, spread = 0.05, race = GAME_RACE, repeat = 2, seed0 = 0} = {}) {
  const out = {};
  for (const n of fields) {
    const rng = new Rng(100 + n + 1000 * seed0), all = []; let km = 0, pace = [];
    for (const k of keys) for (let g = 0; g < races; g++) {
      const tr = getTrack(k), field = Array.from({length: n}, (_, i) => ({ppo: drivers[(i + g) % drivers.length], genes: GENES, car: varied(car, rng, spread)}));
      const dist = tr.sprint ?? laps * tr.length, res = raceRun(tr, field, {laps, timeCap: 60 + dist / 8, damage, repeat, seed: g + 1 + 1000 * seed0, race});
      all.push(...res); km += res.reduce((s, r) => s + r.dist / 1000, 0);
      const best = Math.min(...res.filter(r => r.finished).map(r => r.time)), solo = timed(drivers[0], tr, car, {laps, race}).time;
      if (Number.isFinite(best) && solo) pace.push(best / solo);
    }
    const m = f => all.reduce((s, r) => s + +f(r), 0);
    out[n] = {fin: +(m(r => r.finished) / all.length).toFixed(2), ret: +(m(r => r.retired) / all.length).toFixed(2), stuck: +(m(r => r.stuckOut) / all.length).toFixed(2), clean: +(m(r => r.finished && !r.rescues) / all.length).toFixed(2), contact: +(m(r => r.contact) / km).toFixed(1), lead: pace.length ? +(pace.reduce((a, b) => a + b, 0) / pace.length).toFixed(2) : null};
  }
  return out;
}
export const fmt = t => Object.entries(t).map(([n, r]) => `${n} cars: ${Math.round(100 * r.fin)}% clean ${Math.round(100 * r.clean)} (ret ${Math.round(100 * r.ret)} stuck ${Math.round(100 * r.stuck)}) contact ${r.contact} lead x${r.lead}`).join(' | ');

export function racing(a) {
  const app = teamsConfig(); let ppo = load(a.init); const rng = new Rng(a.seed + 50), car = carOf(a.car), keys = keysOf(a.tracks), tests = a.testTracks ? keysOf(a.testTracks) : keys, tracks = keys.map(getTrack), race = a.race ?? GAME_RACE;
  const pack = {envShare: 0.5, cars: 4, gridShare: 0.5, spread: 80, contactCost: 1, contactFaultOnly: false, stopCost: 10, old: 1, by: 0.05, ...a.pack}, test = {race, damage: a.testDamage ?? a.damage ?? 1, ...a.test};
  const log = [], say = (it, extra = '') => { const t = fieldTest([ppo], car, tests, test), solo = testAll(ppo, tests, car, {damage: test.damage, race}); log.push({it, ...t, solo}); console.log(`${a.name} s${a.seed} @${it} solo ${solo.fin}/${solo.clean}/${solo.pace} | ${fmt(t)}${extra}`); };
  const every = a.every ?? a.n; say(0);
  ppo.upgrade({inputs: inputsFor(['basic', 'radar']), ...a.up});
  Object.assign(ppo.cfg, a.ppo);
  const env = {...app.env, race, allInputs: true, wallCost: 1, damage: a.damage ?? 1, ...a.env}, nPack = Math.round(app.envs * pack.envShare);
  const rivals = Array.from({length: pack.cars - 1}, () => ({ppo: driverFrom(driverState(ppo)), genes: GENES, car: varied(car, rng, pack.by)})), past = [];
  const eps = [], envs = Array.from({length: app.envs}, (_, e) => { if (e >= nPack) return new DriveEnv(tracks, rng, {...env, damage: a.soloDamage ?? env.damage}, GENES, car); const p = new PackEnv(tracks, rng, {...env, ...pack}, GENES, rivals, car); p.sink = eps; return p; });
  if (a.hidden) ppo.copyInto(a.hidden, lessons(ppo, envs));
  let ms = 0, best = null;
  for (let it = 1; it <= a.n; it++) {
    const t0 = performance.now(); trainRound(ppo, envs, app.steps); ms += performance.now() - t0;
    if (it % 10 === 1) { past.push(driverState(ppo)); if (past.length > 6) past.shift(); }
    rivals.forEach((r, i) => { if (i < pack.old) { if (it % 10 === 1) r.ppo = driverFrom(past[rng.int(0, past.length)]); } else r.ppo = driverFrom(driverState(ppo)); });
    if (it % every === 0) { const e = eps.splice(0), m = k => e.length ? (e.reduce((s, x) => s + +x[k], 0) / e.length) : NaN; say(it, ` | practice out ${m('failed').toFixed(2)} contact ${m('contact').toFixed(1)} | ${(ms / 1000 / it).toFixed(2)} s/up`);
      if (a.keepBest) { const l = log.at(-1), f = (test.fields ?? [2, 4, 10]).map(n => l[n].fin), score = f.reduce((x, y) => x + y, 0) / f.length + l.solo.fin; if (!best || score > best.score) best = {score, it, state: ppo.state()}; } }
  }
  if (best) {   // the best driver of the tests above, judged on other races
    ppo = PPO.fromState(best.state); Object.assign(test, {fields: [2, 4, 10], races: 2, seed0: 1}); say(`best of ${best.it}`);
  }
  fs.writeFileSync(path.join(ROOT, `experiments/logs/racing-${a.name}-s${a.seed}.json`), JSON.stringify({args: a, log}));
  if (a.save) fs.writeFileSync(path.join(ROOT, `experiments/checkpoints/career-${a.name}-s${a.seed}.json`), plain(ppo.state()));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) racing(JSON.parse(process.argv[2]));
