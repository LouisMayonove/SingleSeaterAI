"""Vectorised top-down single-seater physics.

Every quantity is a numpy array over all cars, so hundreds of cars can be simulated at once.

Model summary
-------------
* Dynamic bicycle model (front/rear axle) with a magic-formula lateral tyre curve and a
  friction circle that couples braking/traction with cornering grip.
* Aero downforce and drag grow with speed^2. Downforce is split front/rear and adds to the
  tyre normal loads, so fast corners have far more grip than slow ones.
* Longitudinal load transfer under braking/acceleration.
* Tyres: per-axle wear and temperature driven by the sliding power of the tyre. Grip depends
  on compound, wear (with a "cliff" near the end of life) and distance from the temperature window.
* Dirty air: a car in another car's wake loses downforce and its tyres run hotter; close behind
  it also gets a slipstream (less drag).
* Walls and car-to-car contact are rigid-body impulses at the contact point, so hits can spin
  cars. Contact damages components depending on where the car was hit and how hard.
"""
import numpy as np

from .config import G, RHO, CarSpec, COMPOUNDS, MEDIUM
from .genetics import SETUP, IDX, DEFAULT_GENES
from .track import KERB_WIDTH

COMP_GRIP = np.array([c.grip for c in COMPOUNDS])
COMP_WEAR = np.array([c.wear_rate for c in COMPOUNDS])
COMP_TOPT = np.array([c.t_opt for c in COMPOUNDS])

WEAR_K = 1.0e-7          # wear per joule of sliding energy (before compound / race multipliers)
HEAT_K = 2.2e-4          # deg C per joule of sliding energy
COOL_K = 0.020           # cooling rate (1/s), increased with speed
T_AMBIENT = 30.0
T_BLANKET = 85.0

CIRCLE_OFFS = np.array([1.8, 0.0, -1.8])   # car collision shape: 3 circles along the body
CIRCLE_R = 1.0
HALF_LEN = 2.8
HALF_WID = 1.0
RESTITUTION_CAR = 0.25
RESTITUTION_WALL = 0.15
FRICTION_CONTACT = 0.35


