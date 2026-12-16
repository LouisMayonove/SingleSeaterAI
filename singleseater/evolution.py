"""Neuroevolution of racing drivers.

The population is split into teams (islands). Each team evolves on its own - selection,
crossover and mutation only happen inside a team - with an occasional migrant from another
team. That keeps several distinct lineages (driving styles, wing levels, pit strategies)
alive instead of the whole population converging on one solution.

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
from .brain import N_PARAMS, Policy, init_params, observe
from .config import RaceConfig, TEAMS
from .race import Race, N_GENES
from .track import Track

STAGES = ("drive", "stint", "race")


@dataclass
class TrainConfig:
    teams: int = 10
    per_team: int = 20
    elite: int = 3
    tournament: int = 3
    sigma: float = 0.03            # weight mutation size
    sigma_big: float = 0.12        # occasional large mutation
    big_prob: float = 0.2
    sigma_genes: float = 0.06
    crossover: float = 0.3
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
            self.genes = self.rng.random((c.teams, c.per_team, N_GENES)).astype(np.float32)
            self.fitness = np.zeros((c.teams, c.per_team))
            self.gen = 0
            self.stage = "drive"
            self.stage_gen = 0
            self.good_streak = 0
            self.history = []
            (self.dir / "config.json").write_text(json.dumps(asdict(self.cfg), indent=2))
        self._tracks = {}
        self._refs = {}

    # ------------------------------------------------------------------ persistence
    def _state(self):
        return dict(params=self.params, genes=self.genes, fitness=self.fitness, gen=self.gen,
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

    def _load(self, path):
        d = np.load(path, allow_pickle=False)
        self.cfg = TrainConfig(**json.loads(str(d["cfg"])))
        self.params, self.genes, self.fitness = d["params"], d["genes"], d["fitness"]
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
            strat = flat_genes.copy()
            strat[:, 4] = 0.5      # time trials on mediums
            race = Race(tr, n, 1, rc, strategy=strat, seed=self.gen)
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
            race = Race(tr, n, K, self.race_config("race"), strategy=flat_genes[members],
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
        c = self.cfg
        new_p = np.empty_like(self.params)
        new_g = np.empty_like(self.genes)
        chunk = 32
        for t in range(c.teams):
            f = fitness[t]
            order = np.argsort(-f)
            new_p[t, :c.elite] = self.params[t, order[:c.elite]]
            new_g[t, :c.elite] = self.genes[t, order[:c.elite]]
            for k in range(c.elite, c.per_team):
                a = self._tournament(f)
                child_p = self.params[t, a].copy()
                child_g = self.genes[t, a].copy()
                if self.rng.random() < c.crossover:
                    b = self._tournament(f)
                    mask = np.repeat(self.rng.random(N_PARAMS // chunk + 1) < 0.5, chunk)[:N_PARAMS]
                    child_p = np.where(mask, self.params[t, b], child_p)
                    gm = self.rng.random(N_GENES) < 0.5
                    child_g = np.where(gm, self.genes[t, b], child_g)
                sigma = c.sigma_big if self.rng.random() < c.big_prob else c.sigma
                child_p = child_p + self.rng.normal(0, sigma, N_PARAMS).astype(np.float32)
                child_g = np.clip(child_g + self.rng.normal(0, c.sigma_genes, N_GENES), 0, 1)
                new_p[t, k] = child_p
                new_g[t, k] = child_g
        # migration: occasionally a team receives a mutated copy of another team's best
        if c.migration_every and self.gen % c.migration_every == 0 and self.gen > 0:
            best = [np.argmax(fitness[t]) for t in range(c.teams)]
            for t in range(c.teams):
                if self.rng.random() < c.migration_prob:
                    src = self.rng.choice([s for s in range(c.teams) if s != t])
                    new_p[t, -1] = self.params[src, best[src]] + self.rng.normal(0, c.sigma, N_PARAMS)
                    new_g[t, -1] = self.genes[src, best[src]]
        self.params, self.genes = new_p, new_g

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
               "wing": [round(float(self.genes[t, np.argmax(fit[t]), 0]), 2) for t in range(self.cfg.teams)],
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

    def train(self, generations):
        for _ in range(generations):
            self.step()


def load_drivers(path):
    """Load a checkpoint: returns (params (T,P,N), genes (T,P,G), fitness (T,P), meta dict)."""
    p = Path(path)
    if p.is_dir():
        p = p / "latest.npz"
    d = np.load(p, allow_pickle=False)
    meta = {"gen": int(d["gen"]), "stage": str(d["stage"]), "path": str(p)}
    return d["params"], d["genes"], d["fitness"], meta
