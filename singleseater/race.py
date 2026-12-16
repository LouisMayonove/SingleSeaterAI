"""Race management: grid, laps, timing, pit stops, stewards and classification.

Cars are split into groups of `group_size` consecutive cars. Cars only interact (collisions,
dirty air, positions) with their own group, so many independent races - or many ghost cars
in a time trial (group_size=1) - run in one vectorised simulation.
"""
import numpy as np

from .config import RaceConfig, COMPOUNDS, MEDIUM, POINTS
from .physics import Cars, integrate, walls, collide, wake, T_BLANKET
from .genetics import GENES, IDX, DEFAULT_GENES

GRACE = 45.0         # seconds after a group's winner finishes before the rest are classified


def decode_strategy(genes, planned_laps, pitstops=True):
    """Turn the strategy chromosome into pit laps (n, 2; -1 = none) and stint compounds (n, 3)."""
    n = len(genes)
    g = np.clip(np.asarray(genes, dtype=float), 0.0, 0.999)
    compounds = np.floor(g[:, [IDX["tyre1"], IDX["tyre2"], IDX["tyre3"]]] * 3).astype(int)
    pit = np.full((n, 2), -1, dtype=int)
    if pitstops and planned_laps >= 2:
        two = g[:, IDX["stops"]] >= 0.6
        p1 = np.round(planned_laps * GENES[IDX["pit1"]].decode(g[:, IDX["pit1"]])).astype(int)
        p2 = np.round(planned_laps * GENES[IDX["pit2"]].decode(g[:, IDX["pit2"]])).astype(int)
        lo, hi = np.minimum(p1, p2), np.maximum(p1, p2)
        lo = np.clip(lo, 1, planned_laps - 1)
        hi = np.clip(hi, 1, planned_laps - 1)
        two &= hi > lo
        pit[:, 0] = np.where(two, lo, np.clip(p1, 1, planned_laps - 1))
        pit[:, 1] = np.where(two, hi, -1)
    return pit, compounds


