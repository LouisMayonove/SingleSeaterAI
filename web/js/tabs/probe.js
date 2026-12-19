// Discovered personalities: every team's driver is put in the same situations (the same car position,
// speed and track ahead), and what its network decides there is measured. Traits are read from those
// decisions and compared with the rest of the field, so a team's character comes from what it learned,
// not from a script. Used by the Teams page and the brain panel of the Live tab (docs/ux.md).
//
// Reads the backend's driver inputs (brain.js) and networks (rl/ppo.js) without changing them: a situation is
// a one-car race with the car placed by hand, observed once; each team's network then decides on that
// observation, with its own car setup patched into the setup inputs.
import {Race} from '../race.js';
import {timedRunConfig} from '../rl/rollout.js';
import {OBS_LABELS, OBS_SIZE, N_ACT, observe} from '../brain.js';
import {greedyAction} from '../rl/ppo.js';
import {N_SETUP, DEFAULT_GENES} from '../setup.js';
import {speedProfile} from '../limits.js';
import {walls} from '../physics.js';

const SETUP_AT = OBS_LABELS.findIndex(l => l.startsWith('setup_'));
const KMH = v => Math.round(v * 3.6);

// The tracks the test runs on: three real circuits of different kinds when they exist, else the first three.
export function probeTracks(circuitList) {
  const all = circuitList().map(c => c.key), want = ['monza', 'silverstone', 'monaco'];
  const picked = want.map(w => all.find(k => k.includes(w))).filter(Boolean);
  return (picked.length === 3 ? picked : all.slice(0, 3));
}

// The landmarks of a track the situations are placed from: the apex of its slowest corner, the corner's
// direction, the fastest point (the middle of the longest straight).
function landmarks(tr) {
  const v = tr.vmax ??= speedProfile(tr);
  let apex = 0, fast = 0;
  for (let j = 1; j < tr.n; j++) { if (v[j] < v[apex]) apex = j; if (v[j] > v[fast]) fast = j; }
  return {apex: tr.cum[apex], vApex: v[apex], turn: Math.sign(tr.curv[apex]) || 1, fast: tr.cum[fast], hw: tr.hw[fast]};
}

// One car on track `tr`, placed at distance s along the lap, d metres left of the centreline (negative: right),
// at speed v (m/s), pointing along the track. Returns its observation (with neutral setup inputs).
function observeAt(tr, s, d, v) {
  const L = tr.length; s = ((s % L) + L) % L;
  const race = new Race(tr, 1, 1, timedRunConfig(), {genes: [DEFAULT_GENES], seed: 1, startFrac: (s + 12) / L});
  const c = race.c, p = tr.pointAt(s, d);
  c.x[0] = p.x; c.y[0] = p.y; c.yaw[0] = p.heading; c.vx[0] = v; c.vy[0] = 0; c.r[0] = 0; c.delta[0] = 0;
  walls(c, tr, 0, race.rng);
  return {obs: Float32Array.from(observe(race)), race};
}

// The situations, each placed on a track from its landmarks. `brake` sweeps the distance before the slowest
// corner to find where a driver starts braking; the others are single moments.
export const SITUATIONS = [
  {id: 'brake', name: 'Braking zone', say: lm => `130 m before the slowest corner, at 270 km/h, in the middle of the track`,
    at: lm => ({s: lm.apex - 130, d: 0, v: 75})},
  {id: 'entry', name: 'Turn-in', say: lm => `30 m before the apex of the slowest corner, at ${KMH(lm.vApex * 1.3)} km/h, in the middle of the track`,
    at: lm => ({s: lm.apex - 30, d: 0, v: lm.vApex * 1.3})},
  {id: 'apex', name: 'Slowest corner', say: lm => `At the apex, at the fastest speed the car could carry there (${KMH(lm.vApex)} km/h)`,
    at: lm => ({s: lm.apex, d: 0, v: lm.vApex})},
  {id: 'exit', name: 'Corner exit', say: lm => `25 m past the apex, a little faster (${KMH(lm.vApex * 1.15)} km/h)`,
    at: lm => ({s: lm.apex + 25, d: 0, v: lm.vApex * 1.15})},
  {id: 'wall', name: 'Close to the wall', say: lm => `On the fastest straight at 200 km/h, 1.5 m from the left edge`,
    at: lm => ({s: lm.fast, d: lm.hw - 1.5, v: 55})},
  {id: 'straight', name: 'Long straight', say: lm => `In the middle of the fastest straight at 150 km/h`,
    at: lm => ({s: lm.fast, d: 0, v: 42})},
];
const BRAKE_SWEEP = [330, 260, 200, 150, 110, 80, 55, 35];

// Observations of every situation on a track, computed once per track.
const cache = new Map();
function situationsOn(tr) {
  let hit = cache.get(tr.key);
  if (hit) return hit;
  const lm = landmarks(tr);
  hit = {lm, at: {}, sweep: BRAKE_SWEEP.map(m => observeAt(tr, lm.apex - m, 0, 75).obs),
    wallR: observeAt(tr, lm.fast, -(lm.hw - 1.5), 55).obs};
  for (const S of SITUATIONS) { const p = S.at(lm); hit.at[S.id] = observeAt(tr, p.s, p.d, p.v); }
  cache.set(tr.key, hit);
  return hit;
}

