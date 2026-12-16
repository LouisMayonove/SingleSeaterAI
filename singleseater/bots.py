"""A hand-written autopilot.

Not used for training: it is a physics test driver, a benchmark lap time to compare the AI
against, and simple opponents for the keyboard "drive" mode.
"""
import numpy as np

from .config import G, RHO, CarSpec


def speed_profile(track, spec=None, grip=0.86, front_wing=0.5, rear_wing=0.5):
    """Max speed at every centreline point (cornering limit + braking zones)."""
    sp = spec or CarSpec()
    mu = sp.mu * grip
    m = sp.mass + 20.0
    cla = sp.clf_base + sp.clf_range * front_wing + sp.clr_base + sp.clr_range * rear_wing
    k = np.abs(track.curvature)
    k = np.maximum(k, np.roll(k, 1))
    k = np.maximum(k, np.roll(k, -1))
    denom = k - mu * 0.5 * RHO * cla / m
    v = np.where(denom > 1e-6, np.sqrt(mu * G / np.maximum(denom, 1e-6)), 120.0)
    v = np.minimum(v, 100.0)
    ds = track.seg_len
    for _ in range(3):   # backwards braking pass, wrapped around the lap
        for i in range(track.n - 1, -1, -1):
            nxt = v[(i + 1) % track.n]
            a = mu * (G + 0.5 * RHO * cla * nxt ** 2 / m) * 0.85
            v[i] = min(v[i], np.sqrt(nxt ** 2 + 2 * a * ds[i]))
    return v


class Autopilot:
    def __init__(self, track, n, skill=None, rng=None):
        rng = rng or np.random.default_rng(0)
        self.track = track
        self.profile = speed_profile(track)
        self.skill = np.ones(n) if skill is None else np.asarray(skill)
        self.home = rng.uniform(-2.0, 2.0, n)      # preferred line offset
        self.offset = self.home.copy()

    def _traffic(self, race, vt):
        """Lift behind slower cars and pull out to the side with more room."""
        c, K = race.c, race.K
        G_ = c.n // K
        prog = race.progress.reshape(G_, K)
        d = c.d.reshape(G_, K)
        v = c.speed.reshape(G_, K)
        act = (c.active & (c.ghost <= 0)).reshape(G_, K)
        dp = prog[:, None, :] - prog[:, :, None]           # [g, me, other]: other's lead over me
        dd = d[:, None, :] - d[:, :, None]
        blocking = (dp > 2) & (dp < 40) & (np.abs(dd) < 2.8) & act[:, None, :] & act[:, :, None]
        v_block = np.where(blocking, v[:, None, :] + np.maximum(dp - 10, 0) * 0.4, np.inf).min(axis=2)
        vt = np.minimum(vt, v_block.reshape(-1))
        # side-step: aim 4.5 m beside the nearest blocker, on the side with more room
        near = np.where(blocking, dp, np.inf)
        j = near.argmin(axis=2)
        has = np.isfinite(near.min(axis=2)).reshape(-1)
        d_blk = np.take_along_axis(d, j, axis=1).reshape(-1)
        hw = race.track.half_width - 1.5
        side = np.where(d_blk > 0, -1.0, 1.0)
        target = np.where(has, np.clip(d_blk + side * 4.5, -hw, hw), self.home)
        self.offset += np.clip(target - self.offset, -0.6, 0.6)
        return vt

    def act(self, race):
        c, tr = race.c, self.track
        v = c.speed
        vt = self.profile[(c.seg[:, None] + np.arange(1, 4)[None]) % tr.n].min(axis=1) * self.skill
        if race.K > 1:
            vt = self._traffic(race, vt)
        pedal = np.clip((vt - v) * 0.6, -1, 1)
        look = 8.0 + 0.45 * v
        pos, _, _ = tr.point_at(c.s + look, self.offset)
        dx, dy = pos[:, 0] - c.x, pos[:, 1] - c.y
        alpha = np.arctan2(dy, dx) - c.yaw
        alpha = (alpha + np.pi) % (2 * np.pi) - np.pi
        delta = np.arctan2(2 * c.spec.wheelbase * np.sin(alpha), look)
        gain = 1.0 + v / 45.0                                # compensate high-speed understeer
        steer = np.clip(gain * delta / c.spec.max_steer + 0.02 * (self.offset - c.d), -1, 1)
        pedal = np.maximum(pedal, -1.0 + 0.7 * np.abs(steer))     # trail off the brakes while turning
        # crude traction control: lift when the rear slides, and catch slides with opposite lock
        rear_slip = np.abs(c.vy - c.spec.b * c.r) / np.maximum(np.abs(c.vx), 5.0)
        pedal = np.where(pedal > 0, pedal * np.clip(1.0 - (rear_slip - 0.03) * 15, 0.1, 1.0), pedal)
        pedal = np.where(pedal > 0, np.minimum(pedal, 1.0 - 0.5 * np.abs(steer) * (v < 40)), pedal)
        steer = np.clip(steer - 1.2 * np.arctan2(c.vy, np.maximum(c.vx, 5.0)) * (rear_slip > 0.05), -1, 1)
        return np.stack([steer, pedal], axis=1)
