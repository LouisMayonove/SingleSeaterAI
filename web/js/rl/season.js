// A championship season (plan agreed 19 December 2026, docs/status.md):
//   pre-season  training on every track (TeamTrainer, phases 1-3); ended by the user, which freezes each
//               team's network as its base driver;
//   weekends    on a calendar: practice (training on that circuit only, from the base driver, the cars
//               racing each other in part of it), qualifying (alone, best of a few laps sets the grid),
//               race 1 from that grid, race 2 from race 1's result with the top 8 reversed;
//   standings   points 25-18-15-12-10-8-6-4-2-1 per race (no fastest-lap point).
//
// The season hands out jobs for the next step (next()) and takes their results (complete()), as
// TeamTrainer does for rounds; the page runs them on its workers (session.js). Everything is saved in one
// season file (state()). A run saved before seasons existed loads as a season in pre-season.

import {TeamTrainer, timeEstimate, RACE_ROUND_COST} from './teams.js';
import {driverState} from './pack.js';
import {WEEKEND_DEFAULTS, gridFrom, reverseGrid} from './weekend.js';
import {Rng} from '../rng.js';
import {PHYSICS_HZ} from '../config.js';
import {WEEKEND_PARAMS, changeParams} from './params.js';

export const SESSIONS = ['practice', 'qualifying', 'race1', 'race2'];
export const SESSION_NAMES = {practice: 'Practice', qualifying: 'Qualifying', race1: 'Race 1', race2: 'Race 2'};

// The weekend settings of a season (WEEKEND_DEFAULTS) and its calendar.
// preseasonRounds: where a planned pre-season ends (round count from 0, as the history counts), after which
// the season starts on its own with `calendar`; null: the user ends the pre-season.
export function seasonConfig(over = {}) {
  return {...WEEKEND_DEFAULTS, calendar: [], preseasonRounds: null, ...over};
}

const driversOf = tt => Object.fromEntries(tt.teams.map(t => [t.id, {...driverState(t.ppo), genes: Array.from(t.genes)}]));
const seedOf = (...k) => k.reduce((h, v) => (Math.imul(h ^ v, 2654435761) >>> 0) % 1e9, 12345);

export class Season {
  // pre: the pre-season's TeamTrainer
  constructor(pre, cfg = seasonConfig()) {
    // ui: the screens' own saved state (for example what has been shown); saved with the season, never read here
    Object.assign(this, {pre, cfg, stage: 'preseason', weekends: [], practice: null, readiness: null, changes: [], past: [], number: 1, ui: {}});
  }

  // ------------------------------------------------------------------ where the season is
  get weekend() { return this.weekends.at(-1) ?? null; }
  get session() {
    if (this.stage !== 'season') return null;
    const w = this.weekend;
    return !w || w.session === 'done' ? 'practice' : w.session;
  }
  // What is under way and what comes next, for the screens:
  // {stage, weekend: {index (0-), of, track} | null, session, round, rounds, label, button, stop,
  //  eta (s until practice ends, or null), perRound (s per training round, from recent rounds, or null)}
  // `stop`: the next step is one the season stops before by default (qualifying and races).
  info() {
    if (this.stage === 'preseason') {
      const est = timeEstimate(this.pre);
      const N = this.cfg.preseasonRounds, planned = this.planned, end = planned && this.pre.round >= N;
      return {stage: 'preseason', weekend: null, session: null, round: this.pre.round, rounds: planned ? N : null,
        label: end ? 'Pre-season over · readiness test races' : `Pre-season · round ${this.pre.round + 1}${planned ? `/${N}` : ''}`,
        button: planned ? 'Launch the season' : 'Train', stop: false,
        eta: planned && est ? Math.max(0, est.toRound(N)) : null, perRound: est ? est.perRound : null};
    }
    if (this.stage === 'finished') return {stage: 'finished', weekend: null, session: null, label: 'Season finished', button: null, stop: true, eta: null};
    const w = this.weekend, k = !w || w.session === 'done' ? this.weekends.length : this.weekends.length - 1;
    const track = this.cfg.calendar[k], s = this.session, prac = s === 'practice' && this.practice;
    const round = prac ? this.practice.round : 0, rounds = this.cfg.practiceRounds;
    const est = prac ? timeEstimate(this.practice) : null;
    const button = {practice: round ? 'Continue practice' : 'Start practice', qualifying: 'Run qualifying', race1: 'Start race 1', race2: 'Start race 2'}[s];
    return {stage: 'season', weekend: {index: k, of: this.cfg.calendar.length, track}, session: s, round, rounds,
      label: `Weekend ${k + 1} · ${SESSION_NAMES[s]}${s === 'practice' ? ` ${round + 1}/${rounds}` : ''}`, button,
      stop: s !== 'practice', eta: est ? est.perRound * (rounds - round) : null, perRound: est ? est.perRound : null};
  }

