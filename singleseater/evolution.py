"""Neuroevolution of racing drivers.

The population is split into teams (islands). Each team evolves on its own - selection,
crossover and mutation only happen inside a team - with an occasional migrant from another
team. That keeps several distinct lineages (driving styles, car setups, pit strategies)
alive instead of the whole population converging on one solution.

Every driver has a genome (see genetics.py): a car setup, a race strategy and a brain. Generation 0
is completely random. Each generation the best of every team survive unchanged ("elites"), and the
rest of the team is refilled with children of two parents chosen by tournament: their genes are
crossed over and mutated. Every driver gets an id and its parents' ids, so family trees can be
traced (lineage.jsonl).

Training follows a curriculum:

1. drive - every car alone on track (ghosts), no tyre wear: learn to drive fast and not crash.
2. stint - longer runs with tyre wear: learn to look after the tyres.
3. race  - full races, 2 drivers from every team per grid: dirty air, collisions, damage
           (ramped up gradually), stewards, pit stops. Fitness is championship points.
"""
import json
import time
from dataclasses import dataclass, asdict, field
from pathlib import Path

import numpy as np

from .bots import Autopilot
from .brain import LAYERS, N_PARAMS, Policy, init_params, observe
from .config import RaceConfig, TEAMS
from .genetics import Breeder, GeneticsConfig, GENES, IDX, N_GENES, N_SETUP, SETUP, random_genes
from .race import Race
from .track import Track

STAGES = ("drive", "stint", "race")


@dataclass
class TrainConfig:
    teams: int = 10
    per_team: int = 20
    elite: int = 3
    tournament: int = 3
    crossover: float = 0.7         # share of children with two parents (the rest are mutated clones)
    genetics: GeneticsConfig = field(default_factory=GeneticsConfig)
    migration_every: int = 15
    migration_prob: float = 0.3
    track_pool: int = 12           # training tracks (seeds 1000..); watch on unseen tracks
    drive_time: float = 75.0
    stint_time: float = 200.0
    race_laps: int = 5
    races_per_gen: int = 2
    advance_pace: float = 0.85     # median team-best pace (vs autopilot) needed to move on
    advance_patience: int = 3
    max_gens_drive: int = 200
    max_gens_stint: int = 120
    damage_ramp_gens: int = 30     # race stage: damage 25% -> 100% over this many generations
    seed: int = 0


def team_names(teams):
    return [TEAMS[t % len(TEAMS)][0] for t in range(teams)]


def driver_name(team, idx):
    return f"{TEAMS[team % len(TEAMS)][0][:3].upper()}{idx:02d}"