// A team's decision on an observation: [steer (-1 right .. 1 left), pedal (-1 brake .. 1 throttle), reverse].
const _o = new Float32Array(OBS_SIZE), _a = new Float32Array(N_ACT);
export function decide(ppo, genes, obs) {
  _o.set(obs);
  for (let g = 0; g < N_SETUP; g++) _o[SETUP_AT + g] = genes[g] - 0.5;
  greedyAction(ppo, _o, 0, _a, 0);
  return Array.from(_a);
}
// the observation a team sees in a situation (its own setup inputs patched in), for drawing its network
export function obsFor(genes, obs) {
  const o = Float32Array.from(obs);
  for (let g = 0; g < N_SETUP; g++) o[SETUP_AT + g] = genes[g] - 0.5;
  return o;
}
export function situation(tr, id) { const s = situationsOn(tr); return {...s.at[id], lm: s.lm}; }

// The traits, each a number per team (higher = the first word). `words`: [high, low].
export const TRAITS = [
  {id: 'brakePoint', name: 'Braking point', unit: 'm', words: ['Early braker', 'Late braker'],
    say: 'How far before the slowest corner it starts braking, coming in at 270 km/h'},
  {id: 'exit', name: 'Exit throttle', unit: '%', words: ['Hard on the throttle', 'Patient on exits'],
    say: 'Pedal just after the apex: full throttle is 100%, full brake −100%'},
  {id: 'apexPedal', name: 'Corner commitment', unit: '%', words: ['Commits in corners', 'Cautious mid-corner'],
    say: 'Pedal at the apex of the slowest corner, at the speed the car can carry there'},
  {id: 'wall', name: 'Wall margin', unit: '%', words: ['Keeps off the walls', 'Uses every centimetre'],
    say: 'How hard it steers away when it finds itself 1.5 m from the edge on a straight'},
  {id: 'turnIn', name: 'Steering', unit: '%', words: ['Sharp turn-in', 'Smooth steering'],
    say: 'How much it steers into the slowest corner 30 m before the apex'},
];

// Every trait of one team, averaged over the test tracks.
export function traitsOf(ppo, genes, tracks) {
  const sum = Object.fromEntries(TRAITS.map(t => [t.id, 0]));
  for (const tr of tracks) {
    const s = situationsOn(tr);
    // braking point: the furthest distance of the sweep where it already brakes (pedal below -0.2); 0 if never
    let bp = 0;
    for (let k = 0; k < BRAKE_SWEEP.length; k++) if (decide(ppo, genes, s.sweep[k])[1] < -0.2) { bp = BRAKE_SWEEP[k]; break; }
    sum.brakePoint += bp;
    sum.exit += 100 * decide(ppo, genes, s.at.exit.obs)[1];
    const apex = decide(ppo, genes, s.at.apex.obs);
    sum.apexPedal += 100 * apex[1];
    sum.turnIn += 100 * s.lm.turn * decide(ppo, genes, s.at.entry.obs)[0];
    // away from the wall: right (negative) when near the left edge, left when near the right one
    sum.wall += 100 * (-decide(ppo, genes, s.at.wall.obs)[0] + decide(ppo, genes, s.wallR)[0]) / 2;
  }
  for (const k in sum) sum[k] /= tracks.length;
  return sum;
}

// Every team's traits now: {teamId: {trait: value}}.
export function measure(teams, tracks) {
  return Object.fromEntries(teams.map(t => [t.id, traitsOf(t.ppo, t.genes, tracks)]));
}
// Smooths the measures over the last rounds (about ten), so a personality settles instead of flickering:
// avg {teamId: {trait: value}} (kept by the caller) is updated in place with `now` and returned.
export function smooth(avg, now, rate = 0.15) {
  for (const [id, v] of Object.entries(now)) {
    const a = avg[id];
    if (!a) { avg[id] = {...v}; continue; }
    for (const k in v) a[k] = a[k] == null ? v[k] : a[k] + rate * (v[k] - a[k]);
  }
  return avg;
}

// The field's traits from values {teamId: {trait: value}} (measure() or smooth()): {values, words: {teamId:
// [word, ...]}, z: {teamId: {trait: z}}}. A team that has not completed a lap yet is "still learning"; the others
// get the one or two traits where they stand furthest from the field (at least 0.8 standard deviations), or
// "all-rounder".
export function fieldTraits(teams, values) {
  const words = {}, z = {};
  const ref = teams.filter(t => t.firstLap).length >= 3 ? teams.filter(t => t.firstLap) : teams;
  for (const T of TRAITS) {
    const xs = ref.map(t => values[t.id][T.id]), m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length) || 1;
    for (const t of teams) (z[t.id] ??= {})[T.id] = (values[t.id][T.id] - m) / sd;
  }
  for (const t of teams) {
    if (!t.firstLap) { words[t.id] = ['Still learning to drive']; continue; }
    const top = TRAITS.map(T => ({T, v: z[t.id][T.id]})).filter(x => Math.abs(x.v) >= 0.8).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 2);
    words[t.id] = top.length ? top.map(x => x.T.words[x.v > 0 ? 0 : 1]) : ['All-rounder'];
  }
  return {values, words, z};
}
