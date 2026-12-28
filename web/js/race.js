// Race management: grid, laps, timing, pit stops, stewards and classification.
//
// Cars are split into groups of K consecutive cars. Cars only interact (collisions, dirty air,
// positions) with their own group, so many independent races - or many ghost cars in a time
// trial (K = 1) - run in one simulation.

import {N_ACT} from './brain.js';
import {raceConfig, COMPOUNDS, POINTS} from './config.js';
import {Cars, integrate, walls, collide, wake, T_BLANKET} from './physics.js';
import {GENES, IDX, N_GENES, DEFAULT_GENES, decode} from './setup.js';
import {Rng} from './rng.js';
import {Past, blame, CLEAR} from './blame.js';
import {TrackLimits} from './tracklimits.js';

export const CLASSIFY = 0.9;   // share of the leader's distance needed to be classified

// Strategy chromosome -> pit laps [[lap1, lap2|-1], ...] and stint compounds [[c1, c2, c3], ...]
export function decodeStrategy(genes, plannedLaps, pitstops) {
  const g = k => Math.min(0.999, Math.max(0, genes[IDX[k]]));
  const compounds = ['tyre1', 'tyre2', 'tyre3'].map(k => Math.floor(g(k) * 3));
  const pit = [-1, -1];
  if (pitstops && plannedLaps >= 2) {
    const clip = v => Math.min(plannedLaps - 1, Math.max(1, v));
    const p1 = Math.round(plannedLaps * decode(GENES[IDX.pit1], g('pit1')));
    const p2 = Math.round(plannedLaps * decode(GENES[IDX.pit2], g('pit2')));
    const lo = clip(Math.min(p1, p2)), hi = clip(Math.max(p1, p2));
    const two = g('stops') >= 0.6 && hi > lo;
    pit[0] = two ? lo : clip(p1);
    pit[1] = two ? hi : -1;
  }
  return {pit, compounds};
}

