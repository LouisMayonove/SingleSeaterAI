// Genetics: what a driver's genome contains and how it is passed on.
//
// A genome has three chromosomes:
//   setup    - how the car is set up (wing angles, brake bias, suspension balance, camber)
//   strategy - the race plan (number of stops, when to stop, which tyres)
//   brain    - the weights of the driver's neural network
// Every setup/strategy gene is a number in [0, 1], decoded to a physical value when the car is
// built. Generation 0 is fully random. A child of two parents inherits each gene from one parent
// or the other (setup genes are sometimes blended), and its brain a whole neuron at a time.
// Mutation: small nudges, plus rare "macro" mutations to a brand-new random value.

export const SETUP = [
  {name: 'front_wing', low: 0, high: 1, label: 'Front wing angle', unit: '%',
    effect: 'More front downforce: sharper turn-in, less understeer, a little more drag.'},
  {name: 'rear_wing', low: 0, high: 1, label: 'Rear wing angle', unit: '%',
    effect: 'More rear downforce: traction and high-speed stability, but a lot more drag.'},
  {name: 'brake_bias', low: 0.50, high: 0.66, label: 'Brake bias', unit: '% front',
    effect: 'Share of braking on the front axle. Too far forward locks the fronts; too far back makes the rear nervous.'},
  {name: 'mech_balance', low: 0, high: 1, label: 'Suspension balance', unit: '',
    effect: '0 = stiff rear (pointy, oversteers), 1 = soft rear (stable, understeers): rear grip x1.00 to x1.16.'},
  {name: 'camber', low: 0, high: 1, label: 'Camber', unit: '',
    effect: 'More camber: up to 3% more grip, but tyres run up to 30% hotter and wear up to 50% faster.'},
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

export const GENETICS = {
  blendProb: 0.35,        // chance a setup gene is blended rather than copied from one parent
  blendAlpha: 0.15,       // blends may land up to 15% outside the parents' range
  geneMutProb: 0.15,      // per-gene chance of a small mutation
  geneMutSigma: 0.07,
  macroProb: 0.02,        // per-gene chance of a brand-new random value
  weightSigma: 0.03,      // brain: gaussian noise on every weight
  weightSigmaBig: 0.12,
  bigProb: 0.2,           // chance a child gets the large weight mutation
};

export function randomGenes(rng) {
  const g = new Float32Array(N_GENES);
  for (let i = 0; i < N_GENES; i++) g[i] = rng.random();
  return g;
}

// For every brain parameter: which neuron it belongs to (weights into it + its bias).
export function neuronMap(layers) {
  const ids = []; let base = 0;
  for (let l = 0; l < layers.length - 1; l++) {
    const a = layers[l], b = layers[l + 1];
    for (let i = 0; i < a; i++) for (let o = 0; o < b; o++) ids.push(base + o);
    for (let o = 0; o < b; o++) ids.push(base + o);
    base += b;
  }
  return {neuronOf: Int32Array.from(ids), nNeurons: base};
}

export class Breeder {
  constructor(layers, rng, cfg = GENETICS) {
    this.cfg = cfg; this.rng = rng;
    Object.assign(this, neuronMap(layers));
  }

  // Returns {brain, genes, info}. info.source per gene: 0 = parent A, 1 = parent B, 2 = blend.
  // scale multiplies the brain mutation size (teams that have stopped improving search further).
  // scale multiplies the weight noise; allowBig: false never gives the large weight mutation (for
  // boosted children and migrants, whose noise must not wreck a good brain)
  child(brainA, genesA, brainB = null, genesB = null, scale = 1, allowBig = true) {
    const c = this.cfg, rng = this.rng;
    const genes = Float32Array.from(genesA), source = new Uint8Array(N_GENES), mutated = new Uint8Array(N_GENES);
    let brain;
    if (brainB) {
      for (let i = 0; i < N_GENES; i++) {
        if (rng.random() < 0.5) { genes[i] = genesB[i]; source[i] = 1; }
        if (i < N_SETUP && rng.random() < c.blendProb) {
          const u = rng.uniform(-c.blendAlpha, 1 + c.blendAlpha);
          genes[i] = genesA[i] + u * (genesB[i] - genesA[i]); source[i] = 2;
        }
      }
      const fromB = new Uint8Array(this.nNeurons);
      for (let k = 0; k < this.nNeurons; k++) fromB[k] = rng.random() < 0.5 ? 1 : 0;
      brain = new Float32Array(brainA.length);
      for (let p = 0; p < brain.length; p++) brain[p] = fromB[this.neuronOf[p]] ? brainB[p] : brainA[p];
    } else brain = Float32Array.from(brainA);
    for (let i = 0; i < N_GENES; i++) {
      if (rng.random() < c.geneMutProb) { genes[i] += rng.normal(0, c.geneMutSigma); mutated[i] = 1; }
      if (rng.random() < c.macroProb) { genes[i] = rng.random(); mutated[i] = 2; }
      genes[i] = Math.min(1, Math.max(0, genes[i]));
    }
    const big = rng.random() < c.bigProb && allowBig && scale === 1;
    const sigma = scale * (big ? c.weightSigmaBig : c.weightSigma);
    for (let p = 0; p < brain.length; p++) brain[p] += rng.normal(0, sigma);
    return {brain, genes, info: {source, mutated, sigma}};
  }
}

export function describe(genes) {
  return Object.fromEntries(GENES.map((g, i) => [g.name, decode(g, genes[i])]));
}
