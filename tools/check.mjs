// Self-check of the simulation engine (runs in Node, no dependencies):  node tools/check.mjs
// Run before publishing; the GitHub Pages workflow runs it too. Takes about half a minute.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const T = await load('tracks.js');
const {Race} = await load('race.js');
const {TestDriver} = await import('./testdriver.mjs');
const {raceConfig} = await load('config.js');
const B = await load('brain.js');
const {Rng} = await load('rng.js');
const {randomGenes, N_GENES} = await load('setup.js');

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
  if (!ok) failed++;
};

// 1. real circuits
const readJson = f => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
const osmData = readJson(path.join(ROOT, 'web', 'tracks', 'circuits.json')), tumData = readJson(path.join(ROOT, 'web', 'tracks', 'tum-widths.json'));
const data = T.withTum(osmData, tumData);
T.setCircuits(data);
const errs = data.circuits.map(c => Math.abs(T.getTrack(`real:${c.id}`).length - c.officialLength) / c.officialLength);
check('real circuits load, lap within 3% of the official length', data.circuits.length >= 10 && errs.every(e => e < 0.03),
  `${data.circuits.length} circuits, worst ${(100 * Math.max(...errs)).toFixed(1)}%`);
check('OpenStreetMap attribution present', /OpenStreetMap contributors/.test(data.attribution));
check('circuits.json is OpenStreetMap only; TUM widths in their own file, credited, with their licence',
  !JSON.stringify(osmData).includes('TUM') && (!tumData || (/TUMFTM\/racetrack-database/.test(data.attribution)
    && fs.existsSync(path.join(ROOT, 'web', 'tracks', 'LICENSE-TUM-widths.md')))));
{
  // what OSM / TUM say lies beside the track: one value per centreline point, plausible widths, walls outside the track
  const bad = data.circuits.filter(c => {
    if (!c.sides) return false;
    const tr = T.getTrack(`real:${c.id}`), n = c.pts.length, s = c.sides;
    const aligned = tr.n === n && [s.wallL, s.wallR, s.surfL, s.surfR, ...(c.tum ? [c.tum.widths] : [])].every(a => a.length === n);
    const widths = Array.from(tr.hw).every(h => h >= 3.25 && h <= 12);
    const walls = Array.from(tr.wallL).every((w, i) => w >= tr.hw[i] + 0.9) && Array.from(tr.wallR).every((w, i) => w >= tr.hw[i] + 0.9);
    return !(aligned && widths && walls);
  });
  const measured = data.circuits.filter(c => c.sides).length, tum = data.circuits.filter(c => c.tum).length;
  check('measured sides line up with the centreline, widths 6.5-24 m, walls beyond the edge', measured > 0 && !bad.length,
    `${measured} circuits with measured sides, ${tum} with TUM widths${bad.length ? ', bad: ' + bad.map(c => c.id).join(', ') : ''}`);
  // a smooth centreline: corners counted as in the Tracks tab (bends tighter than 150 m), 5-30 a lap; rounding the
  // stored points too coarsely shows up here as hundreds of corners
  const corners = data.circuits.map(c => {
    const tr = T.getTrack(`real:${c.id}`);
    let k = 0, inC = false;
    for (let i = 0; i < tr.n; i++) { const a = Math.abs(tr.curv[i]); if (a > 1 / 150 && !inC) k++; inC = a > 1 / 300 ? (inC || a > 1 / 150) : false; }
    return [c.id, k];
  });
  check('real circuits have smooth centrelines (5-30 corners a lap)', corners.every(([, k]) => k >= 5 && k <= 30),
    corners.map(([id, k]) => `${id} ${k}`).join(', '));
  // without the TUM file every circuit still loads and stays drivable-sized (OSM widths only)
  T.setCircuits(osmData);
  const plain = osmData.circuits.every(c => { const tr = T.getTrack(`real:${c.id}`); return Array.from(tr.hw).every(h => h >= 3 && h <= 12); });
  T.setCircuits(data);
  check('circuits load without tum-widths.json (OpenStreetMap widths only)', plain);
}

