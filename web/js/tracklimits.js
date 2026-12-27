// Leaving the track (all four wheels beyond the kerb) and what a car gains by it.
// * Time: judged MARGIN m after it is back, over the stretch and MARGIN m on both sides, against passes of the same
//   stretch on the track in the same race. It gained only what it was faster than both its own best pass and the
//   field's median one. CUT s or more: a penalty. Less, but more than SLIGHT: a warning, and a penalty from the fourth on.
//   Without two such passes to compare with (early in a race) time is not judged.
// * Places: a car it passed on the way must be let by again within GIVE_BACK s, or there is a penalty.
// Not judged: a car pushed off by another one to blame (blame.js), or put back on the track by the rescue rule.
// (An estimate from the car's ideal lap was tried first: most of its penalties went to cars that had lost time.)
export const CUT = 0.5, SLIGHT = 0.1, WARNINGS = 3, GIVE_BACK = 5, LIMIT_PENALTY = 5;   // s, s, number, s, s
const PUSHED = 1.5;            // s; leaving the track this soon after a push is the other car's doing
const BIN = 20, MARGIN = 60;   // m between two time marks; m added on both sides of a stretch
const START = 300;             // m; passes from before this point of the race do not count (standing start)
const LAPS = 4;                // laps of time marks kept

export class TrackLimits {
  constructor(race) {
    const n = race.n, z = () => new Float64Array(n);
    this.race = race;
    this.off = new Uint8Array(n); this.excused = new Uint8Array(n); this.p0 = z(); this.ahead = Array(n).fill(null);
    this.pushedT = z().fill(-1e9);
    this.perLap = Math.max(1, Math.round(race.track.length / BIN)); this.bin = race.track.length / this.perLap;
    this.size = this.perLap * LAPS;
    this.marks = null;                                    // made when a car first moves: when each car passed each bin...
    this.last = new Int32Array(n).fill(-1);               // ...the last bin it passed
    this.dirty = new Int32Array(n);                       // steps off the track and rescues so far
    this.pending = [];                                    // stretches to judge: {i, a, b (bins)}
    this.owed = [];                                       // places to give back: {i, j, rescues, until}
    this.count = new Int32Array(n); this.gained = z(); this.warnings = new Int32Array(n); this.passes = new Int32Array(n);
  }
  pushed(i) { this.pushedT[i] = this.race.t; }
  rescued(i) { this.excused[i] = 1; this.dirty[i]++; this.pending = this.pending.filter(q => q.i !== i); }
  racing(i) { const r = this.race; return r.running(i) && r.c.active[i] && !r.inPit[i]; }

