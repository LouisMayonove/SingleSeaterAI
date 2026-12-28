# Engine plan: ready for the game (27 December 2026, merged into `main` on 28 December)

Goal: finish and test the physics and learning code the game will stand on, then freeze it. In the game the
player starts with a barebones car and a tiny driver, trains it, races, and buys upgrades for both.

Rules: short screens first, long validation only for what survives; at most 8 training runs at once on the
machine, including other sessions'; every result here says how many seeds it rests on; a failed pass mark is
reported as failed.


## Outcome (2026-12-27, 20:30)

| Part | Verdict |
|---|---|
| Learning from scratch, levels 1 to 6 | **passes** (7 or 8 of 8 new seeds each); level 3 needs 400 to 480 updates with the weak starter car |
| Keeping a driver through upgrades | **works** when the brain keeps up with the car (9 of 10 upgrades within 50 updates); the first hairpins need longer |
| Bigger networks | neurons pay up to 64-64, by copying into a new network; layers past the second do not |
| Parts | tyres, wings, sensors, memory on circuits; engine, weight on fast tracks; brakes from a weak start; steering opens tight tracks |
| Racing, damage 0.3, known tracks | levels 3 and 4 **pass** with up to 10 cars; level 5 with 4 cars, 10 cars at 76-78% (mark 80%) |
| Racing, level 6 | drives alone with full damage (95%); with the rules of `FULL_CAR_RACE` and damage 0.3 **passes** with 2 and 4 cars (94 / 89%), not with 10 (74%) |
| Speed, Firefox, this computer idle | 0.23 s an update for a small driver, 0.35 s for 32-32, 0.37 s each with 8 at once (0.41, 0.75, 0.95 before) |
| Speed, Galaxy Z Flip6 (SM-F741B) | 0.19 s small, 0.23 s medium, 0.59 s for 32-32, 0.82 s each with 7 at once; about the same while charging |

**Can be frozen:** car physics with `GAME_RACE` and `FULL_CAR_RACE`, the parts' values, the inputs' catalogue (append only), `gametraining.js`, levels 1 to 5.

**Decided 28 December:** level 6 races use `FULL_CAR_RACE` (damage by share of the blame, 20 m between grid places, everyone may finish), up to 4 cars.

**Before the freeze:** nothing measured stands in the way if replays store positions (devices do not compute alike: "Browser speed"). Desktop Chrome's
speed is not measured (`web/speed.html`, `experiments/speed-server.mjs`).

**To build in the game:** save the best driver, not the latest; a version number in saved drivers; practice on a track before
its race; light damage and small grids first.

Settings were tuned between validation rounds, on new seeds each time: expect results a little below these.

## Stages and estimated times (this computer)

| # | Stage | Estimate | Pass mark |
|---|---|---|---|
| 1 | Build: a spec per car, a list of inputs per driver (with memory), growing drivers, game tracks, sprint finishes | 25 min | app training bit-for-bit unchanged; self-checks pass |
| 2 | Physics range: weakest to strongest car, 60 Hz against 240 Hz | 5 min | stable; times within 1% |
| 3 | Short screens: each level's driver on its own tracks, 2-3 seeds | 20 min | learns something useful; picks inputs, sizes, noise |
| 4 | Short screens: upgrades, memory, racing with 2, 4 and 10 cars | 35 min | a clear direction for each |
| 5 | Browser speed (Firefox here; phones need the user) | 10 min | update time measured |
| 6 | Validation, learning: 6 levels x 8 seeds | 20 min | 7 of 8 seeds reach the level's target |
| 7 | Validation, upgrade chains: 8 seeds, 2 orders | 20 min | recovers within 50 updates; beats a fresh driver |
| 8 | Validation, value of each upgrade against none, network size and depth included (below) | 30 min | faster after training |
| 9 | Validation, racing: 2, 4, 10 cars | 40 min | at least 80% of cars finish |
| 10 | Write-up, automatic checks, freeze list | 10 min | |

Total: about 3.5 hours, most of it unattended training (estimates of stages 6-9 revised at 15:25, with up to 16
runs at once as the user asked: about 20% more work done than with 8). Expected end: about 18:30.

### Pass marks of the validation, fixed before running it (15:45)

Seeds never used before (101 on). Best driver = the checkpoint with the highest clean + pace among tests every 10 updates.

* **6, learning from scratch** (80, 80, 120, 150, 250, 400 updates for levels 1-6): a seed passes a level when its best
  driver finishes every test track without a rescue at a mean pace of at least 0.75. Pass: 7 of 8 seeds, every level.
