// Neuroevolution of racing drivers (port of the original Python trainer).
//
// The population is split into teams (islands) that evolve separately, with an occasional
// migrant, so several lineages - driving styles, car setups, pit strategies - stay alive.
// Every driver has a genome: setup + strategy chromosomes (genetics.js) and a brain (brain.js).
// Generation 0 is fully random. Each generation the best of every team survive ("elites"); the
// rest are children of tournament-picked parents (crossover + mutation). Ids and parent ids are
// kept, so family trees can be drawn.
//
// Curriculum:
//   1. drive - every car alone on track (ghosts), no tyre wear: learn to drive fast, not crash.
//   2. stint - longer runs with tyre wear: look after the tyres.
//   3. race  - full races, 2 drivers per team on every grid: dirty air, collisions, damage
//              (ramped up), stewards, pit stops. Fitness from results and points.
//
// The work of a generation is a list of independent jobs (time trials or races). runJob() runs
// one; a Web Worker can run it as-is. Trainer.jobs() plans a generation, Trainer.complete()
// takes the results and breeds the next one.

import {raceConfig, TEAMS, driverName} from './config.js';
import {Race} from './race.js';
import {Autopilot} from './bots.js';
import {observe, act, initParams, expandBrain, LAYERS, N_PARAMS, OBS_SIZE} from './brain.js';
import {Breeder, GENETICS, GENES, IDX, N_GENES, randomGenes} from './genetics.js';
import {Rng} from './rng.js';

export const STAGES = ['drive', 'stint', 'race'];

export function trainConfig(o = {}) {
  return {
    teams: 10, perTeam: 20, elite: 3, tournament: 3,
    crossover: 0.7,             // share of children with two parents (the rest: mutated clones)
    genetics: {...GENETICS},
    migrationEvery: 15, migrationProb: 0.3,
    pool: null,                 // track keys to rotate through (null = tracks.defaultPool())
    driveTime: 75, stintTime: 200, raceLaps: 3, racesPerGen: 2,
    advancePace: 0.85,          // median team-best pace (vs autopilot) needed to move on
    advancePatience: 3,         // ... for this many generations in a row (there is no time limit)
    stallGens: 100,             // warn when a stage has run this long without passing
    // race stage: damage follows competence. It starts at damageStart, goes up by damageStep after
    // a generation where at least finishUp of the cars finished, and down by damageBackoff when fewer
    // than finishDown finished.
    damageStart: 0.25, damageStep: 0.05, damageBackoff: 0.1, damageMin: 0.1, finishUp: 0.6, finishDown: 0.3,
    // stage 1 has no damage: a car that hits a wall bounces off and loses speed, so fast-but-messy
    // driving beats crawling and can be refined; stage 2 brings some damage back
    stintDamage: 0.25,
    // a team whose best has not improved for boostAfter generations (on the same track and start
    // points) gets brain mutations twice as large on half of its children (the other half keep fine-
    // tuning), never combined with the large mutation; back to normal as soon as it improves
    boostAfter: 20, boostMax: 2,
    // champion sharing: every championEvery generations, a team whose best scores below
    // championShare of the overall champion's gets an exact copy of the champion. The champion is
    // the best driver tested for 2+ generations, so one lucky run does not count.
    championEvery: 10, championShare: 0.8,
    // time trials (stages 1-2) start at a different point of the lap every generation, so the whole
    // track gets practised; races always start on the real start/finish line
    // time trials: every m/s of wall impact (above 2.5 m/s) costs this much pace, so the walls can't
    // be used as brakes (a car that never brakes and bounces off the barriers loses 80-180%)
    wallPenalty: 0.002,
    // stage 2 falls back to stage 1 if its team median stays below fallBackShare x the target for
    // fallBackGens generations (drivers that cannot cope with damage relearn without it)
    fallBackShare: 0.5, fallBackGens: 20,
    // runs that start from autopilot copies skip stage 1: they begin in Practice (the stint stage)
    // and must reach practicePace to move on to racing
    practicePace: 0.9,
    // in the race stage every raceTrialEvery-th generation is a 75 s time trial instead, so raw pace
    // stays under selection (race scores are relative and can reward being equally slow)
    raceTrialEvery: 4,
    rotateStart: true, startPoints: 8, startsPerGen: 2,   // each generation: 2 opposite points   // 8 start points, k/8 of the way round the lap
    trialChunk: 50,             // cars per time-trial job
    seed: 0,
    ...o,
  };
}

