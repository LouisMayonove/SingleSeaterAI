"""Genetics: what a driver's genome contains and how it is passed on.

A genome has three chromosomes:

* setup    - how the car is set up (wing angles, brake bias, suspension balance, camber)
* strategy - the race plan (number of stops, when to stop, which tyres)
* brain    - the weights of the driver's neural network

Every gene is stored as a number in [0, 1] and decoded to a physical value when the car is
built. Generation 0 is fully random. A child is made from two parents:

* crossover - each setup and strategy gene comes from one parent or the other; continuous setup
  genes are sometimes blended (somewhere around or between the two parents' values). Brain genes
  are inherited a whole neuron at a time (all its incoming weights and its bias together), so
  working "circuits" are not torn apart.
* mutation  - each gene has a small chance of a small nudge, and a rare chance of a completely
  new random value (a "macro mutation") so the population keeps exploring.
"""
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Gene:
    name: str
    chromosome: str
    low: float
    high: float
    label: str          # short human label
    effect: str         # what it does to the car or the race

    def decode(self, x):
        return self.low + (self.high - self.low) * np.asarray(x)


SETUP = (
    Gene("front_wing", "setup", 0.0, 1.0, "Front wing angle",
         "More front downforce: sharper turn-in, less understeer, a little more drag."),
    Gene("rear_wing", "setup", 0.0, 1.0, "Rear wing angle",
         "More rear downforce: traction and high-speed stability, but a lot more drag."),
    Gene("brake_bias", "setup", 0.50, 0.66, "Brake bias",
         "Share of braking on the front axle. Too far forward locks the fronts; too far back makes the rear nervous."),
    Gene("mech_balance", "setup", 0.0, 1.0, "Suspension balance",
         "0 = stiff rear (pointy, oversteers), 1 = soft rear (stable, understeers): rear grip from x1.00 to x1.16."),
    Gene("camber", "setup", 0.0, 1.0, "Camber",
         "More camber: up to 3% more grip, but the tyres run up to 30% hotter and wear up to 50% faster."),
)
STRATEGY = (
    Gene("stops", "strategy", 0.0, 1.0, "Stops", "Below 0.6 a one-stop race, above a two-stop race."),
    Gene("pit1", "strategy", 0.15, 0.85, "First stop", "When to make a stop, as a share of the race distance."),
    Gene("pit2", "strategy", 0.15, 0.85, "Second stop", "When to make the other stop (two-stoppers only)."),
    Gene("tyre1", "strategy", 0.0, 1.0, "Start tyre", "Soft, medium or hard for the first stint."),
    Gene("tyre2", "strategy", 0.0, 1.0, "Second tyre", "Compound fitted at the first stop."),
    Gene("tyre3", "strategy", 0.0, 1.0, "Third tyre", "Compound fitted at the second stop."),
)
GENES = SETUP + STRATEGY
N_GENES = len(GENES)
N_SETUP = len(SETUP)
GENE_NAMES = tuple(g.name for g in GENES)
IDX = {g.name: i for i, g in enumerate(GENES)}

# The baseline car: every setup gene in the middle, one stop M -> M (-> S unused)
DEFAULT_GENES = np.array([0.5, 0.5, 0.5, 0.5, 0.5, 0.0, 0.5, 0.5, 0.5, 0.5, 0.0])
assert len(DEFAULT_GENES) == N_GENES


@dataclass
class GeneticsConfig:
    blend_prob: float = 0.35      # chance a continuous setup gene is blended rather than copied
    blend_alpha: float = 0.15     # blending may land up to 15% outside the parents' range
    gene_mut_prob: float = 0.15   # per-gene chance of a small mutation
    gene_mut_sigma: float = 0.07
    macro_prob: float = 0.02      # per-gene chance of a brand-new random value
    weight_sigma: float = 0.03    # brain: gaussian noise on every weight
    weight_sigma_big: float = 0.12
    big_prob: float = 0.2         # chance a child gets the large weight mutation


def random_genes(n, rng):
    """Generation 0: completely random setups and strategies."""
    return rng.random((n, N_GENES)).astype(np.float32)


def neuron_map(layers):
    """For every brain parameter, the index of the neuron it belongs to (weights into it + its bias)."""
    ids = []
    base = 0
    for a, b in zip(layers[:-1], layers[1:]):
        ids.append(np.tile(np.arange(b), a) + base)   # W[i, o] stored row-major -> neuron o
        ids.append(np.arange(b) + base)               # bias of neuron o
        base += b
    return np.concatenate(ids), base


class Breeder:
    """Makes children from parents. Keeps a record of where each gene came from."""

    def __init__(self, layers, cfg=None, rng=None):
        self.cfg = cfg or GeneticsConfig()
        self.rng = rng or np.random.default_rng()
        self.neuron_of, self.n_neurons = neuron_map(layers)

    def child(self, brain_a, genes_a, brain_b=None, genes_b=None):
        """Return (brain, genes, info). info: per-gene source (0 = A, 1 = B, 2 = blend) and mutation flags."""
        c, rng = self.cfg, self.rng
        genes = genes_a.astype(np.float64).copy()
        source = np.zeros(N_GENES, dtype=int)
        brain = brain_a.copy()
        if brain_b is not None:
            pick_b = rng.random(N_GENES) < 0.5
            genes = np.where(pick_b, genes_b, genes)
            source = pick_b.astype(int)
            blend = (rng.random(N_GENES) < c.blend_prob) & (np.arange(N_GENES) < N_SETUP)
            if blend.any():
                u = rng.uniform(-c.blend_alpha, 1 + c.blend_alpha, N_GENES)
                mixed = genes_a + u * (genes_b - genes_a)
                genes = np.where(blend, mixed, genes)
                source = np.where(blend, 2, source)
            neuron_b = rng.random(self.n_neurons) < 0.5
            brain = np.where(neuron_b[self.neuron_of], brain_b, brain_a)
        small = rng.random(N_GENES) < c.gene_mut_prob
        macro = rng.random(N_GENES) < c.macro_prob
        genes = genes + small * rng.normal(0, c.gene_mut_sigma, N_GENES)
        genes = np.where(macro, rng.random(N_GENES), genes)
        genes = np.clip(genes, 0.0, 1.0)
        sigma = c.weight_sigma_big if rng.random() < c.big_prob else c.weight_sigma
        brain = (brain + rng.normal(0, sigma, brain.shape)).astype(np.float32)
        info = {"source": source, "mutated": (small | macro), "macro": macro, "sigma": sigma}
        return brain, genes.astype(np.float32), info


def describe(genes):
    """Decode a gene vector into readable physical values."""
    out = {g.name: float(g.decode(genes[i])) for i, g in enumerate(GENES)}
    return out
