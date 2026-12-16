"""Export simulation data for the HTML viewer (viewer/index.html).

Runs the Python simulation - it is the single source of truth - and writes viewer/data.js
(`window.SIM = {...}`), which the static viewer page loads. Nothing is trained here.
"""
import json
import time
from dataclasses import asdict
from pathlib import Path

import numpy as np

from . import physics as ph
from .bots import Autopilot, speed_profile
from .brain import LAYERS, OBS_LABELS, N_PARAMS, Policy, init_params, observe
from .config import CarSpec, COMPOUNDS, RaceConfig, TEAMS, G, RHO
from .evolution import TrainConfig, driver_name, load_drivers
from .race import Race
from .genetics import N_GENES, GENE_NAMES, SETUP, GENES
from .track import Track

STATUS_RUN, STATUS_PIT, STATUS_FIN, STATUS_DNF, STATUS_STOP = 0, 1, 2, 3, 4


def _r(a, nd=1):
    return np.round(np.asarray(a, dtype=float), nd).tolist()


def _q(a, scale):
    """Quantise to ints for compact JSON."""
    return np.round(np.asarray(a, dtype=float) * scale).astype(int).tolist()


# ---------------------------------------------------------------------------- tracks
def track_data(tr, with_profile=True):
    k = np.abs(tr.curvature)
    out = {"seed": tr.seed, "length": round(tr.length, 1), "half_width": tr.half_width,
           "pts": _r(tr.pts, 1), "wall_l": _r(tr.wall_left, 1), "wall_r": _r(tr.wall_right, 1),
           "normal": _r(tr.vertex_normal, 3), "curv": _r(tr.curvature, 4),
           "min_radius": round(float(1 / k.max()), 1),
           "corners": int(((k[1:] > 1 / 120) & (k[:-1] <= 1 / 120)).sum())}
    if with_profile:
        out["profile"] = _r(speed_profile(tr) * 3.6, 0)
    return out