export class Race {
  // cars: per car, its spec (makeCar in config.js) or null: CAR
  // genes: array of per-car gene vectors (Float32Array) or null for the baseline car
  // startFrac: where the grid is, as a share of the lap from the start/finish line (time trials start
  // at different places so every part of a track gets practised; races use the real line, 0).
  // Distance (progress) is always counted from the car's own start.
  constructor(track, nCars, K = nCars, cfg = raceConfig(), {genes = null, cars = null, seed = 0, grid = null, names = null, timing = false, startFrac = 0} = {}) {
    if (nCars % K) throw new Error('nCars must be a multiple of the group size');
    Object.assign(this, {track, cfg, n: nCars, K, G: nCars / K, timing});
    this.rng = new Rng(seed);
    this.names = names || Array.from({length: nCars}, (_, i) => `#${i}`);
    const c = this.c = new Cars(nCars, cars), L = track.length;
    this.startAt = (((startFrac % 1) + 1) % 1) * L;
    this.plannedLaps = cfg.mode === 'laps' ? cfg.nLaps : Math.max(2, Math.round(cfg.timeLimit / 75));
    this.genes = Array.from({length: nCars}, (_, i) => genes ? genes[i] : DEFAULT_GENES);
    const usePits = cfg.pitstops && cfg.tyreWear > 0;
    this.pitLap = []; this.stintCompound = [];
    for (let i = 0; i < nCars; i++) {
      c.setSetup(i, this.genes[i]);
      const st = decodeStrategy(this.genes[i], this.plannedLaps, usePits);
      this.pitLap.push(st.pit); this.stintCompound.push(st.compounds);
      c.compound[i] = st.compounds[0];
      c.fuel[i] = cfg.fuelKg;
    }
    this.fuelBurn = cfg.fuelKg > 0 ? cfg.fuelKg / Math.max(this.plannedLaps * 80 * 0.65, 1) : 0;

    // grid: staggered two-by-two behind the line, separately for every group
    const z = () => new Float64Array(nCars);
    this.progress = z(); this.prevS = z();
    for (let i = 0; i < nCars; i++) {
      const slot = grid ? grid[i] : i % K;
      // side by side on the line (drag strips: meta.grid 'line'), or staggered two by two
      const row = track.meta.grid === 'line', s0 = row ? -12 : -12 - cfg.gridGap * slot, d0 = K < 2 ? 0 : row ? (slot - (K - 1) / 2) * 3.2 : slot % 2 === 0 ? 2.5 : -2.5;
      const p = track.pointAt(this.startAt + s0, d0);
      c.x[i] = p.x; c.y[i] = p.y; c.yaw[i] = p.heading; c.seg[i] = p.i;
      this.progress[i] = s0;
    }
    walls(c, track, 0, this.rng);       // initial projection
    this.prevS.set(c.s);
    this.total = track.sprint ?? cfg.nLaps * L;     // a sprint is run once from its start line to its finish line
    this.timeCap = cfg.mode === 'time' ? cfg.timeLimit : Math.max(cfg.timeLimit, this.total / 25);
    this.t = 0;
    this.laps = new Int32Array(nCars); this.lapStart = z();
    this.lastLap = z().fill(NaN); this.bestLap = z().fill(NaN);
    this.finished = new Uint8Array(nCars); this.stopped = new Uint8Array(nCars);
    this.stuck = new Uint8Array(nCars);    // time trial: stopped early for making no progress
    this.rescues = new Int32Array(nCars);  // times put back on the track (cfg.rescue)
    this.contact = z(); this.atFault = z(); // car contact: sum of impact speeds (m/s), all, and the car's share of the blame for it (blame.js)
    this.finishTime = z().fill(NaN); this.penalty = z(); this.nPenalties = new Int32Array(nCars);
    this.inPit = new Uint8Array(nCars); this.pitTimer = z(); this.nStops = new Int32Array(nCars);
    this.stint = new Int32Array(nCars); this.used = new Int32Array(nCars);
    for (let i = 0; i < nCars; i++) this.used[i] = 1 << c.compound[i];
    this.bestProgress = Float64Array.from(this.progress); this.bestProgressT = z();
    this.groupFirstFinish = new Float64Array(this.G).fill(Infinity);
    this.dnfPrev = new Uint8Array(nCars);
    this.incidentT = new Map();
    this.limits = cfg.trackLimits && K > 1 ? new TrackLimits(this) : null;   // leaving the track: time and places gained
    this.past = cfg.collisions && K > 1 ? new Past(nCars) : null;
    this.damageShare = cfg.contactDamage === 'blame' ? e => blame(track, c, this.past, e) : null;
    this.events = [];
    // the same happenings as records, for screens to word and link: {t, lap, type, car, other?, detail?, reason?};
    // types here: contact (detail: impact m/s), penalty (detail: seconds, reason 'collision', or 'cut', 'limits', 'pass': tracklimits.js), retire (reason
    // 'damage' or 'stuck'), finish. Season races add overtake and fastestLap (rl/weekend.js).
    this.feed = [];
    this.dnfReason = Array(nCars).fill(null); this.dnfLap = new Int32Array(nCars);
    this.done = false;
    if (timing) {
      const nb = Math.floor((cfg.mode === 'laps' ? this.total : cfg.timeLimit * 95) / 25) + 8;
      this.firstCross = Array.from({length: this.G}, () => new Float64Array(nb).fill(NaN));
      this.carBin = new Int32Array(nCars).fill(-1); this.carBinT = z();
    }
  }

  running(i) { return !(this.finished[i] || this.stopped[i] || this.c.dnf[i]); }
  group(i) { return Math.floor(i / this.K); }
  log(text, g) { this.events.push([this.t, g, text]); if (this.events.length > 300) this.events.splice(0, 100); }
  note(type, car, other = null, detail = null, reason = null) {
    const e = {t: +this.t.toFixed(2), lap: this.laps[car] + 1, type, car};
    if (other !== null) e.other = other;
    if (detail !== null) e.detail = detail;
    if (reason !== null) e.reason = reason;
    this.feed.push(e);
  }
  lapsToPit(i) {
    if (this.stint[i] >= 2) return 99;
    const nxt = this.pitLap[i][Math.min(this.stint[i], 1)];
    return nxt > this.laps[i] ? nxt - this.laps[i] : 99;
  }