class Cars:
    """State of N cars (structure of arrays)."""

    def __init__(self, n, spec=None):
        self.n = n
        self.spec = spec or CarSpec()
        z = lambda v=0.0: np.full(n, v, dtype=float)
        self.x, self.y, self.yaw = z(), z(), z()
        self.vx, self.vy, self.r = z(), z(), z()
        self.delta = z()
        self.steer_cmd, self.pedal = z(), z()
        self.ax_f = z()                       # filtered longitudinal accel (load transfer)
        # setup (decoded from the genome; see set_setup)
        self.front_wing, self.rear_wing = z(0.5), z(0.5)
        self.brake_bias, self.rear_grip, self.camber = z(0.58), z(1.08), z(0.5)
        self.set_setup(np.tile(DEFAULT_GENES, (n, 1)))
        self.compound = np.full(n, MEDIUM, dtype=int)
        self.wear = np.zeros((n, 2))          # front, rear  (0 new .. 1 dead)
        self.temp = np.full((n, 2), T_BLANKET)
        self.slide_power = np.zeros((n, 2))
        self.fuel = z()
        self.dmg_wing, self.dmg_floor, self.dmg_susp, self.dmg_chassis = z(), z(), z(), z()
        self.puncture = np.zeros((n, 2))
        self.steer_pull = z()                 # bent steering from suspension damage
        self.active = np.ones(n, dtype=bool)  # being simulated (not pitting / retired / finished)
        self.dnf = np.zeros(n, dtype=bool)
        self.ghost = z()                      # seconds of no-collision time left (pit exit)
        self.wake, self.slip = z(), z()       # dirty air / slipstream factors 0..1
        self.offtrack = np.zeros(n, dtype=bool)
        # track-relative state
        self.seg = np.zeros(n, dtype=int)
        self.s, self.d = z(), z()
        self.wall_l, self.wall_r = z(10.0), z(10.0)

    def set_setup(self, genes):
        """Build each car from the setup chromosome of its genome (values in 0..1)."""
        g = np.asarray(genes, dtype=float)
        self.front_wing = g[:, IDX["front_wing"]].copy()
        self.rear_wing = g[:, IDX["rear_wing"]].copy()
        self.brake_bias = SETUP[IDX["brake_bias"]].decode(g[:, IDX["brake_bias"]])
        self.rear_grip = 1.0 + self.spec.rear_grip_range * g[:, IDX["mech_balance"]]
        self.camber = g[:, IDX["camber"]].copy()

    def aero(self):
        """Front ClA, rear ClA and CdA of each car's setup (before damage and dirty air)."""
        sp = self.spec
        clf = sp.clf_base + sp.clf_range * self.front_wing
        clr = sp.clr_base + sp.clr_range * self.rear_wing
        cda = sp.cda_base + sp.cda_front * self.front_wing + sp.cda_rear * self.rear_wing
        return clf, clr, cda

    @property
    def speed(self):
        return np.hypot(self.vx, self.vy)

    def world_velocity(self, idx=slice(None)):
        c, s = np.cos(self.yaw[idx]), np.sin(self.yaw[idx])
        return self.vx[idx] * c - self.vy[idx] * s, self.vx[idx] * s + self.vy[idx] * c

    def set_world_velocity(self, idx, wx, wy):
        c, s = np.cos(self.yaw[idx]), np.sin(self.yaw[idx])
        self.vx[idx] = wx * c + wy * s
        self.vy[idx] = -wx * s + wy * c

    def grip_factor(self):
        """Tyre grip multiplier per axle (compound x wear x temperature x damage)."""
        topt = COMP_TOPT[self.compound][:, None]
        wear_f = 1.0 - 0.12 * self.wear - 1.5 * np.maximum(self.wear - 0.7, 0.0) ** 2
        temp_f = np.clip(1.0 - 7e-5 * (self.temp - topt) ** 2, 0.8, 1.0)
        punct = 1.0 - 0.6 * self.puncture
        susp = (1.0 - 0.3 * self.dmg_susp)[:, None]
        camber = (1.0 + 0.03 * self.camber)[:, None]
        return COMP_GRIP[self.compound][:, None] * wear_f * temp_f * punct * susp * camber


