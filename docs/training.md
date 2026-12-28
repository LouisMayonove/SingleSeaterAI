# Races, drivers and training

Ten teams learn to drive by reinforcement learning, each on its own, starting from nothing: a
neural network with random weights and a random car setup. Nothing shows them how to drive; they
only learn from what their own driving earns them. The measures of progress are the **distance**
a driver covers before it stops and, once it gets round, its **lap time**.

## Race rules

Implemented in [`web/js/race.js`](../web/js/race.js). Season races use them
without pit stops or fuel; drivers first learn alone, then partly in practice races (see below).

* **Modes:** finish N laps as fast as possible (`mode: 'laps'`), or go as far as possible in a set
  time (`mode: 'time'`). A laps race is classified 45 s after its winner finishes.
* **Grid:** staggered two by two behind the line.
* **Pit stops:** each team's strategy settings plan one or two stops and the compound for every
  stint. A stop costs 20 s (+3 s to replace a damaged front wing). Cars also pit early for a
  puncture, a broken wing or worn-out tyres. Using only one compound in a dry race costs 30 s.
* **Stewards:** when two cars touch at more than 3 m/s, the stewards judge which car
  drove into the other: who moved sideways into it, who ran into the car ahead, who had just cut across or dived late
  (`blame.js`). A car with at least 65% of the blame gets 5 s, or 10 s if the other car was seriously damaged. If
  neither is clearly to blame it is a racing incident.
* **Full car races** (`FULL_CAR_RACE` in `config.js`, level 6 of the game only): damage from contact goes to each car by its share
  of the blame, the grid has 20 m between places instead of 8, and nobody is stopped after the winner finishes (elsewhere: 45 s).
* **Track limits:** a car with all four wheels beyond the kerb is off the track (`tracklimits.js`). If it gained 0.5 s or more
  against on-track passes of the same stretch in that race: 5 s. If it gained 0.1 to 0.5 s: a warning, and 5 s from the
  fourth on. If it passed a car out there and does not let it by within 5 s: 5 s. Cars pushed off are not judged. Drivers do
  not learn from these penalties: they are not in the reward.
* **Retirements:** race-ending damage (see [physics.md](physics.md)), or no progress for 18 s in
  a race (6 s in a time trial).
* **Classification:** as in F1, a car must cover at least 90% of the leader's distance to be
  classified. Running at the end is not enough, and a car that retired close to the end can still
  be classified.
* **Points:** 25-18-15-12-10-8-6-4-2-1, to classified cars only.

## What a driver is

A driver is a neural network, the **policy** ([`web/js/rl/ppo.js`](../web/js/rl/ppo.js)): 105 inputs
→ 32 → 32 → 2 neurons (tanh hidden layers), asked 10 times a second for **steering** and **pedal**
(both −1 … 1; braking held for 1 s at a standstill selects reverse, see [physics.md](physics.md); each
decision is held for two 20 Hz control steps). Changing the steering request costs a little reward
(`steerChangeCost`, 0.1 per unit), and the driver sees its last requests, so it learns to steer smoothly. The inputs
([`web/js/brain.js`](../web/js/brain.js)) are rescaled by running averages of what the driver has
seen, so every input matters on a similar scale.