  // actions: Float32Array/Array of length N_ACT * n (steer, pedal per car)
  step(actions) {
    const c = this.c, cfg = this.cfg, tr = this.track, L = tr.length;
    if (cfg.ease) this.request(actions);
    else for (let i = 0; i < this.n; i++) { const b = N_ACT * i; c.steer[i] = actions[b]; c.pedal[i] = actions[b + 1]; }
    for (let k = 0; k < cfg.controlEvery; k++) {
      if (cfg.ease) this.easeControls();
      integrate(c, tr, cfg.dt, cfg.tyreWear, this.fuelBurn, cfg.slowSteps);
      walls(c, tr, cfg.damageScale, this.rng);
      if (cfg.collisions && this.K > 1) {
        const ev = collide(c, this.K, cfg.damageScale, this.rng, this.damageShare);
        for (const e of ev) { this.contact[e.i] += e.sev; this.contact[e.j] += e.sev; e.share = blame(tr, c, this.past, e); this.atFault[e.i] += e.sev * e.share; this.atFault[e.j] += e.sev * (1 - e.share);
          if (this.limits && e.sev > 0.5) { if (e.share >= CLEAR) this.limits.pushed(e.j); else if (1 - e.share >= CLEAR) this.limits.pushed(e.i); } }
        if (ev.length && cfg.stewards) this.stewards(ev);
      }
      for (let i = 0; i < this.n; i++) {
        let ds = c.s[i] - this.prevS[i];
        if (ds < -L / 2) ds += L; else if (ds > L / 2) ds -= L;
        if (c.active[i]) this.progress[i] += ds;
        this.prevS[i] = c.s[i];
      }
      this.t += cfg.dt;
    }
    if (this.past) this.past.record(c);
    if (this.limits) this.limits.update();
    if (cfg.dirtyAir) wake(c, this.K);
    this.raceLogic();
    return this.done;
  }

  // cfg.ease: a new request starts a ramp from where the control is now; holding the same request lets it finish.
  // c.steer and c.pedal are the eased values, equal to the request once the ramp is over (so at the next decision).
  request(actions) {
    const r = this.ramp ??= {to: new Float64Array(this.n * N_ACT), left: new Int32Array(this.n * N_ACT)};
    for (let q = 0; q < r.to.length; q++) if (q % N_ACT === 0 && !this.cfg.easeSteer) this.c.steer[q / N_ACT] = r.to[q] = actions[q]; else if (actions[q] !== r.to[q]) { r.to[q] = actions[q]; r.left[q] = this.cfg.ease * this.cfg.controlEvery; }
  }
  easeControls() {
    const {to, left} = this.ramp, c = this.c;
    for (let i = 0; i < this.n; i++) for (let j = 0; j < N_ACT; j++) {
      const q = i * N_ACT + j, a = j ? c.pedal : c.steer;
      if (left[q] > 0) { a[i] = left[q] === 1 ? to[q] : a[i] + (to[q] - a[i]) / left[q]; left[q]--; }
    }
  }