export function stageRaceConfig(stage, cfg, damage = 1) {
  if (stage === 'drive') return raceConfig({mode: 'time', timeLimit: cfg.driveTime, collisions: false, dirtyAir: false, tyreWear: 0, fuelKg: 0, pitstops: false, damageScale: 0});
  if (stage === 'stint') return raceConfig({mode: 'time', timeLimit: cfg.stintTime, collisions: false, dirtyAir: false, tyreWear: 1, fuelKg: 0, pitstops: false, damageScale: cfg.stintDamage ?? 0.25});
  return raceConfig({mode: 'laps', nLaps: cfg.raceLaps, damageScale: damage});
}

// ------------------------------------------------------------------ jobs (run anywhere)
const refCache = new Map();
// Autopilot distance on a track under a race config (the "100% pace" benchmark).
export function reference(track, rc, startFrac = 0) {
  const key = `${track.key}|${rc.mode}|${rc.timeLimit}|${rc.tyreWear}|${startFrac}`;
  if (!refCache.has(key)) {
    if (refCache.size > 400) refCache.clear();
    const r = new Race(track, 1, 1, rc, {startFrac});
    const ap = new Autopilot(track, 1, {centre: true});
    while (!r.step(ap.act(r)));
    refCache.set(key, Math.max(r.progress[0], 100));
  }
  return refCache.get(key);
}

// Run one race. watch(race) is called after every control step (for live views).
export function runRace(race, brains, watch = null) {
  const obs = new Float32Array(race.n * OBS_SIZE), out = new Float32Array(race.n * 2);
  while (true) {
    observe(race, obs);
    act(brains, obs, out);
    const done = race.step(out);
    if (watch) watch(race);
    if (done) return race;
  }
}

// job: {kind: 'trial'|'race', track (key), rc, seed, idx, brains, genes, grid?}
export function runJob(job, getTrack) {
  const tr = getTrack(job.track), n = job.idx.length;
  if (job.kind === 'trial') {
    const startFrac = job.startFrac ?? 0;
    const race = runRace(new Race(tr, n, 1, job.rc, {genes: job.genes, seed: job.seed, startFrac}), job.brains);
    return {kind: 'trial', idx: job.idx, progress: Array.from(race.progress), dnf: Array.from(race.c.dnf), stuck: Array.from(race.stuck),
      wallImpact: Array.from(race.c.wallImpact, v => +v.toFixed(1)),
      ref: reference(tr, job.rc, startFrac), startAt: Math.round(race.startAt), track: job.track};
  }
  const race = runRace(new Race(tr, n, n, job.rc, {genes: job.genes, seed: job.seed, grid: job.grid}), job.brains);
  const cls = race.classification();
  return {kind: 'race', idx: job.idx, total: race.total, K: n,
    dnf: cls.map(r => r.dnf), finished: cls.map(r => r.finished), position: cls.map(r => r.position),
    classified: cls.map(r => r.classified), points: cls.map(r => r.points), progress: cls.map(r => r.progress),
    penalties: Array.from(race.nPenalties), stops: Array.from(race.nStops)};
}