| Inputs | What they are |
|---|---|
| Motion (7) | speed, sideways speed, yaw rate, steering angle, whether it is in reverse gear, its last steering and pedal request |
| Where the car is (11) | offset from the centre, distance to each track edge and to each wall, the surface under each of the four wheels (track or kerb, tarmac, grass or gravel run-off), angle to the track |
| Track ahead (20) | where the centreline is 10, 20, 35, 55, 80, 110, 150, 200, 260 and 300 m ahead (in the car's frame) |
| Edges, walls and run-off ahead (30) | now and 30, 80, 160 and 300 m ahead, on each side: distance from the centreline to the track edge and to the wall, and the run-off surface. Today's tracks are symmetric, so the two edges are equal |
| Tyres (5) | wear and temperature of each axle, compound |
| Damage and air (6) | wing, floor and suspension damage, puncture, dirty air, slipstream |
| Rivals (15) | the three nearest cars: where they are, how fast they are closing, whether they are there |
| Race (2) | race progress, laps until the planned stop |
| Car setup (5) | its team's car setup, so a driver can learn to drive the car it was given |
| Corners ahead (4) | the tightest bend in the next 0-50, 50-100, 100-175 and 175-300 m (square root of curvature: 1 = 40 m radius, 2 = 10 m) |


The app's team card and the lab's driver's view show this live for any team's driver.

## How a team learns: PPO

Proximal policy optimisation, in plain JavaScript with no libraries
([`web/js/rl/`](../web/js/rl/)).

* **Practice** ([`env.js`](../web/js/rl/env.js), [`rollout.js`](../web/js/rl/rollout.js)): every
  round, the team's driver drives 32 cars at once, each alone on a random track of the pool (10 real circuits, 10 generated with hairpins and chicanes) from a random point
  of the lap, for 256 decisions each (8,192 decisions, about 23 minutes of driving). Its outputs are
  the middle of a bell curve; the actual steering and pedal are drawn from it, so it keeps trying
  small variations (the exploration noise, which it learns to shrink). An episode ends when the car
  retires or is cut off after 40 s (stopping no longer ends it: a stopped car keeps paying the standing-still cost); the car then restarts somewhere else. Each round first drives every car a random 0 to 40 s into its episode (not trained on), so training sees every part of an episode, not only its first 25.6 s (a round: 256 decisions of 0.1 s), and practice-race statistics count survivors as well as failures.
  Starts: a quarter of the episodes start on the real start line from standstill, like the timed
  run. Of the others, 60% are **rolling starts**: the car is already moving at 30–100% of the
  fastest speed it could carry there (braking in time for what comes next, at most 306 km/h),
  anywhere across the inner 60% of the track, with its nose up to about 7° off the track
  direction. The rest start from standstill in the middle of the track. Rolling starts put the
  driver into situations it would otherwise only reach after driving there, such as arriving at
  a hairpin at speed.
  **Corner starts** (setting `cornerShare`, 0.4 in the app): 40% of the episodes that do
  not start on the start line start 20–150 m before a hard corner, one tighter than 15 m
  (`cornerRadius`), picked at random from every such corner of the pool (22 today, 4 of them at
  Monaco). They are rolling or standing starts like the others. Without them the tightest corners
  are rare in practice: a car reaches one only when it starts just before it or drives there.
* **Reward:** 0.05 per metre of progress along the track, minus 0.3 per m/s of every wall impact
  above 2.5 m/s, minus 0.2 for every decision spent below 3 m/s (11 km/h), minus 5 (the reward of
  100 m) when the car crashes out, minus 0.1 per unit of change in the steering request. In the pre-season the wall
  cost rises to 1.0 as damage comes in, and worn tyres cost a little (`wearCost`); practice races add costs for
  contact the car caused and for stopping. No target
  speed, no reference driver.
* **Learning:** a second network, the **critic** (same shape, one output), learns how much reward
  to expect from each situation over the next few seconds (discount 0.98 per decision, about 5 s).
  For every decision, the advantage is how much better things went than the critic expected
  (generalised advantage estimation, λ 0.95). The policy is then nudged to make decisions with a
  positive advantage more likely, 3 passes over the round's data in minibatches of 256, with
  the change per step clipped (ratio 0.8-1.2) and stopped early if the policy moves too far (KL
  above 0.037). Adam optimiser, learning rate 0.000433, gradients clipped to norm 0.5. To keep
  exploring, the randomness of each action never falls below a standard deviation of 0.18
  (log −1.74) and a small entropy bonus (0.000476) favours more of it. These settings come from the
  settings search of 18 December 2026 ([experiments.md](experiments.md)); runs started before keep their own.
* **Timed run** ([`rollout.js`](../web/js/rl/rollout.js)): then the driver is timed without noise,
  alone from the real start line of the round's track, for up to 2 laps (300 s at most). Its
  distance before it stops, and its lap times, are recorded. Each round times on the next track
  of the rotation. The best lap on each track is its **track record**.

### Teams

[`web/js/rl/teams.js`](../web/js/rl/teams.js). Each team has its own policy, critic, optimiser,
random seeds and random car setup (wings, brake bias, suspension balance, camber; strategy settings
stay neutral until racing). Teams never exchange weights, so each finds its own way to be fast.
Each worker trains one team per round: the team's full state (about 80 KB of numbers, optimiser
memory included) goes to the worker and comes back trained.

### What the first experiments showed

Later results are in [experiments.md](experiments.md).