  raceLogic() {
    const c = this.c, cfg = this.cfg, L = this.track.length, t = this.t;
    let anyRunning = false;
    for (let i = 0; i < this.n; i++) {
      const g = this.group(i);
      if (c.dnf[i] && !this.dnfPrev[i]) { this.log(`${this.names[i]} OUT - race-ending damage`, g); this.dnfPrev[i] = 1; this.dnfReason[i] = 'damage'; this.dnfLap[i] = this.laps[i] + 1; this.note('retire', i, null, null, 'damage'); }
      const onTrack = c.active[i] && !this.finished[i];
      // laps
      const lapsNow = Math.max(Math.floor(this.progress[i] / L), 0);
      const crossed = onTrack && lapsNow > this.laps[i];
      if (crossed) {
        const lt = t - this.lapStart[i];
        this.lastLap[i] = lt;
        this.bestLap[i] = Number.isNaN(this.bestLap[i]) ? lt : Math.min(this.bestLap[i], lt);
        this.lapStart[i] = t; this.laps[i] = lapsNow;
      }
      // finish
      if (cfg.mode === 'laps') {
        if (onTrack && this.progress[i] >= this.total) {
          this.finishTime[i] = t - (this.progress[i] - this.total) / Math.max(c.speed(i), 1);
          this.finished[i] = 1; c.active[i] = 0;
          this.groupFirstFinish[g] = Math.min(this.groupFirstFinish[g], t);
          if (this.K > 1) this.note('finish', i);
        }
        if (this.running(i) && t > this.groupFirstFinish[g] + cfg.grace) { this.stopped[i] = 1; c.active[i] = 0; }
      } else if (t >= cfg.timeLimit && this.running(i)) { this.stopped[i] = 1; c.active[i] = 0; }
      // pit stops, decided when crossing the line
      if (crossed && cfg.pitstops && cfg.tyreWear > 0 && !this.finished[i] && c.active[i]) {
        const planned = this.stint[i] >= 2 ? -1 : this.pitLap[i][Math.min(this.stint[i], 1)];
        const need = c.punctF[i] + c.punctR[i] > 0 || c.dmgWing[i] > 0.4 || Math.max(c.wearF[i], c.wearR[i]) > 0.92;
        const remaining = cfg.mode === 'laps' ? this.plannedLaps - this.laps[i] : 99;
        if ((this.laps[i] === planned || need) && remaining > 0) this.enterPit(i);
      }
      if (this.inPit[i]) {
        this.pitTimer[i] -= cfg.dt * cfg.controlEvery;
        if (this.pitTimer[i] <= 0) this.exitPit(i);
      }
      // stuck / no progress
      if (this.progress[i] > this.bestProgress[i] + 3) { this.bestProgress[i] = this.progress[i]; this.bestProgressT[i] = t; }
      if (this.inPit[i]) this.bestProgressT[i] = t;
      if (cfg.rescue && c.active[i] && !this.inPit[i] && t - this.bestProgressT[i] > cfg.rescue) this.putBack(i);
      const timeout = this.K === 1 ? cfg.stuckTimeout : 3 * cfg.stuckTimeout;
      if (c.active[i] && !this.inPit[i] && t - this.bestProgressT[i] > timeout) {
        c.active[i] = 0;
        if (this.K === 1) { this.stopped[i] = 1; this.stuck[i] = 1; }
        else { c.dnf[i] = 1; this.dnfPrev[i] = 1; this.dnfReason[i] = 'stuck'; this.dnfLap[i] = this.laps[i] + 1; this.note('retire', i, null, null, 'stuck'); this.log(`${this.names[i]} retires - stuck`, g); }
      }
      if (this.timing && c.active[i]) {
        const b = Math.min(Math.floor(Math.max(this.progress[i], 0) / 25), this.firstCross[g].length - 1);
        if (b !== this.carBin[i]) {
          if (Number.isNaN(this.firstCross[g][b])) this.firstCross[g][b] = t;
          this.carBin[i] = b; this.carBinT[i] = t;
        }
      }
      if (this.running(i)) anyRunning = true;
    }
    if (!anyRunning || t >= this.timeCap) {
      for (let i = 0; i < this.n; i++) if (this.running(i)) { this.stopped[i] = 1; c.active[i] = 0; }
      this.done = true;
    }
  }

  // cfg.rescue: the car is stood on the centreline where it is along the lap, nose forward; other cars pass through it
  // for 2 s. Its cost is the time lost.
  putBack(i) {
    const c = this.c, tr = this.track, p = tr.pointAt(c.s[i]);
    c.x[i] = p.x; c.y[i] = p.y; c.yaw[i] = p.heading; c.seg[i] = p.i; c.d[i] = 0;
    c.vx[i] = c.vy[i] = c.r[i] = c.delta[i] = c.axf[i] = 0; c.reverse[i] = 0; c.revHold[i] = 0; c.ghost[i] = 2;
    this.bestProgress[i] = this.progress[i]; this.bestProgressT[i] = this.t; this.rescues[i]++;
    if (this.limits) this.limits.rescued(i);
  }

  enterPit(i) {
    const c = this.c, repair = c.dmgWing[i] > 0.05;
    this.inPit[i] = 1; c.active[i] = 0;
    this.pitTimer[i] = this.cfg.pitLoss + (repair ? 3 : 0);
    this.stint[i] = Math.min(this.stint[i] + 1, 2);
    c.compound[i] = this.stintCompound[i][this.stint[i]];
    this.used[i] |= 1 << c.compound[i];
    this.nStops[i]++;
    this.log(`${this.names[i]} pits for ${COMPOUNDS[c.compound[i]].name}s${repair ? ' and a new front wing' : ''}`, this.group(i));
  }