# ---------------------------------------------------------------------------- race replay
def record_race(track, n_cars=12, laps=4, seed=7, checkpoint=None, frame_hz=10, brain_cars=4, log=print):
    rng = np.random.default_rng(seed)
    n_teams = n_cars // 2
    team = np.repeat(np.arange(n_teams), 2)
    names = [driver_name(t, k % 2 + 1) for k, t in enumerate(team)]
    cfg = RaceConfig(mode="laps", n_laps=laps)
    driver = "autopilot"
    if checkpoint:
        params, genes, fitness, meta = load_drivers(checkpoint)
        T = params.shape[0]
        n_teams = min(n_teams, T)
        n_cars = 2 * n_teams
        team = np.repeat(np.arange(n_teams), 2)
        sel = [(t, i) for t in range(n_teams) for i in np.argsort(-fitness[t])[:2]]
        net_params = np.stack([params[t, i] for t, i in sel])
        strat = np.stack([genes[t, i] for t, i in sel])
        names = [driver_name(t, int(i)) for t, i in sel]
        driver = f"trained (generation {meta['gen']}, stage {meta['stage']})"
    else:
        strat = rng.random((n_cars, N_GENES))
        net_params = init_params(n_cars, np.random.default_rng(seed + 1))
    grid = rng.permutation(n_cars)
    race = Race(track, n_cars, n_cars, cfg, genes=strat, seed=seed, grid=grid, names=names, timing=True)
    policy = Policy(net_params)
    ap = Autopilot(track, n_cars, skill=rng.uniform(0.93, 1.0, n_cars), rng=rng)
    every = max(1, int(round(20 / frame_hz)))
    F = {k: [] for k in ("x", "y", "yaw", "v", "steer", "pedal", "wf", "wr", "tf", "tr", "wake", "slip",
                         "wing", "floor", "susp", "punct", "status", "cmp", "lap", "pos", "gap", "d", "lat")}
    obs_frames, act_frames = [], []
    k = 0
    t0 = time.time()
    while not race.done:
        obs = observe(race)
        net_out = policy(obs)
        acts = net_out if checkpoint else ap.act(race)
        if k % every == 0:
            c = race.c
            status = np.where(race.c.dnf, STATUS_DNF, np.where(race.finished, STATUS_FIN,
                              np.where(race.in_pit, STATUS_PIT, np.where(race.stopped, STATUS_STOP, STATUS_RUN))))
            order = race.order(0)
            pos = np.empty(n_cars, dtype=int)
            pos[order] = np.arange(1, n_cars + 1)
            gaps = np.array([race.gap(i) for i in range(n_cars)])
            lat_g = c.vx * c.r / G
            for key, val, sc in (("x", c.x, 10), ("y", c.y, 10), ("yaw", c.yaw, 1000), ("v", c.speed * 3.6, 1),
                                 ("steer", acts[:, 0], 100), ("pedal", acts[:, 1], 100),
                                 ("wf", c.wear[:, 0], 1000), ("wr", c.wear[:, 1], 1000),
                                 ("tf", c.temp[:, 0], 1), ("tr", c.temp[:, 1], 1),
                                 ("wake", c.wake, 100), ("slip", c.slip, 100), ("wing", c.dmg_wing, 100),
                                 ("floor", c.dmg_floor, 100), ("susp", c.dmg_susp, 100),
                                 ("punct", c.puncture.max(axis=1), 1), ("status", status, 1),
                                 ("cmp", c.compound, 1), ("lap", race.laps, 1), ("pos", pos, 1),
                                 ("gap", np.nan_to_num(gaps, nan=-1), 10), ("d", c.d, 10), ("lat", lat_g, 100)):
                F[key].append(_q(val, sc))
            if (k // every) % 2 == 0:          # brain data at half the frame rate
                obs_frames.append(_q(obs[:brain_cars], 100))
                act_frames.append(_q(net_out[:brain_cars], 100))
        race.step(acts)
        k += 1
    log(f"  recorded race: {race.t:.0f}s simulated in {time.time() - t0:.1f}s, {len(F['x'])} frames")
    res = race.classification()
    cls = [{"car": int(i), "pos": int(res["position"][i]), "time": None if np.isnan(res["time"][i]) else round(float(res["time"][i]), 2),
            "penalty": float(res["penalty"][i]), "points": int(res["points"][i]), "dnf": bool(res["dnf"][i]),
            "laps": int(race.laps[i]), "stops": int(race.n_stops[i]),
            "best_lap": None if np.isnan(race.best_lap[i]) else round(float(race.best_lap[i]), 2)}
           for i in range(n_cars)]
    pit, comps = race.pit_lap, race.stint_compound
    cars = [{"name": names[i], "team": TEAMS[team[i]][0], "color": "#%02x%02x%02x" % TEAMS[team[i]][1],
             "setup": {g.name: round(float(g.decode(race.genes[i, k])), 3) for k, g in enumerate(SETUP)},
             "pit_laps": [int(p) for p in pit[i] if p >= 0],
             "tyres": [COMPOUNDS[x].letter for x in comps[i]], "grid": int(grid[i]) + 1} for i in range(n_cars)]
    return {"track_seed": track.seed, "laps": laps, "frame_dt": every * cfg.dt * cfg.control_every,
            "driver": driver, "cars": cars, "frames": F, "events": [[round(t, 1), e] for t, g, e in race.events],
            "classification": cls,
            "brain": {"cars": list(range(brain_cars)), "obs": obs_frames, "out": act_frames,
                      "every": 2, "params": [_r(p, 4) for p in net_params[:brain_cars]],
                      "trained": bool(checkpoint)}}


# ---------------------------------------------------------------------------- physics curves
def physics_curves():
    sp = CarSpec()
    out = {}
    a = np.linspace(-15, 15, 121)
    ar = np.radians(a)
    out["tyre"] = {"slip_deg": _r(a, 2),
                   "front": _r(np.sin(sp.mf_c * np.arctan(sp.mf_b * ar)), 3),
                   "rear": _r((1 + sp.rear_grip_range / 2) * np.sin(sp.mf_c * np.arctan(sp.mf_b_rear * ar)), 3)}

    v_kmh = np.linspace(40, 340, 61)
    v = v_kmh / 3.6
    m = sp.mass + 15.0
    q = 0.5 * RHO * v ** 2
    caps = {}
    rg = 1 + sp.rear_grip_range / 2
    for wing in (0.0, 0.5, 1.0):          # both wings at the same angle
        clf, clr = sp.clf_base + sp.clf_range * wing, sp.clr_base + sp.clr_range * wing
        cla = clf + clr
        cda = sp.cda_base + (sp.cda_front + sp.cda_rear) * wing
        fz = m * G + q * cla
        corner = sp.mu * fz * (1 + rg) / 2 / m / G
        brake = (np.minimum(sp.max_brake_force, sp.mu * fz) + q * cda) / m / G
        rear_load = m * G * sp.a / sp.wheelbase + q * clr
        drive = np.minimum(np.minimum(sp.power / v, sp.max_drive_force), sp.mu * rg * rear_load)
        accel = (drive - q * cda - sp.rolling_resist * m * G) / m / G
        top = (2 * sp.power / (RHO * cda)) ** (1 / 3) * 3.6
        caps[str(wing)] = {"corner_g": _r(corner, 2), "brake_g": _r(brake, 2), "accel_g": _r(accel, 2),
                           "top_kmh": round(float(top)), "cla": round(cla, 2), "cda": round(cda, 2)}
    out["speed"] = {"kmh": _r(v_kmh, 0), "wings": caps}

    radius = np.linspace(15, 400, 78)
    vc = {}
    for wing in (0.0, 0.5, 1.0):
        cla = sp.clf_base + sp.clr_base + (sp.clf_range + sp.clr_range) * wing
        k = 1 / radius
        mu = sp.mu
        denom = k - mu * 0.5 * RHO * cla / m
        vmax = np.where(denom > 1e-6, np.sqrt(mu * G / np.maximum(denom, 1e-6)), np.nan) * 3.6
        vc[str(wing)] = _r(np.minimum(vmax, 400), 0)
    out["corner_speed"] = {"radius": _r(radius, 0), "wings": vc}

    fw = np.linspace(0, 1, 21)
    out["balance"] = {"front_wing": _r(fw * 100, 0), "rear": {
        str(rw): _r(100 * (sp.clf_base + sp.clf_range * fw) / (sp.clf_base + sp.clf_range * fw + sp.clr_base + sp.clr_range * rw), 1)
        for rw in (0.0, 0.5, 1.0)}}
    wear = np.linspace(0, 1, 51)
    out["wear"] = {"wear": _r(wear, 2), "factor": _r(1 - 0.12 * wear - 1.5 * np.maximum(wear - 0.7, 0) ** 2, 3)}
    temp = np.linspace(30, 160, 66)
    out["temp"] = {"temp": _r(temp, 0), "compounds": [
        {"name": c.name, "letter": c.letter, "color": "#%02x%02x%02x" % c.color, "t_opt": c.t_opt,
         "grip": c.grip, "wear_rate": c.wear_rate,
         "factor": _r(c.grip * np.clip(1 - 7e-5 * (temp - c.t_opt) ** 2, 0.8, 1.0), 3)} for c in COMPOUNDS]}

    gap = np.linspace(0, 160, 81)
    out["wake"] = {"gap_m": _r(gap, 0), "downforce_loss": _r(0.40 * np.exp(-gap / 45.0), 3),
                   "drag_reduction": _r(0.35 * np.exp(-gap / 22.0), 3)}

    sev = np.linspace(0, 30, 61)
    out["damage"] = {"kmh": _r(sev * 3.6, 0),
                     "chassis": _r(np.minimum((np.maximum(sev - 3, 0) / 20) ** 2, 1), 3),
                     "wing": _r(np.minimum(np.maximum(sev - 2.5, 0) / 9, 1), 3),
                     "suspension": _r(np.minimum(np.maximum(sev - 6, 0) / 12, 1), 3),
                     "puncture_p": _r(np.clip((sev - 2) / 7, 0, 0.85), 3)}
    out["spec"] = asdict(sp)
    out["consts"] = {"wear_k": ph.WEAR_K, "heat_k": ph.HEAT_K, "cool_k": ph.COOL_K, "t_ambient": ph.T_AMBIENT,
                     "t_blanket": ph.T_BLANKET}
    return out


def training_data(run_dir):
    if not run_dir:
        return None
    p = Path(run_dir) / "history.jsonl"
    if not p.exists():
        return None
    hist = [json.loads(line) for line in p.read_text().splitlines() if line.strip()]
    return {"run": str(run_dir), "history": hist, "teams": [{"name": t[0], "color": "#%02x%02x%02x" % t[1]} for t in TEAMS]}


def export(out_dir="viewer", track_seed=1001, n_cars=12, laps=4, checkpoint=None, run_dir=None,
           n_tracks=12, log=print):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    log("Generating tracks...")
    tracks = [track_data(Track.generate(1000 + i)) for i in range(n_tracks)]
    tr = Track.generate(track_seed)
    log(f"Recording a {n_cars}-car, {laps}-lap race on track {track_seed}...")
    race = record_race(tr, n_cars=n_cars, laps=laps, checkpoint=checkpoint, log=log)
    if track_seed not in [t["seed"] for t in tracks]:
        tracks.append(track_data(tr))
    data = {"generated": time.strftime("%Y-%m-%d %H:%M"), "tracks": tracks, "race": race,
            "physics": physics_curves(), "training": training_data(run_dir),
            "brain": {"layers": list(LAYERS), "labels": OBS_LABELS, "n_params": N_PARAMS,
                      "genes": list(GENE_NAMES)},
            "train_config": asdict(TrainConfig())}
    js = "window.SIM = " + json.dumps(data, separators=(",", ":")) + ";\n"
    (out / "data.js").write_text(js)
    log(f"Wrote {out / 'data.js'} ({len(js) / 1e6:.1f} MB) in {time.time() - t0:.0f}s")
    return out / "data.js"
