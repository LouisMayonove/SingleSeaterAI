# What every file is for

A map of the project, folder by folder. The app is plain HTML and JavaScript modules with no build
step: what is in `web/` is exactly what the browser runs.

## Top level

| File | Purpose |
|---|---|
| `README.md` | What the project is, how to run it, the app's tabs, and a short tour of how it works |
| `LICENSE` | MIT licence |
| `package.json` | Project name and the `npm run` shortcuts (`serve`, `check`, `smoke`, `tracks`); there are no dependencies |
| `.gitignore` | Keeps the import cache and `node_modules/` out of git |
| `.gitattributes` | Line-ending normalisation for text files |
| `.github/workflows/pages.yml` | On every push to `main`: runs the self-checks and the startup check, then publishes `web/` to GitHub Pages |

## `web/`: the app

| File | Purpose |
|---|---|
| `index.html` | The app (`docs/redesign.md`): header with the season bar, the screen, footer. Each screen is drawn by `js/screens/` |
| `css/app.css` | The app's styles: theme tokens, season bar, start, live track and timing tower, weekend, broadcast, results, champion, team card, phone layout |
| `lab.html` | The lab: the earlier app, kept for experiments (Expert mode, training settings, threads, charts, diagnostics, export and import, Teams, Tracks and Physics tabs). Linked from the app's footer |
| `css/lab.css` | The lab's styles (also used by the experiment viewer) |
| `tracks/circuits.json` | The ten real circuits imported from OpenStreetMap (ODbL): centrelines every 4 m, widths, barriers and run-off surfaces, start lines, where each came from, attribution. Written by `tools/fetch-tracks.mjs` |
| `tracks/tum-widths.json` | Track widths for eight circuits combining OpenStreetMap and the TUM racetrack database, with flags where they disagree; LGPL-3.0 (`tracks/LICENSE-TUM-widths.md`, `tracks/licences/`), kept apart from `circuits.json` for that reason. Written by `tools/fetch-tracks.mjs` |

### `web/js/`: simulation engine and page

| File | Purpose |
|---|---|
| `main.js` | The app's controller: owns the season, its runner and the worker pool, saves after every step, picks the screen from where the season is (start, pre-season, weekend, champion), the season bar |
| `plan.js` | The season lengths on the start screen (short, full, custom and its limits) and how long each takes on this device |
| `pace.worker.js` | Measures this device's training speed for those estimates |
| `app.js` | The lab (`lab.html`): runs the Train tab: the training loop over the workers, saving, the live replay of every team's timed run, the timing board, charts, tables and timeline. Starts the other tabs |
| `config.js` | Physical constants, the car's specification, tyre compounds, default race settings, team names and colours |
| `physics.js` | The car model for many cars at once: bicycle model, magic-formula tyres, downforce and drag, tyre wear and temperature, dirty air and slipstream, wall and car-to-car collisions, damage |
| `race.js` | A race or time trial around the physics: grid or start point, laps and lap times, pit stops, stewards, stuck detection, classification and points |
| `blame.js` | Each car's share of the blame for a contact, from the cars' movement along the track and their lines over the last second |
| `tracklimits.js` | Leaving the track: time gained against on-track passes of the same stretch, places gained, warnings and penalties |
| `track.js` | One track: generating a random closed circuit from a seed, building a real one from data, and locating a car on it (distance along the lap, offset from the centre, walls) |
| `tracks.js` | The track library: short keys (`real:monza`, `gen:1003`), caching, the default training pool |
| `limits.js` | The speed limit along a track (cornering grip and braking zones), shown on the Tracks tab; the ideal time a driver is scored against (`idealTime`) |
| `gametracks.js` | The game's own tracks: drag strips, bend, ovals, hairpins, small circuits |
| `parts.js` | What the player can own: the levels of each car part and the sensor packs |
| `gametraining.js` | How the game trains: validated settings, race practice, and what happens to a driver at a purchase (`buy`) |
| `speedworker.js` | Worker of `speed.html`, the training speed test for any device |
| `brain.js` | What a driver senses: builds the 105 inputs its network reads (motion, where the car is, track ahead, edges, walls and run-off ahead, corners ahead, tyres, damage, rivals, race, car setup) |
| `setup.js` | The car setup and race strategy settings (wings, brake bias, suspension, camber; stops and tyres), their ranges and the random setup each team gets |
| `rng.js` | Seeded random numbers, so runs and races can be reproduced |
| `worker.js` | Web Worker: trains one team for one round off the main thread |
| `pool.js` | A pool of workers that runs a list of jobs in parallel and returns the results in order |
| `session.js` | Runs a season on the worker threads step by step (`SeasonRunner`): stops before qualifying and races, saves after each step, readiness test races |
| `store.js` | Saved runs in the browser (IndexedDB): several runs, each saved after every step, listed with their progress (`listRuns`), loaded, renamed or deleted; export and import as a gzipped file |
| `render.js` | Draws a track and cars on a canvas, with the whole-track and follow cameras; optionally a coloured centreline, a marked point and a thumbnail mode |
| `util.js` | Small helpers shared by the page's modules (`esc`, HTML escaping) |
| `chart.js` | The SVG line charts used everywhere, each in a panel: title, finding, end labels or legend, hover or tap crosshair (with a hook to link a map), "How to read it" and a table view |

