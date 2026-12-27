// Is the car simulation sound for every car the game can build? Each part at its lowest and highest, even cars, and
// lopsided ones (strongest of one part on the weakest of the rest and the reverse), at 60 Hz against 240 Hz. Laps are the
// hand-written test driver's: it spins the most lopsided cars at 240 Hz too, so only even cars must match there.
//   node experiments/physics-range.mjs
import {GAME_RACE, raceConfig} from '../web/js/config.js';
import {CAR_PARTS, carFor, evenCar} from '../web/js/parts.js';
import {getTrack} from '../web/js/tracks.js';
import {Race} from '../web/js/race.js';
import {idealTime} from '../web/js/limits.js';
import {TestDriver} from '../tools/testdriver.mjs';
const cars = {};
for (let l = 0; l < 6; l++) cars[`even ${l}`] = evenCar(l);
for (const k in CAR_PARTS) { cars[`0 but ${k} 5`] = {...evenCar(0), [k]: 5}; cars[`5 but ${k} 0`] = {...evenCar(5), [k]: 0}; }
const mk = (tr, hz, car) => new Race(tr, 1, 1, raceConfig({dt: 1 / hz, controlEvery: hz / 20, fuelKg: 0, pitstops: false, tyreWear: 0, damageScale: 0, collisions: false, slowSteps: GAME_RACE.slowSteps, mode: 'time', timeLimit: 400}), {cars: [car], seed: 1});
const strip = getTrack('game:drag1000'), big = getTrack('game:bigoval');
const go = (car, hz) => {
  const o = {};
  { const r = mk(strip, hz, car); while (r.progress[0] < 400 && r.t < 60) r.step([0, 1]); o.t400 = r.t; o.v400 = r.c.vx[0] * 3.6; const s0 = r.progress[0]; while (r.c.vx[0] > 0.6 && r.t < 90) r.step([0, -1]); o.stop = r.progress[0] - s0; }
  // steering pulse at 60% of the speed reached: peak yaw rate, and steady value; the car is put back on the line each step's end by a wide track
  for (const [nm, v, st] of [['fast', Math.min(70, o.v400 / 3.6), 0.25], ['slow', 5, 1], ['s4', 4, 0.5], ['s6', 6, 0.5], ['s8', 8, 0.5], ['mid', 15, 1]]) {
    const r = mk(big, hz, car), c = r.c; c.vx[0] = v; let pk = 0, last = 0; const yaw = [];
    for (let k = 0; k < 40; k++) { r.step([st, 0.15]); c.x[0] = big.pointAt(300).x; c.y[0] = big.pointAt(300).y; c.seg[0] = big.pointAt(300).i; pk = Math.max(pk, Math.abs(c.r[0])); yaw.push(c.r[0]); }
    const e = yaw.slice(-10); o[nm + 'Peak'] = pk; o[nm + 'End'] = e.reduce((a, b) => a + b, 0) / 10; let z = 0; for (let k = 10; k < 40; k++) z = Math.max(z, Math.abs(yaw[k] - 2 * yaw[k - 1] + yaw[k - 2])); o[nm + 'Shake'] = z;
  }
  // laps by the test driver, on circuits this car can turn round
  for (const id of ['oval', 'hairpins', 'esses', 'club']) {
    const tr = getTrack('game:' + id), r = new Race(tr, 1, 1, raceConfig({dt: 1 / hz, controlEvery: hz / 20, fuelKg: 0, pitstops: false, tyreWear: 0, damageScale: 0, collisions: false, slowSteps: GAME_RACE.slowSteps, nLaps: 2, timeLimit: 400}), {cars: [car], seed: 1});
    const d = new TestDriver(tr, 1, {centre: true, car}); while (!r.step(d.act(r)));
    o[id] = r.finished[0] ? r.finishTime[0] : NaN; if (hz === 60) { o[id + 'W'] = r.c.wallImpact[0]; o[id + 'I'] = idealTime(tr, car, 2 * tr.length) / o[id]; }
  }
  return o;
};
let bad = 0;
console.log('car'.padEnd(18), '400m s  km/h  stop m | 60 vs 240 Hz: launch  stop  yaw peak(fast,mid,slow)  shake@60 | laps: worst diff, wall, test driver pace (ideal/actual)');
for (const [name, lv] of Object.entries(cars)) {
  const car = carFor(lv), a = go(car, 60), b = go(car, 240), p = k => (100 * (a[k] / b[k] - 1));
  const laps = ['oval', 'hairpins', 'esses', 'club'], ld = laps.map(k => Number.isNaN(a[k]) !== Number.isNaN(b[k]) ? Infinity : Number.isNaN(a[k]) ? NaN : Math.abs(p(k)));
  const shake = Math.max(...['fast', 'mid', 'slow', 's4', 's6', 's8'].map(k => a[k + 'Shake'] - b[k + 'Shake'])), ok = Math.abs(p('t400')) < 1 && Math.abs(p('stop')) < 2 && shake < 0.05 && (!name.startsWith('even') || ld.every(x => x < 1));
  if (!ok) bad++;
  console.log(name.padEnd(18), a.t400.toFixed(1).padStart(5), a.v400.toFixed(0).padStart(5), a.stop.toFixed(0).padStart(6), '|', p('t400').toFixed(2).padStart(6) + '%', p('stop').toFixed(1).padStart(5) + '%', ' ', ['fastPeak', 'midPeak', 'slowPeak'].map(k => p(k).toFixed(0).padStart(4) + '%').join(''), shake.toFixed(3).padStart(7), '|', ld.map(x => x.toFixed(2)).join(' '), '| wall', laps.map(k => a[k + 'W'].toFixed(0)).join(' '), '|', laps.map(k => a[k + 'I'].toFixed(2)).join(' '), ok ? '' : '  <<<');
}
console.log(bad ? `${bad} cars out of tolerance` : 'every car within tolerance');