* **7, ten upgrades in a row**, brain first and car first, 50 updates each: after every upgrade, at least 7 of 8 seeds
  are back within 50 updates at the pace they had before it or at 0.75; at the end the driver is at least as fast as
  the fresh level-5 drivers of stage 6 after 50 updates.
* **8, value**: an upgrade is worth selling if, after 100 updates, it is faster than no upgrade in at least 6 of 8 seeds
  and on average.
* **9, racing**: at least 80% of cars finish, with 2, 4 and 10 cars, 8 seeds.

### Stage 6, validation of learning from scratch: 4 levels of 6 pass (seeds 101-108)

| Level | Updates | Seeds that pass | Mean pace, last test |
|---|---|---|---|
| 1 drag | 80 | 8/8 | 0.94 |
| 2 bend, kinks, oval | 80 | **6/8, fails** | 0.87 |
| 3 oval, hairpins, square, triangle | 120 | **5/8, fails** | 0.78 |
| 4 small circuits | 150 | 8/8 | 0.92 |
| 5 harder circuits | 250 | 8/8 | 0.92 |
| 6 full car, real circuits | 400 | 8/8 | 0.93 |

* Every driver finishes every track at the end, but as pace rises some need a rescue: without one, 63-81% of the
  finishes at the last test of levels 2 to 6. A saved best driver is therefore part of the design, not an extra.
* The best driver is picked on the same noise-free tests that judge it, so these marks are somewhat kind.
* Levels 2 and 3 are the ones trained with `gamma` 0.98. To test, on new seeds: 0.99, and more updates.

**Levels 2 and 3 again, new seeds (201-208): both pass with `gamma` 0.99, level 3 with 240 updates.** Seeds that pass:

| | 80 updates | 120 | 160 | 240 |
|---|---|---|---|---|
| Level 2, gamma 0.98 | 6/8 | 7/8 | 7/8 | |
| Level 2, gamma 0.99 | **8/8** | 8/8 | 8/8 | |
| Level 3, gamma 0.98 | 0/8 | 1/8 | 5/8 | 7/8 |
| Level 3, gamma 0.99 | 1/8 | 4/8 | 6/8 | **8/8** |

Level 3 mostly needed more training; 0.99 is at least as good at every budget but one seed's difference proves little.
Kept: 0.99 from level 2 on. Level 1 keeps 0.98.

### Stage 7, validation of upgrade chains: brain first passes, car first fails (seeds 101-108)

Ten upgrades, 50 updates each. "Back" = at the pace held before, or 0.75, within 50 updates.

* **Brain first: passes.** 8 of 8 seeds back after each of the ten upgrades; at the end pace 0.84, all finishes clean.
* **Car first: fails.** Seeds back: 2/8 at upgrade 1, 0/8 at 4, 5/8 at 6, 7 or 8 of 8 at the others; at the end pace
  0.73, 72% clean.
* The three failures came with a move to harder tracks, with a brain of basic and road sensors at most and no hidden
  layer (upgrade 6 adds the first 8 neurons). The mark mixes the two; on tracks that stay the same, real speed rose on
  average at all twelve upgrades, in 5 to 8 of 8 seeds.
* Both orders end well above fresh level-5 drivers after 50 updates (0.54), but those had 50 updates, the chains 560.
* These runs have no control without upgrades: part of the rise is the extra training. Stage 8 separates them.
* For the game: harder tracks need brain upgrades; a fast car on a small brain should be warned about or gated.

### Stage 8, value of each upgrade, first run: only tyres and wings pass (seeds 301-308)

A trained level-4 driver (car 2, 16 neurons) gets one upgrade, then 100 updates; the control gets the same updates and
no upgrade. Real speed (mean of the last three tests), control 0.717:

| Upgrade | Speed | Faster seeds | | Upgrade | Speed | Faster seeds |
|---|---|---|---|---|---|---|
| tyres | **0.758** | 8/8 | | more exploration only | 0.708 | 2/8 |
| wings | **0.724** | 7/8 | | brakes | 0.706 | 1/8 |
| memory | 0.725 | 5/8 | | weight | 0.700 | 0/8 |
| far sensors | 0.717 | 5/8 | | 24 neurons | 0.705 | 2/8 |
| engine | 0.708 | 2/8 | | second layer | 0.711 | 3/8 |
| steering | 0.708 | 1/8 | | | | |

* Part of it is the parts list: the brakes were stronger than the tyres' grip at every level (worth 0.0% in theory),
  steering lock only counts in corners tighter than its circle, weight was worth 0.5% a level here.
* Part of it is the training: raising exploration at an upgrade costs about 1% on its own after 100 updates. For a car
  part it may not be needed: to test.
