# SingleSeaterAI

Neural-network drivers that teach themselves to drive F1-style cars in a 2D top-down physics
simulation, entirely in your browser. Ten teams start from nothing, random networks that crash at
the first corner, and learn by reinforcement learning (PPO), each on its own, from what their own
driving earns them: metres of progress, minus a cost for hitting the walls. Progress is measured
the plain way: how far a driver gets, and its lap time once it gets round.

They race on generated tracks and on ten real circuits imported from OpenStreetMap: Monza,
Silverstone, Red Bull Ring, Monaco, Baku, Mexico City, Spa, Interlagos, Zandvoort and Montreal.

## Run it

The app is plain HTML and JavaScript: no build step, no dependencies. Browsers only run its Web
Workers when it is served over http, so with [Node.js](https://nodejs.org) 18 or later:

```sh
npm run serve        # then open http://localhost:8000
```

Any static file server pointed at `web/` works too. Press **Start a season**: the browser trains
on all its cores and replays every team's latest timed run live while they learn. The run is saved
in the browser after every round, so you can close the page and carry on later.

| Command | What it does |
|---|---|
| `npm run serve` | Serves the app on http://localhost:8000, and the experiment viewer at /experiments/viewer.html |
| `npm run check` | Self-check: tracks, drivability (a hand-written test driver laps every track), determinism, PPO gradients, the team trainer (a few seconds) |
| `npm run tracks` | Re-imports the real circuits from OpenStreetMap into `web/tracks/circuits.json` |

## The app

| Tab | What it shows |
|---|---|
| Home | The landing page: start a season, or continue one saved in this browser |
| Live | Start / pause; where the season is (pre-season testing, race weekends, champion); milestones on the track as they happen; the latest timed run of every team's driver beside the brain of the car you follow (its network firing, its decision, its team's personality); in Expert mode also which tracks, how many threads, the latest timed run of every team's driver with timing board, watched over the whole track, following one car, or in the driver's view (what that driver senses, its network firing and its decision, live); lap-share and laps-completed charts; teams and track-record tables; a timeline and a diagnostics summary to paste into an AI assistant; export and import of runs |
| Championship | The calendar, the standings, each weekend's qualifying and races, and the race replays |
| Teams | Every team's personality, discovered from how its network reacts to the same situations, and all the networks compared on one situation |
| Tracks | Every circuit: map, corners, the speed limit and width along the lap, and where the width data came from |
| Physics | Downforce, wing trade-offs, aero balance, corner speed, tyre grip, compounds, wear, dirty air and damage, computed from the simulation's own constants |

## How it works

* **Physics** ([docs/physics.md](docs/physics.md)): bicycle model with magic-formula tyres,
  downforce and drag that grow with speed², tyre wear and temperature, dirty air and slipstream,
  wall and car-to-car collisions with damage that depends on where the car is hit.
* **Tracks** ([docs/tracks.md](docs/tracks.md)): generated closed splines, and real circuits whose
  width varies along the lap, using OpenStreetMap width data where it exists.
* **Training** ([docs/training.md](docs/training.md)): 10 independent teams, each a PPO learner
  with its own policy, critic and random car setup. Every round each team practises on 32 cars at
  random points of random tracks, learns from it, then is timed from the start line without noise.
  Race rules (laps, pit stops, stewards, points) exist in the engine; racing comes later.
* **Drivers:** a 103 → 32 → 32 → 3 neural network that decides steering, pedal and reverse 10 times a second,
  from what the car senses (motion, the track ahead, corners ahead, tyres, damage, rivals, its own
  car setup).
* **Experiments** ([experiments/](experiments/)): `node experiments/ppo-drive.mjs '{...}'` trains
  one team outside the browser with the same code and logs every update to `experiments/logs/`;
  `http://localhost:8000/experiments/viewer.html` (with `npm run serve`) shows runs live: charts,
  latest results and a replay of the latest saved driver. See [docs/training.md](docs/training.md).

## Publishing on GitHub Pages

`.github/workflows/pages.yml` runs `npm run check`, then publishes `web/` as is on every push to
`main` (or when run by hand from the Actions tab). One-time setup: **Settings → Pages → Source:
GitHub Actions**.

## Layout

```
web/            the app: index.html, css/, js/ (engine, UI), tracks/circuits.json
web/js/rl/      reinforcement learning: PPO, the driving environment, teams, the progress readout
web/js/tabs/    the Tracks and Physics tabs, the welcome screen and the driver's view
tools/          serve.mjs, check.mjs, testdriver.mjs, fetch-tracks.mjs (OpenStreetMap import)
experiments/    ppo-drive.mjs (headless training experiments), viewer.html/.js (live viewer);
                logs/ and checkpoints/ are not committed
docs/           physics, tracks, races and training; files.md explains every file; status.md is the latest hand-off
```

The first version of the simulation was written in Python; it is in the git history before the
`retire Python` commit.

## Credits

Circuit layouts © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, available
under the Open Database Licence.
Track widths for eight circuits partly from the [TUM racetrack database](https://github.com/TUMFTM/racetrack-database)
(Technical University of Munich), under the LGPL-3.0: they are kept in their own file,
`web/tracks/tum-widths.json` (see `web/tracks/LICENSE-TUM-widths.md`). The program code is under the MIT
licence.