  // ------------------------------------------------------------------ the pre-season and its end
  // Readiness: the current drivers race each other readyLaps laps from a random grid on readyTracks.
  // Jobs for the workers; then readinessResult(results).
  readinessJobs() {
    const drivers = driversOf(this.pre), teams = Object.keys(drivers).map(Number), rng = new Rng(seedOf(this.pre.cfg.seed, this.pre.round));
    return this.cfg.readyTracks.map((track, k) => {
      const grid = teams.slice();
      for (let i = grid.length - 1; i > 0; i--) { const j = rng.int(0, i + 1); [grid[i], grid[j]] = [grid[j], grid[i]]; }
      return {kind: 'race', spec: {track, laps: this.cfg.readyLaps, seed: seedOf(this.pre.cfg.seed, this.pre.round, k), grid, drivers}};
    });
  }
  // {round, finishShare, retiredShare, contactPerCar, atFaultPerCar, warn, byTrack: [{track, finished, retired}]}
  readinessResult(results) {
    const cars = results.flatMap(r => r.cars), n = cars.length, share = f => +(cars.filter(f).length / n).toFixed(3);
    const mean = k => +(cars.reduce((s, c) => s + c[k], 0) / n).toFixed(2);
    const finishShare = share(c => c.status === 'finished');
    this.readiness = {round: this.pre.round, finishShare, retiredShare: share(c => c.status === 'retired'), contactPerCar: mean('contact'),
      atFaultPerCar: mean('atFault'), warn: finishShare < this.cfg.readyWarn,
      byTrack: results.map(r => ({track: r.track, finished: r.cars.filter(c => c.status === 'finished').length, retired: r.cars.filter(c => c.status === 'retired').length}))};
    return this.readiness;
  }

  // Start the season: the pre-season's networks become the base drivers, for good. calendar: track keys.
  // Weekend settings may come with it ({raceLaps, ...}).
  endPreseason(calendar = this.cfg.calendar, settings = {}) {
    if (this.stage !== 'preseason') throw new Error('the pre-season is already over');
    if (!calendar?.length) throw new Error('a season needs at least one weekend');
    this.setParams(settings);
    this.cfg.calendar = calendar.slice();
    this.base = {round: this.pre.round, drivers: driversOf(this.pre)};
    this.stage = 'season';
  }

  // Weekend settings ({path: value}, as described in WEEKEND_PARAMS, params.js), checked like the training
  // settings; they apply from the next weekend that has not started. Recorded as {weekend, path, from, to}.
  setParams(changes) {
    const made = changeParams(this.cfg, WEEKEND_PARAMS, changes, {weekend: this.weekends.length});
    this.changes.push(...made);
    return made;
  }
  // The plan's lists and rounds (calendar, preseasonRounds, readyTracks): not settings with limits, recorded the same way.
  setPlan(path, v) {
    const from = this.cfg[path];
    if (JSON.stringify(from) === JSON.stringify(v)) return;
    this.cfg[path] = Array.isArray(v) ? v.slice() : v;
    this.changes.push({weekend: this.weekends.length, path, from, to: v});
  }