### `web/js/rl/`: reinforcement learning

| File | Purpose |
|---|---|
| `kernel.js` | The matrix sums of the networks in WebAssembly, assembled at run time: same results as the plain JavaScript, which stays for browsers without it |
| `ppo.js` | The learning machinery: neural networks with backpropagation, the Adam optimiser, input normalisation, the PPO update, advantage estimation (GAE), saving and restoring |
| `env.js` | The driving world as the learner sees it: one car alone on a random track and start point; turns each decision into a reward (progress, minus wall, standing-still and stuck costs) and ends episodes |
| `pack.js` | Practice races (pre-season phase 3): the learner among rival cars driven by other drivers' networks, with collisions, dirty air and damage, from the grid or scattered (`PackEnv`); a measured race (`raceRun`) |
| `season.js` | The championship season: the pre-season (a `TeamTrainer`), its end (base drivers frozen), each weekend's practice, qualifying and two races, standings, readiness test races, saving; hands out each step's jobs and takes their results |
| `weekend.js` | A weekend's sessions: a race between the teams' drivers (`RaceRunner`, the same in a worker and in a page replay; events, lap series, classification), qualifying, grids |
| `params.js` | The training settings the user can change: label, group, limits and explanation of each (`TRAINING_PARAMS`), and checking a value |
| `rollout.js` | Shared by the app and the experiments: one round of practice and learning (`trainRound`), and the timed run from the start line without noise (`evaluate`) |
| `teams.js` | The ten independent teams: their settings (`teamsConfig`) and the pre-season phases (`phaseAt`), each team's policy, critic and car setup, the jobs sent to workers each round (in phase 3 with the other teams' drivers as rivals), settings changed during a run (`setParams`), records of results, save and restore |
| `report.js` | Turns the run's history into the Train tab's words and numbers: the status sentence, tiles, teams table, track records, timeline and the diagnostics text for an AI assistant |

### `web/js/guide/`: the guide

| File | What it is for |
|---|---|
| `guide.js` | The guide panel: contents, search, page addresses (`#guide/<id>`), and the `data-guide` links from the rest of the app |
| `pages/season.js` | How a season runs, the pre-season, the profiling, a race weekend |
| `pages/drivers.js` | What a car senses and the network (a team's real network in the profiling's situations), personality |
| `pages/training.js` | Trial and error, rewards (with a calculator), a training round, practice races, separate teams |
| `pages/physics.js` | The car and its setup (wing sliders), tyres, slipstream and dirty air, damage, contact; charts from the simulation's own formulas |
| `pages/sandbox.js` | "What if": a team's driver in a changed car next to its unchanged ghost, on the page only |
| `pages/circuits.js` | All circuits, and one page each: map, corners, this season's fastest laps there |
| `pages/glossary.js` | The glossary |

### `web/js/screens/`: the app's screens