* Adding layers to a trained 32-32 driver (level 5, 60 updates each): 3 layers 0.742 against 0.754 unchanged, 4 layers
  0.741 against 0.762, faster in 2 of 8 seeds. Not harmful to finishing, but no gain either.
* Next: `brakes` 6, 8, 10.5, 14, 20, 52 kN and `weight` 1400, 1250, 1120, 1000, 890, 798 kg, brake strength counted in
  the ideal time (full car unchanged on 8 tracks). Stages 6 and 7 used the old parts and are to be run again.

### Stage 8, value of each upgrade, second run with the new parts (seeds 701-708)

Speed against no upgrade, level 4 circuits. Car parts with 100 updates, with and without extra exploration at the upgrade:

| Part | Plain | Faster seeds | With exploration | Faster seeds |
|---|---|---|---|---|
| tyres | **+5.8%** | 8/8 | +4.9% | 8/8 |
| wings | **+1.4%** | 7/8 | +1.0% | 6/8 |
| engine | 0.0% | 4/8 | -0.9% | 0/8 |
| brakes, weight, steering | -0.2 to -0.3% | 2-4/8 | -0.6 to -1.7% | 1/8 |

Driver upgrades with 200 updates and extra exploration: far sensors **+2.5%** (8/8), memory **+2.1%** (8/8), 32 neurons
0.0% (5/8), second layer -0.4% (3/8), 32-32 -0.2% (4/8).

* Kept: no extra exploration for a car part. It drops the speed at once (engine 0.692 to 0.580) and 100 updates do not
  make up for it.
* Engine, brakes, weight and steering do not pass on these circuits, new values or not.
* Neurons added to a trained driver gain nothing, though a fresh 32-32 beats a fresh 16 by 7% (level 5). To find out:
  a fresh 32-32 with the same total training here, and growing without extra exploration.

### Adding neurons: the growing method is at fault (seeds 701-708)

Level 4 circuits, 350 updates in all; growing at update 150 from 16 neurons. Speed against the same driver left alone:

| | Speed | Faster seeds |
|---|---|---|
| fresh 32-32, 350 updates | **+3.5%** | 8/8 |
| grown to 32-32, extra exploration | -0.2% | 4/8 |
| grown to 32-32, plain | -1.4% | 2/8 |
| grown to 64-64, plain | -2.9% | 1/8 |

`PPO.upgrade` adds neurons without influence, and training does not put them to use. Being tested instead:
`PPO.copyInto`, a new larger network taught to do what the old one does (10-20 s here with all cores busy).

### Stage 6 again with the new parts (seeds 801-808): level 2 fails

Seeds that pass, levels 1 to 6: 8/8, **3/8**, 8/8, 8/8, 7/8, 7/8. On level 2 every seed ends with one track not clean: at the
oval's corner the car arrives at 41 m/s, runs wide and is put back, each lap. Stronger brakes alone did not change it
(2 seeds). Being tested: a rescue cost of 30 instead of 10, and a lighter starter car.

**Level 2, fix found (seeds 901-908, starter brakes 9 kN):** seeds that pass after 80 / 120 / 160 updates:

| | rescue cost 10 | rescue cost 30 |
|---|---|---|
| starter car 1400 kg | 0 / 1 / 4 | 6 / 7 / 7 |
| starter car 1200 kg | 4 / 5 / 5 | 7 / **8 / 8** |

Kept: rescue cost 30, `weight` 1200, 1110, 1030, 950, 870, 798 kg, `brakes` 9, 11, 13, 16, 22, 52 kN, 120 updates for
level 2. The latest driver is still often untidy (71% clean at the last tests): the best one must be kept.

### Copying into a larger network works (seeds 701-708)

Speed against no upgrade, 200 updates after it: 32-32 **+2.9%** (8/8), with extra exploration +3.2% (8/8, but slower at
first), 64-64 **+3.3%** (8/8); a copy of the same size -0.6% (3/8), so it is the neurons that help. Kept, without extra exploration.

### Final settings, first try: a rescue cost of 30 everywhere is too much (seeds 1001-1008)

Seeds that pass, levels 1 to 6: **4/8**, 8/8, 8/8, 8/8, **6/8**, **5/8**. Against the two earlier runs with a cost of 10, drivers are
slower at every level but the second: last pace 0.74 against 0.94-0.95 (level 1), 0.83 against 0.88-0.92 (level 5). The
starter car changed as well between these runs, so the cost is the likely cause, not a proven one.

Upgrade chains with it, 50 updates each (seeds 1101-1108), copying used for the network:

