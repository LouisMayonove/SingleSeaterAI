// A driver's career as in the game: one driver goes through stages, each with its car, sensors, network size and
// tracks; from one stage to the next it is upgraded (PPO.upgrade), not restarted.
//
//   node experiments/career.mjs '{"name":"c1","seed":1,"stages":[{"n":40,"car":0,"packs":["basic"],"hidden":[],"tracks":["drag400"]}]}'
//
// Stage: n updates (8,192 decisions each); car: levels per part (parts.js) or one number for all; packs: sensors;
// hidden: policy layers (critic: vf, default [32,32]); tracks: game track ids, full keys, or "pool" (the app's 20);
// env, ppo: settings over the app's; up: {explore, relearnScale} passed to the upgrade; damage: in practice and tests.
// "keepBest": true goes on to the next stage from the best driver tested so far, as the game's checkpoints do.
// A stage with "copy": true changes the network by teaching a new one (PPO.copyInto) instead of growing it.
// "init": a saved driver to start from (career-<name>.json); "save": true writes the last stage's best driver.
// Every `every` updates the driver is tested without noise on `test` (default: its tracks), 2 laps or the sprint:
// fin = share finished (clean: without being put back on the track), pace = ideal time of this car / its time (limits.js),
// speed = the same against the full car's ideal, to compare cars; averaged over the tracks, 0 where it did not finish.
// The best driver is the one with the highest clean + pace.
// Writes experiments/logs/career-<name>.json and prints one line per stage.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {GAME_RACE} from '../web/js/config.js';
import {carFor, evenCar, inputsFor} from '../web/js/parts.js';
import * as T from '../web/js/tracks.js';
import {PPO} from '../web/js/rl/ppo.js';
import {teamsConfig} from '../web/js/rl/teams.js';
import {DriveEnv} from '../web/js/rl/env.js';
import {trainRound, lessons, DrivenRace, timedRunConfig} from '../web/js/rl/rollout.js';
import {N_ACT, OBS_SIZE} from '../web/js/brain.js';
import {N_GENES} from '../web/js/setup.js';
import {Race} from '../web/js/race.js';
import {Rng} from '../web/js/rng.js';
import {idealTime} from '../web/js/limits.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), rj = f => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
T.setCircuits(T.withTum(rj('web/tracks/circuits.json'), rj('web/tracks/tum-widths.json')));
const app = teamsConfig(), GENES = new Float32Array(N_GENES).fill(0.5);
export const keysOf = l => l.flatMap(k => k === 'pool' ? T.defaultPool() : [k.includes(':') ? k : `game:${k}`]);
export const carOf = c => carFor(typeof c === 'number' ? evenCar(c) : {...evenCar(c.all ?? 0), ...c});
export const plain = x => JSON.stringify(x, (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v);

// One noise-free run: 2 laps, or the sprint.
export function timed(ppo, tr, car, {damage = 0, race: more = GAME_RACE, laps = 2} = {}) {
  const race = new Race(tr, 1, 1, {...timedRunConfig({laps, timeCap: 60 + (tr.sprint ?? laps * tr.length) / 8, damage, stuckTimeout: 6}), ...more}, {genes: [GENES], cars: [car], seed: 1});
  // slide: speed lost to sideways tyre sliding on straights, m/s2
  const dr = new DrivenRace(race, [ppo], 2), c = race.c; let sl = 0, sn = 0;
  while (!dr.step()) if (Math.abs(tr.curv[c.seg[0]]) < 1 / 400 && c.vx[0] > 15) { sl += (c.slideF[0] + c.slideR[0]) / (c.spec[0].mass * c.vx[0]); sn++; }
  const dist = tr.sprint ?? laps * tr.length, fin = !!race.finished[0], known = tr.ideal ??= new Map(), ideal = known.get(car)?.[dist] ?? idealTime(tr, car, dist);
  known.set(car, {...known.get(car), [dist]: ideal});
  const full = known.get(null)?.[dist] ?? idealTime(tr, undefined, dist);
  known.set(null, {...known.get(null), [dist]: full});
  return {fin, speed: fin ? full / race.finishTime[0] : 0, clean: fin && !race.rescues[0], time: fin ? race.finishTime[0] : null, pace: fin ? ideal / race.finishTime[0] : 0, share: Math.min(1, Math.max(0, race.progress[0] / dist)), wall: race.c.wallImpact[0], slide: sn ? sl / sn : 0, stuck: !!race.stuck[0],
    // how a failed run ended: where (m along the lap), speed 8 s before the end, across the track, nose off the track's direction
    end: fin ? null : `${race.stuck[0] ? 'stuck' : c.dnf[0] ? 'out' : 'slow'}@${c.s[0].toFixed(0)} d${c.d[0].toFixed(0)}/${c.hw[0].toFixed(0)} nose${Math.round(((c.yaw[0] - tr.heading[c.seg[0]]) * 57.3 % 360 + 540) % 360 - 180)} pedal${c.pedal[0].toFixed(1)} steer${c.steer[0].toFixed(1)} rev${c.reverse[0]} wall${race.c.wallImpact[0].toFixed(0)}`};
}
export function testAll(ppo, keys, car, opts) {
  const r = keys.map(k => timed(ppo, T.getTrack(k), car, opts)), mean = f => r.reduce((s, x) => s + +f(x), 0) / r.length;
  return {fin: +mean(x => x.fin).toFixed(3), clean: +mean(x => x.clean).toFixed(3), pace: +mean(x => x.pace).toFixed(3), speed: +mean(x => x.speed).toFixed(3), wall: +mean(x => x.wall).toFixed(1), slide: +mean(x => x.slide).toFixed(2), stuck: +mean(x => x.stuck).toFixed(2), by: Object.fromEntries(keys.map((k, i) => [k.replace('game:', ''), +r[i].pace.toFixed(2)])), ends: Object.fromEntries(keys.flatMap((k, i) => r[i].end ? [[k.replace('game:', ''), r[i].end]] : []))};
}

export function career(a) {
  const every = a.every ?? 10, rng = new Rng(a.seed), out = [];
  let ppo = a.init ? PPO.fromState(JSON.parse(fs.readFileSync(path.join(ROOT, `experiments/checkpoints/career-${a.init}.json`), 'utf8'))) : null, best = null;
  a.stages.forEach((st, si) => {
    const car = carOf(st.car), keys = keysOf(st.tracks), tests = st.test ? keysOf(st.test) : keys, inputs = st.packs === 'app' ? null : inputsFor(st.packs), vf = st.vf ?? [32, 32];
    const cfg = {...app.ppo, ...st.ppo, hidden: st.hidden, vfHidden: vf};
    if (!ppo) ppo = new PPO(OBS_SIZE, N_ACT, {...cfg, ...(inputs ? {inputs} : {})}, a.seed + 7);
    else {
      if (a.keepBest && best) ppo = PPO.fromState(best.state);
      ppo.cfg = {...ppo.cfg, ...st.ppo};
      ppo.upgrade({hidden: st.copy ? ppo.cfg.hidden : st.hidden, vfHidden: vf, inputs, ...st.up});
    }
    const env = {...app.env, race: st.race ?? GAME_RACE, allInputs: true, damage: st.damage ?? 0, ...(st.damage ? {wallCost: 1} : {}), ...st.env}, topts = {damage: st.damage ?? 0, race: st.race ?? GAME_RACE};
    const envs = Array.from({length: app.envs}, () => new DriveEnv(keys.map(T.getTrack), rng, env, GENES, car));
    if (st.copy) { const t = performance.now(), err = ppo.copyInto(st.hidden, lessons(ppo, envs)); console.log(`${a.name} seed ${a.seed} copied to ${JSON.stringify(st.hidden)}, mean error ${err.toFixed(4)}, ${((performance.now() - t) / 1000).toFixed(1)} s`); }
    const rows = [], t0 = performance.now(); let ms = 0;
    const test = it => { const r = {it, ...testAll(ppo, tests, car, topts), std: +Math.exp(ppo.logStd[0]).toFixed(2)}; rows.push(r); if (!best || best.stage !== si || r.clean + r.pace > best.clean + best.pace) best = {stage: si, it, pace: r.pace, fin: r.fin, clean: r.clean, speed: r.speed, by: r.by, state: ppo.state()}; };
    test(0);
    for (let it = 1; it <= st.n; it++) { const t = performance.now(); trainRound(ppo, envs, app.steps); ms += performance.now() - t; if (it % every === 0 || it === st.n) test(it); }
    const all = rows.find(r => r.fin === 1), half = rows.slice(Math.ceil(rows.length / 2)), m = k => half.reduce((s, r) => s + r[k], 0) / half.length;
    const sum = {stage: st.label ?? si, params: ppo.pi.n, inputs: ppo.obsSize, sPerUpdate: +(ms / 1000 / st.n).toFixed(2), start: [rows[0].fin, rows[0].pace], firstAll: all?.it ?? null, late: [+m('fin').toFixed(2), +m('pace').toFixed(2)], clean: +m('clean').toFixed(2), slide: +m('slide').toFixed(2), stuck: +m('stuck').toFixed(2), best: [best.fin, best.pace], bestClean: best.clean, bestSpeed: best.speed, bestAt: best.it, seconds: Math.round((performance.now() - t0) / 1000)};
    out.push({...sum, rows, bestBy: best.by});
    console.log(`${a.name} seed ${a.seed} [${sum.stage}] ${sum.inputs} in, ${JSON.stringify(st.hidden)} ${sum.params} par, ${sum.sPerUpdate} s/up | start fin ${sum.start[0]} pace ${sum.start[1]} | all tracks first at ${sum.firstAll} | second half fin ${sum.late[0]} clean ${sum.clean} pace ${sum.late[1]} slide ${sum.slide} | best pace ${sum.best[1]} fin ${sum.best[0]} clean ${sum.bestClean} at ${sum.bestAt}${a.verbose ? ' ' + JSON.stringify(best.by) : ''}`);
  });
  fs.writeFileSync(path.join(ROOT, `experiments/logs/career-${a.name}-s${a.seed}.json`), JSON.stringify({args: a, stages: out}));
  if (a.save) fs.writeFileSync(path.join(ROOT, `experiments/checkpoints/career-${a.name}-s${a.seed}.json`), plain(best.state));
  return out;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) career(JSON.parse(process.argv[2]));