# ---------------------------------------------------------------------------- dynamics
def integrate(c: Cars, track, dt, tyre_wear=1.0, fuel_burn=0.0):
    sp = c.spec
    act = c.active
    m = sp.mass + c.fuel
    v = c.speed
    q = 0.5 * RHO * v * v
    L = sp.wheelbase

    # --- aero
    clf, clr, cda = c.aero()
    loss = (1.0 - 0.40 * c.wake) * (1.0 - 0.45 * c.dmg_floor)
    cda = cda * (1.0 - 0.35 * c.slip) * (1.0 + 0.10 * c.dmg_wing)
    down_f = q * clf * loss * (1.0 - 0.6 * c.dmg_wing)
    down_r = q * clr * loss
    drag = q * cda

    # --- normal loads with longitudinal load transfer
    wt = m * sp.h_cg / L * c.ax_f
    fz_f = np.maximum(m * G * sp.b / L + down_f - wt, 0.15 * m * G * sp.b / L)
    fz_r = np.maximum(m * G * sp.a / L + down_r + wt, 0.15 * m * G * sp.a / L)

    # --- grip
    c.offtrack = np.abs(c.d) > track.half_width + KERB_WIDTH
    surf = np.where(c.offtrack, 0.55, 1.0)
    mu = sp.mu * c.grip_factor() * surf[:, None]
    cap_f = mu[:, 0] * fz_f
    cap_r = mu[:, 1] * fz_r * c.rear_grip

    # --- steering actuator (rate limited)
    target = np.clip(c.steer_cmd, -1, 1) * sp.max_steer + c.steer_pull
    c.delta += np.clip(target - c.delta, -sp.steer_rate * dt, sp.steer_rate * dt)
    delta = c.delta

    # --- longitudinal forces
    pedal = np.clip(c.pedal, -1, 1)
    throttle = np.maximum(pedal, 0.0)
    brake = np.maximum(-pedal, 0.0)
    moving_fwd = c.vx > 0.5
    reversing = (~moving_fwd) & (pedal < -0.3)
    f_drive = throttle * np.minimum(sp.power / np.maximum(c.vx, 5.0), sp.max_drive_force)
    f_brake = np.where(moving_fwd, brake * sp.max_brake_force, 0.0)
    # Fronts can lock (understeer). Rear braking is brake-by-wire limited so the rears never
    # lock, as on a real F1 car. Traction is NOT managed: too much throttle spins the rears.
    fx_f = -np.minimum(f_brake * c.brake_bias, 0.98 * cap_f)
    rear_brake = np.minimum(f_brake * (1 - c.brake_bias), 0.75 * cap_r)
    fx_r = f_drive - rear_brake - np.where(reversing, 3500.0 * brake, 0.0)
    fx_r = np.clip(fx_r, -0.98 * cap_r, 0.98 * cap_r)

    # --- lateral forces (magic formula, limited by what traction/braking leaves)
    vxs = np.maximum(np.abs(c.vx), 1.0)
    alpha_f = np.arctan2(c.vy + sp.a * c.r, vxs) - delta
    alpha_r = np.arctan2(c.vy - sp.b * c.r, vxs)
    dy_f = np.sqrt(np.maximum(cap_f ** 2 - fx_f ** 2, 0.0))
    dy_r = np.sqrt(np.maximum(cap_r ** 2 - fx_r ** 2, 0.0))
    fy_f = -dy_f * np.sin(sp.mf_c * np.arctan(sp.mf_b * alpha_f))
    fy_r = -dy_r * np.sin(sp.mf_c * np.arctan(sp.mf_b_rear * alpha_r))
    w = np.clip((v - 2.0) / 3.0, 0.0, 1.0)      # 0 at walking pace: kinematic model takes over
    fy_f *= w
    fy_r *= w

    # --- resistances (gravel traps slow the car hard)
    resist = drag + sp.rolling_resist * m * G + np.where(c.offtrack, 0.45 * m * G * np.minimum(v / 3.0, 1.0), 0.0)
    resist = resist * np.sign(c.vx)

    cd, sd = np.cos(delta), np.sin(delta)
    fx = fx_r + fx_f * cd - fy_f * sd - resist
    fy = fy_r + fy_f * cd + fx_f * sd
    mz = sp.a * (fy_f * cd + fx_f * sd) - sp.b * fy_r
    ax = fx / m
    ay = fy / m

    vx_new = c.vx + (ax + c.vy * c.r) * dt
    vy_new = c.vy + (ay - c.vx * c.r) * dt
    r_new = c.r + mz / sp.iz * dt

    # resistances/brakes must not push the car backwards (or forwards when reversing)
    slow = v < 3.0
    stop_fwd = slow & (c.vx >= 0) & (vx_new < 0) & ~reversing
    stop_rev = slow & (c.vx <= 0) & (vx_new > 0) & (throttle <= 0)
    vx_new = np.where(stop_fwd | stop_rev, 0.0, vx_new)
    vx_new = np.maximum(vx_new, -5.0)

    # blend into a kinematic model at very low speed (tyre model is stiff/unstable there)
    r_kin = vx_new * np.tan(delta) / L
    vy_new = w * vy_new + (1 - w) * r_kin * sp.b
    r_new = w * r_new + (1 - w) * r_kin

    # --- tyre sliding power -> wear and temperature
    util_xf = np.abs(fx_f) / np.maximum(cap_f, 1.0)
    util_xr = np.abs(fx_r) / np.maximum(cap_r, 1.0)
    p_f = np.abs(fy_f) * vxs * np.abs(np.sin(alpha_f)) + np.abs(fx_f) * v * 0.06 * util_xf ** 2
    p_r = np.abs(fy_r) * vxs * np.abs(np.sin(alpha_r)) + np.abs(fx_r) * v * 0.06 * util_xr ** 2
    p = np.stack([p_f, p_r], axis=1)
    p = np.where(act[:, None], p, 0.0)
    c.slide_power = p
    wear_mult = (COMP_WEAR[c.compound] * (1.0 + 0.5 * c.camber))[:, None]
    c.wear = np.minimum(c.wear + tyre_wear * WEAR_K * wear_mult * p * dt, 1.0)
    heat = HEAT_K * p * ((1.0 + 0.6 * c.wake) * (1.0 + 0.3 * c.camber))[:, None]
    cool = COOL_K * (c.temp - T_AMBIENT) * (1.0 + v / 40.0)[:, None]
    c.temp = np.where(act[:, None], c.temp + (heat - cool) * dt, c.temp)

    if fuel_burn > 0:
        c.fuel = np.where(act, np.maximum(c.fuel - fuel_burn * throttle * dt, 0.0), c.fuel)

    # --- commit (only active cars move)
    cy, sy = np.cos(c.yaw), np.sin(c.yaw)
    c.vx = np.where(act, vx_new, c.vx)
    c.vy = np.where(act, vy_new, c.vy)
    c.r = np.where(act, r_new, c.r)
    c.x = np.where(act, c.x + (c.vx * cy - c.vy * sy) * dt, c.x)
    c.y = np.where(act, c.y + (c.vx * sy + c.vy * cy) * dt, c.y)
    c.yaw = np.where(act, c.yaw + c.r * dt, c.yaw)
    c.ax_f += (np.where(act, ax, 0.0) - c.ax_f) * min(1.0, dt * 12.0)
    c.ghost = np.maximum(c.ghost - dt, 0.0)