  // Plan the whole season ahead, to run it with one button: the pre-season ends at round preseasonRounds
  // (counting from 0; it trains until then), the readiness test races run, and the season starts on its own
  // with `calendar` and the weekend settings. Can be changed until the pre-season ends; preseasonRounds
  // null takes the plan back (the user ends the pre-season). Settings of the pre-season itself (its phases)
  // are the training settings (TeamTrainer.setParams on season.pre).
  plan({calendar, preseasonRounds, readyTracks, ...settings} = {}) {
    if (this.stage !== 'preseason') throw new Error('the pre-season is already over');
    if (calendar !== undefined) this.setPlan('calendar', calendar);
    if (preseasonRounds !== undefined) this.setPlan('preseasonRounds', preseasonRounds === null ? null : Math.max(this.pre.round, Math.round(preseasonRounds)));
    if (readyTracks !== undefined) this.setPlan('readyTracks', readyTracks);
    this.setParams(settings);
    return this.cfg;
  }
  get planned() { return this.stage === 'preseason' && this.cfg.preseasonRounds != null && this.cfg.calendar.length > 0; }

  // How long the season takes from here, in s, with its own settings or with a draft of them (the Plan form:
  // {preseason: {end, damageFrom, racesFrom, raceShare}, fmt: weekend settings, calendar}). Returns
  // {perRound (s per practice round), practice (s of practice left in the weekend under way, or in the next),
  // sessions (qualifying and both races), weekend (practice + sessions), preseason (s to its planned end; 0
  // once over, null if not planned), weekends (every weekend still to run), total (null if not planned)}, or
  // null before any training round.
  // Practice pace: once practice has run, its own. Before, the pre-season's: with 4 rivals per car about as
  // fast per round as the pre-season's phase 3; measured 28 December with every car on track, 2.3 times as slow
  // with 6 cars and 3.2 times with 10 (before phase 3, rounds are about 1.6 times as fast as phase-3 ones: RACE_ROUND_COST at a quarter).
  eta({preseason: draftPre = {}, fmt = {}, calendar} = {}) {
    const p = this.pre, cfg = {...this.cfg, ...fmt}, pre = {...p.cfg.preseason, ...draftPre};
    const preEst = timeEstimate({history: p.history, round: p.round, cfg: {...p.cfg, preseason: pre}});
    if (!preEst) return null;
    const cars = Math.min(cfg.practiceCars, p.teams.length), own = this.practice?.history.length ? timeEstimate(this.practice) : null;
    const perRound = own ? own.perRound
      : preEst.perRound * (p.round >= pre.racesFrom ? 1 : 1 + RACE_ROUND_COST * pre.raceShare) * (cars > 5 ? 1 + 0.22 * cars : 1);
    // rounded as shown: a weekend to come from the shown per-round and session times
    const r = Math.round, per = +perRound.toFixed(2), sessionsS = 3 + 2 * 0.3 * cfg.raceLaps;   // qualifying, two races: about 0.3 s a lap
    const practiceS = perRound * (cfg.practiceRounds - (this.practice ? this.practice.round : 0));
    const practice = r(practiceS), sessions = r(sessionsS), weekend = r(practiceS + sessionsS), full = per * cfg.practiceRounds + sessions;
    const end = draftPre.end ?? cfg.preseasonRounds;
    const preseason = this.stage !== 'preseason' ? 0 : end != null ? preEst.toRound(end) : null;
    const cur = this.stage === 'season' && this.weekend && this.weekend.session !== 'done';
    const now = !cur ? 0 : this.weekend.session === 'practice' ? weekend : sessions;   // the one under way
    const done = this.weekends.filter(w => w.session === 'done').length;
    const weekends = this.stage === 'finished' ? 0 : Math.max(0, (calendar ?? cfg.calendar).length - done - (cur ? 1 : 0)) * full + now;
    return {perRound: per, practice, sessions, weekend,
      preseason: preseason === null ? null : r(preseason), weekends: r(weekends), total: preseason === null ? null : r(preseason + weekends)};
  }