  exitPit(i) {
    const c = this.c, tr = this.track, sExit = 30;
    this.inPit[i] = 0;
    const p = tr.pointAt(sExit, -(tr.hw[tr.pointAt(sExit).i] - 2));
    c.x[i] = p.x; c.y[i] = p.y; c.yaw[i] = p.heading; c.seg[i] = p.i; c.s[i] = sExit;
    this.prevS[i] = sExit; this.progress[i] = this.laps[i] * tr.length + sExit;
    c.vx[i] = 22; c.vy[i] = 0; c.r[i] = 0; c.delta[i] = 0; c.axf[i] = 0;
    c.wearF[i] = c.wearR[i] = 0; c.tempF[i] = c.tempR[i] = T_BLANKET;
    c.punctF[i] = c.punctR[i] = 0; c.dmgWing[i] = 0; c.ghost[i] = 2; c.active[i] = 1;
  }

  stewards(events) {
    for (const {i, j, sev, share, sigI, sigJ} of events) {
      const fault = share >= CLEAR ? i : 1 - share >= CLEAR ? j : -1;
      if (sev < 3) continue;
      const key = i * 100000 + j;
      if (this.t - (this.incidentT.get(key) ?? -1e9) < 3) continue;
      this.incidentT.set(key, this.t);
      const g = this.group(i);
      if (fault < 0) { if (sev >= 5) { this.log(`Contact ${this.names[i]} / ${this.names[j]} - racing incident`, g); this.note('contact', i, j, +sev.toFixed(1)); } continue; }
      const victim = fault === i ? j : i, victimSig = fault === i ? sigJ : sigI, pen = victimSig ? 10 : 5;
      this.penalty[fault] += pen; this.nPenalties[fault]++;
      this.log(`${pen}s penalty ${this.names[fault]} - caused a collision with ${this.names[victim]}`, g);
      this.note('penalty', fault, victim, pen, 'collision');
    }
  }

  // Finishing position within each group, points, time and status. As in F1, a car is classified
  // (and can score points) only if it covered at least 90% of the race distance (laps races; of the
  // leader's distance in time races): running at the end is not enough, a car that retired near the end
  // can still be classified, and a race that nobody gets near the end of gives no points.
  classification() {
    const cfg = this.cfg, n = this.n, out = [];
    for (let i = 0; i < n; i++) {
      let pen = this.penalty[i];
      const compounds = [0, 1, 2].filter(k => this.used[i] & (1 << k)).length;
      if (cfg.mode === 'laps' && cfg.pitstops && cfg.tyreWear > 0 && this.K > 1 && compounds < 2 && !this.c.dnf[i]) pen += 30;
      const cls = this.finished[i] ? 0 : this.c.dnf[i] ? 2 : 1;
      const key = this.finished[i] ? this.finishTime[i] + pen : -(this.progress[i] - pen * 60);
      out.push({i, cls, key, penalty: pen, time: this.finishTime[i] + pen, dnf: !!this.c.dnf[i],
        finished: !!this.finished[i], progress: this.progress[i]});
    }
    for (let g0 = 0; g0 < n; g0 += this.K) {
      const group = out.slice(g0, g0 + this.K), lead = cfg.mode === 'laps' ? this.total : Math.max(...group.map(r => r.progress));
      let scored = 0;
      group.sort((a, b) => a.cls - b.cls || a.key - b.key).forEach((r, k) => {
        r.position = k + 1;
        r.classified = r.progress >= CLASSIFY * lead;
        r.points = r.classified && this.K >= 4 && scored < POINTS.length ? POINTS[scored++] : 0;
      });
    }
    return out;
  }

  // live running order of group g (car indices, leader first)
  order(g = 0) {
    const idx = Array.from({length: this.K}, (_, k) => g * this.K + k);
    const cls = i => this.finished[i] ? 0 : this.c.dnf[i] ? 2 : 1;
    const key = i => this.finished[i] ? this.finishTime[i] : -this.progress[i];
    return idx.sort((a, b) => cls(a) - cls(b) || key(a) - key(b));
  }
  gap(i) {
    if (!this.timing || this.carBin[i] < 0) return NaN;
    return this.carBinT[i] - this.firstCross[this.group(i)][this.carBin[i]];
  }
}