# ---------------------------------------------------------------------------- damage
def apply_damage(c: Cars, idx, sev, lx, ly, scale, rng, punctures=True):
    """Damage cars `idx` hit with closing speed `sev` (m/s) at local point (lx, ly).

    Returns a bool array: True where the hit caused meaningful damage (wing, puncture,
    suspension or retirement) - used by the stewards to size penalties.
    """
    if scale <= 0 or len(idx) == 0:
        return np.zeros(len(idx), dtype=bool)
    eff = np.maximum(sev - 2.5, 0.0) * scale
    side = np.abs(ly) > 0.5
    nose = lx >= 2.3
    front_wheel = (lx > 0.8) & (lx < 2.3) & side
    rear_wheel = (lx < -1.0) & side
    body = ~(nose | front_wheel | rear_wheel)

    wing_before = c.dmg_wing[idx].copy()
    punct_before = c.puncture[idx].sum(axis=1)
    susp_before = c.dmg_susp[idx].copy()

    np.add.at(c.dmg_wing, idx, np.where(nose | (front_wheel & (sev > 6)), eff / 9.0, 0.0))
    np.add.at(c.dmg_floor, idx, np.where(body, eff / 16.0, 0.0))
    susp_hit = np.where(front_wheel | rear_wheel, np.maximum(sev - 6.0, 0.0) * scale / 12.0, 0.0)
    np.add.at(c.dmg_susp, idx, susp_hit)
    np.add.at(c.steer_pull, idx, susp_hit * rng.choice([-0.03, 0.03], size=len(idx)) * (front_wheel))
    np.add.at(c.dmg_chassis, idx, (np.maximum(sev - 3.0, 0.0) / 20.0) ** 2 * scale)

    p_punct = np.clip((sev - 2.0) / 7.0, 0.0, 0.85) * scale
    roll = rng.random(len(idx)) < p_punct
    axle = np.where(front_wheel, 0, 1)
    hit_wheel = roll & (front_wheel | rear_wheel) & punctures
    c.puncture[idx[hit_wheel], axle[hit_wheel]] = 1.0

    np.clip(c.dmg_wing, 0, 1, out=c.dmg_wing)
    np.clip(c.dmg_floor, 0, 1, out=c.dmg_floor)
    np.clip(c.dmg_susp, 0, 1, out=c.dmg_susp)
    np.clip(c.steer_pull, -0.06, 0.06, out=c.steer_pull)
    out = (c.dmg_susp >= 1.0) | (c.dmg_chassis >= 1.0)
    newly_out = out & ~c.dnf
    c.dnf |= out
    c.active &= ~out
    significant = ((c.dmg_wing[idx] - wing_before) > 0.15) | (c.puncture[idx].sum(axis=1) > punct_before) \
        | ((c.dmg_susp[idx] - susp_before) > 0.15) | newly_out[idx]
    return significant