// ------------------------------------------------------------------ the trainer
export class Trainer {
  // seedBrains: optional brains to start from (the imitation start): team t's first driver is an
  // exact copy of seedBrains[t], the others are mutated children of it. Without: random brains.
  constructor(cfg = trainConfig(), pool = [], seedBrains = null) {
    this.cfg = cfg;
    this.pool = cfg.pool || pool;
    if (!this.pool.length) throw new Error('empty track pool');
    const n = cfg.teams * cfg.perTeam;
    this.rng = new Rng(cfg.seed);
    this.brains = Array.from({length: n}, () => initParams(this.rng));
    this.genes = Array.from({length: n}, () => randomGenes(this.rng));     // fully random cars
    this.breeder = new Breeder(LAYERS, this.rng, cfg.genetics);
    if (seedBrains?.length) {
      cfg.start = 'imitation';
      for (let i = 0; i < n; i++) {
        const sb = seedBrains[this.team(i) % seedBrains.length];
        this.brains[i] = i % cfg.perTeam === 0 ? Float32Array.from(sb) : this.breeder.child(sb, this.genes[i]).brain;
      }
    } else cfg.start = cfg.start || 'random';
    this.fitness = new Float64Array(n);
    this.ids = Int32Array.from({length: n}, (_, i) => i);
    this.parents = Array.from({length: n}, () => [-1, -1]);
    this.born = new Int32Array(n);
    this.nextId = n;
    this.gen = 0; this.stage = this.stages()[0]; this.stageGen = 0; this.goodStreak = 0; this.lowStreak = 0;
    this.paceRecords = {};      // per track: the best single-driver pace ever (share of the autopilot's)
    this.damage = cfg.damageStart;    // race stage damage, adjusted to how many cars finish
    this.stale = new Array(cfg.teams).fill(0);                   // generations since each team's best improved
    this.records = Array.from({length: cfg.teams}, () => ({}));  // each team's best fitness, per track
    this.history = [];
    this.lineage = [];          // per generation: [id, team, parentA, parentB, born, fitness, ...genes]
  }
  get n() { return this.cfg.teams * this.cfg.perTeam; }
  // The stages of this run: runs from autopilot copies skip learning to drive.
  stages() { return this.cfg.start === 'imitation' ? ['stint', 'race'] : STAGES; }
  // The pace the median team must reach to leave the current stage.
  target() { return this.cfg.start === 'imitation' && this.stage === 'stint' ? (this.cfg.practicePace ?? 0.9) : this.cfg.advancePace; }
  // What generation gen runs: the stage itself, or in the race stage now and then a time trial.
  genKind() {
    const e = this.cfg.raceTrialEvery;
    return this.stage !== 'race' ? this.stage : e && this.stageGen % e === e - 1 ? 'drive' : 'race';
  }
  team(i) { return Math.floor(i / this.cfg.perTeam); }
  name(i) { return driverName(this.team(i), i % this.cfg.perTeam); }
  trackFor(k) { return this.pool[k % this.pool.length]; }

  // ---------------- persistence (structured-clone friendly: typed arrays and plain objects)
  state() {
    return {version: 1, cfg: this.cfg, pool: this.pool, brains: this.brains, genes: this.genes,
      fitness: this.fitness, ids: this.ids, parents: this.parents, born: this.born, nextId: this.nextId,
      gen: this.gen, stage: this.stage, stageGen: this.stageGen, goodStreak: this.goodStreak, lowStreak: this.lowStreak, damage: this.damage,
      stale: this.stale, records: this.records, paceRecords: this.paceRecords,
      history: this.history, lineage: this.lineage, rng: this.rng.state()};
  }
  static fromState(s) {
    const t = Object.create(Trainer.prototype);
    Object.assign(t, s);
    t.brains = s.brains.map(b => expandBrain(Float32Array.from(b)));     // older runs: no corner inputs yet
    t.genes = s.genes.map(g => Float32Array.from(g));
    t.fitness = Float64Array.from(s.fitness); t.ids = Int32Array.from(s.ids); t.born = Int32Array.from(s.born);
    t.rng = Rng.fromState(s.rng);
    t.breeder = new Breeder(LAYERS, t.rng, s.cfg.genetics);
    // runs saved before these settings existed: add them (damage as the old fixed ramp had it)
    t.cfg = {...trainConfig(), ...s.cfg};
    for (const k of ['maxGensDrive', 'maxGensStint', 'damageRampGens']) delete t.cfg[k];
    if (t.cfg.boostMax > 2) t.cfg.boostMax = 2;           // runs saved with the old x4 boost
    if (!t.stale) { t.stale = new Array(t.cfg.teams).fill(0); t.records = Array.from({length: t.cfg.teams}, () => ({})); }
    if (!t.paceRecords) {                                 // older runs: rebuild the track records from the history
      t.paceRecords = {};
      for (const r of t.history) if (r.paceBest !== undefined && r.track) t.paceRecords[r.track] = Math.max(t.paceRecords[r.track] ?? -Infinity, +r.paceBest.toFixed(3));
    }
    if (t.damage === undefined) t.damage = t.stage === 'race' ? Math.min(1, 0.25 + 0.75 * t.stageGen / 30) : t.cfg.damageStart;
    delete t.version;
    return t;
  }

