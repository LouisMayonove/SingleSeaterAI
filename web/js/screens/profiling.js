// The profiling at the end of the pre-season: every team's final pre-season driver tested on every circuit,
// to describe it from what it does, not only from a few situations. Read-only: nothing here trains or
// changes a driver, and the season's own results do not depend on it.
//
// Three kinds of test, one job per circuit each (run on profile.worker.js):
//   laps   each car alone, LAPS laps from the start line, damage on: lap times, retirements, wall hits,
//          time off the track, and its speed at every point of the track, compared with the field's
//          on the straights and in slow, medium and fast corners;
//   race   all ten together, RACE_LAPS laps, from GRIDS random grids each raced forwards and reversed: overtakes,
//          places gained, contact caused, retirements;
//   probe  the situation test of the team card's personality (shared/probe.js) on that circuit; the traits are
//          averaged over every circuit instead of the two or three of a training round.
//
//   const jobs = profileJobs(drivers, circuits);          drivers: {team: packed driver}
//   results = await pool.run(jobs);  const profile = analyse(jobs, results, getTrack)
//
// profile: {at, tests: [{id, name, say, unit, better, rank: [{team, value}]}], traits: {team: {trait: value}},
//   teams: {team: {strong: [test id], weak: [test id]}}}

import {Race} from '../race.js';
import {timedRunConfig, DrivenRace} from '../rl/rollout.js';
import {driverFrom} from '../rl/pack.js';
import {runRace} from '../rl/weekend.js';
import {measure} from '../shared/probe.js';
import {G, RHO, CAR} from '../config.js';

export const LAPS = 5, RACE_LAPS = 4, GRIDS = 2;   // per circuit: GRIDS random grids, each raced as drawn and reversed
const START = 400;
export const STREET = new Set(['real:monaco', 'real:baku']);   // walls at the edge of the track all the way round

// ---------------------------------------------------------------- the jobs
export function profileJobs(drivers, circuits, seed = 1) {
  const list = Object.entries(drivers).map(([team, driver]) => ({team: +team, driver})), teams = list.map(d => d.team);
  const jobs = [];
  circuits.forEach((track, k) => {
    jobs.push({kind: 'laps', track, drivers: list, laps: LAPS});
    for (let r = 0; r < GRIDS; r++) {
      const grid = shuffle(teams, seed * 7919 + k * 31 + r);
      for (const [g, half] of [[grid, 0], [grid.slice().reverse(), 1]])
        jobs.push({kind: 'race', track, spec: {track, laps: RACE_LAPS, seed: seed * 1000 + 10 * k + 2 * r + half, grid: g, drivers}});
    }
    jobs.push({kind: 'probe', track, drivers: list});
  });
  return jobs;
}
function shuffle(a, seed) {
  const r = a.slice();
  let h = seed >>> 0;
  const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 2246822519) + 1 >>> 0) / 4294967296);
  for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
}

// ---------------------------------------------------------------- one job (in a worker)
export function runProfileJob(job, getTrack) {
  if (job.kind === 'race') {
    const {cars, events} = runRace(job.spec, getTrack);
    return {kind: 'race', cars: cars.map(c => ({team: c.team, grid: c.grid, pos: c.pos, status: c.status, atFault: c.atFault, contact: c.contact,
      overtakes: events.filter(e => e.type === 'overtake' && e.car === c.team).length,
      passed: events.filter(e => e.type === 'overtake' && e.other === c.team).length}))};
  }
  if (job.kind === 'probe') {
    const teams = job.drivers.map(d => ({id: d.team, ppo: driverFrom(d.driver), genes: Float32Array.from(d.driver.genes)}));
    return {kind: 'probe', traits: measure(teams, [getTrack(job.track)])};
  }
  return laps(job, getTrack(job.track));
}

// the kind of each point of a track: 0 straight, 1 slow corner, 2 medium, 3 fast, -1 neither (a kink)
export function pointKinds(tr) {
  const m = CAR.mass + 20, cla = CAR.clfBase + 0.5 * CAR.clfRange + CAR.clrBase + 0.5 * CAR.clrRange, n = tr.n;
  return Int8Array.from({length: n}, (_, i) => {
    const k = Math.max(Math.abs(tr.curv[i]), Math.abs(tr.curv[(i + 1) % n]), Math.abs(tr.curv[(i - 1 + n) % n]));
    if (k < 1 / 600) return 0;
    if (k < 1 / 250) return -1;
    const d = k - CAR.mu * 0.5 * RHO * cla / m, v = d > 1e-6 ? Math.sqrt(CAR.mu * G / d) : 100;   // the grip limit there, m/s
    return v < 30 ? 1 : v < 50 ? 2 : 3;                       // below 110 km/h, 110 to 180, above
  });
}