| File | Purpose |
|---|---|
| `start.js` | Start: what the app is, the season length (short or full, with estimated times), Continue the saved season, start from a file |
| `preseason.js` | Pre-season: the live track, one progress line, milestones from the training history |
| `weekend.js` | A race weekend: what to watch next (the oldest unseen race, its result, else practice live with the circuit intro); grid, broadcast, result and championship, moving on by itself |
| `champion.js` | The champion, the final standings, every race's winner to watch again, New season |
| `live.js` | The live track shared by pre-season and practice: every team's latest timed run replayed in the page, with the timing tower |
| `broadcast.js` | A race re-simulated from its spec as a broadcast: tower, play, seek, speed, race messages |
| `replay.js` | A past race in a full-screen dialog (season bar, champion page) |
| `teamcard.js` | The team card: what the car sees, its network firing live, the car's tyres, damage and air, personality, learning and race charts; one input group lit across all of them |
| `driverview.js` | What the clicked car senses, nose up with the track turning around it, every sensor decoded from its own inputs (adapted from the lab's driver's view) |
| `profiling.js` | The profiling at the end of the pre-season: its test jobs (laps alone, test races, situation tests on every circuit) and their analysis into rankings and strong and weak points |
| `profile.worker.js` | The worker that runs one profiling job |
| `timing.js` | The timing tower of the live track and the race broadcast: team codes, coloured lap and sector times, status chips, sliding rows, [>] for more columns per session; the sector timer |
| `svgchart.js` | Small SVG line charts with hover tips, for the team card and the guide |
| `profile.js` | The profiling screen: progress, then each team's strong and weak points and every test's ranking |
| `airflow.js` | Slipstream and dirty air for watching: ribbons between cars in the team card's driver view, and its figures |

### `web/js/shared/`: used by the app's screens, the guide and the experiment viewer

| File | Purpose |
|---|---|
| `sensors.js` | The driver's inputs for people: groups with their names, colours and explanations, readable labels; a network's activity on one observation; its outputs in words |
| `netview.js` | The network as neurons and links to explore: hover a neuron for its strongest incoming pulls, an input for what it measures; click to keep it selected |
| `probe.js` | Discovered personalities: puts every team's driver in the same hand-placed situations on three circuits, reads its decisions and turns them into traits |
| `trackstats.js` | A circuit in numbers: fastest possible lap, corners, tightest radius, widths, run-off |
| `carphysics.js` | What the car can do with a given setup: downforce, drag, cornering, braking, top speed, from the simulation's constants |
| `carview.js` | The side view of the car: forces on the wings and drag to scale, and animated airflow |
| `colors.js` | Chart colours from the theme, the orange-grey-blue scale for activations and the speed-limit scale for maps |

### `web/js/tabs/`: the lab's tabs

