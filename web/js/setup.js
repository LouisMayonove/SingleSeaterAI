// Car setup and race strategy: the numbers that describe a team's car and race plan.
//
//   setup    - how the car is set up (wing angles, brake bias, suspension balance, camber)
//   strategy - the race plan (number of stops, when to stop, which tyres)
// Every value is a number in [0, 1], decoded to a physical value when the car is built. Each team
// gets its own random setup when a run starts.

export const SETUP = [
  {name: 'front_wing', low: 0, high: 1, label: 'Front wing angle', unit: '%',
    effect: 'More front downforce: sharper turn-in, less understeer, a little more drag.'},
  {name: 'rear_wing', low: 0, high: 1, label: 'Rear wing angle', unit: '%',
    effect: 'More rear downforce: traction and high-speed stability, but much more drag (slower on the straights).'},
  {name: 'brake_bias', low: 0.50, high: 0.66, label: 'Brake bias', unit: '% front',
    effect: 'Share of braking on the front axle. Too far forward locks the fronts; too far back makes the rear nervous.'},
  {name: 'mech_balance', low: 0, high: 1, label: 'Suspension balance', unit: '',
    effect: '0 = stiff rear (pointy, oversteers), 1 = soft rear (stable, understeers): rear grip x1.00 to x1.16, front grip x1.08 to x0.92.'},
  {name: 'camber', low: 0, high: 1, label: 'Camber', unit: '',
    effect: 'More camber: up to 4% more grip (3% at half), but tyres run up to 15% hotter and wear up to 50% faster.'},
];
export const STRATEGY = [
  {name: 'stops', low: 0, high: 1, label: 'Stops', effect: 'Below 0.6 a one-stop race, above a two-stop race.'},
  {name: 'pit1', low: 0.15, high: 0.85, label: 'First stop', effect: 'When to stop, as a share of race distance.'},
  {name: 'pit2', low: 0.15, high: 0.85, label: 'Second stop', effect: 'When to make the other stop (two-stoppers).'},
  {name: 'tyre1', low: 0, high: 1, label: 'Start tyre', effect: 'Soft, medium or hard for the first stint.'},
  {name: 'tyre2', low: 0, high: 1, label: 'Second tyre', effect: 'Compound fitted at the first stop.'},
  {name: 'tyre3', low: 0, high: 1, label: 'Third tyre', effect: 'Compound fitted at the second stop.'},
];
export const GENES = [...SETUP.map(g => ({...g, chromosome: 'setup'})), ...STRATEGY.map(g => ({...g, chromosome: 'strategy'}))];
export const N_GENES = GENES.length;
export const N_SETUP = SETUP.length;
export const IDX = Object.fromEntries(GENES.map((g, i) => [g.name, i]));
export const decode = (gene, x) => gene.low + (gene.high - gene.low) * x;

// baseline car: every setup gene mid-range, a one-stop M -> M race
export const DEFAULT_GENES = Float32Array.from([0.5, 0.5, 0.5, 0.5, 0.5, 0.0, 0.5, 0.5, 0.5, 0.5, 0.0]);

export function randomGenes(rng) {
  const g = new Float32Array(N_GENES);
  for (let i = 0; i < N_GENES; i++) g[i] = rng.random();
  return g;
}

export function describe(genes) {
  return Object.fromEntries(GENES.map((g, i) => [g.name, decode(g, genes[i])]));
}
