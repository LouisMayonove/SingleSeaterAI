// A race weekend's sessions, run by the season (season.js): qualifying and races between the teams'
// drivers, and the readiness test races before a season starts.
//
// A race is described by a spec, small enough to save and send to a worker:
//   {track, laps, seed, grid: [team ids, pole first], drivers: {team id: driver}}
// with driver = driverState(ppo) of pack.js plus its car setup (genes). Drivers drive without exploration
// noise, so a race is fully determined by its spec: the worker computes the result (runRace) and a page
// replays the very same race (new RaceRunner(spec, track), step() at 20 Hz, then draw race).
// No pit stops, tyre wear or fuel in season races (decided 19 December): the drivers do not choose a
// strategy yet.

import {Race} from '../race.js';
import {raceConfig} from '../config.js';
import {observe, OBS_SIZE, N_ACT} from '../brain.js';
import {driverFrom, rivalAction} from './pack.js';

export const WEEKEND_DEFAULTS = {
  raceLaps: 5,          // laps of each race
  qualiLaps: 3,         // timed laps in qualifying (from a standing start; the best counts)
  // practice: like a real session, every practice car on track with the other teams' drivers, all moving and
  // spread anywhere around the lap, collisions on; the reward is still only lap progress (minus the costs of
  // hitting walls and of contact the car caused). Measured 19 December: with all 9 rivals 1.7 times as slow
  // per round as with 4 (practiceCars 5).
  practiceRaceShare: 1, // share of practice cars among the others (the rest drive alone)
  practiceCars: 10,     // cars in each practice car's session (itself and up to this many minus one rivals)
  practiceGridShare: 0, // share of practice episodes from a standing start on the grid instead
  practiceSpread: 1e9,  // m around the car within which the others start (half a lap or more: anywhere)
  practiceRounds: 100,  // training rounds of practice on the weekend's circuit: lap times gained mostly in the
                        // first 50-100 (measured 19 December, docs/status.md); about 3 min at 15 threads
  reverseTop: 8,        // race 2: the race-1 result with the first reverseTop places reversed
  readyLaps: 2,         // readiness test races: laps, and circuits
  readyTracks: ['real:monza', 'real:silverstone', 'real:monaco'],
  readyWarn: 0.6,       // warn below this share of cars finishing the test races (a first guess)
};
export const DECISIONS_PER_S = 10;   // drivers decide every 2nd control step of 20 Hz, as in training
const REPEAT = 2;
const PASS_HOLD = 4;                 // s a pass must hold to count as an overtake (side by side swaps do not)
const PASS_COOLDOWN = 15;            // s before the same two cars can be in the feed for an overtake again
const TRACE_HZ = 1;                  // samples a second of each car's distance (timing without a replay)
const BIN = 10;                      // m: timing points along the race distance (intervals between cars)

export function seasonRaceConfig(laps) {
  return raceConfig({mode: 'laps', nLaps: laps, timeLimit: 0, collisions: true, dirtyAir: true, stewards: true,
    tyreWear: 0, fuelKg: 0, pitstops: false, damageScale: 1, stuckTimeout: 6});
}

// One race between teams' drivers, step by step. Car i starts from grid slot i (spec.grid[i] is its team).
export class RaceRunner {
  constructor(spec, track) {
    const n = spec.grid.length;
    this.spec = spec; this.teams = spec.grid.slice();
    const ds = spec.grid.map(t => spec.drivers[t]);
    this.drivers = ds.map(driverFrom);
    this.race = new Race(track, n, n, seasonRaceConfig(spec.laps), {genes: ds.map(d => Float32Array.from(d.genes)), seed: spec.seed,
      grid: Array.from({length: n}, (_, i) => i), names: spec.grid.map(String), timing: true});
    this.obs = new Float32Array(n * OBS_SIZE); this.acts = new Float32Array(n * N_ACT);
    this.tick = 0;
    this.pos = new Int32Array(n); this.order().forEach((car, k) => { this.pos[car] = k + 1; });
    this.passT = new Map(); this.pending = new Map(); this.extra = [];
    this.trace = Array.from({length: n}, () => []); this.nextTrace = 0;
    // when each car first reached each timing point (every BIN m of race distance)
    const nb = Math.ceil(spec.laps * track.length / BIN) + 2;
    this.cross = Array.from({length: n}, () => new Float64Array(nb).fill(NaN)); this.bin = new Int32Array(n).fill(-1);
    this.fastest = {time: Infinity, car: -1};
    this.lapsSeen = new Int32Array(n);
    this.series = Array.from({length: n}, () => []);   // per car: [lap, t (s), position, gap to the leader (s), lap time (s)]
  }
  order() { return this.race.order(0); }
  get done() { return this.race.done; }

