# SingleSeaterAI

Neural-network drivers that teach themselves to race F1-style cars in a 2D top-down physics
simulation. They start out crashing at the first corner and evolve, generation by generation, into
drivers that manage tyres, use the slipstream, plan pit stops and overtake without taking each
other out.

## Quick start

Requires [uv](https://docs.astral.sh/uv/).

```sh
uv sync                                   # create .venv with numpy and pygame-ce
uv run singleseater viewer                # simulate and export data for the HTML viewer (~1 min)
```

Then open `viewer/index.html` in a browser (double-clicking it works, no server needed).

| Command | What it does |
|---|---|
| `uv run singleseater viewer` | Records a 12-car race, exports tracks, physics curves and brain data to `viewer/data.js` |
| `uv run singleseater viewer --checkpoint runs/main --run runs/main` | Same, but the race is driven by trained drivers and the Training tab shows progress |
| `uv run singleseater train --run runs/main` | Trains drivers. Resumes automatically from the last checkpoint |
| `uv run singleseater tracks` | Lists the training tracks |

## The viewer

| Tab | Shows |
|---|---|
| Race | Replay with a follow or whole-track camera, timing tower, live telemetry (speed, pedals, tyre wear and temperature, damage, dirty air), race-control messages |
| Tracks | The generated training tracks, coloured by speed, with a speed trace |
| Physics | Downforce, braking and acceleration by wing level, corner speed by radius, tyre curves, compounds, wear, dirty air, damage, computed by the Python model |
| Brain | A driver's network firing in real time, what the driver sees, and every input value |
| Training | Fitness, pace and each team's evolved wing level over the generations |

## Publishing on GitHub Pages

`.github/workflows/pages.yml` publishes the viewer on every push to `main` (or when run by hand from
the Actions tab). It runs the simulation on GitHub's servers to generate `data.js`, so no generated
files need committing. One-time setup: **Settings → Pages → Source: GitHub Actions**.

To show trained drivers on the published page, copy a run's `latest.npz` and `history.jsonl` into a
`showcase/` folder and commit it. The workflow then replays those drivers and fills the Training tab.

## How it works

* **Physics** (`physics.py`): bicycle model with magic-formula tyres, downforce and drag that grow
  with speed², tyre wear and temperature, dirty air and slipstream, wall and car-to-car impacts with
  location-based damage. See [docs/physics.md](docs/physics.md).
* **Tracks** (`track.py`): random closed splines with varying run-off.
* **Races** (`race.py`): grid, laps, pit stops with planned strategies, stewards who hand out 5 s and
  10 s penalties to the car that caused a collision, F1 points.
* **Drivers** (`brain.py`): each driver is a 56 → 32 → 16 → 2 neural network. It sees its motion,
  the track up to 260 m ahead, its tyres and damage, dirty air, the nearest three rivals and the
  race situation. It outputs steering and pedal.
* **Evolution** (`evolution.py`): 10 teams of 20 drivers evolve as separate islands, so different
  driving styles, wing levels and pit strategies survive. Training goes through three stages:
  learn to drive, manage tyres, then full races with collisions and damage ramped up gradually.
* **Autopilot** (`bots.py`): a hand-written driver used to test the physics and as the pace
  benchmark ("100%") the AIs are measured against.

## Layout

```
singleseater/   simulation, AI and training code
viewer/         index.html (static viewer); data.js is generated and git-ignored
docs/           design notes
runs/           training checkpoints and history (git-ignored)
```