| File | Purpose |
|---|---|
| `tracks.js` | Tracks tab: every circuit with its map, statistics, fastest possible speed and width along the lap |
| `physics.js` | Physics tab: the setup lab (wing and speed sliders, or a team's own setup) and curves of downforce, grip, tyre wear and more, from the simulation's own constants and formulas |
| `season.js` | Season tab: the hub (next step, standings, calendar), planning the season, a weekend's results; also the result tables the race replay uses |
| `race.js` | Race replay (`#race/<weekend>/<race>`, shown as the Live tab): re-simulates a race from its spec at 1x to 8x, with timing tower and race control; marks the race as seen |
| `welcome.js` | The landing page the app opens on: what the app is, Start a season, the visitor's saved seasons with Continue, how the season is organised |
| `teams.js` | Teams tab: every team's discovered personality (traits and how far it stands from the field) and all the teams' networks deciding in the same situation |
| `brainpanel.js` | The brain panel under the live track: the followed (or leading) car's network firing, its decision in plain words and its team's traits; the cell drawing is shared with the Teams tab |
| `tape.js` | The Live viewer's recorder: a copy of the race every 5 s, so playback can pause, go back and jump anywhere (the simulation is deterministic) |
| `brain.js` | The driver's view, a camera mode of the Train tab (also used by the experiment viewer): a team's driver live, what it sees, its network firing, its decision and every input |
| `settings.js` | The Train tab's Training settings dialog (Run menu): every setting of `rl/params.js` with its explanation, marks for values that differ from the default, the run's record of changes; applied from the next round |

## `tools/`: command-line helpers (Node.js)

| File | Purpose |
|---|---|
| `serve.mjs` | Local web server for the app (`npm run serve`); also serves the experiments folder and the list of runs for the live viewer |
| `check.mjs` | Self-checks run before publishing (`npm run check`): circuits, drivability of every track, determinism, observations, classification, PPO gradients, the team trainer |
| `smoke.mjs` | Startup check (`npm run smoke`): opens every page in a headless Chrome, starts a quick season, opens a team card and every guide page; fails on any error. `--season` watches the quick season to its end |
| `testdriver.mjs` | A hand-written driver used only by the self-checks, to show every track can be driven |
| `fetch-tracks.mjs` | Imports the real circuits from OpenStreetMap into `web/tracks/circuits.json` (`npm run tracks`); caches downloads in `tools/.cache/` |
| `track-sides.mjs` | For the import: measures across the track at every point, from OSM, the track edges, the first barrier and the run-off surface |
| `tum-widths.mjs` | For the import: downloads a track of the TUM racetrack database and fits it onto the OSM centreline, for its edges |

## `experiments/`: training experiments outside the browser

| File | Purpose |
|---|---|
| `ppo-drive.mjs` | Trains one team with the app's code and settings (options override parts); logs every update and saves the policy at every timed run |
| `smooth.mjs` | How smoothly saved drivers drive: timed runs on every training track, laps completed, steering and pedal changes per decision, throttle/brake flips, per arm and seed |
| `viewer.html`, `viewer.js` | Live viewer for runs, at `/experiments/viewer.html` on the local server: charts, latest timed-run results and a replay of the latest saved driver |
| `common.mjs` | Shared by these scripts: the folders, the track library with the real circuits, reading and writing saved seasons |
| `quick.mjs` | Short A/B tests of training changes from a saved season: each arm trains a few rounds, then the same solo runs and 10-car races score it |
| `career.mjs` | A game driver's career: trained in stages, upgraded (car, sensors, network) from one to the next |
| `racing.mjs` | Game drivers learning to race: practice against copies of themselves, then races of 2, 4 and 10 cars |
| `batch.sh` | Runs `career.mjs` for each line of JSON on its input, several at once |
| `physics-range.mjs` | Whether the simulation is sound for every car the game can build, 60 Hz against 240 Hz |
| `speed-server.mjs` | Serves `web/speed.html` to any device and prints what it measured |
| `bench.mjs` | Speed of a training round from a saved run (warm-up, driving, learning, timed run, ms) and a fingerprint of its results: equal fingerprints mean a speed-up changed nothing |
| `tune.mjs` | Settings search: random sets of training settings, each trained with a few seeds through `ppo-drive.mjs`, ranked in `logs/tune-<name>.md`; resumes a stopped search |
| `.gitignore` | Keeps `logs/` and `checkpoints/` out of git |
| `logs/<name>.log` | (not committed) one line per update and per timed run of each experiment |
| `checkpoints/<name>.json` | (not committed) the latest saved policy of each experiment |

## `docs/`

| File | Purpose |
|---|---|
| `physics.md` | How the car is simulated |
| `tracks.md` | How tracks are generated and how real circuits are imported |
| `training.md` | Race rules, what a driver is, how the teams learn (PPO), the experiment tools |
| `status.md` | Where the project stands, next steps, setting up on another computer, running experiments |
| `experiments.md` | Results of the training experiments of 17-20 December 2026, behind today's settings |
| `engine-plan.md` | The game's engine: verdicts, what can be frozen, and every validation result |
| `redesign.md` | The app's design: one season you watch, screen by screen |
| `ui.md` | UI guidelines: design philosophy, constraints (no trademarks, no build, mobile), colours, type, components, charts, checks |
| `tyre-strategy.md` | Tyres as they stand (compounds, wear in the pre-season and season, random start compound) and what is left: pit stops and a real strategy |
| `files.md` | This map of the project |
