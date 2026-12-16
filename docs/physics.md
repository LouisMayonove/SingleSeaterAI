# Car physics

All physics lives in [`singleseater/physics.py`](../singleseater/physics.py); the car parameters are in
[`singleseater/config.py`](../singleseater/config.py) (`CarSpec`). Every quantity is a numpy array over
all cars, so hundreds of cars run in one vectorised simulation step.

The numbers are ballpark F1 values tuned to *feel* right, not data from a real car. With the default
setup the car reaches about **350 km/h**, corners at **5–6 g** in fast corners, and laps a 4 km track
in about a minute.

## Timestep

| Setting | Default | Where |
|---|---|---|
| Physics step | 1/120 s | `RaceConfig.dt` |
| Driver decisions | every 6 physics steps (20 Hz) | `RaceConfig.control_every` |

## Vehicle model

A **dynamic bicycle model**: one front and one rear axle, with state

| State | Meaning |
|---|---|
| `x, y, yaw` | world position and heading |
| `vx, vy` | velocity in the car's frame (forward, left) |
| `r` | yaw rate |
| `delta` | front wheel steering angle (rate-limited actuator) |

Controls are two numbers in [-1, 1]: **steering** and **pedal** (positive = throttle,
negative = brake, held negative at a standstill = reverse).

Below about 2–5 m/s the tyre model is numerically stiff, so the car blends into a simple kinematic
model (it goes where the wheels point). Above 5 m/s it is fully dynamic.

## Aerodynamics

```
q        = ½ · ρ · v²
downforce = q · ClA      split front/rear by aero balance (44% front)
drag      = q · CdA
```

* Downforce is added to the tyre normal loads, so **grip grows with speed²**. Slow corners rely on
  mechanical grip; fast corners can be taken nearly flat.
* The **wing setup** (`wing`, 0–1, an evolved gene) trades downforce for drag:
  ClA 3.4 → 5.2, CdA 1.05 → 1.50. Low wing = fast on straights; high wing = fast in corners.
* Top speed is not set anywhere: it comes from engine power (750 kW) balancing drag.

## Tyres

### Lateral force: simplified magic formula

```
Fy = −D · sin(C · atan(B · α))
```

`α` is the slip angle, `D` the available grip. The force peaks around 6° of slip and falls to about
75% when the tyre is fully sliding, so slides can be caught but not ignored.

* **Rear tyres are wider:** 8% more grip and stiffer, so the car is stable and slightly
  understeering, like a real F1 car.
* **Friction circle:** grip used for braking or traction is not available for cornering:
  `D_lateral = √((μ·Fz)² − Fx²)`. Braking hard while turning (or flooring it out of a slow corner)
  loses the car.

### Braking and traction

* Brake bias is 58% front. The **fronts can lock** (understeer).
* Rear braking is **brake-by-wire** limited (as on real F1 cars), so the rears never lock under
  braking.
* There is **no traction control**: too much throttle at low speed spins the rear tyres and the
  car snaps into oversteer. Drivers must learn throttle control.
* Longitudinal **load transfer**: braking moves load to the front axle, accelerating moves it to
  the rear.

### Grip multiplier

Each axle's grip is

```
μ = 1.75 × compound × wear factor × temperature factor × damage factors × surface
```

| Factor | Behaviour |
|---|---|
| Compound | soft 1.000, medium 0.975, hard 0.950 |
| Wear (0 = new, 1 = dead) | slow linear loss, then a **cliff** past 70% wear (−25% grip when fully worn) |
| Temperature | best in the compound's window (soft 95°C, medium 100°C, hard 105°C), down to −20% when far off it |
| Surface | gravel / grass beyond the kerbs: 55% grip and heavy drag |

### Wear and temperature

Both are driven by the **sliding power** of each axle: lateral force × lateral slip speed, plus a
longitudinal term for braking and traction.

* Wear rate = sliding energy × compound rate (soft ×1.7, medium ×1.0, hard ×0.6) × the race's
  `tyre_wear` multiplier. With the default calibration a medium loses about 8–12% per lap when
  driven hard, so a 5-lap race has a real tyre strategy. Gentle driving wears tyres more slowly.
* Temperature rises with sliding power, and cools towards ambient (30°C) faster at high speed.
  Tyres leave the pits on blankets at 85°C. Following another car makes them run hotter.

## Dirty air and slipstream

For each car, every car ahead in the same race leaves a wake. It weakens with distance behind
(up to 160 m) and with sideways offset (the wake widens with distance).

| Effect on the follower | Strength |
|---|---|
| Downforce loss | up to −40% right behind, about −13% at 50 m (decays over ~45 m) |
| Tyre heating | up to +60% |
| Drag reduction (slipstream) | up to −35%, only close behind (decays over ~22 m) |

So following closely is **slow in corners but fast on straights**: the classic set-up for an
overtake into a braking zone.

## Track surface and walls

* The track is 14 m wide with 1 m kerbs. Beyond them is gravel (low grip, strong drag) until the
  barrier. The run-off width varies around the lap, from 3 m (street-circuit tight) to about 19 m.
* Barrier hits are a rigid-body impulse at the car corner that touches the wall (15% restitution,
  with friction). Glancing blows scrape speed; square hits can spin the car and cause damage.

## Car-to-car contact

Each car's body is three overlapping circles from nose to tail. Contacts are resolved with an
impulse at the contact point (25% restitution, with friction), so a tap on the rear corner can
spin a car realistically, and side-by-side rubbing pushes cars apart.

## Damage

The closing speed of a contact (in m/s) and **where** the car was hit decide what breaks.
Contacts below 2.5 m/s are harmless rubbing.

| Zone hit | Effect | Cure |
|---|---|---|
| Nose / front wing | front downforce loss (understeer), a little drag | pit for a new nose |
| Wheel (car contact only) | chance of a **puncture**: −60% grip on that axle | pit |
| Wheel, hard | **suspension** damage: grip loss and a bent steering pull | none |
| Sidepod / floor | permanent downforce loss | none |
| Anything | chassis damage that grows with the square of impact speed | none |

The car **retires (DNF)** when suspension or chassis damage reaches 100%. A square barrier hit at
about 80 km/h, or a heavy T-bone, ends the race. Some outcomes are random (punctures), so the same
risky move can be harmless one time and race-ending the next.

`RaceConfig.damage_scale` scales all damage (0 = indestructible). Training ramps it up gradually.