| Order | Upgrades with 7 of 8 seeds back | End pace | End clean |
|---|---|---|---|
| brain first | 9 of 10 | 0.92 | 100% |
| car first | 6 of 10 | 0.71 | 91% |
| mixed | 9 of 10 | 0.85 | 100% |

The first upgrade fails in all three: it moves a cautious drag-strip driver to bends and an oval. Next: cost 10, and 30
only on the tracks of level 2, all validations again on new seeds.

### Final settings, stage 6: all six levels pass (seeds 1301-1308)

Rescue cost 10, and 30 on the tracks of level 2; the settings are in `web/js/gametraining.js`.

| Level | Updates | Seeds that pass | Pace, last test | Clean, last three tests |
|---|---|---|---|---|
| 1 | 80 | 8/8 | 0.84 | 100% |
| 2 | 120 | 7/8 | 0.85 | 71% |
| 3 | 240 | 8/8 | 0.84 | 92% |
| 4 | 150 | 8/8 | 0.91 | 99% |
| 5 | 250 | 8/8 | 0.88 | 80% |
| 6 | 400 | 7/8 | 0.93 | 77% |

* The two misses are near ones: level 2 at pace 0.72, level 6 with one rescue on one of five tracks.
* This is the fourth full or partial run of this stage; settings were changed between them, seeds were always new.
* Part of these runs used the faster code below, which gives the same numbers.

### Stage 9, final racing validation: levels 3 to 5 pass, level 6 fails (seeds 1301-1308)

The drivers of stage 6, then 300 updates of race practice at damage 0.3. Cars finishing, grids of copies (the mark: 80%):

| Level | 2 cars | 4 cars | 10 cars | 10 cars before practice |
|---|---|---|---|---|
| 3 | 100% | 92% | 94% | 83% |
| 4 | 100% | 98% | 96% | 79% |
| 5 | 99% | 94% | 85% | 62% |
| 6 | **57%** | **54%** | **27%** | 10% |

Grids of the 8 different drivers of a level, cars finishing with 4 / 10 cars (not part of the mark):

| Level | Their tracks, damage 0.3 | Their tracks, damage 1 | Tracks never raced, 0.3 | Never raced, 1 |
|---|---|---|---|---|
| 3 | 94 / 82% | 86 / 78% | 77 / 49% | 70 / 33% |
| 4 | 94 / 78% | 89 / 56% | 70 / 51% | 61 / 33% |
| 5 | 92 / 77% | 81 / 49% | 83 / 59% | 66 / 36% |
| 6 | 44 / 23% | 23 / 6% | 44 / 39% | 16 / 16% |

* Level 6 drivers learnt without damage and touch walls: alone at damage 0.3 half do not finish cleanly (pace 0.50).
  Being tested: 600 more updates of race practice.
* A driver must practise on a track before racing on it. Full damage is for small grids or later in the game.

**Level 6, 600 more updates of race practice: no better.** 2 / 4 / 10 cars finishing: 56 / 57 / 30% before, 62 / 72 / 41% after 300,
56 / 59 / 34% after 600. With damage off, mixed grids: 81% (4 cars) and 60% (10 cars) on known circuits, 92 and 89% on two small
game tracks. Levels 3 to 5 with damage off, known tracks: 95-100% (4 cars), 89-100% (10 cars). Level 6 racing is open: to try,
damage raised little by little from the start of training, as the app's pre-season does, and fewer circuits at once.

### Brakes and steering: a much weaker starter car (user's decision, 19:10)

The starter car should barely brake and turn, and today's car is the final hardware. `brakes` 3, 5, 7.5, 11, 18, 52 kN (stop from
100 km/h in 157, 87, 54, 34, 29, 26 m); `steering` 0.06 to 0.42 rad (tightest radius 60, 40, 28, 19, 13, 8 m), so hairpins and small
circuits need steering 2, technical and tight need 4.

* Brakes bought on a car with starter brakes, level 3 tracks, 200 updates, 8 seeds (1701-1708), speed against none: level 1
  **+2.9%** (6/8), level 2 **+6.9%** (8/8), level 3 +5.3% (6/8). At the purchase the driver is 4 to 10% slower: it must learn to
  brake later. From 2 to 3 on level 4 circuits, 100 updates: +0.4% (5/8).
* Steering from 2 to 3 on level 4 circuits: +1.2% (6/8).
* The sections below used the earlier parts. Run again with these (learning and racing seeds 1801-1808, chains 1901-1908):

| Level | Learning, seeds that pass | 2 / 4 / 10 cars finishing after 300 updates of race practice |
|---|---|---|
| 2 | 8/8 | |
| 3 | 5/8 after 240 updates; new seeds: 7/8 after 400, **8/8 after 480** | 97 / 94 / **88%** |
| 4 | 8/8 | 100 / 99 / **92%** |
| 5 | 8/8 | 89 / 90 / **78%**, just below the mark |