// 2. a hand-written test driver laps every training track cleanly (the physics and tracks are drivable)
const fails = [];
let t0 = performance.now();
for (const key of T.defaultPool()) {
  const tr = T.getTrack(key), race = new Race(tr, 1, 1, raceConfig({nLaps: 2, collisions: false}), {seed: 1});
  const ap = new TestDriver(tr, 1, {centre: true});
  while (!race.step(ap.act(race)));
  if (!race.finished[0]) fails.push(key);
}
check('test driver laps all training tracks cleanly', !fails.length, fails.length ? 'failed: ' + fails.join(', ') : `${T.defaultPool().length} tracks, ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// 3. determinism: the same race twice gives the same result
const runRace = () => {
  const tr = T.getTrack('gen:1000'), rng = new Rng(9), genes = Array.from({length: 6}, () => randomGenes(rng));
  const race = new Race(tr, 6, 6, raceConfig({nLaps: 1}), {genes, seed: 4});
  const ap = new TestDriver(tr, 6, {seed: 4});
  while (!race.step(ap.act(race)));
  return [race.t, ...race.c.x, ...race.c.y, ...race.penalty];
};
const a = runRace(), b = runRace();
check('races are deterministic', a.every((v, i) => v === b[i]));

// 4. observations are finite
{
  const tr = T.getTrack('real:monaco'), race = new Race(tr, 4, 4, raceConfig(), {seed: 2});
  const ap = new TestDriver(tr, 4, {seed: 2});
  for (let k = 0; k < 300; k++) race.step(ap.act(race));
  const obs = B.observe(race);
  check('observations finite', obs.every(Number.isFinite), `${B.OBS_SIZE} inputs per driver`);
}

// 6b. the game's engine: a spec per car, inputs per driver, upgrades, game tracks
{
  const {makeCar, CAR, GAME_RACE} = await load('config.js'), {carFor, evenCar, inputsFor, SENSORS, CAR_PARTS} = await load('parts.js'), {GAME_TRACKS} = await load('gametracks.js');
  const {PPO: P} = await load('rl/ppo.js'), {driverState, driverFrom} = await load('rl/pack.js'), {DriveEnv} = await load('rl/env.js'), {DrivenRace, trainRound} = await load('rl/rollout.js'), {greedyAction} = await load('rl/ppo.js');
  // a copy of CAR drives exactly like CAR; the weakest car is slower; body sizes cannot change
  const strip = T.getTrack('game:drag400'), dash = car => { const r = new Race(strip, 1, 1, raceConfig({fuelKg: 0, pitstops: false, nLaps: 1}), {cars: [car], seed: 1}); while (!r.step([0, 1])); return r.finishTime[0]; };
  let refused = false; try { makeCar({length: 9}); } catch { refused = true; }
  const t = [dash(null), dash(makeCar({mass: CAR.mass})), dash(carFor(evenCar(0)))];
  check('cars: own spec, a copy of the standard car is identical, sprints end at their line', refused && t[0] === t[1] && t[2] > t[0] + 3, `400 m in ${t[0].toFixed(1)} s, starter ${t[2].toFixed(1)} s`);
  // slow corners: the yaw rate must not flip at every step, for any car (60 Hz)
  let worst = 0; const big = T.getTrack('game:bigoval'), p = big.pointAt(300);
  for (const lv of [evenCar(0), evenCar(5), {...evenCar(0), tyres: 5, weight: 5}]) for (const v of [3, 4, 5, 6, 8, 10]) {
    const r = new Race(big, 1, 1, raceConfig({mode: 'time', fuelKg: 0, pitstops: false, slowSteps: GAME_RACE.slowSteps}), {cars: [carFor(lv)], seed: 1}), c = r.c, y = [];
    c.vx[0] = v; for (let k = 0; k < 30; k++) { r.step([0.5, 0.15]); c.x[0] = p.x; c.y[0] = p.y; c.seg[0] = p.i; y.push(c.r[0]); if (k > 9) worst = Math.max(worst, Math.abs(y[k] - 2 * y[k - 1] + y[k - 2])); }
  }
  check('slow cars turn steadily with the game\'s settings', worst < 0.05, `worst flip ${worst.toFixed(3)} rad/s`);
  // the tracks: smooth enough, walls beyond the edge, straight run past a strip's line
  const bad = Object.keys(GAME_TRACKS).filter(id => { const tr = T.getTrack('game:' + id); return tr.length < 900 || tr.wallL.some((w, i) => w < tr.hw[i] + 0.9 || tr.wallR[i] < tr.hw[i] + 0.9) || (tr.sprint && (tr.sprint + 100 > tr.length || tr.curv.some((k, i) => tr.cum[i] > tr.sprint && tr.cum[i] < tr.sprint + 60 && Math.abs(k) > 1e-3))); });
  check('game tracks are sound', !bad.length, bad.join() || `${Object.keys(GAME_TRACKS).length} tracks`);
  // catalogue: the first inputs are the app's, whatever the row width; memory is the past
  const race = new Race(T.getTrack('game:club'), 2, 2, raceConfig({fuelKg: 0, pitstops: false}), {seed: 3, cars: [carFor(evenCar(1)), null]}), seen = []; let same = true;
  for (let k = 0; k < 12; k++) {
    const w = B.observe(race, new Float32Array(2 * B.ALL_SIZE)), nrw = B.observe(race); seen.push(w);
    for (let i = 0; i < 2; i++) for (let q = 0; q < B.OBS_SIZE; q++) if (w[i * B.ALL_SIZE + q] !== nrw[i * B.OBS_SIZE + q]) same = false;
    for (const g of B.MEMORY_LAGS) if (k >= g) for (const l of B.MEMORY_INPUTS) if (w[B.ALL_LABELS.indexOf(`${l}_ago${g}`)] !== seen[k - g][B.ALL_LABELS.indexOf(l)]) same = false;
    race.step([0.3, 1, -0.2, 0.5]); race.step([0.3, 1, -0.2, 0.5]);
  }
  check('inputs: the catalogue starts with the app\'s, memory is the past', same && new Set(B.ALL_LABELS).size === B.ALL_SIZE, `${B.ALL_SIZE} inputs in the catalogue`);
  // an upgrade keeps the driving; the upgraded driver trains, saves and drives in a race with others
  const rng = new Rng(4), car = carFor(evenCar(1)), mk = inputs => Array.from({length: 4}, () => new DriveEnv([T.getTrack('game:club')], rng, {allInputs: true, race: GAME_RACE, repeat: 2}, null, car));
  const d = new P(0, 2, {hidden: [], vfHidden: [8], inputs: inputsFor(['basic']), minibatch: 64}, 5), envs = mk();
  trainRound(d, envs, 64); d.pi.p.forEach((_, i) => d.pi.p[i] += 0.1 * rng.normal());
  const rows = Array.from({length: 200}, () => Float32Array.from({length: B.ALL_SIZE}, () => rng.normal(0, 0.7))), out = q => rows.map(r => { const a = [0, 0]; greedyAction(q, r, 0, a, 0); return a; });
  const steps = [{hidden: [4]}, {inputs: inputsFor(['basic', 'road'])}, {hidden: [8]}, {hidden: [8, 8]}, {hidden: [16, 12], inputs: inputsFor(Object.keys(SENSORS))}], err = [];
  for (const u of steps) { const a = out(d); d.upgrade(u); const b = out(d); let e = 0; a.forEach((x, i) => x.forEach((v, j) => e = Math.max(e, Math.abs(v - b[i][j])))); err.push(e); }
  const st = trainRound(d, envs, 64), back = P.fromState(structuredClone(d.state())), carried = driverFrom(structuredClone(driverState(d)));
  const exact = [back, carried].every(q => out(q).every((x, i) => x.every((v, j) => Math.abs(v - out(d)[i][j]) < 1e-5)));
  const old = new P(B.OBS_SIZE, 2, {hidden: [8]}, 1), mixed = new DrivenRace(new Race(T.getTrack('game:club'), 2, 2, raceConfig({mode: 'time', timeLimit: 5, fuelKg: 0, pitstops: false}), {seed: 1, cars: [car, null]}), [d, old], 2).run();
  let shrink = false; try { d.upgrade({hidden: [8, 8]}); } catch { shrink = true; }
  check('driver upgrades keep the driving (new neurons, layers, inputs), then train, save and race', err[1] < 1e-9 && err[2] < 1e-9 && Math.max(...err) < 0.06 && Number.isFinite(st.kl) && exact && mixed.race.done && shrink && d.obsSize === inputsFor(Object.keys(SENSORS)).length,
    `largest change per upgrade ${err.map(e => e.toExponential(0)).join(', ')}`);
}

// 6c. the game: a purchase that enlarges the network keeps the driving; a stuck car is put back
{
  const {GAME_RACE} = await load('config.js'), {carFor, evenCar, inputsFor} = await load('parts.js'), {PPO: P, greedyAction} = await load('rl/ppo.js'), {DriveEnv} = await load('rl/env.js'), {trainRound, lessons} = await load('rl/rollout.js');
  const {buy, GAME_ENV, GAME_PPO} = await load('gametraining.js'), rng = new Rng(6), track = T.getTrack('game:club');
  const envs = Array.from({length: 16}, () => new DriveEnv([track], rng, {...GAME_ENV, race: GAME_RACE, repeat: 2}, null, carFor(evenCar(1))));
  const d = new P(0, 2, {...GAME_PPO, hidden: [4], vfHidden: [8], inputs: inputsFor(['basic', 'road']), minibatch: 128}, 5);
  trainRound(d, envs, 64); d.pi.p.forEach((_, i) => d.pi.p[i] += 0.2 * rng.normal());
  const seen = [], act = [0, 0]; for (let k = 0; k < 30; k++) for (const e of envs) { seen.push(Float32Array.from(e.obs)); greedyAction(d, e.obs, 0, act, 0); e.step(act); }
  const out = () => seen.map(r => { const a = [0, 0]; greedyAction(d, r, 0, a, 0); return a; }), a = out();
  buy(d, envs, {hidden: [16, 16]});
  const b = out(), err = a.reduce((s, x, i) => s + Math.abs(x[0] - b[i][0]) + Math.abs(x[1] - b[i][1]), 0) / (2 * a.length), st = trainRound(d, envs, 32);
  check('a larger network bought is taught to drive like the old one, then trains', err < 0.05 && d.cfg.hidden.join() === '16,16' && Number.isFinite(st.kl), `mean difference ${err.toFixed(3)}`);
  const race = new Race(track, 1, 1, raceConfig({mode: 'time', timeLimit: 20, fuelKg: 0, pitstops: false, stuckTimeout: 60, ...GAME_RACE}), {seed: 1, cars: [carFor(evenCar(0))]});
  while (!race.step([0, 0]));
  check('a car without progress is put back on the track', race.rescues[0] >= 3 && Math.abs(race.c.d[0]) < 1, `${race.rescues[0]} times in 20 s`);
}

// 6d. who is blamed for a contact: staged on a straight, the last second driven as given
{
  const {collide} = await load('physics.js'), {blame} = await load('blame.js'), track = T.getTrack('gen:1000');
  // a stretch of 80 m as straight as the track has; a car: s and d now, v along and w across the track (left +), and optionally
  // d0 (its offset a second ago) and turn (its heading against the track's)
  let from = 0, best = Infinity;
  for (let s = 100; s < track.length - 100; s += 10) { let k = 0; for (let x = 0; x < 80; x += 5) k += Math.abs(Math.sin(track.pointAt(s + x).heading - track.pointAt(s).heading)); if (k < best) { best = k; from = s; } }
  const share = (A, B) => {
    const race = new Race(track, 2, 2, raceConfig({}), {seed: 1}), c = race.c, cars = [A, B];
    for (let q = 20; q >= 0; q--) {
      cars.forEach((a, i) => { const s = from + 60 + a.s - a.v * q * 0.05, d = a.d0 === undefined ? a.d - a.w * q * 0.05 : a.d + (a.d0 - a.d) * q / 20, p = track.pointAt(s, d);
        c.x[i] = p.x; c.y[i] = p.y; c.yaw[i] = p.heading + (a.turn ?? 0); c.s[i] = s; c.d[i] = d; c.seg[i] = p.i;
        c.setWorldVel(i, a.v * track.tx[p.i] + a.w * track.nx[p.i], a.v * track.ty[p.i] + a.w * track.ny[p.i]); });
      if (q) race.past.record(c);
    }
    const e = collide(c, 2, 0, new Rng(1))[0];
    return e ? blame(track, c, race.past, e) : NaN;
  };
  const car = (s, d, v, w = 0, more = {}) => ({s, d, v, w, ...more}), rows = [], want = (name, x, ok) => rows.push([name, x, ok(x)]);
  for (const a of [-0.8, -0.2, 0, 0.2, 0.8, 2]) {
    want(`${a} m ahead and moving over`, share(car(0, 0, 60), car(a, 1.7, 60, -2)), x => x < 0.2);
    want(`moved into by a car ${a} m ahead`, share(car(0, 0, 60, 2), car(a, 1.7, 60)), x => x > 0.8);
  }
  want('both moving over', share(car(0, 0, 60, 1), car(0.4, 1.7, 60, -1)), x => Math.abs(x - 0.5) < 0.1);
  want('cut across', share(car(0, 0, 60), car(4.5, 0.9, 55, -5, {d0: 5})), x => x < 0.35);
  want('hits a car that brakes', share(car(0, 0, 60), car(4.9, 0, 50)), x => x > 0.9);
  want('pulls in behind and hits', share(car(0, 0, 60, 3, {d0: -4}), car(4.9, 0, 50)), x => x > 0.9);
  want('hits a car across the track', share(car(0, 0, 40), car(3.2, 0, 0, 0, {turn: Math.PI / 2})), x => x > 0.9);
  want('late dive, the other turns in', share(car(0, 0, 66), car(3, 1.6, 58, -2)), x => x > 0.45);
  want('alongside for a while, the other turns in', share(car(0, 0, 60), car(3, 1.6, 60, -2)), x => x < 0.2);
  const swapped = share(car(0.4, 1.7, 60, -2), car(0, 0, 60));
  want('the same with the cars swapped', swapped, x => x > 0.8);
  const bad = rows.filter(r => !r[2]);
  check('contact: the blame goes to the car that moved over, cut across or ran into the other', !bad.length, bad.length ? bad.map(r => `${r[0]}: ${r[1].toFixed(2)}`).join('; ') : `${rows.length} staged contacts`);
}

// 6e. track limits: three cars moved along a track at 50 m/s, `script(t, car)` giving speed and whether it is off the track
{
  const run = script => {
    const race = new Race(T.getTrack('gen:1000'), 3, 3, raceConfig({nLaps: 9}), {seed: 1}), c = race.c, dt = 0.05;
    [40, 20, 0].forEach((p, i) => { race.progress[i] = p; });
    for (let t = 0; t < 2.5 * race.track.length / 50; t += dt) {
      race.t = t;
      for (let i = 0; i < 3; i++) { const {v = 50, off = 0, pushed = 0} = script(race.progress[i] / race.track.length, i, t) ?? {}; race.progress[i] += v * dt; c.offtrack[i] = off; c.setWorldVel(i, v, 0); if (pushed) race.limits.pushed(i); }
      race.limits.update();
    }
    return race.feed.filter(e => e.type === 'penalty').map(e => `${e.car}:${e.reason}`).join(' ') + (race.limits.warnings.some(x => x) ? ` ${race.limits.warnings.join('/')} warned` : '');
  };
  const at = (lap, len = 0.06) => x => x > lap && x < lap + len, cut = at(1.5), rows = [
    ['cut that gains time', run((x, i) => i === 0 && cut(x) ? {v: 90, off: 1} : null), '0:cut'],
    ['off the track and slower', run((x, i) => i === 2 && cut(x) ? {v: 30, off: 1} : null), ''],
    ['gain on the track', run((x, i) => i === 0 && cut(x) ? {v: 90} : null), ''],
    ['small gain', run((x, i) => i === 0 && cut(x) ? {v: 54, off: 1} : null), ' 1/0/0 warned'],
    ['pushed off', run((x, i) => i === 0 && cut(x) ? {v: 90, off: 1, pushed: x < 1.51} : null), ''],
    ['pass off the track, kept', run((x, i) => i === 2 && x > 0.05 && x < 0.08 ? {v: 90, off: 1} : null), '2:pass 2:pass'],
    ['pass off the track, places given back', run((x, i) => i === 2 && x > 0.05 && x < 0.08 ? {v: 90, off: 1} : i === 2 && x >= 0.08 && x < 0.12 ? {v: 20} : null), '']];
  const bad = rows.filter(r => r[1] !== r[2]);
  check('track limits: time or places gained off the track are penalised, nothing else', !bad.length, bad.length ? bad.map(r => `${r[0]}: "${r[1]}"`).join('; ') : `${rows.length} staged cases`);
}

// 6f. the full car's race rules: damage by blame, a spread grid, no cut-off
{
  const {FULL_CAR_RACE} = await load('config.js'), track = T.getTrack('gen:1000');
  const hit = cfg => {   // car 1 runs into the back of car 0
    const race = new Race(track, 2, 2, raceConfig(cfg), {seed: 1}), c = race.c;
    [[105, 40], [100, 60]].forEach(([s, v], i) => { const p = track.pointAt(s); c.x[i] = p.x; c.y[i] = p.y; c.yaw[i] = p.heading; c.seg[i] = p.i; c.s[i] = s; c.d[i] = 0; c.vx[i] = v; c.vy[i] = 0; race.prevS[i] = s; });
    for (let k = 0; k < 4; k++) race.step([0, 0, 0, 0]);
    return [0, 1].map(i => c.dmgWing[i] + c.dmgSusp[i] + c.dmgChassis[i] + c.dmgFloor[i] + c.punctF[i] + c.punctR[i]);
  };
  const both = hit({}), blamed = hit(FULL_CAR_RACE), gap = cfg => { const r = new Race(track, 4, 4, raceConfig(cfg), {seed: 1}); return Math.round(r.progress[0] - r.progress[3]); };
  const late = cfg => { const r = new Race(track, 2, 2, raceConfig({nLaps: 1, ...cfg}), {seed: 1}); r.progress[0] = r.total + 1; r.raceLogic(); r.t = 60; r.bestProgressT[1] = 60; r.raceLogic(); return r.running(1); };
  check("full car's races: only the car to blame is damaged, wide grid, everyone may finish; other races unchanged",
    both[0] > 0 && both[1] > 0 && blamed[0] === 0 && blamed[1] > 0 && gap({}) === 24 && gap(FULL_CAR_RACE) === 60 && !late({}) && late(FULL_CAR_RACE),
    `damage hit/hitting ${both.map(x => x.toFixed(2)).join('/')} before, ${blamed.map(x => x.toFixed(2)).join('/')} now`);
}

// 6g. season plans: every custom choice stays within its limits and starts a season; more of anything takes longer
{
  const {PLANS, CUSTOM, CUSTOM_START, customPlan, circuitsOf, paramsOf, estimate} = await load('plan.js'), {applyParams} = await load('rl/params.js');
  const {TeamTrainer, teamsConfig} = await load('rl/teams.js'), {Season} = await load('rl/season.js'), bad = [], dev = {cores: 8, speed: 1};
  const starts = p => {
    const se = new Season(new TeamTrainer(applyParams(teamsConfig({seed: 1}), paramsOf(p)), ['gen:1000']));
    se.plan({calendar: circuitsOf(p), preseasonRounds: p.drive + p.race, practiceRounds: p.practice});
    return se.planned && se.pre.teams.length === p.teams && se.pre.cfg.preseason.racesFrom === p.drive && se.cfg.preseasonRounds === p.drive + p.race && se.cfg.practiceRounds === p.practice;
  };
  for (const [k, p] of Object.entries(PLANS)) if (!starts(p)) bad.push(k);
  for (const end of ['min', 'max']) if (!starts(customPlan(Object.fromEntries(CUSTOM.map(c => [c.id, c[end]]))))) bad.push(`custom at its ${end}`);
  for (const c of CUSTOM) {
    let last = 0;
    for (let v = c.min; v <= c.max; v += c.step) { const t = estimate(customPlan({...CUSTOM_START, [c.id]: v}), dev).total; if (!(t > last)) bad.push(`${c.id} ${v}: not longer`); last = t; }
  }
  const odd = customPlan({teams: 99, drive: 'x', race: -5, weekends: 2.4, practice: null}).values;
  if (odd.teams !== 10 || odd.drive !== CUSTOM_START.drive || odd.race !== 100 || odd.weekends !== 2) bad.push(`odd values: ${JSON.stringify(odd)}`);
  if (Math.abs(estimate(PLANS.short, {cores: 8, speed: 2}).total * 2 - estimate(PLANS.short, dev).total) > 1e-6) bad.push('speed');
  check('season plans: short, full and custom start a season, the time estimate follows every setting', !bad.length, bad.join('; ') || `${CUSTOM.length} custom settings`);
}

// 7. F1 classification rule
{
  const race = new Race(T.getTrack('gen:1000'), 4, 4, raceConfig({nLaps: 1}), {seed: 1});
  const D = race.total; race.progress.set([D, 0.95 * D, 0.3 * D, 0.899 * D]); race.c.dnf.set([0, 1, 0, 0]);
  const cls = race.classification().sort((a, b) => a.position - b.position);
  const summary = cls.map(r => `${r.i}:${r.classified ? 'C' : '-'}${r.points}`).join(' ');
  race.progress.set([0.5 * D, 0.48 * D, 0.3 * D, 0.2 * D]); race.c.dnf.fill(1);
  const none = race.classification().every(r => !r.classified && r.points === 0);
  check('classification: 90% of the race distance, retired cars can be classified, no points when nobody gets near the end', summary === '0:C25 3:-0 2:-0 1:C18' && none, summary);
}

// 13. PPO: network gradients match finite differences; GAE on a known case
{
  const {MLP, gae} = await load('rl/ppo.js'), {Rng: R3} = await load('rng.js');
  const net = new MLP([5, 7, 3], new R3(2), 0.5), x = [0.3, -1.2, 0.5, 2.0, -0.4], w = [0.7, -1.1, 0.4];
  const loss = () => { const y = net.forward(x); return y[0] * w[0] + y[1] * w[1] + y[2] * w[2]; };
  const g = new Float64Array(net.n); net.forward(x); net.backward(w, g);
  let worst = 0;
  for (let i = 0; i < net.n; i++) {
    const keep = net.p[i]; net.p[i] = keep + 1e-6; const up = loss(); net.p[i] = keep - 1e-6; const dn = loss(); net.p[i] = keep;
    worst = Math.max(worst, Math.abs((up - dn) / 2e-6 - g[i]));
  }
  // 3 steps, 1 env, gamma 0.5, lambda 1, values 0, episode ends after step 2: returns are 1+0.5*1, 1, then 1 + 0.5*lastV
  const {RET} = gae(Float64Array.from([1, 1, 1]), Uint8Array.from([0, 1, 0]), new Float64Array(3), [2], 3, 1, 0.5, 1);
  check('PPO: backprop matches finite differences; GAE returns', worst < 1e-6 && RET.join() === '1.5,1,2', `max gradient error ${worst.toExponential(1)}`);

  // The batched passes the update uses give exactly the per-row results: 7 rows (a block of 4 and 3
  // left over), an input that is zero in every row and one that is zero in some.
  const big = new MLP([6, 8, 8, 3], new R3(4), 0.5), S = 6, rows = Int32Array.from([5, 0, 3, 7, 1, 6, 2]), rr = new R3(9);
  const X = Float32Array.from({length: 8 * S}, (_, i) => i % S === 2 ? 0 : i % S === 4 && i % 3 ? 0 : rr.normal(0, 1));
  const dOut = Float64Array.from({length: rows.length * 3}, () => rr.normal(0, 1));
  const gRow = new Float64Array(big.n), gBat = new Float64Array(big.n);
  const outRow = [...rows].flatMap((r, q) => { const y = Array.from(big.forward(X, r * S)); big.backward(dOut.subarray(q * 3, q * 3 + 3), gRow); return y; });
  const outBat = Array.from(big.forwardBatch(X, rows, S).subarray(0, rows.length * 3)); big.backwardBatch(dOut, gBat, rows.length);
  const exact = outRow.every((v, i) => v === outBat[i]) && gRow.every((v, i) => v === gBat[i]);
  check('PPO: batched passes give exactly the per-row outputs and gradients', exact, exact ? 'bit for bit' : 'differ');
}

// 14. the team trainer: a tiny run trains, times, records laps, and saves/restores exactly
{
  const {TeamTrainer, teamsConfig, runTeamJob} = await load('rl/teams.js');
  const R = await load('rl/report.js');
  const cfg = teamsConfig({teams: 3, envs: 4, steps: 32, seed: 5, evalCap: 20});
  const tt = new TeamTrainer(cfg, ['gen:1000', 'real:monza']);
  const setupsDiffer = tt.teams[0].genes[0] !== tt.teams[1].genes[0];
  for (let r = 0; r < 2; r++) tt.complete(tt.jobs().map(j => runTeamJob(structuredClone(j), T.getTrack)), 1);
  // a fake lap to exercise records and milestones
  tt.history[1].teams[2] = {...tt.history[1].teams[2], laps: [95.5]};
  const st = tt.state(), back = TeamTrainer.fromState(structuredClone(st));
  const ser = x => JSON.stringify(x, (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v), json = ser(st);
  const same = ser(back.state()) === json && back.teams[0].ppo.optPi.t > 0;
  const bytes = st.teams.reduce((s, t) => s + [t.ppo.pi, t.ppo.vf, t.ppo.optPi.m, t.ppo.optPi.v, t.ppo.optV.m, t.ppo.optV.v].reduce((q, a) => q + a.byteLength, 0), 0);
  const learned = tt.teams.every(t => t.ppo.updates > 0 && t.decisions === 2 * 4 * 32);
  const rec = R.records(tt).rec, text = R.diagnostics(tt, k => k, k => T.getTrack(k).length);
  let oldRejected = false; try { TeamTrainer.fromState({gen: 3}); } catch { oldRejected = true; }
  const fewer = structuredClone(st); fewer.teams[0].ppo.obsSize = 69;      // a run made with fewer inputs
  try { TeamTrainer.fromState(fewer); oldRejected = false; } catch {}
  check('team trainer: independent teams learn, timed runs recorded, records, save/restore exact, old runs refused',
    setupsDiffer && learned && same && rec['real:monza']?.lap === 95.5 && /PPO teams run, round 2/.test(text) && oldRejected,
    `${(bytes / 1024 / 3).toFixed(0)} KB of numbers per team`);
}

// 15. the pre-season: phase 1 without damage, then damage and the wall cost ramp up together, and the
// round's jobs and timed runs carry them; runs saved before it existed get its default settings
{
  const {TeamTrainer, teamsConfig, phaseAt, runTeamJob} = await load('rl/teams.js');
  const cfg = teamsConfig({teams: 2, envs: 4, steps: 32, seed: 6, evalCap: 20, preseason: {damageFrom: 1, rampRounds: 2, damage: 1, wallCost: 1}});
  const p = [0, 1, 2, 3, 9].map(r => phaseAt(cfg, r));
  const ramps = p[0].phase === 1 && p[0].damage === 0 && p[0].wallCost === 0.3 && p[1].phase === 2 && p[1].damage === 0
    && p[2].damage === 0.5 && Math.abs(p[2].wallCost - 0.65) < 1e-9 && p[3].damage === 1 && p[3].wallCost === 1 && p[4].damage === 1;
  const tt = new TeamTrainer(cfg, ['real:monza']);
  for (let r = 0; r < 3; r++) tt.complete(tt.jobs().map(j => runTeamJob(structuredClone(j), T.getTrack)), 1);
  const j = tt.jobs()[0], carried = j.cfg.env.damage === 1 && j.cfg.env.wallCost === 1 && j.cfg.evalDamage === 1;
  const recorded = tt.history.map(h => `${h.phase}:${h.damage}`).join(' ') === '1:0 2:0 2:0.5' && tt.history.every(h => h.teams.every(r => typeof r.dnf === 'boolean'));
  const old = tt.state(); delete old.cfg.preseason;
  const back = TeamTrainer.fromState(old), defaults = back.cfg.preseason?.damageFrom === teamsConfig().preseason.damageFrom;
  check('pre-season: damage and wall cost ramp up in phase 2, reach the jobs and timed runs, old runs get the default',
    ramps && carried && recorded && defaults, `phase 2 from round ${teamsConfig().preseason.damageFrom}`);
}

// 16. phase 3 in the app: practice races against the other teams' drivers, race statistics in the history;
// training settings changed during a run reach the next round's jobs and are recorded; fixed ones refused
{
  const {TeamTrainer, teamsConfig, phaseAt, runTeamJob} = await load('rl/teams.js');
  const P = await load('rl/params.js');
  const cfg = teamsConfig({teams: 3, envs: 4, steps: 64, seed: 7, evalCap: 20, env: {...teamsConfig().env, episodeTime: 4},
    preseason: {...teamsConfig().preseason, damageFrom: 0, rampRounds: 1, racesFrom: 1, raceShare: 0.5, cars: 3}});
  const tt = new TeamTrainer(cfg, ['real:monza', 'gen:1001']);
  const run = () => tt.complete(tt.jobs().map(j => runTeamJob(structuredClone(j), T.getTrack)), 1);
  run();
  const j1 = tt.jobs(), phases = [phaseAt(cfg, 0).phase, phaseAt(cfg, 1).phase].join(' ');
  const rivalsOk = j1.every(j => j.rivals.length === 2 && !j.rivals.some(d => d.team === j.team) && j.cfg.pack.envShare === 0.5 && j.cfg.env.grassShare === 0.4);
  run();
  const h = tt.history, raceRows = h[1].teams.every(r => r.race?.episodes > 0 && Number.isFinite(r.race.out) && Number.isFinite(r.race.contact));
  const noRaceBefore = h[0].teams.every(r => !r.race) && !h[0].races && h[1].races === 0.5 && tt.teams.every(t => t.raced);
  // settings: a change reaches the next jobs, is recorded, clamped; fixed refused; unknown refused
  const made = tt.setParams({'ppo.lr': 2e-4, 'env.idleCost': 9, 'preseason.contactFaultOnly': false});
  const j2 = tt.jobs(), lrOk = j2.every(j => j.ppo.cfg.lr === 2e-4 && j.ppo.cfg.hidden.join() === '32,32') && j2[0].cfg.env.idleCost === 0.5 && j2[0].cfg.pack.contactFaultOnly === false;
  let fixedRefused = false, unknownRefused = false;
  try { tt.setParams({teams: 4}); } catch { fixedRefused = true; }
  try { tt.setParams({'ppo.nope': 1}); } catch { unknownRefused = true; }
  const during = tt.setParams({'ppo.epochs': 4}, {running: true}), roundOk = made[0].round === tt.round && during[0].round === tt.round + 1;
  const back = TeamTrainer.fromState(structuredClone(tt.state()));
  const kept = back.changes.length === 4 && roundOk && back.cfg.ppo.lr === 2e-4 && back.teams.every(t => t.raced);
  const fresh = P.applyParams(teamsConfig(), {teams: 4, 'preseason.raceShare': 2});
  const {timeEstimate} = await load('rl/teams.js');
  const est = {cfg: teamsConfig(), round: 100, history: Array.from({length: 40}, () => ({seconds: 2}))}, e = timeEstimate(est);
  const etaOk = e.perRound === 2 && e.phase2 === Math.max(0, teamsConfig().preseason.damageFrom - 100) * 2 && Math.abs(e.phase3 - 2900 * 2) < 1e-9 && Math.abs(e.toRound(3100) - (2900 * 2 + 100 * 2 * 1.6)) < 1e-6
    && timeEstimate({...est, round: 3200}).phase3 === 0 && timeEstimate({...est, history: []}) === null;
  const old = structuredClone(tt.state()); delete old.cfg.env.cornerShare; delete old.cfg.ppo.targetKL; delete old.cfg.preseason;
  const filled = TeamTrainer.fromState(old), allSet = P.TRAINING_PARAMS.every(q => P.getParam(filled.cfg, q.path) !== undefined);
  check('phase 3: teams race each other in practice, race statistics recorded; settings change mid-run, checked and kept',
    phases === '2 3' && rivalsOk && raceRows && noRaceBefore && made.length === 3 && lrOk && fixedRefused && unknownRefused && kept
      && fresh.teams === 4 && fresh.preseason.raceShare === 1 && allSet && etaOk,
    `${P.TRAINING_PARAMS.length} settings; race row ${JSON.stringify(h[1].teams[0].race)}`);
}

// 17. the season: readiness, end of the pre-season, a weekend's practice, qualifying and two races (race 2 from
// race 1's result with the top places reversed), standings that count only races seen, saving mid-weekend,
// old runs loading as a season; a race replayed step by step in a page gives exactly the worker's result
{
  const {TeamTrainer, teamsConfig, runTeamJob} = await load('rl/teams.js');
  const W = await load('rl/weekend.js'), {Season} = await load('rl/season.js');
  const run = j => j.kind === 'race' ? {kind: 'race', ...W.runRace(j.spec, T.getTrack)} : j.kind === 'qualify' ? {kind: 'qualify', ...W.qualify(j, T.getTrack)} : runTeamJob(j, T.getTrack);
  const trip = o => JSON.parse(JSON.stringify(o, (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v));
  const tt = new TeamTrainer(teamsConfig({teams: 4, envs: 4, steps: 32, seed: 3, evalCap: 20, env: {...teamsConfig().env, episodeTime: 4}}), ['real:monza', 'gen:1001']);
  tt.complete(tt.jobs().map(j => run(trip(j))), 1);
  let se = Season.fromState(trip(tt.state()));
  const oldOk = se.stage === 'preseason' && se.pre.round === 1;
  se.cfg.readyTracks = ['gen:1001']; se.cfg.readyLaps = 1;
  const ready = se.readinessResult(se.readinessJobs().map(j => run(trip(j))));
  se.endPreseason(['gen:1001'], {practiceRounds: 1, qualiLaps: 1, raceLaps: 1, reverseTop: 2});
  let refused = false; try { se.endPreseason(['gen:1001']); } catch { refused = true; }
  const labels = [];
  for (let k = 0; se.stage === 'season' && k < 10; k++) {
    labels.push(se.info().session);
    const nx = se.next(); se.complete(nx.jobs.map(j => run(trip(j))), 1);
    if (k === 1) se = Season.fromState(trip(se.state()));       // saved and loaded after qualifying
  }
  const w = se.weekends[0], r1 = w.race1.result, r2 = w.race2.result;
  const flowOk = labels.join(' ') === 'practice qualifying race1 race2' && se.stage === 'finished' && w.quali.length === 4 && w.quali.every(q => 'base' in q)
    && r1.cars.length === 4 && w.race2.grid.join() === [r1.order[1], r1.order[0], ...r1.order.slice(2)].join();
  const hidden = se.standings().every(s => s.points === 0);
  se.markSeen(0, 'race1');
  const pts = se.standings().reduce((a, s) => a + s.points, 0), want = r1.cars.reduce((a, c) => a + c.points, 0);
  const wins = se.standings().reduce((a, s) => a + s.wins, 0), wantWins = r1.cars.filter(c => c.pos === 1 && c.classified).length;
  // replay: the page steps the same race from its saved spec
  const spec = trip(se.raceSpec(0, 'race1')), rr = new W.RaceRunner(spec, T.getTrack(spec.track));
  while (!rr.step());
  const replayOk = JSON.stringify(rr.result()) === JSON.stringify(r1);
  check('season: readiness, practice, qualifying, two races, reversed grid, hidden results, save mid-weekend; replay = worker result',
    oldOk && refused && Number.isFinite(ready.finishShare) && flowOk && hidden && pts === want && wins === wantWins && replayOk,
    `readiness ${ready.finishShare}; race 1 order ${r1.order.join(',')}, race 2 grid ${w.race2.grid.join(',')}; ${r1.events.length} events`);
}

// 18. a season planned ahead runs from one button: the pre-season trains to its planned end, the readiness
// test races run, and the season starts and runs to the end on its own
{
  const {TeamTrainer, teamsConfig, runTeamJob} = await load('rl/teams.js');
  const W = await load('rl/weekend.js'), {Season} = await load('rl/season.js');
  const run = j => j.kind === 'race' ? {kind: 'race', ...W.runRace(j.spec, T.getTrack)} : j.kind === 'qualify' ? {kind: 'qualify', ...W.qualify(j, T.getTrack)} : runTeamJob(j, T.getTrack);
  const trip = o => JSON.parse(JSON.stringify(o, (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v));
  const tt = new TeamTrainer(teamsConfig({teams: 3, envs: 4, steps: 32, seed: 5, evalCap: 20, env: {...teamsConfig().env, episodeTime: 4}}), ['gen:1001']);
  let se = new Season(tt);
  se.plan({calendar: ['gen:1001', 'gen:1002'], preseasonRounds: 2, practiceRounds: 1, qualiLaps: 1, raceLaps: 1, readyTracks: ['gen:1001'], readyLaps: 1});
  const kinds = [];
  for (let k = 0; k < 30 && se.stage !== 'finished'; k++) {
    const nx = se.next(); kinds.push(nx.kind); se.complete(nx.jobs.map(j => run(trip(j))), 1);
    if (k === 0) { const eta = se.eta(); kinds.push(eta && eta.total > 0 ? 'eta' : 'noeta'); se = Season.fromState(trip(se.state())); }
  }
  const want = 'round eta round readiness practice qualifying race race practice qualifying race race';
  check('season planned ahead: pre-season to its planned end, readiness, then every weekend, from one button',
    kinds.join(' ') === want && se.readiness && se.base.round === 2 && se.stage === 'finished', kinds.join(' '));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
