"""Procedurally generated closed race tracks.

A track is a closed centreline sampled every ~4 m, a constant racing width, and per-point
wall offsets on each side (the run-off between the track edge and the barrier varies, so
some corners are forgiving and some are street-circuit tight). Cars are located on the track
with a local projection onto the centreline, which gives distance along the lap (s) and
lateral offset (d, positive to the left).
"""
import numpy as np

SPACING = 4.0
HALF_WIDTH = 7.0          # 14 m wide track
KERB_WIDTH = 1.0          # beyond the white line, still grippy
MIN_RADIUS = 18.0
FAR_SEPARATION = 220.0    # along-track distance beyond which two points count as "other parts" of the track
MIN_CLEARANCE = 2 * HALF_WIDTH + 12.0


def _catmull_rom_closed(ctrl, samples_per_seg=40):
    n = len(ctrl)
    u = np.linspace(0.0, 1.0, samples_per_seg, endpoint=False)[:, None]
    out = []
    for i in range(n):
        p0, p1, p2, p3 = ctrl[i - 1], ctrl[i], ctrl[(i + 1) % n], ctrl[(i + 2) % n]
        out.append(0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u ** 2
                          + (-p0 + 3 * p1 - 3 * p2 + p3) * u ** 3))
    return np.concatenate(out)