* Level 5, 300 more updates of race practice: 10 cars 77% then 76%, 4 cars 94% then 89%. More practice does not help.
* Upgrade chains: brain first and mixed pass 9 of 10 upgrades (end pace 0.89 and 0.90, clean 72 and 94%), car first 6 of 10 (0.82).
  The one that fails is now upgrade 4, to the first hairpins (5/8 and 6/8 seeds back after 50 updates).

### Level 6 racing: the drivers lean on the walls

The 8 drivers of stage 6 alone, five circuits, share of runs finished: 100% without damage, 55% at damage 0.3, 38% at 1; after race
practice 95, 82 and 60%. Nearly all failures end "out" by wall damage on narrow circuits. Training had no damage and a small wall
cost (0.1 a m/s). Being compared: a wall cost of 1, damage raised step by step, full damage at once, five circuits only, from scratch.

**Driving alone is fixed.** From the same drivers, 400 more updates (seeds 1301-1304), share finishing alone at damage 0.3 / 1:

| Last 400 updates | 0.3 | 1 |
|---|---|---|
| none (before) | 45% | 40% |
| wall cost 1, no damage | 55% | 45% |
| wall cost 1, damage raised to 0.3 | 100% | 75% |
| the same on the five test circuits | 100% | 80% |
| from scratch: 300 with wall cost 1, 500 with damage 0.3 | 100% | 75% |
| **wall cost 1, damage 1 at once** | **100%** | **100%** |

Confirmed on new seeds (2101-2108, 400 updates without damage, then 400 with damage 1 and wall cost 1): 95% and 95%.

**Racing is not.** These drivers, damage 0.3: alone over 3 laps 95%, two cars that cannot touch 96%, two that can **73%**. All 36
retirements had contact, 11 of them in the first 15 s: the cars lean on each other and end in the wall. 300 updates of race practice
make it worse (2 cars 70% to 57% at damage 0.3, 43% at damage 1; 4 seeds). Being tested: 900 updates, damage 1 for the cars
practising alone, the best driver kept (chosen on 4-car races, judged on others), 32-32 against 64-64.

**900 updates of race practice: still below the mark** (seeds 2101-2108, best driver kept, judged on other races). Cars finishing at
damage 0.3: 32-32 74 / 72 / 40% with 2 / 4 / 10 cars, 64-64 84 / 75 / 37%. No more training variations were tried.

**Level 6, race rules measured** (the eight 32-32 drivers in mixed grids, no new training; one run of 40, 80 and 200 cars a cell):

| Rule | 2 cars | 4 cars | 10 cars |
|---|---|---|---|
| damage 0.3 (as tested) | 82% | 69% | 34% |
| grid 20 m apart instead of 8 | 82% | 74% | 34% |
| damage 0.3, a third of it from contact between cars | 85% | 81% | 50% |
| damage 0.3, none from contact | 85% | **85%** | 66% |
| the same and grid 20 m apart | 82% | 86% | 67% |
| damage 0.1 | 93% | **84%** | 60% |
| no damage | 100% | 96% | 76% |
| damage 1 at walls, none from contact | 65% | 70% | 45% |

The 64-64 drivers do a little worse in every row but two. No rule here brings 10 cars to 80%, but these counts include the 45 s cut-off (next section).
A separate contact damage is not in the engine: it was tried in a copy.

**Start gap and the cut-off.** A race stops every car still running 45 s after its winner (`GRACE` in `race.js`), and all the race
results above count those cars as not finishing. Most of them were on their last lap, many with a damaged wing or slowed by
rescues. Same eight 32-32 drivers, damage 0.3, four sets of races (160, 320 and 800 cars a cell), finishing with 2 / 4 / 10 cars:

| Gap between cars at the start | Contact damage, stopped at 45 s | Contact damage, all may finish | No contact damage, stopped at 45 s | No contact damage, all may finish |
|---|---|---|---|---|
| 8 m (now) | 79 / 68 / 35 | 82 / 74 / 51 | 87 / 86 / 64 | **92 / 92 / 91** |
| 20 m | 87 / 70 / 38 | 92 / 80 / 55 | 89 / 85 / 66 | 94 / 96 / 90 |
| 40 m | 85 / 77 / 41 | 89 / 83 / 60 | 90 / 87 / 64 | 94 / 96 / 91 |
| 80 m | 88 / 72 / 47 | 93 / 82 / 66 | 89 / 83 / 65 | 93 / 94 / 93 |
| 160 m | 86 / 76 / 50 | 91 / 84 / 75 | 90 / 86 / 65 | 94 / 94 / 92 |