class Race:
    def __init__(self, track, n_cars, group_size=None, cfg=None, genes=None, seed=0,
                 grid=None, names=None, timing=False):
        self.track = track
        self.cfg = cfg or RaceConfig()
        self.n = n_cars
        self.K = group_size or n_cars
        assert n_cars % self.K == 0, "n_cars must be a multiple of group_size"
        self.G = n_cars // self.K
        self.group = np.arange(n_cars) // self.K
        self.rng = np.random.default_rng(seed)
        self.names = names or [f"#{i}" for i in range(n_cars)]
        self.c = c = Cars(n_cars)
        cfg = self.cfg
        L = track.length

        self.planned_laps = cfg.n_laps if cfg.mode == "laps" else max(2, int(round(cfg.time_limit / 75.0)))
        # every car is built from its driver's genome: setup chromosome -> car, strategy -> race plan
        self.genes = np.tile(DEFAULT_GENES, (n_cars, 1)) if genes is None else np.asarray(genes, dtype=float)
        c.set_setup(self.genes)
        use_pits = cfg.pitstops and cfg.tyre_wear > 0
        self.pit_lap, self.stint_compound = decode_strategy(self.genes, self.planned_laps, use_pits)
        c.compound = self.stint_compound[:, 0].copy()
        c.fuel[:] = cfg.fuel_kg
        self.fuel_burn = cfg.fuel_kg / max(self.planned_laps * 80.0 * 0.65, 1.0) if cfg.fuel_kg > 0 else 0.0

        # --- grid: staggered two-by-two behind the line, separately for every group
        slot = np.arange(n_cars) % self.K if grid is None else np.asarray(grid)
        s0 = -12.0 - 8.0 * slot
        d0 = np.where(slot % 2 == 0, 2.5, -2.5) if self.K > 1 else np.zeros(n_cars)
        pos, head, seg = track.point_at(s0, d0)
        c.x, c.y, c.yaw = pos[:, 0].copy(), pos[:, 1].copy(), head.copy()
        c.seg = seg
        c.seg, c.s, c.d, c.wall_l, c.wall_r = track.project(c.x, c.y, c.seg)
        self.prev_s = c.s.copy()
        self.progress = s0.copy()
        self.total = cfg.n_laps * L
        # hard cap on race length: the time limit in time mode, a generous allowance in laps mode
        self.time_cap = cfg.time_limit if cfg.mode == "time" else max(cfg.time_limit, self.total / 25.0)

        z = lambda v=0.0: np.full(n_cars, v, dtype=float)
        self.t = 0.0
        self.laps = np.zeros(n_cars, dtype=int)
        self.lap_start = z()
        self.last_lap = z(np.nan)
        self.best_lap = z(np.nan)
        self.finished = np.zeros(n_cars, dtype=bool)
        self.stopped = np.zeros(n_cars, dtype=bool)        # classified without finishing
        self.finish_time = z(np.nan)
        self.penalty = z()
        self.n_penalties = np.zeros(n_cars, dtype=int)
        self.in_pit = np.zeros(n_cars, dtype=bool)
        self.pit_timer = z()
        self.n_stops = np.zeros(n_cars, dtype=int)
        self.stint = np.zeros(n_cars, dtype=int)
        self.used = (1 << c.compound).astype(int)
        self.best_progress = self.progress.copy()
        self.best_progress_t = z()
        self.group_first_finish = np.full(self.G, np.inf)
        self.dnf_prev = np.zeros(n_cars, dtype=bool)
        self.incident_t = {}
        self.events = []
        self.done = False
        # timing loops every 25 m, for live gaps in the viewer
        self.timing = timing
        if timing:
            nb = int((self.total if cfg.mode == "laps" else cfg.time_limit * 95) / 25.0) + 8
            self.first_cross = np.full((self.G, nb), np.nan)
            self.car_bin = np.full(n_cars, -1)
            self.car_bin_t = z()

    # ------------------------------------------------------------------ helpers
    @property
    def running(self):
        """Cars still racing (on track or in the pits)."""
        return ~(self.finished | self.stopped | self.c.dnf)

    def log(self, text, group=0):
        self.events.append((self.t, group, text))
        if len(self.events) > 300:
            del self.events[:100]

    def laps_to_pit(self):
        nxt = self.pit_lap[np.arange(self.n), np.minimum(self.stint, 1)]
        nxt = np.where(self.stint >= 2, -1, nxt)
        return np.where(nxt > self.laps, nxt - self.laps, 99)

    # ------------------------------------------------------------------ stepping
    def step(self, actions):
        c, cfg, tr = self.c, self.cfg, self.track
        c.steer_cmd = np.asarray(actions[:, 0], dtype=float)
        c.pedal = np.asarray(actions[:, 1], dtype=float)
        L = tr.length
        dmg = cfg.damage_scale
        for _ in range(cfg.control_every):
            integrate(c, tr, cfg.dt, cfg.tyre_wear, self.fuel_burn)
            walls(c, tr, dmg, self.rng)
            if cfg.collisions and self.K > 1:
                ev = collide(c, self.K, dmg, self.rng)
                if ev is not None and cfg.stewards:
                    self._stewards(ev)
            ds = c.s - self.prev_s
            ds = np.where(ds < -L / 2, ds + L, np.where(ds > L / 2, ds - L, ds))
            self.progress += np.where(c.active, ds, 0.0)
            self.prev_s = c.s.copy()
            self.t += cfg.dt
        if cfg.dirty_air:
            wake(c, self.K)
        self._race_logic()
        return self.done

    def _race_logic(self):
        c, cfg, tr = self.c, self.cfg, self.track
        L = tr.length
        t = self.t
        on_track = c.active & ~self.finished

        # new retirements
        new_dnf = c.dnf & ~self.dnf_prev
        for i in np.nonzero(new_dnf)[0]:
            self.log(f"{self.names[i]} OUT - race-ending damage", self.group[i])
        self.dnf_prev = c.dnf.copy()

        # laps
        laps_now = np.maximum(np.floor(self.progress / L).astype(int), 0)
        crossed = on_track & (laps_now > self.laps)
        if crossed.any():
            i = np.nonzero(crossed)[0]
            lap_t = t - self.lap_start[i]
            self.last_lap[i] = lap_t
            self.best_lap[i] = np.fmin(self.best_lap[i], lap_t)
            self.lap_start[i] = t
            self.laps[i] = laps_now[i]

        # finish
        if cfg.mode == "laps":
            fin = on_track & (self.progress >= self.total)
            if fin.any():
                i = np.nonzero(fin)[0]
                over = (self.progress[i] - self.total) / np.maximum(c.speed[i], 1.0)
                self.finish_time[i] = t - over
                self.finished[i] = True
                c.active[i] = False
                for g in np.unique(self.group[i]):
                    self.group_first_finish[g] = min(self.group_first_finish[g], t)
            late = self.running & (t > self.group_first_finish[self.group] + GRACE)
            self.stopped |= late
            c.active &= ~late
        elif t >= self.time_cap:
            self.stopped |= self.running
            c.active[:] = False

        # pit stops (decided when crossing the line)
        if cfg.pitstops and cfg.tyre_wear > 0:
            planned = self.pit_lap[np.arange(self.n), np.minimum(self.stint, 1)]
            planned = np.where(self.stint >= 2, -1, planned)
            need = (c.puncture.sum(axis=1) > 0) | (c.dmg_wing > 0.4) | (c.wear.max(axis=1) > 0.92)
            remaining = (self.planned_laps - self.laps) if cfg.mode == "laps" else 99
            box = crossed & ~self.finished & ((self.laps == planned) | need) & (remaining > 0) & c.active
            for i in np.nonzero(box)[0]:
                self._enter_pit(i)

        # pit timers
        if self.in_pit.any():
            self.pit_timer -= cfg.dt * cfg.control_every
            for i in np.nonzero(self.in_pit & (self.pit_timer <= 0))[0]:
                self._exit_pit(i)

        # stuck / no progress
        better = self.progress > self.best_progress + 3.0
        self.best_progress = np.where(better, self.progress, self.best_progress)
        self.best_progress_t = np.where(better | self.in_pit, t, self.best_progress_t)
        timeout = cfg.stuck_timeout if self.K == 1 else 3 * cfg.stuck_timeout
        stuck = c.active & ~self.in_pit & (t - self.best_progress_t > timeout)
        if stuck.any():
            if self.K == 1:
                self.stopped |= stuck
            else:
                c.dnf |= stuck
                for i in np.nonzero(stuck)[0]:
                    self.log(f"{self.names[i]} retires - stuck", self.group[i])
                self.dnf_prev |= stuck
            c.active &= ~stuck

        if self.timing:
            b = np.floor(np.maximum(self.progress, 0) / 25.0).astype(int)
            b = np.minimum(b, self.first_cross.shape[1] - 1)
            newb = (b != self.car_bin) & c.active
            for i in np.nonzero(newb)[0]:
                g = self.group[i]
                if np.isnan(self.first_cross[g, b[i]]):
                    self.first_cross[g, b[i]] = t
            self.car_bin_t = np.where(newb, t, self.car_bin_t)
            self.car_bin = np.where(newb, b, self.car_bin)

        if not self.running.any() or t >= self.time_cap:
            self.stopped |= self.running
            c.active[:] = False
            self.done = True

    def _enter_pit(self, i):
        c = self.c
        self.in_pit[i] = True
        c.active[i] = False
        repair = c.dmg_wing[i] > 0.05
        self.pit_timer[i] = self.cfg.pit_loss + (3.0 if repair else 0.0)
        self.stint[i] = min(self.stint[i] + 1, 2)
        c.compound[i] = self.stint_compound[i, self.stint[i]]
        self.used[i] |= 1 << c.compound[i]
        self.n_stops[i] += 1
        msg = f"{self.names[i]} pits for {COMPOUNDS[c.compound[i]].name}s"
        if repair:
            msg += " and a new front wing"
        self.log(msg, self.group[i])

    def _exit_pit(self, i):
        c, tr = self.c, self.track
        self.in_pit[i] = False
        s_exit = 30.0
        pos, head, seg = tr.point_at(np.array([s_exit]), np.array([-(tr.half_width - 2.0)]))
        c.x[i], c.y[i], c.yaw[i] = pos[0, 0], pos[0, 1], head[0]
        c.seg[i] = seg[0]
        c.s[i] = s_exit
        self.prev_s[i] = s_exit
        self.progress[i] = self.laps[i] * tr.length + s_exit
        c.vx[i], c.vy[i], c.r[i], c.delta[i], c.ax_f[i] = 22.0, 0.0, 0.0, 0.0, 0.0
        c.wear[i] = 0.0
        c.temp[i] = T_BLANKET
        c.puncture[i] = 0.0
        c.dmg_wing[i] = 0.0
        c.ghost[i] = 2.0
        c.active[i] = True

    def _stewards(self, ev):
        for i, j, sev, f, si, sj in zip(ev["i"], ev["j"], ev["sev"], ev["fault"], ev["sig_i"], ev["sig_j"]):
            if sev < 3.0:
                continue
            key = (min(i, j), max(i, j))
            if self.t - self.incident_t.get(key, -1e9) < 3.0:
                continue
            self.incident_t[key] = self.t
            g = self.group[i]
            if f < 0:
                if sev >= 5.0:
                    self.log(f"Contact {self.names[i]} / {self.names[j]} - racing incident", g)
                continue
            victim_sig = sj if f == i else si
            victim = j if f == i else i
            pen = 10.0 if victim_sig else 5.0
            self.penalty[f] += pen
            self.n_penalties[f] += 1
            self.log(f"{int(pen)}s penalty {self.names[f]} - caused a collision with {self.names[victim]}", g)

    # ------------------------------------------------------------------ results
    def classification(self):
        """Per-car finishing position within its group (1 = winner), points and status."""
        cfg = self.cfg
        pen = self.penalty.copy()
        if cfg.mode == "laps" and cfg.pitstops and cfg.tyre_wear > 0 and self.K > 1:
            one_compound = np.array([bin(u).count("1") < 2 for u in self.used])
            pen += np.where(one_compound & ~self.c.dnf, 30.0, 0.0)
        cls = np.where(self.finished, 0, np.where(self.c.dnf, 2, 1))
        key = np.where(self.finished, self.finish_time + pen, -(self.progress - pen * 60.0))
        pos = np.zeros(self.n, dtype=int)
        for g in range(self.G):
            idx = np.arange(g * self.K, (g + 1) * self.K)
            order = idx[np.lexsort((key[idx], cls[idx]))]
            pos[order] = np.arange(1, self.K + 1)
        pts = np.array([POINTS[p - 1] if p <= len(POINTS) and self.K >= 4 else 0 for p in pos])
        pts = np.where(self.c.dnf, 0, pts)
        return {"position": pos, "points": pts, "time": self.finish_time + pen, "penalty": pen,
                "dnf": self.c.dnf.copy(), "finished": self.finished.copy(), "progress": self.progress.copy()}

    def order(self, g=0):
        """Live running order of group g (indices, leader first)."""
        idx = np.arange(g * self.K, (g + 1) * self.K)
        cls = np.where(self.finished[idx], 0, np.where(self.c.dnf[idx], 2, 1))
        key = np.where(self.finished[idx], self.finish_time[idx], -self.progress[idx])
        return idx[np.lexsort((key, cls))]

    def gap(self, i):
        """Live gap (s) to the leader of the car's group, from the timing loops."""
        if not self.timing or self.car_bin[i] < 0:
            return np.nan
        return self.car_bin_t[i] - self.first_cross[self.group[i], self.car_bin[i]]