def _resample_closed(pts, spacing):
    closed = np.vstack([pts, pts[:1]])
    seg = np.linalg.norm(np.diff(closed, axis=0), axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    total = cum[-1]
    n = max(int(round(total / spacing)), 16)
    s = np.linspace(0.0, total, n, endpoint=False)
    x = np.interp(s, cum, closed[:, 0])
    y = np.interp(s, cum, closed[:, 1])
    return np.stack([x, y], axis=1)


def _curvature(pts):
    nxt = np.roll(pts, -1, axis=0)
    prv = np.roll(pts, 1, axis=0)
    h1 = np.arctan2(*(pts - prv).T[::-1])
    h2 = np.arctan2(*(nxt - pts).T[::-1])
    dh = (h2 - h1 + np.pi) % (2 * np.pi) - np.pi
    ds = 0.5 * (np.linalg.norm(nxt - pts, axis=1) + np.linalg.norm(pts - prv, axis=1))
    return dh / ds


def _window_min(a, half):
    """Circular sliding-window minimum."""
    out = a.copy()
    for k in range(1, half + 1):
        out = np.minimum(out, np.minimum(np.roll(a, k), np.roll(a, -k)))
    return out


def _smooth_circular(a, half):
    k = np.ones(2 * half + 1) / (2 * half + 1)
    padded = np.concatenate([a[-half:], a, a[:half]])
    return np.convolve(padded, k, mode="valid")


class Track:
    def __init__(self, centerline, wall_left, wall_right, seed=None):
        self.seed = seed
        self.pts = np.asarray(centerline, dtype=float)
        self.n = len(self.pts)
        nxt = np.roll(self.pts, -1, axis=0)
        seg = nxt - self.pts
        self.seg_len = np.linalg.norm(seg, axis=1)
        self.tangent = seg / self.seg_len[:, None]
        self.normal = np.stack([-self.tangent[:, 1], self.tangent[:, 0]], axis=1)   # points left
        self.cum = np.concatenate([[0.0], np.cumsum(self.seg_len)])
        self.length = self.cum[-1]
        self.heading = np.arctan2(self.tangent[:, 1], self.tangent[:, 0])
        self.curvature = _curvature(self.pts)
        self.half_width = HALF_WIDTH
        self.wall_left = np.asarray(wall_left, dtype=float)
        self.wall_right = np.asarray(wall_right, dtype=float)
        # vertex normals (average of adjacent segments) for drawing smooth edges
        vn = self.normal + np.roll(self.normal, 1, axis=0)
        self.vertex_normal = vn / np.linalg.norm(vn, axis=1)[:, None]

    # ------------------------------------------------------------------ generation
    @classmethod
    def generate(cls, seed=None, target_length=None):
        rng = np.random.default_rng(seed)
        for _attempt in range(200):
            length = target_length or rng.uniform(3600, 4800)
            n_ctrl = int(rng.integers(9, 16))
            base = np.linspace(0, 2 * np.pi, n_ctrl, endpoint=False)
            ang = base + rng.uniform(-0.35, 0.35, n_ctrl) * (2 * np.pi / n_ctrl)
            rad = rng.uniform(0.35, 1.0, n_ctrl)
            # squash into a random ellipse so tracks are not all round
            sx, sy = rng.uniform(0.7, 1.3), rng.uniform(0.7, 1.3)
            ctrl = np.stack([np.cos(ang) * rad * sx, np.sin(ang) * rad * sy], axis=1)
            pts = _catmull_rom_closed(ctrl)
            pts = _resample_closed(pts, 0.002)
            per = np.sum(np.linalg.norm(np.roll(pts, -1, axis=0) - pts, axis=1))
            pts = pts * (length / per)
            pts = _resample_closed(pts, SPACING)
            # relax corners tighter than the minimum radius
            for _ in range(400):
                k = np.abs(_curvature(pts))
                if k.max() < 1.0 / MIN_RADIUS:
                    break
                tight = _window_min(-(k > 1.0 / MIN_RADIUS).astype(float), 3) < 0
                avg = 0.5 * (np.roll(pts, 1, axis=0) + np.roll(pts, -1, axis=0))
                pts = np.where(tight[:, None], pts + 0.5 * (avg - pts), pts)
            else:
                continue
            pts = _resample_closed(pts, SPACING)
            if np.abs(_curvature(pts)).max() > 1.15 / MIN_RADIUS:
                continue
            # clearance between distant parts of the track
            n = len(pts)
            diff = pts[:, None, :] - pts[None, :, :]
            dist = np.sqrt((diff ** 2).sum(-1))
            idx = np.arange(n)
            sep = np.abs(idx[:, None] - idx[None, :])
            sep = np.minimum(sep, n - sep) * SPACING
            dist[sep < FAR_SEPARATION] = np.inf
            clearance = dist.min(axis=1)
            if clearance.min() < MIN_CLEARANCE:
                continue
            if rng.random() < 0.5:     # random driving direction
                pts = pts[::-1].copy()
                clearance = clearance[::-1].copy()
            pts, clearance = cls._place_start(pts, clearance)
            wl, wr = cls._walls(pts, clearance, rng)
            return cls(pts, wl, wr, seed=seed)
        raise RuntimeError("could not generate a valid track")

    @staticmethod
    def _place_start(pts, clearance):
        """Roll the arrays so index 0 sits ~60% of the way down the longest straight."""
        k = np.abs(_curvature(pts))
        straight = _smooth_circular(k, 3) < 1.0 / 400.0
        n = len(pts)
        best_len, best_start, run, start = 0, 0, 0, 0
        for i in range(2 * n):
            if straight[i % n]:
                if run == 0:
                    start = i
                run += 1
                if run > best_len and run <= n:
                    best_len, best_start = run, start
            else:
                run = 0
        shift = (best_start + int(best_len * 0.6)) % n
        return np.roll(pts, -shift, axis=0), np.roll(clearance, -shift)

    @staticmethod
    def _walls(pts, clearance, rng):
        n = len(pts)
        s = np.arange(n) * SPACING
        L = n * SPACING
        k = _curvature(pts)
        out = []
        for side in (1.0, -1.0):       # left, right
            noise = np.zeros(n)
            for f in range(1, 6):
                noise += rng.normal(0, 1.0 / f) * np.sin(2 * np.pi * f * s / L + rng.uniform(0, 2 * np.pi))
            runoff = 3.0 + 16.0 * np.clip(0.5 + 0.45 * noise, 0.0, 1.0)
            # inside of a corner: keep the wall well within the corner radius
            inside = side * k > 1e-6
            radius_limit = np.where(inside, 0.7 / np.maximum(side * k, 1e-6) - HALF_WIDTH, np.inf)
            limit = np.minimum(radius_limit, clearance / 2.0 - HALF_WIDTH - 1.0)
            limit = _window_min(limit, 8)
            runoff = np.clip(np.minimum(runoff, limit), 1.5, None)
            runoff = _window_min(runoff, 2)
            runoff = _smooth_circular(runoff, 3)
            out.append(HALF_WIDTH + runoff)
        return out[0], out[1]

    # ------------------------------------------------------------------ queries
    def locate(self, x, y):
        """Global nearest-segment search (used when placing cars)."""
        p = np.stack([np.atleast_1d(x), np.atleast_1d(y)], axis=1)
        d2 = ((p[:, None, :] - self.pts[None, :, :]) ** 2).sum(-1)
        return d2.argmin(axis=1)

    def project(self, x, y, seg, back=3, ahead=10):
        """Project points onto the centreline, searching a window around `seg`.

        Returns (seg, s, d, wall_l, wall_r): segment index, distance along the lap,
        signed lateral offset (left positive), and the wall offsets at that point.
        """
        offs = np.arange(-back, ahead + 1)
        idx = (seg[:, None] + offs[None, :]) % self.n
        A = self.pts[idx]
        T = self.tangent[idx]
        L = self.seg_len[idx]
        AP = np.stack([x, y], axis=1)[:, None, :] - A
        t = np.clip((AP * T).sum(-1), 0.0, L)
        closest = A + T * t[..., None]
        d2 = ((np.stack([x, y], axis=1)[:, None, :] - closest) ** 2).sum(-1)
        k = d2.argmin(axis=1)
        rows = np.arange(len(x))
        sidx = idx[rows, k]
        tt = t[rows, k]
        ap = AP[rows, k]
        tan = T[rows, k]
        d = tan[:, 0] * ap[:, 1] - tan[:, 1] * ap[:, 0]
        s = self.cum[sidx] + tt
        frac = tt / self.seg_len[sidx]
        nxt = (sidx + 1) % self.n
        wl = self.wall_left[sidx] * (1 - frac) + self.wall_left[nxt] * frac
        wr = self.wall_right[sidx] * (1 - frac) + self.wall_right[nxt] * frac
        return sidx, s, d, wl, wr

    def point_at(self, s, d=0.0):
        """World position and heading at distance s along the lap with lateral offset d."""
        s = np.mod(np.asarray(s, dtype=float), self.length)
        i = np.clip(np.searchsorted(self.cum, s, side="right") - 1, 0, self.n - 1)
        t = s - self.cum[i]
        pos = self.pts[i] + self.tangent[i] * t[..., None] + self.normal[i] * np.asarray(d)[..., None]
        return pos, self.heading[i], i

    def edge(self, offset):
        """Polyline offset from the centreline (scalar or per-point array)."""
        return self.pts + self.vertex_normal * np.asarray(offset)[..., None] if np.ndim(offset) else \
            self.pts + self.vertex_normal * offset

    def to_dict(self):
        return {"pts": self.pts, "wall_left": self.wall_left, "wall_right": self.wall_right}