* The gap helps only with contact damage, and 10 cars stay under 80% even at 160 m: most retirements come after the first 30 s.
* Levels 3 / 4 / 5 with 10 cars, 8 m, contact damage: 86 / 92 / 81% stopped at 45 s, **97 / 96 / 88%** when all may finish.
* The gap and the cut-off are now race settings (`gridGap`, `grace`).

**A fairer blame rule (28 December): right in staged contacts, no help to racing.** The old rule blamed the car slightly behind in side
contact, whoever moved over; `blame.js` judges movement along the track. The idea that this taught drivers to push was tested by
repeating the 900 updates with the new rule (same 8 starting drivers, best kept) and is **not confirmed**. Damage 0.3, all may finish,
four sets of races, finishing with 2 / 4 / 10 cars:

| Contact damage | Gap | Practised with the old rule | Practised with the new rule |
|---|---|---|---|
| to both cars | 8 m | 82 / 74 / 51 | 86 / 72 / 49 |
| to both cars | 20 m | 92 / 80 / 55 | 88 / 73 / 53 |
| by share of the blame | 8 m | 86 / 84 / 67 | 92 / 80 / 64 |
| by share of the blame | 20 m | 94 / 89 / 74 | 90 / 83 / 70 |
| only to a car with 65% of the blame | 8 m | 88 / 88 / 73 | 91 / 83 / 68 |
| only to a car with 65% of the blame | 20 m | 94 / 86 / 76 | 94 / 79 / 69 |
| none | 8 m | 92 / 92 / 91 | 94 / 87 / 84 |
| none | 20 m | 94 / 96 / 90 | 95 / 87 / 84 |

* One training run a driver: the new rule's drivers look a little worse with 4 and 10 cars, which may be chance.
* Damage by blame reaches 80% with 4 cars, not with 10. By share of the blame is now in the engine (`FULL_CAR_RACE`), and gives the same results there.
* Not tested: whether ramming appears when drivers go on learning without contact damage.

**The app's Short season** (28 December; 300 rounds alone and 400 with races, 32-32, two seasons of 5 teams, each copied at round 300 to
go on with the old and the new blame rule; 10-car races, 3 laps, damage 1, before any weekend practice). Alone, 3 laps finished: old
rule 37%, new 23%. Cars finishing races:

| Race rules | Old blame rule | New blame rule |
|---|---|---|
| as published | 9% | 8% |
| stuck cars put back after 3 s | 7% | 6% |
| everyone may finish | 10% | 8% |
| damage 0.3 | 16% | 12% |
| put back, everyone may finish, damage 0.5 | 21% | 13% |
| put back, everyone may finish, damage 0.3 | 30% | 17% |

* Race rules do not rescue these drivers: most cannot do 3 laps alone. They need more training first.
* The new rule is no better here and may be worse (10 drivers each, one run). 16-16 networks: 23% less computing, a little slower (one run).

**Track limits** (`tracklimits.js`): 5 s for time or places gained off the track. The drivers above, races of 4 cars, 320 car races: about 750
trips off the track, 1 penalty, 4 warnings. Drivers do not learn from it yet. An estimate from the ideal lap was wrong in most of its penalties.

### Stage 7, final upgrade chains: every order fails at least one upgrade (seeds 1401-1408)

Ten upgrades, 50 updates each. Mark: 7 of 8 seeds back after every upgrade, and an end pace above a fresh level-5 driver's
after 50 updates.

| Order | Upgrades that pass | Those that fail (seeds back) | End pace | End clean |
|---|---|---|---|---|
| brain first | 9 of 10 | 1 (3/8) | 0.93 | 91% |
| mixed | 9 of 10 | 1 (3/8) | 0.91 | 97% |
| car first | 6 of 10 | 1 (1/8), 3 (6/8), 4 (2/8), 5 (6/8) | 0.81 | 94% |

* Upgrade 1 takes a drag-strip driver to its first corners: 50 updates are not enough. The level needs its 120 updates.
* From upgrade 2 on, brain first and mixed pass every time. Car first stays the weak order.

### Stage 8, parts on fast tracks (drag1000 and big oval, seeds 1201-1208)

Two levels of one part more (2 to 4), drivers trained from scratch for 150 updates, speed against none: engine **+5.3%**
(8/8), weight **+3.1%** (6/8), brakes +0.7% (3/8). Not the same test as on circuits (one level more, on a trained driver).
So the engine sells on fast tracks, tyres and wings on circuits. Brakes and steering show no value in any test.

