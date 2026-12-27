// What the player can own: car parts and driver upgrades, each a ladder of levels from the starter (0) up to the
// F1-like car and the full driver. Only numbers: prices and rebalancing belong here, not in the physics.

import {makeCar} from './config.js';
import {OBS_LABELS, ALL_LABELS} from './brain.js';

// Level 5 is the final car: brakes past the tyres' limit, steering for the tightest corners. The starter barely brakes
// (157 m from 100 km/h) or turns (60 m radius; by level 60, 40, 28, 19, 13, 8 m): steering opens tracks.
export const CAR_PARTS = {
  engine: [90, 150, 250, 400, 580, 750].map((kw, i) => ({power: kw * 1e3, maxDriveForce: [5000, 7000, 9500, 12000, 14000, 16000][i]})),
  tyres: [1.0, 1.15, 1.3, 1.45, 1.6, 1.75].map(mu => ({mu})),
  // share of the full car's wings; without wings the car still has its body's drag
  aero: [0, 0.2, 0.4, 0.6, 0.8, 1].map(f => ({clfBase: 1.4 * f, clfRange: f, clrBase: 2 * f, clrRange: f, cdaBase: 0.75 + 0.2 * f, cdaFront: 0.15 * f, cdaRear: 0.9 * f})),
  brakes: [3, 5, 7.5, 11, 18, 52].map(kn => ({maxBrakeForce: kn * 1e3})),
  steering: [0.06, 0.09, 0.13, 0.19, 0.28, 0.42].map(maxSteer => ({maxSteer})),
  weight: [1200, 1110, 1030, 950, 870, 798].map(mass => ({mass, iz: 1100 * mass / 798})),
};
export const carFor = levels => makeCar(Object.assign({}, ...Object.entries(CAR_PARTS).map(([k, l]) => l[levels?.[k] ?? 0])));
export const evenCar = l => Object.fromEntries(Object.keys(CAR_PARTS).map(k => [k, l]));

const seen = l => OBS_LABELS.filter(x => l.some(p => p instanceof RegExp ? p.test(x) : p === x));
export const SENSORS = {
  basic: seen(['speed', 'steer_angle', 'track_offset', 'heading_sin', 'last_steer', 'last_pedal', 'reverse_gear']),
  road: seen([/^preview(10|20|35|55|80|110)_y$/, 'corner0_50', 'corner50_100', 'corner100_175']),
  balance: seen(['lateral_speed', 'yaw_rate', 'heading_cos', /^(edge|room)_/, /^surface_/]),
  far: seen([/^preview/, /^corner/, /^ahead/]),
  condition: [...seen([/^wear_/, /^temp_/, 'compound', /^dmg_/, 'puncture', /^setup_/]), ...ALL_LABELS.filter(l => l.startsWith('car_'))],
  radar: seen([/^opp/, 'dirty_air', 'slipstream']),
  memory: ALL_LABELS.filter(l => /_ago\d$/.test(l)),
};
export const inputsFor = packs => [...new Set(packs.flatMap(p => { if (!SENSORS[p]) throw new Error(`unknown sensors ${p}`); return SENSORS[p]; }))];