function laps({track, drivers, laps}, tr) {
  const n = drivers.length;
  const race = new Race(tr, n, 1, timedRunConfig({laps, timeCap: 150 * laps, damage: 1, tyreWear: 0, stuckTimeout: 6}),
    {genes: drivers.map(d => Float32Array.from(d.driver.genes)), seed: 1});
  const drive = new DrivenRace(race, drivers.map(d => driverFrom(d.driver)), 2), c = race.c, P = tr.n;
  const kinds = pointKinds(tr);
  // speed summed at each point (the first START metres left out: they start from a standstill), and how many times there
  const sum = Array.from({length: n}, () => new Float32Array(P)), cnt = Array.from({length: n}, () => new Uint16Array(P));
  const off = new Uint32Array(n), steps = new Uint32Array(n), hits = new Uint16Array(n), wasHit = new Uint8Array(n), last = new Float64Array(n);
  while (!drive.step()) {
    for (let i = 0; i < n; i++) {
      if (!race.running(i)) continue;
      steps[i]++; off[i] += c.offtrack[i];
      // a wall hit: the impact count rises after at least half a second without one
      const rise = c.wallImpact[i] > last[i] + 0.3; last[i] = c.wallImpact[i];
      if (rise && !wasHit[i]) hits[i]++;
      wasHit[i] = rise ? 30 : Math.max(0, wasHit[i] - 1);
      if (race.progress[i] > START) { const s = c.seg[i]; sum[i][s] += Math.hypot(c.vx[i], c.vy[i]); cnt[i][s]++; }
    }
  }
  return {kind: 'laps', kinds: Array.from(kinds), teams: drivers.map((d, i) => ({team: d.team, laps: drive.lapTimes(i, laps),
    dist: Math.max(0, race.progress[i]), retired: !!c.dnf[i], stuck: !!race.stuck[i], off: steps[i] ? off[i] / steps[i] : 0, hits: hits[i],
    speed: Array.from(sum[i], (v, k) => cnt[i][k] ? +(v / cnt[i][k]).toFixed(2) : null)}))};
}

// ---------------------------------------------------------------- the analysis (on the page)
export const TESTS = [
  {id: 'straights', good: 'Quick on the straights', bad: 'Slow on the straights', fmt: 'pct', name: 'Straights', say: 'Speed on the straights, against the field at the same points', unit: '%', better: 1},
  {id: 'slow', good: 'Quick in slow corners', bad: 'Slow in slow corners', fmt: 'pct', name: 'Slow corners', say: 'Speed through corners taken below 110 km/h, against the field', unit: '%', better: 1},
  {id: 'medium', good: 'Quick in medium corners', bad: 'Slow in medium corners', fmt: 'pct', name: 'Medium corners', say: 'Speed through corners taken at 110 to 180 km/h, against the field', unit: '%', better: 1},
  {id: 'fast', good: 'Quick in fast corners', bad: 'Slow in fast corners', fmt: 'pct', name: 'Fast corners', say: 'Speed through corners taken above 180 km/h, against the field', unit: '%', better: 1},
  {id: 'street', good: 'At home on street circuits', bad: 'Struggles on street circuits', fmt: 'share', name: 'Street circuits', say: 'Best lap against the fastest, on Monaco and Baku', unit: '%', better: 1},
  {id: 'permanent', good: 'Quick on circuits with run-off', bad: 'Slow on circuits with run-off', fmt: 'share', name: 'Other circuits', say: 'Best lap against the fastest, on the circuits with run-off', unit: '%', better: 1},
  {id: 'consistency', good: 'Consistent, lap after lap', bad: 'Inconsistent lap times', fmt: 'share1', name: 'Consistency', say: 'How much its flying laps vary on the same circuit (spread of lap times)', unit: '%', better: -1},
  {id: 'overtakes', good: 'Overtakes a lot', bad: 'Rarely overtakes', fmt: 'num', name: 'Overtaking', say: 'Overtakes made in the test races, per race', unit: '', better: 1},
  {id: 'gained', good: 'Gains places in races', bad: 'Loses places in races', fmt: 'signed', name: 'Race craft', say: 'Places gained from the grid in the test races, per race (retirements count as last)', unit: '', better: 1},
  {id: 'contact', good: 'Clean in traffic', bad: 'Causes contact', fmt: 'times', name: 'Contact', say: 'How hard and how often it hit other cars when at fault, in the test races, against the field average (1.0×)', unit: '', better: -1},
  {id: 'walls', good: 'Keeps off the walls', bad: 'Hits the walls', fmt: 'num', name: 'Wall hits', say: 'Hits on the walls per 10 km, alone on the circuit', unit: '', better: -1},
  {id: 'offtrack', good: 'Stays on the tarmac', bad: 'Often off the track', fmt: 'share1', name: 'Off the track', say: 'Share of the time with all four wheels off the tarmac, alone', unit: '%', better: -1},
  {id: 'retire', good: 'Finishes what it starts', bad: 'Retires often', fmt: 'share0', name: 'Retirements', say: 'Runs and races it did not finish: crashed out or stuck', unit: '%', better: -1},
];