### Computing time: about half, same results

Found by a subagent, checked again separately (a career with a copied network, race practice and the app's training give
the same files, byte for byte): the car's arrays declared as class fields (V8 kept them in a hash table), the networks'
sums in WebAssembly SIMD with a JavaScript fallback (`rl/kernel.js`), small savings in physics and learning. Firefox,
machine busy: 0.43 to 0.25 s an update for a small driver, 1.53 to 0.49 s for 64-64. Not tested: Chrome, phones, ARM.

Left out: an own tanh (13-16% more), because it changes Firefox's results. To decide before the freeze if wanted.

### Stage 8, results of network size and depth: neurons pay, layers past the second do not (seeds 401-408)

From scratch, car 3 with the old parts, level 5 circuits, 300 updates; mean of the last three tests. "s" = seconds per
update with 16 runs at once.

| Network | Parameters | Pace | Clean | Faster than 32-32 | s |
|---|---|---|---|---|---|
| none | 146 | 0.828 | 46% | 0/8 | 0.83 |
| 8 | 602 | 0.904 | 90% | 0/8 | 0.88 |
| 16 | 1,202 | 0.917 | 86% | 0/8 | 0.96 |
| 16-16 | 1,474 | 0.938 | 80% | 0/8 | 1.02 |
| 16-16-16-16 | 2,018 | 0.949 | 87% | 2/8 | 1.09 |
| 32-32 | 3,458 | 0.982 | 95% | | 1.25 |
| 32-32-32 | 4,514 | 0.984 | 92% | 4/8 | 1.40 |
| 32-32-32-32 | 5,570 | 0.979 | 88% | 3/8 | 1.56 |
| 64-64 | 8,962 | **1.014** | 94% | **8/8** | 1.88 |

* Every step in neurons is faster, 64-64 included (+3%, 50% more time per update). The older result in `experiments.md`
  (64-64 worse) was on other tracks and with other learning settings.
* A third and a fourth layer of 32 change nothing (4/8 and 3/8), from scratch as on a trained driver.
* For the shop: neurons up to 64-64, two layers at most.

### Stage 8, network size and depth (asked for by the user)

Same car, sensors, tracks and training for every size, 8 seeds each; critic 32-32.

| Question | Networks |
|---|---|
| What are more neurons worth? | none, 8, 16, 16-16, 32-32, 64-64 |
| Does depth help a driver trained from scratch? | 32-32, 32-32-32, 32-32-32-32, and 16-16-16-16 (depth instead of width) |
| Is a bought layer safe for a trained driver? | a trained 32-32 grown to 3, then 4 layers, against the same driver left as it is |

What the answers decide: layers past the second are sold only if they help; if they change nothing the shop stops at
two layers; if they hurt they are left out.

## Results

### Stage 1, build: done

