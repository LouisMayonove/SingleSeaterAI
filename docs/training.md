# Races, drivers and training

## Race rules

Implemented in [`web/js/race.js`](../web/js/race.js).

* **Modes:** finish N laps as fast as possible (`mode: 'laps'`), or go as far as possible in a set
  time (`mode: 'time'`). A laps race is classified 45 s after its winner finishes.
* **Grid:** staggered two by two behind the line.
* **Pit stops:** each driver's strategy genes plan one or two stops and the compound for every
  stint. A stop costs 20 s (+3 s to replace a damaged front wing). Cars also pit early for a
  puncture, a broken wing or worn-out tyres. Using only one compound in a dry race costs 30 s.
* **Stewards:** when two cars touch at more than 3 m/s, the stewards judge from the contact which
  car drove into the other. That car gets 5 s, or 10 s if the other car was seriously damaged. If
  neither is clearly to blame it is a racing incident.
* **Retirements:** race-ending damage (see [physics.md](physics.md)), or no progress for 18 s in
  a race (6 s in a time trial).
* **Classification:** as in F1, a car must cover at least 90% of the leader's distance to be
  classified. Running at the end is not enough, and a car that retired close to the end can still
  be classified.
* **Points:** 25-18-15-12-10-8-6-4-2-1, to classified cars only.

## What a driver is

Every driver is a small neural network ([`web/js/brain.js`](../web/js/brain.js)) that is asked 20
times a second for **steering** and **pedal** (both −1 … 1). It has 69 inputs → 32 → 16 → 2
neurons (tanh), 2,802 weights.