class Trainer:
    def __init__(self, run_dir, cfg=None, resume=True, log=print):
        self.dir = Path(run_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.log = log
        latest = self.dir / "latest.npz"
        if resume and latest.exists():
            self._load(latest)
            self.log(f"Resumed {self.dir} at generation {self.gen} (stage: {self.stage})")
        else:
            self.cfg = cfg or TrainConfig()
            c = self.cfg
            self.rng = np.random.default_rng(c.seed)
            n = c.teams * c.per_team
            self.params = init_params(n, self.rng).reshape(c.teams, c.per_team, N_PARAMS)
            self.genes = random_genes(n, self.rng).reshape(c.teams, c.per_team, N_GENES)   # fully random
            self.fitness = np.zeros((c.teams, c.per_team))
            self.ids = np.arange(n).reshape(c.teams, c.per_team)
            self.parents = np.full((c.teams, c.per_team, 2), -1)
            self.born = np.zeros((c.teams, c.per_team), dtype=int)
            self.next_id = n
            self.gen = 0
            self.stage = "drive"
            self.stage_gen = 0
            self.good_streak = 0
            self.history = []
            (self.dir / "config.json").write_text(json.dumps(asdict(self.cfg), indent=2))
        self._tracks = {}
        self._refs = {}
        self.breeder = Breeder(LAYERS, self.cfg.genetics, self.rng)

    # ------------------------------------------------------------------ persistence
    def _state(self):
        return dict(params=self.params, genes=self.genes, fitness=self.fitness, gen=self.gen,
                    ids=self.ids, parents=self.parents, born=self.born, next_id=self.next_id,
                    stage=self.stage, stage_gen=self.stage_gen, good_streak=self.good_streak,
                    history=json.dumps(self.history), cfg=json.dumps(asdict(self.cfg)),
                    rng=json.dumps(self.rng.bit_generator.state))

    def save(self):
        state = self._state()
        np.savez_compressed(self.dir / "latest.npz", **state)
        if self.gen % 10 == 0:
            np.savez_compressed(self.dir / f"gen_{self.gen:04d}.npz", **state)
        with open(self.dir / "history.jsonl", "a") as f:
            f.write(json.dumps(self.history[-1]) + "\n")
        # family records: every driver alive this generation, with parents and setup genes
        T, P = self.ids.shape
        rows = [[int(self.ids[t, k]), t, int(self.parents[t, k, 0]), int(self.parents[t, k, 1]),
                 int(self.born[t, k]), round(float(self.fitness[t, k]), 4),
                 [round(float(x), 3) for x in self.genes[t, k]]] for t in range(T) for k in range(P)]
        with open(self.dir / "lineage.jsonl", "a") as f:
            f.write(json.dumps({"gen": self.gen, "drivers": rows}) + "\n")

    def _load(self, path):
        d = np.load(path, allow_pickle=False)
        cfg = json.loads(str(d["cfg"]))
        cfg["genetics"] = GeneticsConfig(**cfg.get("genetics", {}))
        self.cfg = TrainConfig(**cfg)
        self.params, self.genes, self.fitness = d["params"], d["genes"], d["fitness"]
        self.ids, self.parents, self.born = d["ids"], d["parents"], d["born"]
        self.next_id = int(d["next_id"])
        self.gen, self.stage_gen, self.good_streak = int(d["gen"]), int(d["stage_gen"]), int(d["good_streak"])
        self.stage = str(d["stage"])
        self.history = json.loads(str(d["history"]))
        self.rng = np.random.default_rng()
        self.rng.bit_generator.state = json.loads(str(d["rng"]))

    # ------------------------------------------------------------------ evaluation
    def track(self, i):
        seed = 1000 + i % self.cfg.track_pool
        if seed not in self._tracks:
            self._tracks[seed] = Track.generate(seed)
        return self._tracks[seed]

    def race_config(self, stage):
        c = self.cfg
        if stage == "drive":
            return RaceConfig(mode="time", time_limit=c.drive_time, collisions=False, dirty_air=False,
                              tyre_wear=0.0, fuel_kg=0.0, pitstops=False)
        if stage == "stint":
            return RaceConfig(mode="time", time_limit=c.stint_time, collisions=False, dirty_air=False,
                              tyre_wear=1.0, fuel_kg=0.0, pitstops=False)
        ramp = min(1.0, 0.25 + 0.75 * self.stage_gen / max(c.damage_ramp_gens, 1))
        return RaceConfig(mode="laps", n_laps=c.race_laps, damage_scale=ramp)

    def reference(self, stage, track):
        """Autopilot distance on this track under this stage's rules (for a readable pace %)."""
        key = (stage, track.seed)
        if key not in self._refs:
            r = Race(track, 1, 1, self.race_config(stage))
            ap = Autopilot(track, 1)
            ap.offset[:] = 0.0
            while not r.done:
                r.step(ap.act(r))
            self._refs[key] = max(r.progress[0], 100.0)
        return self._refs[key]

    def run_race(self, race, policy):
        while not race.done:
            race.step(policy(observe(race)))
        return race

    def evaluate(self):
        c = self.cfg
        T, P = c.teams, c.per_team
        n = T * P
        flat_params = self.params.reshape(n, N_PARAMS)
        flat_genes = self.genes.reshape(n, N_GENES)
        stats = {}
        if self.stage in ("drive", "stint"):
            tr = self.track(self.gen)
            rc = self.race_config(self.stage)
            genes = flat_genes.copy()
            genes[:, IDX["tyre1"]] = 0.5      # time trials on mediums
            race = Race(tr, n, 1, rc, genes=genes, seed=self.gen)
            self.run_race(race, Policy(flat_params))
            pace = race.progress / self.reference(self.stage, tr)
            fit = pace - 0.1 * race.c.dnf
            stats.update(track=tr.seed, crashed=float(race.c.dnf.mean()))
            return fit.reshape(T, P), pace.reshape(T, P), stats

        # race stage: every grid holds 2 drivers per team, reshuffled every race
        fit = np.zeros(n)
        tot = {"dnf": 0.0, "penalties": 0.0, "stops": 0.0, "finished": 0.0}
        n_groups = P // 2
        for rep in range(c.races_per_gen):
            perm = np.stack([self.rng.permutation(P) for _ in range(T)])      # (T, P)
            # car order: group g holds team t's members perm[t, 2g], perm[t, 2g+1]
            members = []
            for g in range(n_groups):
                for t in range(T):
                    members += [t * P + perm[t, 2 * g], t * P + perm[t, 2 * g + 1]]
            members = np.array(members)
            K = 2 * T
            grid = np.concatenate([self.rng.permutation(K) for _ in range(n_groups)])
            tr = self.track(self.gen * c.races_per_gen + rep)
            race = Race(tr, n, K, self.race_config("race"), genes=flat_genes[members],
                        seed=self.gen * 100 + rep, grid=grid)
            self.run_race(race, Policy(flat_params[members]))
            res = race.classification()
            K_ = race.K
            score = np.where(res["dnf"], 2.0 * np.clip(res["progress"] / race.total, 0, 1),
                             2.0 + 0.5 * (K_ - res["position"]) + res["points"])
            score -= 1.5 * race.n_penalties
            fit[members] += score / c.races_per_gen
            tot["dnf"] += res["dnf"].mean() / c.races_per_gen
            tot["penalties"] += race.n_penalties.sum() / n_groups / c.races_per_gen
            tot["stops"] += race.n_stops.mean() / c.races_per_gen
            tot["finished"] += res["finished"].mean() / c.races_per_gen
        stats.update({k: round(float(v), 3) for k, v in tot.items()})
        stats["damage"] = round(self.race_config("race").damage_scale, 2)
        return fit.reshape(T, P), None, stats

    # ------------------------------------------------------------------ evolution
    def _tournament(self, fit):
        idx = self.rng.integers(0, len(fit), self.cfg.tournament)
        return idx[np.argmax(fit[idx])]

    def evolve(self, fitness):
        """Next generation: elites survive, the rest are children of tournament-picked parents."""
        c = self.cfg
        new_p = np.empty_like(self.params)
        new_g = np.empty_like(self.genes)
        new_ids = np.empty_like(self.ids)
        new_par = np.full_like(self.parents, -1)
        new_born = np.empty_like(self.born)
        nxt = self.gen + 1
        for t in range(c.teams):
            f = fitness[t]
            order = np.argsort(-f)
            for k, src in enumerate(order[:c.elite]):           # elites survive unchanged
                new_p[t, k], new_g[t, k] = self.params[t, src], self.genes[t, src]
                new_ids[t, k], new_par[t, k], new_born[t, k] = self.ids[t, src], self.parents[t, src], self.born[t, src]
            for k in range(c.elite, c.per_team):
                a = self._tournament(f)
                b = self._tournament(f) if self.rng.random() < c.crossover else None
                if b is not None and b != a:
                    brain, genes, _ = self.breeder.child(self.params[t, a], self.genes[t, a],
                                                         self.params[t, b], self.genes[t, b])
                    pb = self.ids[t, b]
                else:
                    brain, genes, _ = self.breeder.child(self.params[t, a], self.genes[t, a])
                    pb = -1
                new_p[t, k], new_g[t, k] = brain, genes
                new_ids[t, k], new_par[t, k], new_born[t, k] = self.next_id, (self.ids[t, a], pb), nxt
                self.next_id += 1
        # migration: occasionally a team adopts a mutated child of another team's best driver
        if c.migration_every and self.gen % c.migration_every == 0 and self.gen > 0:
            best = [np.argmax(fitness[t]) for t in range(c.teams)]
            for t in range(c.teams):
                if self.rng.random() < c.migration_prob:
                    src = self.rng.choice([s for s in range(c.teams) if s != t])
                    brain, genes, _ = self.breeder.child(self.params[src, best[src]], self.genes[src, best[src]])
                    new_p[t, -1], new_g[t, -1] = brain, genes
                    new_ids[t, -1], new_par[t, -1], new_born[t, -1] = self.next_id, (self.ids[src, best[src]], -1), nxt
                    self.next_id += 1
        self.params, self.genes = new_p, new_g
        self.ids, self.parents, self.born = new_ids, new_par, new_born

    def _maybe_advance(self, pace):
        c = self.cfg
        if self.stage == "race" or pace is None:
            return
        team_best = pace.max(axis=1)
        good = np.median(team_best) >= c.advance_pace
        self.good_streak = self.good_streak + 1 if good else 0
        limit = c.max_gens_drive if self.stage == "drive" else c.max_gens_stint
        if self.good_streak >= c.advance_patience or self.stage_gen >= limit:
            self.stage = STAGES[STAGES.index(self.stage) + 1]
            self.stage_gen = 0
            self.good_streak = 0
            self.log(f"=== Advancing to stage '{self.stage}' ===")

    # ------------------------------------------------------------------ main loop
    def step(self):
        t0 = time.time()
        stage = self.stage
        fit, pace, stats = self.evaluate()
        self.fitness = fit
        names = team_names(self.cfg.teams)
        rec = {"gen": self.gen, "stage": stage, "best": float(fit.max()), "median": float(np.median(fit)),
               "team_best": [round(float(x), 3) for x in fit.max(axis=1)],
               "setup": self._gene_stats(fit),
               "seconds": round(time.time() - t0, 1), **stats}
        if pace is not None:
            rec["pace_best"] = float(pace.max())
            rec["pace_team_median"] = float(np.median(pace.max(axis=1)))
        self.history.append(rec)
        top = int(np.argmax(fit.max(axis=1)))
        msg = (f"gen {self.gen:4d} [{stage:5s}] best {rec['best']:7.3f}  median {rec['median']:7.3f}  "
               f"top team {names[top]:8s} ({rec['seconds']:.0f}s)")
        if pace is not None:
            msg += f"  pace vs autopilot: best {rec['pace_best']:.0%}, team median {rec['pace_team_median']:.0%}"
        extra = {k: v for k, v in stats.items() if k not in ("track",)}
        if extra:
            msg += "  " + " ".join(f"{k}={v}" for k, v in extra.items())
        self.log(msg)
        self.save()
        self.evolve(fit)
        self.gen += 1
        self.stage_gen += 1
        self._maybe_advance(pace)

    def _gene_stats(self, fit):
        """Per gene: each team's best driver's value, and the population's spread."""
        out = {}
        flat = self.genes.reshape(-1, N_GENES)
        for i, g in enumerate(GENES):
            out[g.name] = {"team_best": [round(float(self.genes[t, np.argmax(fit[t]), i]), 3) for t in range(self.cfg.teams)],
                           "mean": round(float(flat[:, i].mean()), 3),
                           "p10": round(float(np.percentile(flat[:, i], 10)), 3),
                           "p90": round(float(np.percentile(flat[:, i], 90)), 3)}
        return out

    def train(self, generations):
        for _ in range(generations):
            self.step()


def load_drivers(path):
    """Load a checkpoint: returns (params (T,P,N), genes (T,P,G), fitness (T,P), meta dict)."""
    p = Path(path)
    if p.is_dir():
        p = p / "latest.npz"
    d = np.load(p, allow_pickle=False)
    meta = {"gen": int(d["gen"]), "stage": str(d["stage"]), "path": str(p),
            "ids": d["ids"] if "ids" in d else None}
    return d["params"], d["genes"], d["fitness"], meta