* A spec per car (`makeCar`, parts ladder in `web/js/parts.js`), a list of inputs per driver from one catalogue
  (137 inputs, the app's 105 first; memory of 8 signals at 3 lags), upgrades that keep the driving (`PPO.upgrade`), 13 game
  tracks (`web/js/gametracks.js`), sprints with their own finish line.
* The app's training is unchanged: same networks and results after 4 updates as before the work.

### Stage 2, physics range: failed, fixed, passed

* `node experiments/physics-range.mjs`, 18 cars from the weakest to the strongest, lopsided ones included.
* **Found:** between about 4 and 7 m/s the yaw rate flipped at every 60 Hz step, for the F1 car too. Cured by cutting
  the steps of cars below 10 m/s in four (`slowSteps`, on for the game, off for the app, whose saved races must replay).
* After that, launch, braking and laps agree with 240 Hz within 1% for even cars. A sudden steer at speed still peaks
  up to 14% higher. The hand-written test driver spins cars with much power and little grip, at 240 Hz too: these cars
  are hard to drive, not badly simulated. One lopsided car (starter brakes on the F1 car) laps the hairpins 2% apart.
* Pass rule changed on the way: turning is compared with 240 Hz (first version: absolute), and the test driver's laps
  must match for even cars only.

### Stage 3, short screens (2-3 seeds, 40-250 updates: directions, not proof)

* Every level is learnable from scratch; a 7-input driver without hidden layers finishes drag strips after 10-20 updates.
* Eased controls: slower on drag strips (pace 0.60 against 0.73) and level 4 (0.48 against 0.63): off.
* Racing an average of the driver's recent weights: no gain, removed.
* Less exploration noise at the start (0.3 instead of 0.6): better on drag strips, worse on tracks with corners.
* A longer horizon (`gamma` 0.99): better on circuits (level 4 finishes 97% against 73%), slower on the first levels.
* From level 4 up a driver often fails a track it finished at the test before: checkpoints of the best driver are needed.

### Stage 4, short screens: upgrades (4 seeds)

One driver through levels 1 to 5, a better car, more sensors and a larger network at each step.

* **First version failed:** from level 4 on, upgraded drivers did worse than fresh ones (pace 0.48 against 0.73). They
  ended stuck at full throttle and full lock, nose to a wall. A drag driver learns to ask for much more than full
  throttle; the excess is cut off, so its exploration never reaches the brake again.
* **Fixes kept:** requests pulled back towards [-1, 1] in training (`muBound` 0.2), exploration raised at an upgrade
  (`explore` -0.9) with input scaling that follows the new car (`relearnScale` 50,000), a car stuck for 3 s put back on
  the track (`rescue`) at a cost in training (`rescueCost` 10), `gamma` 0.99 from level 4.
* **After the fixes:** right after the upgrade to level 5, pace 0.76 (fresh driver: 0); last tests of 100 updates 0.79
  (fresh, same rules: 0.76). Every run finishes, but only half to three quarters of them without a rescue: open.
* A rescue without a training cost makes drivers careless (33% clean finishes at level 5, 49-64% with one).
* Memory (8 signals, 3 lags), level 5, fresh drivers: pace 0.59 with, 0.55 without: no clear gain.

### Stage 4, short screens: racing (level 4 circuits, 4 seeds, races of 3 laps)

Trained drivers go on training with half their practice in races of 4 cars. Share of cars finishing, 10-car races:

| Practice | Crash damage | Before | 100 updates | 200 updates |
|---|---|---|---|---|
| contact cost 1 for both cars | 0 | 99% | 79% | |
| contact cost 1 for both cars | 0.3 | 76% | 56% | |
| contact cost 1 for both cars | 1 | 58% | 36% | |
| contact cost 1, car at fault only | 0.3 | 76% | 70% | 80% |
| contact cost 0.3 for both cars | 0.3 | 76% | 64% | 72% |
| no contact cost | 0.3 | 76% | 54% | 62% |
| at fault only, a quarter of practice in races | 0.3 | 76% | 40% | 45% |

* Race practice first makes finishing worse. Only the at-fault cost ends above its start, by 4 points, with seeds from
  63% to 90% and the best of four versions picked: a candidate, not a result. It does cut contact (189 to 39).
* The first three rows raised exploration at the start (`explore` -1.4), the last four did not: the two groups cannot
  be compared as costs alone.
* With damage off, drivers without any race practice finish 99% of 10-car races, but with much contact.

**Confirmed on 8 new seeds (101-108), 400 updates, damage 0.3, against the same training without races.** Cars finishing:

| | 2 cars | 4 cars | 10 cars | 10 cars, each seed | Contact, 10 cars | Pace alone |
|---|---|---|---|---|---|---|
| Before | 97% | 90% | 73% | 57-94% | 155 | 0.91 |
| No races | 95% | 85% | 66% | 54-78% | 126 | 1.02 |
| Races, at-fault cost | 99% | 98% | **92%** | 80-99% | 22 | 0.97 |

* Training alone makes a driver faster and worse in traffic. Race practice costs about 5% of lone pace.
* It takes 100 to 200 updates to pay off; the earlier screens stopped too soon to see it.
* Without a rescue: 66% of cars in 10-car races.
* Limits: level 4 only, grids of copies of one driver, on the tracks it trained on. Stage 9 covers the rest.

### Stage 5, browser speed (`web/speed.html`, `experiments/speed-server.mjs`)

* Firefox on this computer: 0.41 s an update for a small driver, 0.75 s for the full one, 0.95 s each with 8 at once.
* Firefox and Node (the engine of Chrome) do not give identical numbers: a race replayed by simulating it again may
  differ on another browser. Shared replays must store positions.
* Galaxy Z Flip6 (SM-F741B, 8 threads), measured by the user on 28 December, on battery / charging: small 0.19 / 0.23 s, medium 0.23 / 0.24,
  full 0.59 / 0.59, 7 medium at once 0.53 / 0.51 each, 7 full at once 0.82 / 0.75 each. Short runs: slowing down from heat over a long session is not tested.
* Its maths fingerprint (99c79b2 b6d505e7 5f9d85cc) is not Node's here (fc498ecc e45f4162 4f4844d4) for the same training, and Firefox differed
  from Node before: the same seed does not give the same driver on every device. Saved drivers carry over; replays must store positions, not
  be simulated again. The own tanh alone may not cure it: the physics uses other Math functions too.