  // ---------------- plan a generation
  jobs() {
    const c = this.cfg, n = this.n, kind = this.genKind(), rc = stageRaceConfig(kind, c, this.damage);
    const jobs = [];
    if (kind !== 'race') {
      const track = this.trackFor(this.gen);
      for (let a = 0; a < n; a += c.trialChunk) {
        const idx = Array.from({length: Math.min(c.trialChunk, n - a)}, (_, k) => a + k);
        const genes = idx.map(i => { const g = Float32Array.from(this.genes[i]); g[IDX.tyre1] = 0.5; return g; });   // trials on mediums
        for (const startFrac of this.trialStarts(this.gen))
          jobs.push({kind: 'trial', track, rc, seed: this.gen, idx, brains: idx.map(i => this.brains[i]), genes, startFrac});
      }
      return jobs;
    }
    // race stage: every grid holds 2 drivers from every team, reshuffled every race
    const T = c.teams, P = c.perTeam, nGroups = P / 2;
    for (let rep = 0; rep < c.racesPerGen; rep++) {
      const perm = Array.from({length: T}, () => this.rng.permutation(P));
      const track = this.trackFor(this.gen * c.racesPerGen + rep);
      for (let g = 0; g < nGroups; g++) {
        const idx = [];
        for (let t = 0; t < T; t++) idx.push(t * P + perm[t][2 * g], t * P + perm[t][2 * g + 1]);
        jobs.push({kind: 'race', track, rc, seed: this.gen * 100 + rep * nGroups + g, idx,
          grid: Array.from(this.rng.permutation(idx.length)), brains: idx.map(i => this.brains[i]), genes: idx.map(i => this.genes[i])});
      }
    }
    return jobs;
  }