| Inputs | What they are |
|---|---|
| Motion (9) | speed, sideways speed, yaw rate, steering angle, offset from the centre, room to each wall, angle to the track |
| Track ahead (22) | where the centreline is 10, 20, 35, 55, 80, 110, 150, 200 and 260 m ahead (in the car's frame); track width now and 30, 80, 160 m ahead |
| Tyres (5) | wear and temperature of each axle, compound |
| Damage and air (6) | wing, floor and suspension damage, puncture, dirty air, slipstream |
| Rivals (15) | the three nearest cars: where they are, how fast they are closing, whether they are there |
| Race (3) | race progress, laps until the planned stop, off track |
| Car setup (5) | its own setup genes, so a driver can learn to drive the car it was given |
| Corners ahead (4) | the tightest bend in the next 0-50, 50-100, 100-175 and 175-275 m (square root of curvature: 1 = 40 m radius, 2 = 10 m) |

The corner inputs were added later. The centreline points alone show a short chicane 200 m ahead
only as a tiny sideways offset, or not at all if it falls between two points, so drivers could not
tell when to brake from 300 km/h (a brain trained to copy the autopilot steered perfectly but braked a
second late at Monza). Brains saved before then get zero weights for these inputs when loaded, so
they drive exactly as before and evolution can start using them.

The Brain tab of the app shows all of this live for any driver in the race.

## Genetics

Every driver has a genome of three chromosomes ([`web/js/genetics.js`](../web/js/genetics.js)):

| Chromosome | Genes |
|---|---|
| Setup | front wing angle, rear wing angle, brake bias (50–66% front), suspension balance, camber |
| Strategy | one or two stops, when to stop (15–85% of the race), the compound for each stint |
| Brain | all 2,802 weights of the network |

Setup and strategy genes are numbers between 0 and 1, decoded when the car is built. In generation 0
setups and strategies are random. Brains are either copies of the autopilot (the default, see
[Imitation start](#imitation-start)) or random.

A child of two parents:

* takes each setup and strategy gene from one parent or the other; 35% of setup genes are instead
  **blended** (somewhere between the parents, up to 15% outside their range);
* takes each brain **neuron** (its incoming weights and bias) from one parent, so working circuits
  are passed on whole;
* is then **mutated**: each gene has a 15% chance of a small nudge (σ = 0.07) and a 2% chance of a
  brand-new random value; every brain weight gets gaussian noise (σ = 0.03, or 0.12 for one child in
  five). For scale: the weights themselves are typically 0.12-0.24.

Every driver has an id and its parents' ids, so the app can draw the family tree of any driver.

## Evolution

Implemented in [`web/js/evolution.js`](../web/js/evolution.js).

* **Teams as islands.** 10 teams of 20 drivers evolve separately, so different driving styles,
  setups and strategies survive instead of everyone converging on one answer. Teams share good
  drivers in two ways (below): champion sharing and migration.
* **Each generation:** every driver is scored; the 3 best of each team survive unchanged; the other
  17 are children of parents picked by tournament (best of 3 random teammates). 70% of children have
  two parents; the rest are mutated copies of one.
* **Tracks:** each generation runs on the next track of the rotation (all 10 real circuits and 6
  generated tracks by default; the app can restrict it to real, generated or one circuit).
* **No learning within a life.** A driver's brain never changes while it drives; all learning is
  selection plus variation across generations (and, before the run, the imitation start).

### How teams share

**Champion sharing.** Every 10 generations the champion, the best driver that has been tested for at
least 2 generations, is copied exactly (no mutation) into every team whose best driver scores below
80% of the champion. The copy replaces one of the team's children. The team's own selection decides:
if the copy is better it survives and breeds; if not, it disappears. Teams close to the leader keep
their own lineage, so different styles survive. In the Genetics tab the copy appears as a child of
the champion.

**Migration.** Every 15 generations each team has a 30% chance of taking a lightly mutated child
(normal mutation only) of another team's best driver.

### Mutation size

**Stagnation boost.** If a team's best driver has not beaten the team's record on the current track
(and the same pair of trial start points) for 20 generations, half of its children get brain
mutations twice as large; the other half keep normal mutations so fine-tuning goes on. A boosted
child never also gets the large mutation. It goes back to normal as soon as the team improves. The
status panel and the timeline say when this is on. (It used to reach 4×, on every child, on top of
the large mutation: noise 2-4 times the size of the weights, which turned children into random
networks and made the median fall.)

### Imitation start

By default a new run does not start from random brains. Each team starts from a brain trained
beforehand to copy the hand-written autopilot ([`web/js/imitate.js`](../web/js/imitate.js)), and its
other 19 drivers are mutated copies of it. Car setups and strategies are still random.

* **Behaviour cloning with DAgger.** The autopilot drives ghost cars on every track from random
  start points, with random car setups and random steering nudges (so it also shows how to get back
  on line), and every observation is recorded with its steering and pedal. The network is fitted to
  them by gradient descent (Adam, squared error). Then the student drives itself, mixed with the
  autopilot less and less (100%, 50%, 20%, 0%, 0% of the time), the autopilot labels whatever
  situations the student gets into, and the network is refitted on everything.
* **Cautious braking.** Where the autopilot brakes, too much pedal counts twice as much as too
  little. A driver that brakes a bit early survives and evolution learns to brake later; one that
  brakes late crashes.
* **Best of many.** The result varies a lot with the random seed, so
  [`tools/imitate.mjs`](../tools/imitate.mjs) trains 24 candidates in parallel, scores each on 7
  tracks from 4 start points (stage-1 pace with the wall penalty), and keeps the best 10, one per
  team, in `web/brains/imitation.json`.
* **How good they are** (pace as a share of the autopilot's, 4 start points per track): Monza 61-99%
  per brain (about 88% on average); Spa, Silverstone, Baku and the generated tracks mostly 70-100%;
  Monaco poor (most runs fail: its very tight, slow corners are hard to copy). Steering alone is
  copied almost perfectly (99-100% when the autopilot works the pedal); braking is the hard part. Rerun it (`npm run imitate`, about 9 minutes on 8 threads) after changing
  the brain's inputs or size; the self-check fails if the file no longer fits the network.

**Curriculum for these runs.** The copies already pass stage 1's target (about 88% on Monza), so
these runs skip it: they begin with **Practice** (the stint stage: 200 s, tyre wear, 25% damage, two
rotating start points), which they leave when the median team's best reaches **90%** of autopilot
pace (instead of 85%) three generations running, and then race. There is no fall-back, since there is
no drive stage to fall back to. The copies were only ever shown solo driving on fresh tyres, so wear,
damage, tight tracks like Monaco, rivals, setups and strategy are all still to learn.

The **New runs start** choice next to **New run** picks "copying the autopilot" (default) or "from
random brains". Runs saved before this existed are unaffected.

### Curriculum

| Stage | What runs | Fitness | Moves on when |
|---|---|---|---|
| 1 · Drive | every car alone on track for 75 s, twice (from two opposite start points), cars are ghosts, no tyre wear, **no damage** (a wall hit only costs speed) | distance covered ÷ the autopilot's distance from the same point, minus the wall penalty, averaged over both runs (−0.1 for crashing) | the median team's best reaches 85% of autopilot pace 3 generations running |
| 2 · Stint | 200 s alone, twice, with tyre wear and 25% damage | same | same (falls back to stage 1 if it stays under 42.5%) |
| 3 · Race | two 3-lap races per generation, every grid holds 2 drivers of every team; every 4th generation a 75 s time trial (as in stage 1) instead | 4 × share of the race distance covered, +2 for finishing, and for classified cars ½ per car beaten + points; −1.5 per penalty (time trials: pace) | – |

Runs that start from autopilot copies use two stages: Practice (the stint stage, passed at 90%) and
Race; see [Imitation start](#imitation-start).

**Time trials during racing.** Race scores are relative (beating the other cars), so a field that is
equally slow can still score well and raw pace can stall. Every 4th generation of the race stage is
therefore a 75 s time trial (two rotating start points, wall penalty), selected on pace. Damage only
adjusts after real races.

**Track records: beating the autopilot.** The autopilot drives at 78% of the car's grip, so 100% is
not a ceiling. For every track the run keeps the best single-driver pace ever reached (from any time
trial or practice). The **Autopilot beaten on** tile counts the tracks where it is above 100% and
lists them all, the timeline notes big records (up 3 points, or first past 100%), and the
diagnostics include the list. Runs saved before this rebuild their records from their history.

How far past 100% is realistic: the autopilot told to use more of the car's grip gains only 3-10% in
a 75 s trial (Monza 103-105%, Baku up to 110%) and gets *slower* on Spa and Silverstone, where it
starts sliding off; with tyre wear and 25% damage it crashes on Spa and Silverstone even at 85% grip.
So a pass mark much above 100% may never be reached on some tracks.

**Training settings.** Under the Train controls, *Training settings* changes, for the current run
straight away (and saved with it): the pass mark of stages 1-2 (85%), the pass mark of Practice
(90%), how many generations in a row it must be reached (3), and how often the race stage runs a
time trial (every 4th generation; 0 = never). New runs keep the current values.

**Wall penalty.** In both time-trial stages every m/s of wall impact (the speed into the wall,
above 2.5 m/s) costs 0.2 points of pace. Without it, stage 1 had a loophole: with no damage, a car
that never brakes and bounces off the barriers scored 92-103% of the autopilot's pace on Monza and
119-144% on Monaco, so a run learned to use the walls as brakes, passed stage 1, and then collapsed in
stage 2 where walls do damage. With the penalty, that driving loses 80-180% of pace, while a 5 m/s
scrape costs 1%. The stage targets use this penalised "clean pace".

**Falling back.** If stage 2's team median stays below half the target (42.5%) for 20 generations
in a row, the run goes back to stage 1.

**Why no damage in stage 1:** with full damage, one touch of the wall ends the run. A driver that
goes fast but brakes too late then scores *less* than one that crawls round at 50 km/h, so a
population can settle on crawling and never learn to brake (a run on Monza sat at 28% of autopilot
pace for 400 generations this way). Without damage, fast-but-messy driving scores more than crawling
and can be refined.

**Rotating start point.** A 75 s trial covers only part of a lap (Monza 70%, Spa 58%, Baku 48% at
autopilot pace), so starting every trial on the line would leave the end of each lap unpractised.
The lap has 8 start points spread evenly round it. In stages 1 and 2 every driver runs twice per
generation, from two opposite points (0 and 4, then 1 and 5, ...), so all 8 come up within 4
generations. Each run starts from a standstill. A driver's pace is the mean of its two runs, so it
counts as good only if it drives well on both halves of the lap. The autopilot benchmark starts from
the same points, so pace stays comparable. Races always start on the real start/finish line.
Generations take about twice as long as with one run.

There is **no time limit** on the first two stages: drivers only start racing once they can drive.
If a stage runs for 100 generations without passing, the log says so (and again every 100), so a
run that has stopped improving is visible on the pace chart.

**Damage follows competence.** It starts at 25% when racing begins, rises by 5 points after a
generation in which at least 60% of the cars finished, and drops by 10 points (to no less than 10%)
after one in which fewer than 30% finished. Drivers learn to race before every contact can end their
race, and a field that keeps wiping itself out gets an easier lesson instead of a pure lottery.

The race score is built so that pace and survival both count: a car that crawls round at the back to
avoid trouble covers little distance and is not classified, so it scores little.

The **autopilot** ([`web/js/bots.js`](../web/js/bots.js)) is a hand-written driver that follows a
precomputed speed profile at 78% of the car's grip. It is the "100% pace" benchmark for the first two
stages, so trained drivers can beat it.

## Running training in the browser

The Train tab ([`web/js/app.js`](../web/js/app.js)) plans each generation as a list of independent
jobs (time trials of up to 50 cars, or one race per grid) and runs them on Web Workers
([`web/js/worker.js`](../web/js/worker.js), [`web/js/pool.js`](../web/js/pool.js)). Meanwhile the
page replays the best driver of every team on the current training track.

At the top of the Train tab, **What is happening** says in plain words which stage the run is in,
how close it is to the next one (a bar against the target, and how many of the required generations
in a row it has managed), and whether it is improving: the average of the key number over the last
full track rotation compared with the rotation before. The tiles below explain every number (including wall impact per car, whose penalty is part of the
pace), and the live view says where the trials start. The **Timeline** lists milestones (stage passed
or fallen back, new records, teams on the mutation boost, champion shares, damage turning up or down,
a stage running long), read from the saved history so it survives a reload; tick *Show every generation* for one
line per generation. **Copy diagnostics for an AI** copies a short text summary of the run
(settings, stage history, sampled key numbers, the last 8 generations, milestones; about 1-2k
tokens however long the run) to paste into an AI assistant. It is built by
[`web/js/progress.js`](../web/js/progress.js).

After every generation the run is saved in the browser's IndexedDB
([`web/js/store.js`](../web/js/store.js)); reopening the page resumes it. **Export run** saves it as
a gzipped JSON file that **Import run** (on any browser) loads back. A run file committed as
`web/showcase.json.gz` is offered to visitors of the published site as a trained showcase.
