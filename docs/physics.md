# Car physics

All physics lives in [`web/js/physics.js`](../web/js/physics.js); the car parameters are in
[`web/js/config.js`](../web/js/config.js) (`CAR`). Car state is kept in typed arrays (one entry per
car), so a whole grid, or a field of 200 time-trial ghosts, runs in one simulation step at about
10 µs per car. The Physics tab of the app plots the curves below from the same constants.

The numbers are ballpark F1 values tuned to *feel* right, not data from a real car. With the default
setup the car reaches about **350 km/h**, corners at **5–6 g** in fast corners, and laps a 4 km track
in about a minute.

## Timestep

| Setting | Default | Where |
|---|---|---|
| Physics step | 1/60 s (1/120 s before 20 December 2026) | `raceConfig().dt`, `PHYSICS_HZ` |
| Driver decisions | every 6 physics steps (20 Hz) | `raceConfig().controlEvery` |

## Vehicle model

A **dynamic bicycle model**: one front and one rear axle, with state

| State | Meaning |
|---|---|
| `x, y, yaw` | world position and heading |
| `vx, vy` | velocity in the car's frame (forward, left) |
| `r` | yaw rate |
| `delta` | front wheel steering angle (rate-limited actuator: up to 0.42 rad, 24°, at 126°/s) |

Controls are two numbers in [-1, 1]: **steering** and **pedal** (positive = throttle, negative =
brake). Reverse comes from the pedal: braking (below −0.5) held for a full second at a standstill
(below 0.5 m/s) selects reverse, where the pedal is mirrored (braking drives backwards, the throttle
brakes), and throttle at a standstill selects forward again. Until December 2026 reverse had its own
output, a request held for 1 s at a standstill; it drifted while moving, where it had no effect to
learn from, and left cars braking in reverse for good in races (docs/status.md).

Full steering lock is 0.42 rad (24°) at the wheels, so the tightest turning circle is about 8 m
(3.6 m wheelbase). It used to be 0.30 rad (11.6 m), which made Monaco's 7.7 m hairpin impossible
without sliding the car: every driver braked to a stop in front of it. At speed, full lock is far
more than the tyres can use, so drivers have to learn to stay away from it on fast tracks.

Below about 2–5 m/s the tyre model is numerically stiff, so the car blends into a simple kinematic
model (it goes where the wheels point). Above 5 m/s it is fully dynamic.

## Aerodynamics

```
q        = ½ · ρ · v²
front downforce = q · ClA_front     ClA_front 1.4 → 2.4 (front wing setting)
rear downforce  = q · ClA_rear      ClA_rear  2.0 → 3.0 (rear wing setting)
drag            = q · CdA           CdA 0.95 → 1.45 (grows with both wings, mostly the rear)
```

* Downforce is added to the tyre normal loads, so **grip grows with speed²**. Slow corners rely on
  mechanical grip; fast corners can be taken nearly flat.
* The **front and rear wing angles are separate setup settings** (0–1), chosen at random for each team. Together they trade downforce for
  drag (low wings: fast on straights; high wings: fast in corners), and their ratio sets the **aero
  balance**: more front makes the car turn in sharply but go loose at speed, more rear makes it
  stable but lazy.
* Top speed is not set anywhere: it comes from engine power (750 kW) balancing drag.

## Tyres

### Lateral force: simplified magic formula

```
Fy = −D · sin(C · atan(B · α))
```

`α` is the slip angle, `D` the available grip. The force peaks around 6° of slip and falls to about
75% when the tyre is fully sliding, so slides can be caught but not ignored.

* **Rear tyres are wider and stiffer.** The suspension-balance setting adds 0–16% rear grip: 0 makes
  the car pointy and oversteery, 1 stable and understeery. The car is front-heavy (CG 1.6 m behind
  the front axle on a 3.6 m wheelbase), so the fronts usually give up first in medium-speed corners.
* **Friction circle:** grip used for braking or traction is not available for cornering:
  `D_lateral = √((μ·Fz)² − Fx²)`. Braking hard while turning (or flooring it out of a slow corner)
  loses the car.

### Braking and traction

* Brake bias is a setup setting, 50–66% front. The **fronts can lock** (understeer).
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
| Compound | soft 1.000, medium 0.965, hard 0.940 |
| Wear (0 = new, 1 = dead) | slow linear loss, then a **cliff** past 70% wear (−25% grip when fully worn) |
| Temperature | best in the compound's window (soft 95°C, medium 100°C, hard 105°C), down to −20% when far off it |
| Camber (setup) | up to +3% grip, but tyres run up to 30% hotter and wear up to 50% faster |
| Surface | judged under each wheel: an axle gets the mean grip of its two wheels, each wheel off the track adds a quarter of its surface's drag. Beyond the kerbs, the run-off: tarmac (75% grip, drag 0.03 g), grass (50% grip, drag 0.12 g: the car slides on) or gravel (55% grip, drag 0.45 g: it stops the car) |

### Wear and temperature

Both are driven by the **sliding power** of each axle: lateral force × lateral slip speed, plus a
longitudinal term for braking and traction.

* Wear rate = sliding energy × compound rate (soft ×1.30, medium ×0.60, hard ×0.28) × the race's
  `tyreWear` multiplier. Calibrated on 21 December 2026 with the test driver (78% of the grip, the 10
  real circuits) over a 5-lap race: softs end about 96% worn (90–100), mediums 52% (42–72), hards 24%
  (20–33, still 97% of their grip). No pit stops, so the start compound is the strategy: softs fastest
  early, hards steady. Harder driving wears tyres faster.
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

* Track width varies along the lap (see [tracks.md](tracks.md)): generated tracks 7.5–15 m,
  real circuits use OpenStreetMap widths where they exist (Baku 7.5–15 m, Monaco 7.5–9 m). There
  are 1 m kerbs, then run-off until the barrier: tarmac, grass or gravel, which changes along the lap
  (see [tracks.md](tracks.md)). The run-off varies around
  the lap, from about 1 m on street circuits to about 19 m.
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

`raceConfig().damageScale` scales all damage (0 = indestructible). Training runs with damage off for now (`damage: 0` in `web/js/rl/env.js`); switching it on gradually is planned (see [status.md](status.md)).