  // one control step (1/20 s); the drivers decide on every second one
  step() {
    const r = this.race, n = r.n;
    if (r.done) return true;
    if (this.tick++ % REPEAT === 0) {
      observe(r, this.obs);
      for (let i = 0; i < n; i++) rivalAction(this.drivers[i], this.obs, i * OBS_SIZE, this.acts, i * N_ACT);
    }
    r.step(this.acts);
    this.after();
    return r.done;
  }

  // positions, overtakes, laps and the fastest lap after each step
  after() {
    const r = this.race, n = r.n, ord = this.order(), prev = this.pos.slice();
    ord.forEach((car, k) => { this.pos[car] = k + 1; });
    // overtakes: a pass between two cars still racing becomes pending, and an overtake once it has held
    // PASS_HOLD s (the pair then rests PASS_COOLDOWN s). Passing a car that retires, or lapping, changes no
    // racing position and so is never one.
    for (let a = 0; a < n; a++) {
      if (this.pos[a] >= prev[a] || !r.running(a)) continue;
      for (let b = 0; b < n; b++) {
        if (b === a || !(prev[a] > prev[b] && this.pos[a] < this.pos[b]) || !r.running(b)) continue;
        this.pending.set(a * 1000 + b, {t: r.t, lap: r.laps[a] + 1, a, b});
      }
    }
    for (const [key, p] of this.pending) {
      if (this.pos[p.a] > this.pos[p.b] || !r.running(p.a) || r.c.dnf[p.b]) { this.pending.delete(key); continue; }
      if (r.t - p.t < PASS_HOLD) continue;
      this.pending.delete(key);
      const pair = Math.min(p.a, p.b) * 1000 + Math.max(p.a, p.b);
      if (p.t - (this.passT.get(pair) ?? -1e9) < PASS_COOLDOWN) continue;
      this.passT.set(pair, p.t);
      this.extra.push({t: +p.t.toFixed(2), lap: p.lap, type: 'overtake', car: p.a, other: p.b, detail: this.pos[p.a]});
    }
    for (let i = 0; i < n; i++) {
      if (!r.c.active[i] && !r.finished[i]) continue;
      const b = Math.min(Math.floor(Math.max(0, r.progress[i]) / BIN), this.cross[i].length - 1);
      for (let k = this.bin[i] + 1; k <= b; k++) this.cross[i][k] = r.t;
      if (b > this.bin[i]) this.bin[i] = b;
    }
    if (r.t >= this.nextTrace) {
      for (let i = 0; i < n; i++) this.trace[i].push(+Math.max(0, r.progress[i]).toFixed(1));
      this.nextTrace += 1 / TRACE_HZ;
    }
    for (let i = 0; i < n; i++) {
      if (r.laps[i] > this.lapsSeen[i] || (r.finished[i] && this.lapsSeen[i] < this.spec.laps)) {
        this.lapsSeen[i] = r.finished[i] ? this.spec.laps : r.laps[i];
        const gap = this.pos[i] === 1 ? 0 : r.gap(i);
        const lapTime = r.finished[i] && this.lapsSeen[i] === this.spec.laps && r.laps[i] < this.spec.laps ? r.finishTime[i] - r.lapStart[i] : r.lastLap[i];
        this.series[i].push([this.lapsSeen[i], +r.t.toFixed(2), this.pos[i], Number.isFinite(gap) ? +gap.toFixed(2) : null, Number.isFinite(lapTime) ? +lapTime.toFixed(3) : null]);
        const best = r.bestLap[i];
        if (best < this.fastest.time) {
          this.fastest = {time: best, car: i};
          this.extra.push({t: +r.t.toFixed(2), lap: this.lapsSeen[i], type: 'fastestLap', car: i, detail: +best.toFixed(3)});
        }
      }
    }
  }

  // The timing tower now: [{car, team, pos, status, interval, gap}] in running order. interval: s behind the
  // car ahead, measured where this car is now (when the car ahead passed that point); gap: s behind the
  // leader, the sum of intervals, so it grows down the order. Finished cars: from their finish times. Retired
  // cars: null. Within 0.1 s or so (timing points every BIN m).
  timing() {
    const r = this.race, ord = this.order(), rows = [];
    let gap = 0;
    ord.forEach((i, k) => {
      const status = r.finished[i] ? 'finished' : r.c.dnf[i] ? 'retired' : 'running';
      let interval = null;
      if (k > 0 && status !== 'retired') {
        const a = ord[k - 1];
        if (r.finished[i] && r.finished[a]) interval = r.finishTime[i] - r.finishTime[a];
        else { const b = this.bin[i], ta = this.cross[a][b]; interval = b >= 0 && Number.isFinite(ta) ? this.cross[i][b] - ta : null; }
        if (interval !== null) interval = Math.max(0, interval);
      }
      if (status === 'retired') rows.push({car: i, team: this.teams[i], pos: k + 1, status, interval: null, gap: null});
      else {
        if (k > 0) gap = interval === null || gap === null ? null : gap + interval;
        rows.push({car: i, team: this.teams[i], pos: k + 1, status, interval: k ? interval : null, gap: k ? gap : 0});
      }
    });
    return rows;
  }