def _cross(ax, ay, bx, by):
    return ax * by - ay * bx


# ---------------------------------------------------------------------------- walls
def walls(c: Cars, track, damage_scale, rng):
    """Update track position, resolve barrier contact. Returns indices of cars that hit hard."""
    seg, s, d, wl, wr = track.project(c.x, c.y, c.seg)
    c.seg, c.s, c.d, c.wall_l, c.wall_r = seg, s, d, wl, wr
    rel = c.yaw - track.heading[seg]
    ext = HALF_WID * np.abs(np.cos(rel)) + HALF_LEN * np.abs(np.sin(rel))
    pen_l = d + ext - wl
    pen_r = -d + ext - wr
    hit = c.active & ((pen_l > 0) | (pen_r > 0))
    if not hit.any():
        return np.array([], dtype=int)
    i = np.nonzero(hit)[0]
    left = pen_l[i] > pen_r[i]
    pen = np.where(left, pen_l[i], pen_r[i])
    nrm = track.normal[seg[i]] * np.where(left, 1.0, -1.0)[:, None]     # outward wall normal
    nx, ny = nrm[:, 0], nrm[:, 1]
    c.x[i] -= nx * pen
    c.y[i] -= ny * pen

    # contact point: the car corner furthest into the wall
    hx, hy = np.cos(c.yaw[i]), np.sin(c.yaw[i])
    sx_, sy_ = -hy, hx
    best = None
    for fl in (HALF_LEN, -HALF_LEN):
        for fw in (HALF_WID, -HALF_WID):
            px, py = hx * fl + sx_ * fw, hy * fl + sy_ * fw
            proj = px * nx + py * ny
            if best is None:
                best = [proj, px, py, np.full(len(i), fl), np.full(len(i), fw)]
            else:
                m = proj > best[0]
                for k, val in enumerate((proj, px, py, fl, fw)):
                    best[k] = np.where(m, val, best[k])
    _, rx, ry, lx, ly = best

    wx, wy = c.world_velocity(i)
    w = c.r[i]
    vpx, vpy = wx - w * ry, wy + w * rx
    vn = vpx * nx + vpy * ny
    sp = c.spec
    m = sp.mass + c.fuel[i]
    rn = _cross(rx, ry, nx, ny)
    jn = np.where(vn > 0, (1 + RESTITUTION_WALL) * vn / (1 / m + rn ** 2 / sp.iz), 0.0)
    tx, ty = -ny, nx
    vt = vpx * tx + vpy * ty
    rt = _cross(rx, ry, tx, ty)
    jt = np.clip(vt / (1 / m + rt ** 2 / sp.iz), -FRICTION_CONTACT * jn, FRICTION_CONTACT * jn)
    px_, py_ = -(jn * nx + jt * tx), -(jn * ny + jt * ty)
    wx += px_ / m
    wy += py_ / m
    c.r[i] = np.clip(w + _cross(rx, ry, px_, py_) / sp.iz, -6.0, 6.0)
    c.set_world_velocity(i, wx, wy)

    sev = np.maximum(vn, 0.0)
    hard = sev > 2.5
    if hard.any():
        apply_damage(c, i[hard], sev[hard], lx[hard], ly[hard], damage_scale, rng, punctures=False)
    return i[hard]


