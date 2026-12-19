// The Live viewer's recorder (docs/ux.md): pause, go back, jump anywhere in what has been shown.
// A run is simulated as it is watched; the simulation is deterministic, so going back needs only a copy of
// the race now and then: every EVERY simulated seconds the race state is copied, and a jump restores the
// nearest copy before the target, then simulates forward to it (at most EVERY s, a few milliseconds).
// The race object itself is restored in place, so whatever holds it (the driver's view, the brain panel)
// keeps working.

export const EVERY = 5;

// A deep copy of plain data: typed arrays, arrays, Maps and objects (keeping their class); `keep` holds the
// objects shared rather than copied (the track, the settings).
export function copy(v, keep, memo = new Map()) {
  if (v === null || typeof v !== 'object' || keep.has(v)) return v;
  if (memo.has(v)) return memo.get(v);
  let out;
  if (ArrayBuffer.isView(v)) { out = v.slice(); memo.set(v, out); return out; }
  if (v instanceof Map) { out = new Map(); memo.set(v, out); for (const [k, x] of v) out.set(k, copy(x, keep, memo)); return out; }
  if (Array.isArray(v)) { out = new Array(v.length); memo.set(v, out); for (let i = 0; i < v.length; i++) out[i] = copy(v[i], keep, memo); return out; }
  out = Object.create(Object.getPrototypeOf(v)); memo.set(v, out);
  for (const k of Object.keys(v)) out[k] = copy(v[k], keep, memo);
  return out;
}

// dst takes src's state: typed arrays are filled in place, objects of the same class restored field by field,
// anything else replaced by a fresh copy (so the saved copy stays as it was).
export function restore(dst, src, keep) {
  for (const k of Object.keys(src)) {
    const a = dst[k], b = src[k];
    if (a === b) continue;
    if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b) && a.constructor === b.constructor && a.length === b.length) a.set(b);
    else if (a && b && typeof a === 'object' && !Array.isArray(a) && !(a instanceof Map) && !ArrayBuffer.isView(a) && !keep.has(a)
      && Object.getPrototypeOf(a) === Object.getPrototypeOf(b)) restore(a, b, keep);
    else dst[k] = copy(b, keep);
  }
}

// One recording: show = {race, drive, flying}; step() advances the show one control step (as when watching).
export class Tape {
  constructor(show, step) {
    this.show = show; this.step = step; this.frames = []; this.maxT = 0;
    this.keep = new Set([show.race.track, show.race.cfg]);
    this.save();
  }
  // after every step: copy the state every EVERY s, and remember how far the run has been simulated
  mark() {
    const t = this.show.race.t;
    if (t > this.maxT) this.maxT = t;
    if (t >= this.frames.length * EVERY - 1e-9) this.save();
  }
  save() {
    const {race, drive, flying} = this.show;
    this.frames.push({t: race.t, race: copy(race, this.keep),
      drive: {tick: drive.tick, obs: drive.obs.slice(), acts: drive.acts.slice(), times: drive.times.map(a => a.slice()), lapsSeen: drive.lapsSeen.slice()},
      flying: flying.slice()});
  }
  // go to simulated time t (clamped to what has been simulated); returns whether the state went backwards
  seek(t) {
    const s = this.show, r = s.race;
    t = Math.max(0, Math.min(t, this.maxT));
    let k = Math.min(this.frames.length - 1, Math.floor((t + 1e-9) / EVERY));
    while (k > 0 && this.frames[k].t > t + 1e-9) k--;
    const f = this.frames[k], back = t < r.t - 1e-9;
    if (back || f.t > r.t + 1e-9) {           // restore the nearest copy, unless simulating on from here is quicker
      restore(r, f.race, this.keep);
      const d = s.drive;
      d.tick = f.drive.tick; d.obs.set(f.drive.obs); d.acts.set(f.drive.acts); d.lapsSeen.set(f.drive.lapsSeen);
      d.times = f.drive.times.map(a => a.slice());
      s.flying.set(f.flying);
    }
    let guard = 0;
    while (r.t < t - 1e-9 && !r.done && guard++ < 100000) this.step();
    return back;
  }
}
