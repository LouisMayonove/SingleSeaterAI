// Who caused a contact between two cars: each one's share of the blame, 0 to 1, the two adding up to 1.
// Judged along the track, not from the cars' full speeds: who was moving sideways towards the other, who was
// arriving from behind, and who changed line in the last second.
export const PAST = 20;             // control steps looked back (1 s)
export const CLEAR = 0.65;          // the stewards blame one car from this share on; below, a racing incident
const LINE = 1.6, LENGTH = 5.6;     // m; closer sideways than LINE, two cars are in each other's way; a car's length
const LATE = 0.7;                   // s; an overlap gained later than this from behind is a late dive
const STEP = 0.05;                  // s between two records

// Where every car was over the last second: distance along the lap and offset from the centreline.
export class Past {
  constructor(n) { this.n = n; this.k = 0; this.s = new Float64Array(n * PAST); this.d = new Float64Array(n * PAST); }
  record(c) {
    const o = (this.k++ % PAST) * this.n;
    for (let i = 0; i < this.n; i++) { this.s[o + i] = c.s[i]; this.d[o + i] = c.d[i]; }
  }
  // How many records back both cars drove without a jump (put back on the track, pit stop, a grid just formed)
  reach(i, j, L) {
    let q = 0;
    for (const last = Math.min(this.k, PAST); q + 1 < last; q++) if (this.jump(i, q, L) || this.jump(j, q, L)) break;
    return Math.min(q, this.k - 1);
  }
  jump(i, q, L) {
    const a = this.at(q) + i, b = this.at(q + 1) + i;
    return Math.abs(wrap(this.s[a] - this.s[b], L)) > 8 || Math.abs(this.d[a] - this.d[b]) > 2;
  }
  at(q) { return ((this.k - 1 - q) % PAST) * this.n; }   // where the record q steps back starts
}
const wrap = (x, L) => x > L / 2 ? x - L : x < -L / 2 ? x + L : x;

// e: the contact {i, j, nx, ny (unit vector from i to j), vix, viy, vjx, vjy (velocities before it)}.
// Returns car i's share; car j has the rest.
export function blame(track, c, past, e) {
  const {i, j} = e, L = track.length, a = c.seg[i], b = c.seg[j];
  const si = e.vix * track.tx[a] + e.viy * track.ty[a], sj = e.vjx * track.tx[b] + e.vjy * track.ty[b];   // speeds along the track
  const li = e.vix * track.nx[a] + e.viy * track.ny[a], lj = e.vjx * track.nx[b] + e.vjy * track.ny[b];   // and across it (left +)
  const along = Math.abs(e.nx * track.tx[a] + e.ny * track.ty[a]), across = e.nx * track.nx[a] + e.ny * track.ny[a];
  const ds = wrap(c.s[j] - c.s[i], L), rearIsI = ds >= 0;
  // moving sideways into the other car
  let wi = Math.max(0, li * across), wj = Math.max(0, -lj * across);
  // running into the car ahead
  const push = Math.max(0, rearIsI ? si - sj : sj - si) * along, q = past.reach(i, j, L);
  let shareI = rearIsI ? 1 : 0;
  if (q > 0) {
    const o = past.at(q), di = past.d[o + i], dj = past.d[o + j], side = Math.sign(dj - di), gap = Math.abs(dj - di);
    // not in each other's way a second ago: the car, or cars, that changed line answer for it
    const mi = Math.max(0, (c.d[i] - di) * side), mj = Math.max(0, (dj - c.d[j]) * side);
    if (gap > LINE && mi + mj > 0.3) shareI = mi / (mi + mj);
    // a late dive: the car behind was not alongside a moment ago and is only partly alongside now. It answers for half of
    // the other's move, and for at least half of its own speed
    const m = past.at(Math.min(q, Math.round(LATE / STEP))), before = Math.abs(wrap(past.s[m + j] - past.s[m + i], L));
    if (before > LENGTH && Math.abs(ds) > 1.5 && Math.abs(ds) < 4 && (rearIsI ? si - sj : sj - si) > 3) {
      if (rearIsI) { wi += wj / 2; wj /= 2; shareI = Math.max(shareI, 0.5); } else { wj += wi / 2; wi /= 2; shareI = Math.min(shareI, 0.5); }
    }
  }
  wi += push * shareI; wj += push * (1 - shareI);
  return wi + wj > 1e-6 ? wi / (wi + wj) : 0.5;
}