# ---------------------------------------------------------------------------- car contact
def collide(c: Cars, group_size, damage_scale, rng):
    """Resolve car-to-car contacts within each group of `group_size` consecutive cars.

    Returns a dict of contact events (arrays), including who the stewards blame.
    """
    K = group_size
    if K < 2:
        return None
    n = c.n
    G_ = n // K
    can = (c.active & (c.ghost <= 0)).reshape(G_, K)
    px = c.x.reshape(G_, K)
    py = c.y.reshape(G_, K)
    dx = px[:, None, :] - px[:, :, None]
    dy = py[:, None, :] - py[:, :, None]
    near = (dx * dx + dy * dy < (2 * HALF_LEN + 0.6) ** 2) & can[:, :, None] & can[:, None, :]
    near &= np.triu(np.ones((K, K), dtype=bool), 1)[None]
    g, a, b = np.nonzero(near)
    if len(g) == 0:
        return None
    i = g * K + a
    j = g * K + b

    hix, hiy = np.cos(c.yaw[i]), np.sin(c.yaw[i])
    hjx, hjy = np.cos(c.yaw[j]), np.sin(c.yaw[j])
    cix = c.x[i][:, None] + hix[:, None] * CIRCLE_OFFS
    ciy = c.y[i][:, None] + hiy[:, None] * CIRCLE_OFFS
    cjx = c.x[j][:, None] + hjx[:, None] * CIRCLE_OFFS
    cjy = c.y[j][:, None] + hjy[:, None] * CIRCLE_OFFS
    ddx = cjx[:, None, :] - cix[:, :, None]          # (pairs, circle_i, circle_j)
    ddy = cjy[:, None, :] - ciy[:, :, None]
    dist = np.sqrt(ddx ** 2 + ddy ** 2).reshape(len(i), 9)
    k = dist.argmin(axis=1)
    dmin = dist[np.arange(len(i)), k]
    hit = dmin < 2 * CIRCLE_R
    if not hit.any():
        return None
    i, j, k, dmin = i[hit], j[hit], k[hit], dmin[hit]
    hix, hiy, hjx, hjy = hix[hit], hiy[hit], hjx[hit], hjy[hit]
    ca, cb = k // 3, k % 3
    rows = np.arange(len(i))
    ax_, ay_ = cix[hit][rows, ca], ciy[hit][rows, ca]
    bx_, by_ = cjx[hit][rows, cb], cjy[hit][rows, cb]
    dmin = np.maximum(dmin, 1e-6)
    nx, ny = (bx_ - ax_) / dmin, (by_ - ay_) / dmin     # normal from i to j
    pen = 2 * CIRCLE_R - dmin
    cpx, cpy = ax_ + nx * (CIRCLE_R - pen / 2), ay_ + ny * (CIRCLE_R - pen / 2)
    rix, riy = cpx - c.x[i], cpy - c.y[i]
    rjx, rjy = cpx - c.x[j], cpy - c.y[j]

    wix, wiy = c.world_velocity(i)
    wjx, wjy = c.world_velocity(j)
    oi, oj = c.r[i], c.r[j]
    vix, viy = wix - oi * riy, wiy + oi * rix
    vjx, vjy = wjx - oj * rjy, wjy + oj * rjx
    rvx, rvy = vjx - vix, vjy - viy
    vn = rvx * nx + rvy * ny                           # < 0 when closing
    sp = c.spec
    mi, mj = sp.mass + c.fuel[i], sp.mass + c.fuel[j]
    I = sp.iz
    rin, rjn = _cross(rix, riy, nx, ny), _cross(rjx, rjy, nx, ny)
    kn = 1 / mi + 1 / mj + rin ** 2 / I + rjn ** 2 / I
    jn = np.where(vn < 0, -(1 + RESTITUTION_CAR) * vn / kn, 0.0)
    tx, ty = -ny, nx
    vt = rvx * tx + rvy * ty
    rit, rjt = _cross(rix, riy, tx, ty), _cross(rjx, rjy, tx, ty)
    kt = 1 / mi + 1 / mj + rit ** 2 / I + rjt ** 2 / I
    jt = np.clip(-vt / kt, -FRICTION_CONTACT * jn, FRICTION_CONTACT * jn)
    Px, Py = jn * nx + jt * tx, jn * ny + jt * ty

    # accumulate velocity changes (a car may touch two others at once)
    dvx = np.zeros(c.n)
    dvy = np.zeros(c.n)
    dw = np.zeros(c.n)
    dpx = np.zeros(c.n)
    dpy = np.zeros(c.n)
    np.add.at(dvx, i, -Px / mi)
    np.add.at(dvy, i, -Py / mi)
    np.add.at(dw, i, -_cross(rix, riy, Px, Py) / I)
    np.add.at(dvx, j, Px / mj)
    np.add.at(dvy, j, Py / mj)
    np.add.at(dw, j, _cross(rjx, rjy, Px, Py) / I)
    np.add.at(dpx, i, -nx * pen * 0.5)
    np.add.at(dpy, i, -ny * pen * 0.5)
    np.add.at(dpx, j, nx * pen * 0.5)
    np.add.at(dpy, j, ny * pen * 0.5)
    touched = np.unique(np.concatenate([i, j]))
    wx, wy = c.world_velocity(touched)
    c.set_world_velocity(touched, wx + dvx[touched], wy + dvy[touched])
    c.r[touched] = np.clip(c.r[touched] + dw[touched], -6.0, 6.0)
    c.x[touched] += dpx[touched]
    c.y[touched] += dpy[touched]

    sev = np.maximum(-vn, 0.0)
    # local contact coordinates on each car (x forward, y left)
    lxi, lyi = rix * hix + riy * hiy, -rix * hiy + riy * hix
    lxj, lyj = rjx * hjx + rjy * hjy, -rjx * hjy + rjy * hjx
    sig_i = apply_damage(c, i, sev, lxi, lyi, damage_scale, rng)
    sig_j = apply_damage(c, j, sev, lxj, lyj, damage_scale, rng)

    # --- stewards' view of who caused it
    i_front, j_front = lxi > 1.6, lxj > 1.6
    ui = wix * nx + wiy * ny          # i's speed towards j
    uj = -(wjx * nx + wjy * ny)       # j's speed towards i
    fault = np.full(len(i), -1)
    fault = np.where(i_front & ~j_front, i, fault)
    fault = np.where(j_front & ~i_front, j, fault)
    both = (i_front == j_front)
    fault = np.where(both & (ui - uj > 1.5), i, fault)
    fault = np.where(both & (uj - ui > 1.5), j, fault)
    return {"i": i, "j": j, "sev": sev, "fault": fault, "sig_i": sig_i, "sig_j": sig_j}