  // ---------------- score the results, record, breed the next generation
  complete(results, seconds = 0) {
    const c = this.cfg, n = this.n, stage = this.stage, kind = this.genKind();
    const fit = new Float64Array(n), stats = {};
    let pace = null;
    if (stage === 'race' && kind !== 'race') stats.trial = kind;       // a time trial during the race stage
    if (kind !== 'race') {
      // a driver's pace is the mean over this generation's start points
      pace = new Float64Array(n);
      const runs = new Float64Array(n), starts = new Set();
      let crashed = 0, stuck = 0, impact = 0, total = 0;
      for (const r of results) {
        starts.add(r.startAt ?? 0);
        r.idx.forEach((i, k) => {
          const hit = r.wallImpact?.[k] ?? 0;
          const p = r.progress[k] / r.ref - (c.wallPenalty ?? 0) * hit;     // "clean pace": wall hits cost pace
          pace[i] += p; fit[i] += p - 0.1 * r.dnf[k]; runs[i]++;
          impact += hit; crashed += r.dnf[k]; stuck += r.stuck?.[k] ?? 0; total++;
        });
      }
      for (let i = 0; i < n; i++) if (runs[i]) { pace[i] /= runs[i]; fit[i] /= runs[i]; }
      stats.track = results[0]?.track ?? this.trackFor(this.gen);
      stats.crashed = +(crashed / total).toFixed(3);
      stats.stuck = +(stuck / total).toFixed(3);
      stats.starts = [...starts].sort((a, b) => a - b);
      stats.wallImpact = +(impact / total).toFixed(1);
    } else {
      const tot = {dnf: 0, penalties: 0, stops: 0, finished: 0}, races = results.length;
      for (const r of results) r.idx.forEach((i, k) => {
        // distance covered (pace and staying out of trouble), a bonus for finishing, and places and
        // points only for classified cars: surviving slowly at the back scores little
        const share = Math.min(1, Math.max(0, r.progress[k] / r.total));
        let score = 4 * share + (r.finished[k] ? 2 : 0) + (r.classified[k] ? 0.5 * (r.K - r.position[k]) + r.points[k] : 0);
        score -= 1.5 * r.penalties[k];
        fit[i] += score / c.racesPerGen;
        tot.dnf += r.dnf[k] / r.K / races; tot.finished += r.finished[k] / r.K / races;
        tot.stops += r.stops[k] / r.K / races; tot.penalties += r.penalties[k] / races;
      });
      for (const k in tot) stats[k] = +tot[k].toFixed(3);
      stats.damage = +this.damage.toFixed(2);
      stats.track = this.trackFor(this.gen * c.racesPerGen);
    }
    const T = c.teams, P = c.perTeam;
    const teamBest = Array.from({length: T}, (_, t) => Math.max(...fit.slice(t * P, (t + 1) * P)));
    const sorted = Float64Array.from(fit).sort();
    const rec = {gen: this.gen, stage, best: Math.max(...fit), median: sorted[n >> 1],
      teamBest: teamBest.map(v => +v.toFixed(3)), setup: this.geneStats(fit), seconds: +seconds.toFixed(1), ...stats};
    if (pace) {
      const tb = Array.from({length: T}, (_, t) => Math.max(...pace.slice(t * P, (t + 1) * P))).sort((a, b) => a - b);
      rec.paceBest = Math.max(...pace); rec.paceTeamMedian = tb[T >> 1];
      const prev = this.paceRecords[stats.track], v = +rec.paceBest.toFixed(3);
      if (prev === undefined || v > prev) { this.paceRecords[stats.track] = v; rec.record = {pace: v, prev: prev ?? null}; }
    }
    this.history.push(rec);
    this.lineage.push({gen: this.gen, drivers: Array.from({length: n}, (_, i) => [this.ids[i], this.team(i), ...this.parents[i],
      this.born[i], +fit[i].toFixed(4), ...Array.from(this.genes[i], v => +v.toFixed(3))])});
    this.trackStagnation(teamBest, kind === 'race' ? stats.track : `${kind}:${stats.track}@${stats.starts.join('+')}`, rec);
    const shared = this.evolve(fit);
    if (shared) rec.champion = shared;
    this.gen++; this.stageGen++;
    if (kind === 'race') this.adjustDamage(rec);
    this.maybeAdvance(rec);
    return rec;
  }

  tournament(fit, t) {
    const P = this.cfg.perTeam;
    let best = -1;
    for (let k = 0; k < this.cfg.tournament; k++) {
      const i = t * P + this.rng.int(0, P);
      if (best < 0 || fit[i] > fit[best]) best = i;
    }
    return best;
  }

