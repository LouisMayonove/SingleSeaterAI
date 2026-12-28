// The driver's inputs and outputs for people: the inputs in groups, each with its name, colour and explanation, their
// readable labels, a network's activity on one observation, and what its outputs mean in words.
import {OBS_LABELS, PREVIEW, SIDE_PREVIEW, N_OPP} from '../brain.js';

export const GROUPS = [
  {g: 'motion', name: 'Motion', color: '#e9e9ee', test: l => /^(speed|lateral_speed|yaw_rate|steer_angle|reverse_gear|last_)/.test(l),
    say: 'Speed, sliding and turning, the steering angle, whether the car is in reverse gear, and its last steering and pedal request.'},
  {g: 'where', name: 'Where the car is', color: '#7dd3fc', test: l => /^(track_offset|edge_|room_|surface|heading_)/.test(l),
    say: 'Where the car sits across the track, the room to the edge and to the wall on each side, the surface under each wheel, and its angle to the track.'},
  {g: 'ahead', name: 'Track ahead', color: '#2dd4bf', test: l => /^preview/.test(l),
    say: `Where the middle of the track is at ${PREVIEW.length} points ${PREVIEW[0]} to ${PREVIEW.at(-1)} m ahead.`},
  {g: 'sides', name: 'Edges, walls & run-off ahead', color: '#a3e635', test: l => /^ahead/.test(l),
    say: `On each side, ${SIDE_PREVIEW.join(', ')} m ahead: the distance to the track edge and to the wall, and the run-off surface in between.`},
  {g: 'tyres', name: 'Tyres', color: '#c084fc', test: l => /^(wear_|temp_|compound)/.test(l), say: 'Wear and temperature of the front and rear tyres, and which compound is fitted.'},
  {g: 'damage', name: 'Damage & air', color: '#fb923c', test: l => /^(dmg_|puncture|dirty_air|slipstream)/.test(l),
    say: 'Wing, floor and suspension damage, punctures, and whether the car is in another car\'s dirty air or slipstream.'},
  {g: 'rivals', name: 'Rivals', color: '#ff5ab4', test: l => /^opp/.test(l), say: `Where the ${N_OPP} nearest cars are, relative to this one, and how fast they are closing. In the timed run the driver is alone.`},
  {g: 'race', name: 'Race', color: '#94a3b8', test: l => /^(race_progress|laps_to_pit)/.test(l), say: 'How far through the race, and laps until the planned pit stop.'},
  {g: 'setup', name: 'Car setup', color: '#64748b', test: l => /^setup_/.test(l), say: 'This team\'s wing angles, brake bias, suspension balance and camber. They stay the same all race.'},
  {g: 'corners', name: 'Corners ahead', color: '#f5c518', test: l => /^corner/.test(l), say: 'How tight the tightest corner is in each of four stretches ahead.'},
];
export const groupOf = OBS_LABELS.map(l => GROUPS.find(G => G.test(l)) ?? GROUPS[0]);
export const OUTS = ['Steer', 'Pedal'];
export const nice = l => l.replace(/^preview(\d+)_x$/, 'line $1 m ahead, forward').replace(/^preview(\d+)_y$/, 'line $1 m ahead, sideways')
  .replace(/^ahead(\d+)_(\w+)_(left|right)$/, '$2 $3, $1 m ahead').replace(/^room_/, 'wall ').replace(/^opp(\d)_(\w+)$/, (_, k, f) => `rival ${+k + 1} ${({x: 'ahead', y: 'beside', vx: 'closing', vy: 'sideways speed', present: 'present'})[f]}`)
  .replace(/^corner(\d+)_(\d+)$/, 'tightest corner $1–$2 m ahead').replace(/^setup_/, 'setup: ').replace(/_/g, ' ');

// The driver's network on one observation: inputs (normalised as the network sees them), hidden
// layers (tanh) and the two outputs (steering, pedal; clipped to -1..1 when applied).
export function activations(ppo, raw) {
  const x = ppo.norm.apply(raw, new Float64Array(raw.length), 0, 0), net = ppo.pi;
  net.forward(x);
  return net.acts.map((a, l) => l === net.acts.length - 1 ? a.map(v => Math.max(-1, Math.min(1, v))) : Float64Array.from(a));
}

export function fitCanvas(cv) {
  const dpr = window.devicePixelRatio || 1, w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  return dpr;
}

// What the outputs mean, in a few words: [steer (-1 right .. 1 left), pedal (-1 brake .. 1 throttle)]
export function sayOutputs(out) {
  const [s, p] = out;
  const pedal = p > 0.6 ? 'Full throttle' : p > 0.15 ? 'On the throttle' : p < -0.6 ? 'Braking hard' : p < -0.15 ? 'Braking' : 'Coasting';
  const steer = s > 0.5 ? 'turning hard left' : s > 0.12 ? 'turning left' : s < -0.5 ? 'turning hard right' : s < -0.12 ? 'turning right' : 'straight on';
  return `${pedal}, ${steer}`;
}