# ---------------------------------------------------------------------------- dirty air
def wake(c: Cars, group_size):
    """Dirty-air (downforce loss) and slipstream (drag reduction) factors from cars ahead."""
    K = group_size
    if K < 2:
        c.wake[:] = 0.0
        c.slip[:] = 0.0
        return
    G_ = c.n // K
    px, py = c.x.reshape(G_, K), c.y.reshape(G_, K)
    hx, hy = np.cos(c.yaw).reshape(G_, K), np.sin(c.yaw).reshape(G_, K)
    act = c.active.reshape(G_, K)
    # [g, leader l, follower f]
    dx = px[:, None, :] - px[:, :, None]
    dy = py[:, None, :] - py[:, :, None]
    along = dx * hx[:, :, None] + dy * hy[:, :, None]
    lat = -dx * hy[:, :, None] + dy * hx[:, :, None]
    dist = -along - HALF_LEN
    aligned = hx[:, :, None] * hx[:, None, :] + hy[:, :, None] * hy[:, None, :] > 0.5
    valid = (dist > 0) & (dist < 160) & aligned & act[:, :, None] & act[:, None, :]
    width = 1.8 + 0.03 * np.maximum(dist, 0)
    latf = np.exp(-(lat / width) ** 2)
    wk = np.where(valid, latf * np.exp(-np.maximum(dist, 0) / 45.0), 0.0)
    sl = np.where(valid, latf * np.exp(-np.maximum(dist, 0) / 22.0), 0.0)
    c.wake = (1 - np.prod(1 - wk, axis=1)).reshape(-1)
    c.slip = (1 - np.prod(1 - sl, axis=1)).reshape(-1)