  evolve(fit) {
    const c = this.cfg, T = c.teams, P = c.perTeam, nxt = this.gen + 1;
    const brains = [], genes = [], ids = new Int32Array(this.n), parents = [], born = new Int32Array(this.n);
    const fitness = new Float64Array(this.n).fill(NaN);        // survivors keep their score; newborns have none
    const put = (slot, b, g, id, par, bo, f = NaN) => { brains[slot] = b; genes[slot] = g; ids[slot] = id; parents[slot] = par; born[slot] = bo; fitness[slot] = f; };
    for (let t = 0; t < T; t++) {
      const order = Array.from({length: P}, (_, k) => t * P + k).sort((a, b) => fit[b] - fit[a]);
      for (let k = 0; k < c.elite; k++) {                      // elites survive unchanged
        const s = order[k];
        put(t * P + k, this.brains[s], this.genes[s], this.ids[s], this.parents[s], this.born[s], fit[s]);
      }
      for (let k = c.elite; k < P; k++) {
        const a = this.tournament(fit, t);
        const b = this.rng.random() < c.crossover ? this.tournament(fit, t) : -1;
        const two = b >= 0 && b !== a;
        const scale = (k - c.elite) % 2 ? this.boost(t) : 1;         // boost only every other child
        const ch = two ? this.breeder.child(this.brains[a], this.genes[a], this.brains[b], this.genes[b], scale)
          : this.breeder.child(this.brains[a], this.genes[a], null, null, scale);
        put(t * P + k, ch.brain, ch.genes, this.nextId++, [this.ids[a], two ? this.ids[b] : -1], nxt);
      }
    }
    const best = Array.from({length: T}, (_, t) => {
      let b = t * P; for (let k = 1; k < P; k++) if (fit[t * P + k] > fit[b]) b = t * P + k; return b;
    });
    // migration: now and then a team adopts a lightly mutated child of another team's best driver
    if (c.migrationEvery && this.gen > 0 && this.gen % c.migrationEvery === 0) {
      for (let t = 0; t < T; t++) {
        if (this.rng.random() >= c.migrationProb) continue;
        let src = this.rng.int(0, T - 1); if (src >= t) src++;
        const s = best[src], ch = this.breeder.child(this.brains[s], this.genes[s], null, null, 1, false);
        put(t * P + P - 1, ch.brain, ch.genes, this.nextId++, [this.ids[s], -1], nxt);
      }
    }
    // champion sharing: teams far behind get an exact copy of the champion (best driver that has been
    // tested for at least 2 generations); their own selection then keeps it only if it is better
    let shared = null;
    if (c.championEvery && this.gen > 0 && this.gen % c.championEvery === 0 && P > c.elite + 1) {
      let champ = -1;
      for (let i = 0; i < this.n; i++) if (this.born[i] < this.gen && (champ < 0 || fit[i] > fit[champ])) champ = i;
      if (champ >= 0) {
        const cf = fit[champ], bar = cf - (1 - c.championShare) * Math.abs(cf), ct = this.team(champ), to = [];
        for (let t = 0; t < T; t++) {
          if (t === ct || fit[best[t]] >= bar) continue;
          put(t * P + P - 2, this.brains[champ], this.genes[champ], this.nextId++, [this.ids[champ], -1], nxt);
          to.push(t);
        }
        if (to.length) shared = {id: this.ids[champ], team: ct, to, fit: +cf.toFixed(3)};
      }
    }
    Object.assign(this, {brains, genes, ids, parents, born, fitness});
    return shared;
  }

  // Where generation gen's time trials start, as shares of the lap. The lap has startPoints points;
  // each generation runs startsPerGen of them, evenly spaced (2: opposite sides of the lap), and the
  // set rotates every generation so all points come up within startPoints / startsPerGen generations.
  trialStarts(gen) {
    const k = this.cfg.startPoints || 8, m = Math.max(1, Math.min(k, this.cfg.startsPerGen || 1));
    if (this.cfg.rotateStart === false) return [0];
    const groups = Math.floor(k / m), j = gen % groups;
    return Array.from({length: m}, (_, q) => (j + q * groups) / k);
  }