  // the events so far, in time order, with cars as team ids
  events() {
    const team = i => this.teams[i];
    return [...this.race.feed, ...this.extra].sort((x, y) => x.t - y.t)
      .map(e => ({...e, car: team(e.car), ...(e.other != null && e.type !== 'fastestLap' ? {other: team(e.other)} : {})}));
  }

  // the result, once done (see runRace)
  result() {
    const r = this.race, cls = r.classification(), win = cls.find(x => x.position === 1);
    const cars = cls.map(x => {
      const i = x.i;
      return {team: this.teams[i], grid: i + 1, pos: x.position, status: x.finished ? 'finished' : x.dnf ? 'retired' : 'running',
        reason: r.dnfReason[i], dnfLap: r.dnfLap[i] || null, classified: x.classified, points: x.points,
        time: x.finished ? +x.time.toFixed(3) : null, gap: x.finished && win.finished && x !== win ? +(x.time - win.time).toFixed(3) : null,
        laps: Math.min(this.spec.laps, Math.max(0, Math.floor(r.progress[i] / r.track.length))), dist: +Math.max(0, r.progress[i]).toFixed(1),
        bestLap: Number.isFinite(r.bestLap[i]) ? +r.bestLap[i].toFixed(3) : null, fastest: i === this.fastest.car,
        penalty: x.penalty, contact: +r.contact[i].toFixed(1), atFault: +r.atFault[i].toFixed(1), wall: +r.c.wallImpact[i].toFixed(1)};
    }).sort((a, b) => a.pos - b.pos);
    const laps = {}, dist = {};
    this.series.forEach((s, i) => { laps[this.teams[i]] = s; dist[this.teams[i]] = this.trace[i]; });
    return {track: this.spec.track, laps: this.spec.laps, seed: this.spec.seed, duration: +r.t.toFixed(2), steps: this.tick,
      order: cars.map(c => c.team), cars, events: this.events(), lapSeries: laps, distance: {hz: TRACE_HZ, byTeam: dist}};
  }
}

// Worker side: a whole race, as fast as it runs.
export function runRace(spec, getTrack) {
  const rr = new RaceRunner(spec, getTrack(spec.track));
  while (!rr.step());
  return rr.result();
}

// Qualifying for one team: alone on the circuit, damage on, `laps` timed laps from a standing start, no
// noise; the best lap counts. Returns {team, base (echoed: a base driver's lap, for comparison), best (s or null),
// laps: [lap times], dist, stuck, retired}.
export function qualify({team, driver, track, laps, base = false}, getTrack) {
  const tr = getTrack(track), d = driverFrom(driver);
  const race = new Race(tr, 1, 1, raceConfig({mode: 'laps', nLaps: laps, timeLimit: 0, collisions: false, dirtyAir: false, stewards: false,
    tyreWear: 0, fuelKg: 0, pitstops: false, damageScale: 1, stuckTimeout: 6}), {genes: [Float32Array.from(driver.genes)], seed: 1});
  const obs = new Float32Array(OBS_SIZE), a = new Float32Array(N_ACT), times = [];
  let seen = 0, tick = 0;
  while (!race.done) {
    if (tick++ % REPEAT === 0) { observe(race, obs); rivalAction(d, obs, 0, a, 0); }
    race.step(a);
    if (race.laps[0] > seen) { seen = race.laps[0]; times.push(+race.lastLap[0].toFixed(3)); }
  }
  if (race.finished[0] && times.length < laps) times.push(+(race.finishTime[0] - times.reduce((s, v) => s + v, 0)).toFixed(3));
  return {team, base, best: times.length ? Math.min(...times) : null, laps: times, dist: +Math.max(0, race.progress[0]).toFixed(1),
    stuck: !!race.stuck[0], retired: !!race.c.dnf[0]};
}

// The grid from qualifying results: fastest first; cars with no lap after, by distance covered.
export function gridFrom(quali) {
  return quali.slice().sort((a, b) => (a.best ?? Infinity) - (b.best ?? Infinity) || b.dist - a.dist || a.team - b.team).map(q => q.team);
}
// Race 2's grid: race 1's finishing order with the first `top` places reversed.
export function reverseGrid(order, top) {
  const k = Math.min(top, order.length);
  return [...order.slice(0, k).reverse(), ...order.slice(k)];
}