  update() {
    const r = this.race, c = r.c, t = r.t;
    for (let i = 0; i < r.n; i++) {
      if (!this.racing(i)) { this.off[i] = 0; if (r.inPit[i]) this.dirty[i]++; continue; }
      if (c.offtrack[i]) { this.dirty[i]++; if (!this.off[i]) this.leave(i, t); }
      else if (this.off[i]) this.rejoin(i, t);
      if (r.K > 1) this.mark(i, t);
    }
    if (this.pending.length) this.pending = this.pending.filter(q => this.last[q.i] < q.b || (this.judge(q), false));
    if (this.owed.length) this.owed = this.owed.filter(o => this.check(o, t));
  }
  mark(i, t) {
    const k = Math.floor(this.race.progress[i] / this.bin), n = this.race.n;
    if (k <= this.last[i]) return;
    this.marks ??= {t: new Float64Array(n * this.size), dirty: new Int32Array(n * this.size)};
    for (let q = Math.max(this.last[i] + 1, k - 3); q <= k; q++) { const o = i * this.size + q % this.size; this.marks.t[o] = t; this.marks.dirty[o] = this.dirty[i]; }
    this.last[i] = k;
  }
  // s car i took from bin a to bin b; NaN if that is no longer, or not yet, known, or (clean) it left the track there
  pass(i, a, b, clean) {
    if (a < 0 || b > this.last[i] || a <= this.last[i] - this.size) return NaN;
    const m = this.marks, o = i * this.size, x = o + a % this.size, y = o + b % this.size;
    return clean && m.dirty[x] !== m.dirty[y] ? NaN : m.t[y] - m.t[x];
  }
  leave(i, t) {
    const r = this.race, g0 = r.group(i) * r.K, open = this.pending.findIndex(q => q.i === i);
    this.off[i] = 1; this.p0[i] = r.progress[i]; this.excused[i] = t - this.pushedT[i] < PUSHED ? 1 : 0;
    if (open >= 0) { this.p0[i] = this.pending[open].p0; this.pending.splice(open, 1); }      // off again at once: one stretch
    this.ahead[i] = [];
    for (let j = g0; j < g0 + r.K; j++) if (j !== i && this.racing(j) && r.progress[j] > r.progress[i]) this.ahead[i].push([j, r.rescues[j]]);
  }
  rejoin(i, t) {
    const r = this.race, m = Math.ceil(MARGIN / this.bin);
    this.off[i] = 0;
    if (this.excused[i]) return;
    this.count[i]++;
    if (r.K > 1) this.pending.push({i, p0: this.p0[i], a: Math.floor(this.p0[i] / this.bin) - m, b: Math.ceil(r.progress[i] / this.bin) + m});
    // cars passed off the track: not those that stopped, left the track or were put back themselves
    for (const [j, rescues] of this.ahead[i]) if (this.racing(j) && r.progress[j] < r.progress[i] && r.rescues[j] === rescues && !this.off[j] && r.c.speed(j) > 0.5 * r.c.speed(i)) this.owed.push({i, j, rescues, until: t + GIVE_BACK});
  }
  // s gained over the stretch, or NaN without passes to compare with
  gain({i, a, b}) {
    const r = this.race, g0 = r.group(i) * r.K, all = [];
    let own = Infinity;
    for (let j = g0; j < g0 + r.K; j++) for (let l = -LAPS; l <= LAPS; l++) {
      const x = a + l * this.perLap;
      if ((j === i && !l) || x * this.bin < START) continue;
      const t = this.pass(j, x, b + l * this.perLap, true);
      if (t > 0) { all.push(t); if (j === i) own = Math.min(own, t); }
    }
    if (all.length < 2) return NaN;
    all.sort((x, y) => x - y);
    return Math.min(own, all[(all.length - 1) >> 1]) - this.pass(i, a, b, false);
  }
  judge(q) {
    const r = this.race, i = q.i, gain = this.gain(q);
    if (!(gain > SLIGHT)) return;
    this.gained[i] += gain;
    if (gain >= CUT) this.penalty(i, null, 'cut', `gained ${gain.toFixed(1)} s off the track`);
    else if (++this.warnings[i] > WARNINGS) this.penalty(i, null, 'limits', 'track limits');
    else if (r.cfg.stewards) r.log(`${r.names[i]} - track limits, warning ${this.warnings[i]} of ${WARNINGS}`, r.group(i));
  }
  // a place to give back: true while still open
  check(o, t) {
    const r = this.race, {i, j} = o;
    if (!this.racing(i) || !this.racing(j) || r.rescues[j] !== o.rescues || r.progress[j] > r.progress[i]) return false;
    if (t < o.until) return true;
    this.passes[i]++; this.penalty(i, j, 'pass', `passed ${r.names[j]} off the track`);
    return false;
  }
  penalty(i, j, reason, say) {
    const r = this.race;
    if (!r.cfg.stewards) return;
    r.penalty[i] += LIMIT_PENALTY; r.nPenalties[i]++;
    r.log(`${LIMIT_PENALTY}s penalty ${r.names[i]} - ${say}`, r.group(i));
    r.note('penalty', i, j, LIMIT_PENALTY, reason);
  }
}
