"""Physical constants, car specification, tyre compounds and race settings.

Numbers are ballpark F1 values, tuned to *feel* right rather than to match a real car.
"""
from dataclasses import dataclass, asdict

G = 9.81          # gravity (m/s^2)
RHO = 1.225       # air density (kg/m^3)


@dataclass
class CarSpec:
    mass: float = 798.0            # car + driver, without fuel (kg)
    iz: float = 1100.0             # yaw inertia (kg m^2)
    a: float = 1.60                # CG -> front axle (m)
    b: float = 2.00                # CG -> rear axle (m)
    h_cg: float = 0.30             # CG height, for longitudinal load transfer (m)
    length: float = 5.6
    width: float = 2.0

    power: float = 750e3           # W
    max_drive_force: float = 16000.0
    max_brake_force: float = 52000.0
    brake_bias: float = 0.58       # share of braking on the front axle
    max_steer: float = 0.30        # rad at the wheels
    steer_rate: float = 2.2        # rad/s steering actuator speed

    # Aero. The "wing" setup gene (0..1) trades downforce for drag.
    cla_base: float = 3.4
    cla_range: float = 1.8         # ClA = 3.4 .. 5.2
    cda_base: float = 1.05
    cda_range: float = 0.45        # CdA = 1.05 .. 1.50
    aero_balance: float = 0.44     # share of downforce on the front axle

    mu: float = 1.75               # peak tyre friction coefficient (fresh soft, in window)
    rolling_resist: float = 0.012

    # Magic-formula lateral tyre curve: peak near ~6 deg slip, ~75% grip when fully sliding
    mf_b: float = 14.0
    mf_b_rear: float = 17.0        # stiffer, wider rear tyres -> stable, slightly understeering car
    rear_grip: float = 1.08
    mf_c: float = 1.45

    @property
    def wheelbase(self):
        return self.a + self.b


@dataclass(frozen=True)
class Compound:
    name: str
    letter: str
    grip: float          # multiplier on mu
    wear_rate: float     # multiplier on wear
    t_opt: float         # optimal temperature (C)
    color: tuple


COMPOUNDS = (
    Compound("soft", "S", 1.000, 1.70, 95.0, (230, 40, 50)),
    Compound("medium", "M", 0.975, 1.00, 100.0, (250, 210, 40)),
    Compound("hard", "H", 0.950, 0.60, 105.0, (240, 240, 240)),
)
SOFT, MEDIUM, HARD = 0, 1, 2


@dataclass
class RaceConfig:
    mode: str = "laps"             # "laps": finish n_laps fastest; "time": go furthest in time_limit
    n_laps: int = 5
    time_limit: float = 300.0      # seconds (hard cap in laps mode, race length in time mode)
    collisions: bool = True
    damage_scale: float = 1.0      # 0 = indestructible cars, 1 = full damage
    dirty_air: bool = True
    tyre_wear: float = 1.0         # wear multiplier; races are short, so wear is accelerated
    fuel_kg: float = 25.0          # starting fuel
    pitstops: bool = True
    pit_loss: float = 20.0         # seconds lost for a stop (pit lane + stationary)
    stewards: bool = True
    dt: float = 1.0 / 120.0        # physics timestep
    control_every: int = 6         # AI acts every N physics steps (20 Hz)
    stuck_timeout: float = 6.0     # time-trial: stop cars that make no progress for this long

    def to_dict(self):
        return asdict(self)


POINTS = (25, 18, 15, 12, 10, 8, 6, 4, 2, 1)

TEAMS = (
    ("Vortex", (0, 160, 255)),
    ("Apex", (255, 120, 0)),
    ("Corsa", (220, 20, 60)),
    ("Falco", (0, 200, 120)),
    ("Nimbus", (160, 90, 255)),
    ("Strada", (255, 215, 0)),
    ("Kestrel", (0, 230, 230)),
    ("Torque", (255, 90, 180)),
    ("Zenith", (170, 170, 170)),
    ("Brava", (120, 220, 40)),
)