Experiments run outside the browser with [`experiments/ppo-drive.mjs`](../experiments/ppo-drive.mjs)
(logs in `experiments/logs/`, not committed), one team on Monza from random weights:

* At 20 decisions a second, the driver learned to go flat out and turn, then stalled at the first
  chicane for 0.5 M decisions: braking pays off only a second or more later, too far ahead for the
  critic to credit.
* Holding each decision for two control steps (10 a second) fixed it: the same consequences are
  half as many decisions away. Every setting tried then drove 75 s trials
  from all 4 start points without stopping within 1.2 M decisions (about 5 minutes on one thread).
* A 32-32 network with 3 passes per round learns as well as 64-64 with 6, at a fifth of the cost.
* A 6 s stuck timeout (instead of 3 s) lets cars recover after a mistake, and learns as fast.
* From the start line, drivers kept stopping at the same spots (Monza's first chicane, Monaco's
  Loews hairpin): they braked to a standstill or spun, because standing still cost nothing in
  practice, where the exploration noise always got the car going again. Without noise, in the timed
  run, the car stayed put. A standing-still cost and a stuck cost, together, gave the most laps.
* Wall cost: 0.1 let a driver lap Monaco bouncing along the walls; 1.0 made drivers too timid to
  complete a lap; 0.3 kept wall impact low and still lapped.

In the browser, with 10 teams and all tracks, the first teams complete laps after about a dozen
rounds.

At Monaco every driver stopped about 1.2 km in: it braked to a standstill some 40 m before a
7.7 m hairpin, the reverse gear engaged because the brake was still held, and it backed up until it
was stopped. The viewer's overlay showed the driver saw the corner correctly; the car simply could
not turn that tight (steering lock 0.30 rad: an 11.6 m turning circle). The lock is now 0.42 rad.

### Experiment tools

* **Runner:** `node experiments/ppo-drive.mjs '<json options>'` trains one team with the app's code
  and settings. Options: `name`, `tracks` (track keys, or `"all"`), `evalTracks`, `iterations`,
  `evalEvery`, `seed`, and `ppo` / `env` objects that override parts of the app's settings. Every
  update is logged to `experiments/logs/<name>.log`; at every timed run the policy is saved to
  `experiments/checkpoints/<name>.json` (both folders are not committed).
* **Live viewer:** with the local server running (`npm run serve`), open
  `http://localhost:8000/experiments/viewer.html`. It follows the newest running run (or the one picked from the list, grouped into running, finished and stopped before the end),
  refreshes every 5 s, and shows the latest timed-run results, charts of the share of a lap covered per
  track, practice distance, stuck share and exploration noise, and replays the latest checkpoint
  driving from the start line of any of the run's timed tracks. **Show what the driver sees** overlays, decoded from
  the driver's own inputs, the centreline points it sees, the track widths and wall distances it is
  told, and the four corner-ahead windows with the radius each input reports (compared with the real
  tightest radius in a table).

## Running training in the browser

This describes the lab (`web/lab.html`); the app runs the same rounds through `web/js/main.js` and `session.js`.
The lab's Live tab ([`web/js/app.js`](../web/js/app.js)) runs every round as one job per team on Web
Workers ([`web/js/worker.js`](../web/js/worker.js), [`web/js/pool.js`](../web/js/pool.js)).
Meanwhile the page replays the latest timed run: every team's driver from the start line, as ghosts.

**What is happening** says in a sentence how the latest timed run went, with a badge that compares
the last 10 rounds with the 10 before. The tiles show the rounds, practice per team, how many teams
have ever lapped, the furthest distance this round and the number of track records. Two charts plot
the share of a lap covered (furthest and median team; 100% = one lap) and the number of teams that lapped, per round. The
**Teams** table shows each team's wings, practice, exploration noise, last timed run and first lap;
**Track records** the best lap of every track. The **Timeline** lists first laps and new records,
read from the saved history so it survives a reload (tick *Show every round* for one line per
round). **Copy diagnostics for an AI** copies a short text summary of the run, built by
[`web/js/rl/report.js`](../web/js/rl/report.js).

After every round the run is saved in the browser's IndexedDB
([`web/js/store.js`](../web/js/store.js)); saved runs are listed to carry on from. **Export run** saves it as
a gzipped JSON file that **Import run** (on any browser) loads back. Runs from the earlier
neuroevolution version of the app cannot be loaded.