  // ------------------------------------------------------------------ steps
  // The jobs of the next step: {kind: 'round' | 'practice' | 'qualifying' | 'race', jobs} or null when the
  // season is over.
  next() {
    if (this.stage === 'preseason') {
      // a planned pre-season over: readiness test races, then the season (complete() starts it)
      if (this.planned && this.pre.round >= this.cfg.preseasonRounds) return {kind: 'readiness', jobs: this.readinessJobs()};
      return {kind: 'round', jobs: this.pre.jobs()};
    }
    if (this.stage !== 'season') return null;
    if (!this.weekend || this.weekend.session === 'done') this.startWeekend();
    const w = this.weekend;
    if (w.session === 'practice') return {kind: 'practice', jobs: this.practice.jobs()};
    if (w.session === 'qualifying') {
      const job = (team, driver, base) => ({kind: 'qualify', team, driver, track: w.track, laps: w.cfg.qualiLaps, base});
      return {kind: 'qualifying', jobs: [...Object.entries(w.drivers).map(([t, d]) => job(+t, d, false)),
        ...Object.entries(this.base.drivers).map(([t, d]) => job(+t, d, true))]};
    }
    return {kind: 'race', jobs: [{kind: 'race', spec: this.raceSpec(this.weekends.length - 1, w.session)}]};
  }

  complete(results, seconds = 0) {
    if (this.stage === 'preseason') {
      if (results[0]?.kind === 'race') { this.readinessResult(results); this.endPreseason(); return; }
      this.pre.complete(results, seconds); return;
    }
    const w = this.weekend;
    if (w.session === 'practice') {
      this.practice.complete(results, seconds);
      if (this.practice.round >= w.cfg.practiceRounds) this.endPractice();
    } else if (w.session === 'qualifying') {
      const own = results.filter(r => !r.base), base = Object.fromEntries(results.filter(r => r.base).map(r => [r.team, r.best]));
      w.quali = own.map(r => ({team: r.team, best: r.best, laps: r.laps, dist: r.dist, retired: r.retired, base: base[r.team] ?? null}));
      w.race1 = {grid: gridFrom(own), seed: seedOf(this.pre.cfg.seed, this.number, this.weekends.length, 1), result: null, seen: false};
      w.session = 'race1';
    } else {
      const r = w[w.session], {kind, ms, ...result} = results[0];
      r.result = result; r.seconds = +seconds.toFixed(1);
      if (w.session === 'race1') {
        w.race2 = {grid: reverseGrid(r.result.order, w.cfg.reverseTop), seed: seedOf(this.pre.cfg.seed, this.number, this.weekends.length, 2), result: null, seen: false};
        w.session = 'race2';
      } else {
        w.session = 'done';
        if (this.weekends.length >= this.cfg.calendar.length) this.stage = 'finished';
      }
    }
  }

  startWeekend() {
    const k = this.weekends.length, track = this.cfg.calendar[k];
    const {calendar, ...cfg} = this.cfg;
    this.weekends.push({index: k, track, cfg, hz: PHYSICS_HZ, session: 'practice', drivers: null, practice: null, quali: null, race1: null, race2: null});
    // practice: a copy of the base trainer on this circuit alone, its practice cars among the other teams'
    // drivers (WEEKEND_DEFAULTS: by default all of them, spread around the lap)
    const st = this.pre.state();
    const p = {...st.cfg.preseason, damageFrom: 0, rampRounds: 1, racesFrom: 0, raceShare: cfg.practiceRaceShare,
      cars: cfg.practiceCars, gridShare: cfg.practiceGridShare, spread: cfg.practiceSpread};
    this.practice = TeamTrainer.fromState({...st, pool: [track], round: 0, history: [], changes: [],
      cfg: {...st.cfg, poolChoice: track, preseason: p}, teams: st.teams.map(t => ({...t, records: {}, firstLap: null}))});
  }

  endPractice() {
    const w = this.weekend, h = this.practice.history;
    w.drivers = driversOf(this.practice);
    w.practice = {rounds: this.practice.round, history: h,
      best: Object.fromEntries(this.practice.teams.map(t => [t.id, t.records?.[w.track]?.lap ?? null]))};
    this.practice = null;
    w.session = 'qualifying';
  }

