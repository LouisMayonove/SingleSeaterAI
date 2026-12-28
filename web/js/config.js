// Physical constants, car specification, tyre compounds, race settings and teams.
// Numbers are ballpark F1 values, tuned to feel right rather than to match a real car.

export const G = 9.81;      // gravity (m/s^2)
export const RHO = 1.225;   // air density (kg/m^3)

export const CAR = Object.freeze({
  mass: 798.0,            // car + driver, without fuel (kg)
  iz: 1100.0,             // yaw inertia (kg m^2)
  a: 1.60,                // CG -> front axle (m)
  b: 2.00,                // CG -> rear axle (m)
  wheelbase: 3.60,
  hCg: 0.30,              // CG height, for longitudinal load transfer (m)
  length: 5.6,
  width: 2.0,
  power: 750e3,           // W
  maxDriveForce: 16000,
  maxBrakeForce: 52000,
  maxSteer: 0.42,         // rad at the wheels (24 deg: tightest turning circle about 8 m, so Monaco's 7.7 m hairpin is drivable on a wide line)
  steerRate: 2.2,         // rad/s steering actuator speed
  // Aero. Front and rear wing angles are per-car setup genes (0..1).
  clfBase: 1.4, clfRange: 1.0,     // front ClA 1.4 .. 2.4
  clrBase: 2.0, clrRange: 1.0,     // rear ClA 2.0 .. 3.0
  // rear wing drag: 0.9 (was 0.35) so that downforce is not free: on an ideal lap low wing wins at Monza and
  // Spa, full wing at Monaco and Zandvoort (setup check of 20 December, docs/experiments.md)
  cdaBase: 0.95, cdaFront: 0.15, cdaRear: 0.9,    // CdA 0.95 .. 2.0
  mu: 1.75,               // peak tyre friction coefficient
  rollingResist: 0.012,
  mfB: 14.0,              // magic formula stiffness, front
  mfBRear: 17.0,          // stiffer, wider rear tyres
  mfC: 1.45,
  rearGripRange: 0.16,    // suspension-balance gene: rear grip x1.00 .. x1.16, front grip x1.08 .. x0.92 (a trade, not a free gain)
  camberGrip: 0.04,       // camber gene c: grip x(1 + camberGrip (2c - c^2)): +3% at 0.5, +4% at 1 (less and less per step)
  camberHeat: 0.15,       // and tyres heat x(1 + camberHeat c)
});

// A car's own spec: the values of CAR it changes (power, mass, maxDriveForce, maxBrakeForce, maxSteer, mu, clfBase,
// clrBase, cdaBase, ...). The body (length, width, axle positions) is the same for every car: walls, contact and
// drawing use it as a constant. Without a spec a car is CAR.
const BODY = ['a', 'b', 'wheelbase', 'length', 'width'];
export function makeCar(spec = null) {
  if (!spec) return CAR;
  for (const k in spec) if (!(k in CAR) || BODY.includes(k) || !Number.isFinite(spec[k])) throw new Error(`bad car spec: ${k} = ${spec[k]}`);
  return Object.freeze({...CAR, ...spec});
}

export const COMPOUNDS = [
  // 21 December 2026: wider apart, so each has a real gain over a 5-lap race without stops: softs are about worn
  // out at the end (fastest early), hards stay near their best grip (slower but steady), mediums in between
  {name: 'soft', letter: 'S', grip: 1.000, wearRate: 1.30, tOpt: 95.0, color: '#e62832'},
  {name: 'medium', letter: 'M', grip: 0.965, wearRate: 0.60, tOpt: 100.0, color: '#fad228'},
  {name: 'hard', letter: 'H', grip: 0.940, wearRate: 0.28, tOpt: 105.0, color: '#f0f0f0'},
];
export const MEDIUM = 1;

// Physics steps a second. 60 since 20 December 2026 (was 120): laps within 0.1% of a 240 Hz reference, a sudden
// steer overshoots 9% more (docs/physics.md). Must be a multiple of the drivers' 20 decisions a second.
export const PHYSICS_HZ = 60;

export function raceConfig(overrides = {}) {
  return {
    mode: 'laps',          // 'laps': finish nLaps fastest; 'time': go furthest in timeLimit
    nLaps: 5,
    timeLimit: 300,        // s (hard cap in laps mode, race length in time mode)
    collisions: true,
    damageScale: 1.0,      // 0 = indestructible
    contactDamage: 'both', // damage from hitting another car: 'both' cars in full, or 'blame': each by its share of the blame (blame.js)
    dirtyAir: true,
    tyreWear: 1.0,         // wear multiplier (races are short, so wear is accelerated)
    fuelKg: 25,
    pitstops: true,
    pitLoss: 20,           // s lost for a stop
    stewards: true,
    trackLimits: true,     // measure what cars gain by leaving the track; with stewards, penalties for it (tracklimits.js)
    dt: 1 / PHYSICS_HZ,    // physics step
    controlEvery: PHYSICS_HZ / 20,   // drivers act every N physics steps (20 Hz)
    ease: 0,               // control steps a change of the steering or pedal request is spread over, in equal parts per
                           // physics step (2 = one decision of 0.1 s); 0: the request applies at once (experiments)
    easeSteer: true,       // with ease: false eases the pedal only
    rescue: 0,             // s without progress after which a car is put back on the centreline, standing (0: never)
    gridGap: 8,            // m between two places on the grid (two-by-two grids)
    grace: 45,             // s after a group's winner finishes before the cars still running are stopped
    slowSteps: 1,          // physics steps of a slow car are cut in this many (integrate in physics.js); the game uses 4
    stuckTimeout: 6,
    ...overrides,
  };
}

// The races the drivers run today: tyre wear (always on after the pre-season, 21 December 2026), no fuel or pit
// stops (raceConfig keeps them; training passes its own tyreWear). solo: one car alone on track, no collisions or dirty air (timed runs, qualifying, training).
export const drivingRace = ({solo = false, ...overrides} = {}) => raceConfig({fuelKg: 0, pitstops: false,
  ...(solo ? {collisions: false, dirtyAir: false} : {}), ...overrides});

// The game's races and practice, on top of drivingRace: steadier slow cars, and a car stuck for 3 s is put back.
export const GAME_RACE = Object.freeze({slowSteps: 4, rescue: 3});
// Races of the full car on real circuits (level 6), up to 4 cars: ramming hurts the one who rams, the field starts spread
// out, everyone may finish. For races only: practice keeps GAME_RACE, with damage to both (docs/engine-plan.md)
export const FULL_CAR_RACE = Object.freeze({...GAME_RACE, contactDamage: 'blame', gridGap: 20, grace: 1e9});

export const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];

// Team t's name and colour (team numbers past the list wrap round).
export const team = t => TEAMS[t % TEAMS.length];
export const TEAMS = [
  {name: 'Vortex', color: '#00a0ff'},
  {name: 'Apex', color: '#ff7800'},
  {name: 'Corsa', color: '#dc143c'},
  {name: 'Falco', color: '#00c878'},
  {name: 'Nimbus', color: '#a05aff'},
  {name: 'Strada', color: '#ffd700'},
  {name: 'Kestrel', color: '#00e6e6'},
  {name: 'Torque', color: '#ff5ab4'},
  {name: 'Zenith', color: '#aaaaaa'},
  {name: 'Brava', color: '#78dc28'},
];
