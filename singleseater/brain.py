"""What a driver senses, and the neural network that turns that into steering and pedal.

Every driver is a small fully connected network (tanh activations). All drivers are evaluated
in one batched matrix product, so 200 networks cost about the same as one.
"""
import numpy as np

from .physics import COMP_GRIP, COMP_TOPT
from .genetics import SETUP, N_SETUP

PREVIEW = np.array([10.0, 20.0, 35.0, 55.0, 80.0, 110.0, 150.0, 200.0, 260.0])   # metres ahead
N_OPP = 3            # nearest opponents sensed
OPP_RANGE = 80.0

OBS_LABELS = (
    ["speed", "lateral_speed", "yaw_rate", "steer_angle", "track_offset", "room_left", "room_right",
     "heading_sin", "heading_cos"]
    + [f"preview{int(d)}_{a}" for d in PREVIEW for a in ("x", "y")]
    + ["wear_front", "wear_rear", "temp_front", "temp_rear", "compound"]
    + ["dmg_wing", "dmg_floor", "puncture", "dmg_susp", "dirty_air", "slipstream"]
    + [f"opp{k}_{f}" for k in range(N_OPP) for f in ("x", "y", "vx", "vy", "present")]
    + ["race_progress", "laps_to_pit", "offtrack"]
    + [f"setup_{g.name}" for g in SETUP]       # the driver knows which car it has been given
)
OBS_SIZE = len(OBS_LABELS)
HIDDEN = (32, 16)
N_OUT = 2
LAYERS = (OBS_SIZE,) + HIDDEN + (N_OUT,)
N_PARAMS = sum(a * b + b for a, b in zip(LAYERS[:-1], LAYERS[1:]))


def _wrap(a):
    return (a + np.pi) % (2 * np.pi) - np.pi


def observe(race):
    """Build the (n_cars, OBS_SIZE) observation matrix for every car in a race."""
    c, tr = race.c, race.track
    n = c.n
    cy, sy = np.cos(c.yaw), np.sin(c.yaw)
    cols = []
    hw = tr.half_width
    cols += [c.vx / 90.0, c.vy / 10.0, c.r / 1.5, c.delta / c.spec.max_steer, c.d / hw,
             (c.wall_l - c.d) / 20.0, (c.wall_r + c.d) / 20.0]
    he = _wrap(c.yaw - tr.heading[c.seg])
    cols += [np.sin(he), np.cos(he)]

    pos, _, _ = tr.point_at(c.s[:, None] + PREVIEW[None, :])
    dx = pos[..., 0] - c.x[:, None]
    dy = pos[..., 1] - c.y[:, None]
    lx = (dx * cy[:, None] + dy * sy[:, None]) / PREVIEW
    ly = (-dx * sy[:, None] + dy * cy[:, None]) / PREVIEW
    prev = np.stack([lx, ly], axis=2).reshape(n, -1)

    topt = COMP_TOPT[c.compound]
    tyre = [c.wear[:, 0], c.wear[:, 1], (c.temp[:, 0] - topt) / 30.0, (c.temp[:, 1] - topt) / 30.0,
            (COMP_GRIP[c.compound] - 0.975) / 0.025]
    dmg = [c.dmg_wing, c.dmg_floor, c.puncture.max(axis=1), c.dmg_susp, c.wake, c.slip]

    opp = np.zeros((n, N_OPP * 5))
    K = race.K
    if K > 1:
        G_ = n // K
        px, py = c.x.reshape(G_, K), c.y.reshape(G_, K)
        wx, wy = c.world_velocity()
        wx, wy = wx.reshape(G_, K), wy.reshape(G_, K)
        cyg, syg = cy.reshape(G_, K), sy.reshape(G_, K)
        visible = (c.active & (c.ghost <= 0)).reshape(G_, K)
        ddx = px[:, None, :] - px[:, :, None]          # [g, me, other]
        ddy = py[:, None, :] - py[:, :, None]
        dist = np.hypot(ddx, ddy)
        ok = visible[:, None, :] & ~np.eye(K, dtype=bool)[None] & (dist < OPP_RANGE)
        dist = np.where(ok, dist, np.inf)
        k = min(N_OPP, K - 1)
        nearest = np.argsort(dist, axis=2)[:, :, :k]
        take = lambda a: np.take_along_axis(a, nearest, axis=2)
        nx_, ny_ = take(ddx), take(ddy)
        present = np.isfinite(take(dist))
        dvx = take(np.broadcast_to(wx[:, None, :], (G_, K, K))) - wx[:, :, None]
        dvy = take(np.broadcast_to(wy[:, None, :], (G_, K, K))) - wy[:, :, None]
        c_, s_ = cyg[:, :, None], syg[:, :, None]
        feats = np.stack([
            np.clip((nx_ * c_ + ny_ * s_) / 50.0, -1.6, 1.6),
            np.clip((-nx_ * s_ + ny_ * c_) / 15.0, -1.6, 1.6),
            np.clip((dvx * c_ + dvy * s_) / 20.0, -2, 2),
            np.clip((-dvx * s_ + dvy * c_) / 10.0, -2, 2),
            np.ones_like(nx_),
        ], axis=3) * present[..., None]
        opp[:, :k * 5] = feats.reshape(n, k * 5)

    total = race.total if race.cfg.mode == "laps" else race.cfg.time_limit * 70.0
    ctx = [np.clip(race.progress / total, 0, 1), np.minimum(race.laps_to_pit(), 5) / 5.0,
           c.offtrack.astype(float)]
    setup = race.genes[:, :N_SETUP] - 0.5
    obs = np.column_stack(cols + [prev] + tyre + dmg + [opp] + ctx + [setup])
    return np.nan_to_num(obs.astype(np.float32), nan=0.0, posinf=0.0, neginf=0.0)


def init_params(n, rng):
    """Random networks (scaled so early drivers produce varied but not saturated outputs)."""
    parts = []
    for a, b in zip(LAYERS[:-1], LAYERS[1:]):
        parts.append(rng.normal(0, 1.0 / np.sqrt(a), (n, a * b)))
        parts.append(np.zeros((n, b)))
    return np.concatenate(parts, axis=1).astype(np.float32)


class Policy:
    """A batch of networks, one per car, evaluated together."""

    def __init__(self, params):
        params = np.asarray(params, dtype=np.float32)
        self.n = len(params)
        self.layers = []
        o = 0
        for a, b in zip(LAYERS[:-1], LAYERS[1:]):
            W = params[:, o:o + a * b].reshape(self.n, a, b)
            o += a * b
            bias = params[:, o:o + b]
            o += b
            self.layers.append((W, bias))

    def __call__(self, obs):
        h = obs
        for W, b in self.layers:
            h = np.tanh(np.einsum("ni,nio->no", h, W) + b)
        return h