  // A race's full spec (to run it or replay it): weekend k, 'race1' or 'race2'
  raceSpec(k, which) {
    const w = this.weekends[k], r = w[which];
    return {track: w.track, laps: w.cfg.raceLaps, seed: r.seed, grid: r.grid, drivers: w.drivers, hz: w.hz ?? 120};   // physics rate: weekends saved before it was kept ran at 120 Hz
  }

  // ------------------------------------------------------------------ results
  markSeen(k, which) { const r = this.weekends[k]?.[which]; if (r?.result) r.seen = true; }

  // Team standings, leader first: [{team, points, wins, podiums, poles, best (finish), races, dnfs, places}],
  // places[k] = classified finishes in position k + 1 (wins, podiums and best count classified cars only). Ties on points are split by countback: most wins, then most
  // second places, and so on; then team order.
  // seenOnly: count only races the user has watched or skipped (spoiler protection).
  standings({seenOnly = true} = {}) {
    const n = this.pre.teams.length;
    const rows = new Map(this.pre.teams.map(t => [t.id, {team: t.id, points: 0, wins: 0, podiums: 0, poles: 0, best: null, races: 0, dnfs: 0, places: new Array(n).fill(0)}]));
    for (const w of this.weekends) {
      for (const which of ['race1', 'race2']) {
        const r = w[which];
        if (!r?.result || (seenOnly && !r.seen)) continue;
        for (const c of r.result.cars) {
          const s = rows.get(c.team); s.points += c.points; s.races++;
          if (c.status === 'retired') s.dnfs++;
          if (!c.classified) continue;            // wins, podiums, best finish and countback: classified cars only
          if (c.pos === 1) s.wins++; if (c.pos <= 3) s.podiums++;
          s.best = s.best === null ? c.pos : Math.min(s.best, c.pos);
          if (c.pos <= n) s.places[c.pos - 1]++;
        }
        if (which === 'race1' && (!seenOnly || r.seen)) rows.get(r.grid[0]).poles++;
      }
    }
    const countback = (a, b) => { for (let k = 0; k < n; k++) if (a.places[k] !== b.places[k]) return b.places[k] - a.places[k]; return 0; };
    return [...rows.values()].sort((a, b) => b.points - a.points || countback(a, b) || a.team - b.team);
  }

  // After the last weekend: a next season from these drivers. The season so far is kept in `past`
  // (calendar, weekends and final standings), and the pre-season goes on from the base drivers.
  nextSeason() {
    if (this.stage !== 'finished') throw new Error('the season is not finished');
    this.past.push({number: this.number, calendar: this.cfg.calendar, weekends: this.weekends, standings: this.standings({seenOnly: false})});
    Object.assign(this, {stage: 'preseason', weekends: [], practice: null, readiness: null, base: null, number: this.number + 1});
    this.cfg.calendar = [];
  }

  // ------------------------------------------------------------------ saving
  state() {
    return {kind: 'season', version: 1, number: this.number, cfg: this.cfg, stage: this.stage, pre: this.pre.state(), base: this.base ?? null,
      weekends: this.weekends, practice: this.practice ? this.practice.state() : null, readiness: this.readiness, changes: this.changes, past: this.past, ui: this.ui};
  }
  // a saved season, or a training run saved before seasons existed (it becomes a season in pre-season)
  static fromState(s) {
    if (s?.kind === 'ppo-teams') return new Season(TeamTrainer.fromState(s));
    if (s?.kind !== 'season') throw new Error('not a season');
    const se = new Season(TeamTrainer.fromState(s.pre), {...seasonConfig(), ...s.cfg});
    Object.assign(se, {number: s.number ?? 1, stage: s.stage, base: s.base, weekends: s.weekends ?? [], readiness: s.readiness ?? null,
      // change records before 19 December name the setting `key`
      changes: (s.changes ?? []).map(({key, ...c}) => key === undefined ? c : {path: key, ...c}), past: s.past ?? [], ui: s.ui ?? {},
      practice: s.practice ? TeamTrainer.fromState(s.practice) : null});
    return se;
  }
}
