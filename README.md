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

Any static file server pointed at `web/` works too. Choose a season and start it: the browser trains
on all its cores and replays every team's latest timed run live while they learn. The run is saved
in the browser after every round, so you can close the page and carry on later.

| Command | What it does |
|---|---|
| `npm run serve` | Serves the app on http://localhost:8000, and the experiment viewer at /experiments/viewer.html |
| `npm run check` | Self-check: tracks, drivability (a hand-written test driver laps every track), determinism, PPO gradients, the team trainer (a few seconds) |
| `npm run smoke` | Startup check: opens every page in a headless Chrome and starts a quick season (about 15 s) |
| `npm run tracks` | Re-imports the real circuits from OpenStreetMap into `web/tracks/circuits.json` |

## The app

One path, in order: **Start** (choose a short season, six teams and three circuits,
a full one, or a custom one with a few sliders, each with its estimated time on your device; or continue your saved season, or start from a file of trained drivers), **Pre-season**
(the teams learn to drive, live on track), one **race weekend** per circuit (practice live, the grid, both
races as broadcasts, the result and the championship) and the **Champion**. The season runs by itself and
is saved after every step; click any car to open its team card (personality, its network firing, its season).

`lab.html` keeps the earlier app for experiments: training settings, threads, charts, diagnostics, export
and import, and the Teams, Tracks and Physics pages. Add `?quick` to the app's address for a test season of a
few minutes, or `?profile` then Continue to run the end-of-pre-season profiling on the saved season's drivers as
they are now (a trial, not saved).

## How it works

* **Physics** ([docs/physics.md](docs/physics.md)): bicycle model with magic-formula tyres,
  downforce and drag that grow with speed², tyre wear and temperature, dirty air and slipstream,
  wall and car-to-car collisions with damage that depends on where the car is hit.
* **Tracks** ([docs/tracks.md](docs/tracks.md)): generated closed splines, and real circuits whose
  width varies along the lap, using OpenStreetMap width data where it exists.
* **Training** ([docs/training.md](docs/training.md)): up to 10 independent teams, each a PPO learner
  with its own policy, critic and random car setup. Every round each team practises on 32 cars at
  random points of random tracks, learns from it, then is timed from the start line without noise.
  Later in the pre-season a quarter of the practice is racing the other teams' drivers.
* **Drivers:** a 105 → 32 → 32 → 2 neural network that decides steering and pedal 10 times a second,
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
web/            the app (index.html), the lab (lab.html), css/, js/ (engine, UI), tracks/
web/js/rl/      reinforcement learning: PPO, the driving environment, teams, the season
web/js/screens/ the app's screens
web/js/guide/   the guide
web/js/tabs/    the lab's tabs, some reused by the app
tools/          serve.mjs, check.mjs, testdriver.mjs, fetch-tracks.mjs (OpenStreetMap import)
experiments/    headless training experiments and their live viewer;
                logs/ and checkpoints/ are not committed
docs/           status.md: where the project stands; files.md: every file; physics, tracks, training, experiments, UI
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
