# SingleSeaterAI

Neural-network drivers that teach themselves to race F1-style cars in a 2D top-down physics
simulation, entirely in your browser. They start as rough copies of a hand-written autopilot (or,
if you choose, as random networks that crash at the first corner) and evolve, generation by
generation, into drivers that manage tyres, use the slipstream, plan pit stops and
overtake without taking each other out. Their car setups and race strategies evolve with them.

They race on generated tracks and on ten real circuits imported from OpenStreetMap: Monza,
Silverstone, Red Bull Ring, Monaco, Baku, Mexico City, Spa, Interlagos, Zandvoort and Montreal.

## Run it

The app is plain HTML and JavaScript: no build step, no dependencies. Browsers only run its Web
Workers when it is served over http, so with [Node.js](https://nodejs.org) 18 or later:

```sh
npm run serve        # then open http://localhost:8000
```

Any static file server pointed at `web/` works too. Press **Start training**: the browser trains
on all its cores and shows the best driver of every team racing live while they learn. The run is
saved in the browser after every generation, so you can close the page and carry on later.

| Command | What it does |
|---|---|
| `npm run serve` | Serves the app on http://localhost:8000 |
| `npm run check` | Self-check of the engine: tracks, autopilot, determinism, brain, genetics, trainer, imitation brains (a few seconds) |
| `npm run imitate` | Rebuilds the imitation start, `web/brains/imitation.json` (about 9 minutes; only needed after changing the brain) |
| `npm run tracks` | Re-imports the real circuits from OpenStreetMap into `web/tracks/circuits.json` |

## The app

| Tab | What it shows |
|---|---|
| Train | Start / pause, which tracks, how many threads, how new runs start; what is happening in plain words; the live race of each team's best driver with timing board; pace, setup and race charts; a timeline and a diagnostics summary to paste into an AI assistant; export and import of runs |
| Tracks | Every circuit: map, ideal lap, corners, width along the lap and where the width data came from |
| Physics | Downforce, wing trade-offs, aero balance, corner speed, tyre grip, compounds, wear, dirty air and damage, computed from the simulation's own constants |
| Brain | Pick a driver: what it sees, its network firing, its decision and every input, live |
| Genetics | The genes, how they spread across the population, how a child is made, the family tree of each team's best driver |

## How it works

* **Physics** ([docs/physics.md](docs/physics.md)): bicycle model with magic-formula tyres,
  downforce and drag that grow with speed², tyre wear and temperature, dirty air and slipstream,
  wall and car-to-car collisions with damage that depends on where the car is hit.
* **Tracks** ([docs/tracks.md](docs/tracks.md)): generated closed splines, and real circuits whose
  width varies along the lap, using OpenStreetMap width data where it exists.
* **Races and training** ([docs/training.md](docs/training.md)): laps, pit stops, stewards and
  points; 10 teams of 20 drivers evolving as separate islands; a curriculum from driving alone, to
  managing tyres, to racing with damage that follows how many cars finish (runs from autopilot copies
  skip straight to practice with tyres and damage); time trials from start points that rotate round
  the lap, also every 4th race generation; a wall penalty; champion sharing between teams; per-track
  records against the autopilot, which can be beaten.
* **Drivers:** a 69 → 32 → 16 → 2 neural network that steers and works the pedals, plus genes for
  the car setup (front and rear wing, brake bias, suspension balance, camber) and the race strategy
  (stops, when, which compounds). By default each team's first brains are trained to copy the
  hand-written autopilot (imitation learning), then evolution takes over; car setups start random.

## Publishing on GitHub Pages

`.github/workflows/pages.yml` runs `npm run check`, then publishes `web/` as is on every push to
`main` (or when run by hand from the Actions tab). One-time setup: **Settings → Pages → Source:
GitHub Actions**.

To give visitors a trained run to look at, export one from the app and commit it as
`web/showcase.json.gz`. The Train tab then offers a **Load trained showcase run** button.

## Layout

```
web/            the app: index.html, css/, js/ (engine, trainer, UI), tracks/circuits.json,
                brains/imitation.json (the imitation start)
web/js/tabs/    the Tracks, Physics, Brain and Genetics tabs
tools/          serve.mjs, check.mjs, fetch-tracks.mjs (OpenStreetMap import), imitate.mjs
docs/           physics, tracks, races and training
```

The first version of the simulation was written in Python; it is in the git history before the
`retire Python` commit.

## Credits

Circuit layouts © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, available
under the Open Database Licence.