// a test's value as shown: pct (against the field: +2.1 %), share (of the fastest: 97.3 %), share0/1 (a share,
// 0 or 1 decimal), signed (+0.8), num (0.8)
export function fmtTest(T, v) {
  if (v == null) return '–';
  const sg = x => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x);
  return T.fmt === 'pct' ? `${sg(+((v - 1) * 100).toFixed(1))} %` : T.fmt === 'share' ? `${(v * 100).toFixed(1)} %`
    : T.fmt === 'share0' ? `${Math.round(v * 100)} %` : T.fmt === 'share1' ? `${(v * 100).toFixed(1)} %` : T.fmt === 'signed' ? sg(+v.toFixed(1)) : T.fmt === 'times' ? `${v.toFixed(1)}×` : v.toFixed(1);
}

export function analyse(jobs, results, teamIds) {
  const acc = Object.fromEntries(teamIds.map(t => [t, {pts: [[], [], [], []], street: [], permanent: [], cv: [], km: 0, hits: 0, off: [],
    runs: 0, out: 0, races: 0, overtakes: 0, gained: 0, contact: 0}]));
  const traitSum = {}, traitN = {};
  results.forEach((r, k) => {
    const job = jobs[k];
    if (r.kind === 'laps') {
      // speed against the field: each point where at least half the field went, each team's speed / the mean there
      const P = r.kinds.length;
      for (let p = 0; p < P; p++) {
        const kd = r.kinds[p]; if (kd < 0) continue;
        const v = r.teams.map(t => t.speed[p]).filter(x => x != null);
        if (v.length < r.teams.length / 2) continue;
        const mean = v.reduce((s, x) => s + x, 0) / v.length;
        for (const t of r.teams) if (t.speed[p] != null) acc[t.team].pts[kd].push(t.speed[p] / mean);
      }
      const best = r.teams.map(t => t.laps.length ? Math.min(...t.laps) : Infinity), fastest = Math.min(...best);
      r.teams.forEach((t, i) => {
        const a = acc[t.team];
        if (Number.isFinite(fastest)) (STREET.has(job.track) ? a.street : a.permanent).push(Number.isFinite(best[i]) ? fastest / best[i] : 0);
        const fly = t.laps.slice(1);
        if (fly.length >= 2) { const m = fly.reduce((s, x) => s + x, 0) / fly.length; a.cv.push(Math.sqrt(fly.reduce((s, x) => s + (x - m) ** 2, 0) / fly.length) / m); }
        a.km += t.dist / 1000; a.hits += t.hits; a.off.push(t.off); a.runs++; if (t.retired || t.stuck) a.out++;
      });
    } else if (r.kind === 'race') {
      const n = r.cars.length;
      for (const c of r.cars) {
        const a = acc[c.team];
        a.races++; a.overtakes += c.overtakes; a.contact += c.atFault;
        a.gained += c.grid - (c.status === 'retired' ? n : c.pos);
        a.runs++; if (c.status === 'retired') a.out++;
      }
    } else for (const [t, v] of Object.entries(r.traits)) {
      traitSum[t] ??= {}; traitN[t] = (traitN[t] ?? 0) + 1;
      for (const [id, x] of Object.entries(v)) traitSum[t][id] = (traitSum[t][id] ?? 0) + x;
    }
  });
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  const value = (id, a) => ({
    straights: mean(a.pts[0]), slow: mean(a.pts[1]), medium: mean(a.pts[2]), fast: mean(a.pts[3]),
    street: mean(a.street), permanent: mean(a.permanent), consistency: mean(a.cv),
    overtakes: a.races ? a.overtakes / a.races : null, gained: a.races ? a.gained / a.races : null, contact: a.races ? a.contact / a.races : null,
    walls: a.km > 0.5 ? a.hits / a.km * 10 : null, offtrack: mean(a.off), retire: a.runs ? a.out / a.runs : null,
  })[id];
  const tests = TESTS.map(T => {
    let rank = teamIds.map(team => ({team, value: value(T.id, acc[team])})).filter(x => x.value != null);
    if (T.fmt === 'times') { const m = mean(rank.map(x => x.value)); rank = m > 0 ? rank.map(x => ({...x, value: x.value / m})) : rank; }
    rank = rank
      .sort((x, y) => T.better * (y.value - x.value));
    return {...T, rank};
  });
  // each team's strong and weak points: the tests where it is in the best or worst three, clearly apart
  // from the middle of the field (half a standard deviation)
  const teams = Object.fromEntries(teamIds.map(t => [t, {strong: [], weak: []}]));
  for (const T of tests) {
    const v = T.rank.map(x => x.value), m = mean(v), sd = Math.sqrt(mean(v.map(x => (x - m) ** 2)) ?? 0);
    if (v.length < 4 || !(sd > 1e-9)) continue;
    T.rank.forEach((x, k) => {
      const z = T.better * (x.value - m) / sd;
      if (k < 3 && z > 0.5) teams[x.team].strong.push(T.id);
      if (k >= T.rank.length - 3 && z < -0.5) teams[x.team].weak.push(T.id);
    });
  }
  const traits = Object.fromEntries(Object.entries(traitSum).map(([t, s]) => [t, Object.fromEntries(Object.entries(s).map(([id, x]) => [id, x / traitN[t]]))]));
  return {at: Date.now(), tests, traits, teams};
}