  // Stagnation: count generations since each team beat its own best on this track (and trial start
  // point). Fitness of different stages is not comparable, so records are kept per stage too. The
  // first visit to a track only sets the record.
  trackStagnation(teamBest, track, rec) {
    const key = `${this.stage}|${track}`;
    teamBest.forEach((v, t) => {
      const best = this.records[t][key];
      if (best === undefined) this.records[t][key] = v;
      else if (v > best + 1e-3) { this.records[t][key] = v; this.stale[t] = 0; } else this.stale[t]++;
    });
    rec.stale = [...this.stale];
    rec.boosted = this.stale.filter((_, t) => this.boost(t) > 1).length;
  }
  boost(t) {
    const c = this.cfg;
    return c.boostAfter ? Math.min(c.boostMax, 2 ** Math.floor(this.stale[t] / c.boostAfter)) : 1;
  }

  // Damage follows competence: more when most cars finish, less when the field is wiped out.
  adjustDamage(rec) {
    const c = this.cfg, before = this.damage;
    if (rec.finished >= c.finishUp) this.damage = Math.min(1, this.damage + c.damageStep);
    else if (rec.finished < c.finishDown) this.damage = Math.max(c.damageMin, this.damage - c.damageBackoff);
    this.damage = +this.damage.toFixed(2);
    if (this.damage !== before) rec.damageNext = this.damage;
  }

  // A stage ends only when the drivers are good enough: no time limit, so nobody is pushed into
  // racing before they can drive. A stage that runs long is reported (rec.stalled).
  maybeAdvance(rec) {
    const c = this.cfg;
    if (this.stage === 'race' || rec.paceTeamMedian === undefined) return;
    const st = this.stages(), canFall = st.includes('drive');
    this.goodStreak = rec.paceTeamMedian >= this.target() ? this.goodStreak + 1 : 0;
    this.lowStreak = canFall && this.stage === 'stint' && rec.paceTeamMedian < (c.fallBackShare ?? 0.5) * c.advancePace ? (this.lowStreak || 0) + 1 : 0;
    if (this.goodStreak >= c.advancePatience) {
      this.setStage(st[st.indexOf(this.stage) + 1]);
      rec.advanced = this.stage;
    } else if (c.fallBackGens && this.lowStreak >= c.fallBackGens) {
      this.setStage('drive');
      rec.fellBack = 'drive';
    } else if (c.stallGens && this.stageGen % c.stallGens === 0) rec.stalled = this.stageGen;
  }
  setStage(stage) {
    this.stage = stage; this.stageGen = 0; this.goodStreak = 0; this.lowStreak = 0;
    this.stale = new Array(this.cfg.teams).fill(0);                  // records are per stage: start afresh
    this.records = Array.from({length: this.cfg.teams}, () => ({}));
  }

  // Per gene: each team's best driver's value and the population's spread.
  geneStats(fit) {
    const T = this.cfg.teams, P = this.cfg.perTeam, out = {};
    GENES.forEach((g, gi) => {
      const vals = this.genes.map(x => x[gi]).sort((a, b) => a - b);
      const teamBest = Array.from({length: T}, (_, t) => {
        let b = t * P; for (let k = 1; k < P; k++) if (fit[t * P + k] > fit[b]) b = t * P + k;
        return +this.genes[b][gi].toFixed(3);
      });
      out[g.name] = {teamBest, mean: +(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(3),
        p10: +vals[Math.floor(0.1 * vals.length)].toFixed(3), p90: +vals[Math.floor(0.9 * vals.length)].toFixed(3)};
    });
    return out;
  }

  // The current best driver of every team (for showcase races): the top elite, slot 0 of each team.
  teamBests() {
    const P = this.cfg.perTeam;
    return Array.from({length: this.cfg.teams}, (_, t) => {
      let b = t * P; for (let k = 1; k < P; k++) if (this.fitness[t * P + k] > this.fitness[b]) b = t * P + k; return b;   // NaN never wins
    });
  }
}

export {TEAMS, N_PARAMS};
