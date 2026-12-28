# Status and hand-off (28 December 2026)

Where the project stands and what comes next. See [files.md](files.md) for the purpose of every file,
[training.md](training.md) for how training works, [physics.md](physics.md) and [tracks.md](tracks.md) for the
simulation, [experiments.md](experiments.md) for the results behind the settings.

## Where it stands

`main` is the published app (every push deploys it). It holds three things:

| Part | What it is | State |
|---|---|---|
| **The app** (`web/index.html`) | A season you watch: start, pre-season, race weekends, champion ([redesign.md](redesign.md)) | Published |
| **The lab** (`web/lab.html`) | The earlier app, kept for experiments: training settings, charts, diagnostics, several saved runs, export | Published, linked from the app's footer. Exporting a season is only possible here |
| **The game's engine** | Cars and drivers that can be upgraded, the game's tracks and training settings ([engine-plan.md](engine-plan.md)) | Tested; no game screens yet. Used by the experiments and self-checks, not by the app |

## The season

* **Pre-season**, with rounds from the plan chosen on the start screen (`web/js/plan.js`): the drivers learn alone,
  with damage, wall cost and tyre wear ramping in from the start; then a quarter of their practice is racing the
  other teams' drivers. At its end each team's network is frozen as its **base driver**, and the teams are profiled.
* **Weekends**, one per circuit: practice on that circuit from the base driver (100 rounds), qualifying
  (best of 3 laps), race 1 from that grid, race 2 with race 1's first 8 reversed. 5 laps, collisions, damage, tyre
  wear, stewards and track limits; no pit stops or fuel.
* **Points** 25-18-15-12-10-8-6-4-2-1 to cars that cover 90% of the race distance.
* Races are computed in the workers and replayed exactly in the page from their specs. Devices do not compute
  identically, so a season moved to another browser may replay slightly differently.

| Plan | Teams | Rounds alone | Rounds with races | Circuits |
|---|---|---|---|---|
| Short | 6 | 300 | 400 | 3 |
| Full | 10 | 3,000 | 1,000 | all 10 |
| Custom | 4-10 | 100-4,000 | 100-2,000 | 1-10 |

## What we know

* **The seed decides more than most settings.** Compare variants on several seeds; small differences are noise.
* **Racing is the weak point.** Drivers lap well alone; contact and damage end their races. The start screen says so:
  chaotic races in a short season, more finishers but still plenty of crashes in a full one.
* **Smooth steering, damage from the start and reverse from the pedal** clearly helped the app's drivers
  ([experiments.md](experiments.md)).
* **The game's engine:** learning from scratch passes at all six levels. Racing passes at levels 3 and 4 with up to 10
  cars, at level 5 with 4, and at level 6 with up to 4 under its own race rules (`FULL_CAR_RACE`).

## Next steps

**The game** (details in [engine-plan.md](engine-plan.md)): save the best driver rather than the latest, a version number
in saved drivers, practice on a track before its race, light damage and small grids first. Desktop Chrome's speed is not
measured.

**The app:**

1. Drivers that finish races: more of the practice in races, more rivals, or milder damage early in the season.
2. Measure weekend practice again in its current format (all cars, spread around the lap), and calibrate the readiness
   warning (60% finishing is a first guess).
3. Pit stops and strategy ([tyre-strategy.md](tyre-strategy.md)), and whether the wear cost makes drivers spare tyres.
4. Smaller: mirrored and reversed circuits in the training pool; asymmetric track edges; the cause of the freezes seen
   in Firefox (the worker pool restarts a stuck job).

**The code:** the lab and the app overlap. Retiring the lab needs season export in the app first, and the experiment
viewer still uses its stylesheet and driver's view.

## Setting up on another computer

```
git clone https://github.com/LouisMayonove/SingleSeaterAI.git
cd SingleSeaterAI
node tools/check.mjs          # the self-checks, all should pass (Node 18 or later)
npm run serve                 # app at http://localhost:8000/, viewer at /experiments/viewer.html
```

Not in git, so copy them by hand if needed: `experiments/logs/` and `experiments/checkpoints/` (checkpoints from before
20 December have other inputs or outputs and cannot be replayed). Seasons are saved in the browser, per address: move one
with Export in the lab.

## Running experiments

```
node experiments/ppo-drive.mjs '{"name":"my-run","tracks":["all"],"evalTracks":["real:monza","real:monaco","real:spa","gen:1002"],"iterations":600,"evalEvery":10}'
```

* Uses the app's training settings (`teamsConfig()` in `web/js/rl/teams.js`) unless the JSON overrides them (`"env"`,
  `"ppo"`, `"envs"`, `"steps"`, `"seed"`).
* Writes `experiments/logs/<name>.log` and `experiments/checkpoints/<name>.json`; watch it in the viewer.
* A stopped run carries on with `'{"name":"my-run","resume":true}'`; add `"iterations"` to extend a finished one.
* The other runners are listed in [files.md](files.md#experiments-training-experiments-outside-the-browser).
* This computer (Ryzen 7 2700X, 8 cores): run at most 8 at once; more adds almost nothing. About 160 MB each.
