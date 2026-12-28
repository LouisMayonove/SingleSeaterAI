# What the experiments showed

The results behind the app's training settings, oldest first (17 to 20 December 2026), moved here from
`status.md`. Each section says what held when it was written: "today", "now", "not merged" and branch names mean that
date. For how training works now see [training.md](training.md); for the game's engine (27-28 December) see
[engine-plan.md](engine-plan.md); for where the project stands see [status.md](status.md). Logs are in
`experiments/logs/` on the computer that ran them (not in git).

## Training speed on the old computer

Measured on the computer used so far: Intel Core i5-1035G4 laptop (4 cores, 8 threads, 1.1 GHz
base), 8 GB RAM, Node 24.

| | Time | Notes |
|---|---|---|
| One learning update (8,192 decisions: 32 cars × 256) | **1.3 s** median (1.1–2.9 s) | `hairpins-long`, running alone. About 6,300 decisions/s, i.e. about 13 min of simulated driving per second of computing (each decision = 0.1 s of driving) |
| Same, with the current 103 inputs and 3 outputs | 1.9 s median (1.5–7.6 s) | `reverse-long`; it shared the machine with 1–2 other runs for most of its life, so this overstates the cost. Alone, expect about 1.4 s |
| One timed run (4 tracks, up to 2 laps each) | about 4 s | every 10 updates in the experiments |
| A 600-update experiment | **17.6 min** alone; 31.6 min when sharing the machine | |
| One app round (10 teams) | about 10 × one update, spread over the worker threads | not measured precisely in the browser |

Memory was the limit on that machine: with two experiments, the app and the browser open, the
system ran low on memory and background processes were killed. Each experiment uses one core, so a
computer with more cores and memory can run several side by side at about full speed each.

## Results

Final timed run of each long experiment (start line, no noise, 2 laps at most; lap times, or where
it stopped):

| Run | What changed | Monza | Monaco | Spa | Generated |
|---|---|---|---|---|---|
| `defaults-long` (500 updates) | steering lock 0.30 | 1:43.00 / 1:40.15 | stop 1.20 km | stop 1.21 km | #1001 1:15.05 / 1:14.10 |
| `lock042-long` (500) | lock 0.42 | 1:50.75 / 1:46.65 | stop 1.22 km | 2:25.55 / 2:21.90 | #1001 1:20.15 / 1:23.30 |
| `hairpins-long` (600) | + hairpins and chicanes on generated tracks | 1:48.20 / 1:45.65 | stop 1.20 km | 2:24.75 / 2:24.05 | #1005 stop 1.59 km |
| `wheels-long` (stopped at 276) | + run-off surfaces, per-wheel surface, 300 m sight | 1:50.90 | stop 1.20 km | 2:28.80 / 2:28.85 | #1005 stop 1.58 km |
| `reverse-long` (600) | + rolling starts, 7 m hairpins, reverse as its own control | 1:47.70 | stop 1.08 km | 2:26.70 / 2:26.45 | #1002 1:43.50 |

Drivers lap the open circuits reliably (Monza, Spa, generated tracks with hairpins down to 7.4 m),
but **never Monaco**.

## The Monaco diagnosis

1. **Not the hairpin.** With the latest driver, the car brakes to a standstill on a straight at
   1.08 km, centred, with no wall contact, and holds the brake until the 6 s stuck limit. Started
   from standstill at 1.20 or 1.35 km it does not move at all; same around 2.8 km. Pushed to 40 km/h
   by hand, it brakes to a stop again within about 34 m. In 60 noisy practice attempts from 1.0 km,
   all 60 stopped within about 50 m.
2. **Not the tight run-off.** `runoff-test.mjs` (since removed; in the git history) on the 10 generated tracks: with run-off reduced to
   0 m (wall at the track edge) the driver still laps 9 of 10 at the normal 14 m width.
3. **It is the width.** Narrowed to Monaco's 8 m, the same tracks are lapped 1 of 10 times even with
   generous run-off, and most stops happen with no wall contact. Nearly every training track is
   13–14 m wide; only Monaco (7.5–8 m) and parts of Baku are narrow, so the driver has never learnt
   to drive a narrow track and brakes to a stop when its width inputs say "narrow".
4. Loose end: a copy of Monaco widened to 13 m still stopped at 1.19 km, so the driver may also have
   memorised "stop here" on that stretch of Monaco. Width is clearly the main cause.

## Variable track width (17 December 2026)

Generated tracks now get their own width, 7.5–15 m, changing along the lap; 40% get street run-off
(walls 0–2 m from the edge, tarmac). The layouts are unchanged. See [tracks.md](tracks.md).

Three 600-update runs on the new computer, same settings and timed tracks (11 min each, three at
once): `base-long` (the code before the change, seed 1), `width-long` (seed 1) and `width-long-s2`
(seed 2). Final timed run:

| Run | Monza | Monaco | Spa | Baku |
|---|---|---|---|---|
| `base-long` | 1:46.85 / 1:42.85 | stop 1.12 km | 2:27.10 / 2:28.40 | 2:16.55 / 2:12.50 |
| `width-long` | 1:52.95 / 1:46.65 | stop 1.24 km | 2:46.05 / 2:28.40 | 2:10.45 / 2:09.40 |
| `width-long-s2` | 1:53.50 / 1:49.15 | stop 1.21 km | 2:29.45 / 2:26.85 | 2:12.25 / 2:10.00 |

* **Narrow tracks are solved in general.** `runoff-test.mjs` on the generated tracks rebuilt 8 m
  wide (run-off as generated): `base-long` laps 0 of 10, `width-long` 7 of 10. On the tracks at their
  own new widths: 3 of 10 against 8 of 10.
* **Walls:** the width drivers hit the walls far less on the real circuits (wall impact in the last
  timed run, Monza / Spa / Baku: 40 / 7 / 4 against 72 / 123 / 147), at the cost of 3–6 s per lap
  on Monza.
* **Monaco is still not lapped.** The drivers now get past the 17 m corner at 1.11 km where the old
  driver stopped, and stop at 1.21–1.24 km, just before the Loews hairpin (8 m radius at 1.24 km,
  on a 7.5 m wide stretch). The one lap of Monaco in all 180 timed runs was at update 30 of
  `width-long-s2`, bouncing along the walls (wall 568), and never again.
* Logs: `experiments/logs/{base,width}-long*.log`; runoff-test results in
  `experiments/logs/runoff-test-{width,base}-long.txt` (not committed).

## Corner starts (17 December 2026)

A share of the practice episodes (`cornerShare`, of those not on the start line) start 20–150 m before
one of the 22 corners of the pool tighter than 15 m (4 at Monaco), rolling or from standstill. See
[training.md](training.md). Four 600-update runs, otherwise like `width-long` (seeds 1 and 2):

| Run | Monaco lapped (of 60 timed runs) | in the last 20 | Final timed run at Monaco |
|---|---|---|---|
| `width-long` / `-s2` (no corner starts) | 0 / 1 | 0 / 0 | stop 1.24 / 1.21 km |
| `corner2-s1` … `s6` (share 0.2) | 11, 16, 10, 0, 15, 2 | 0, 16, 0, 0, 8, 0 | laps in s2 and s5; the others stop at 1.17–1.23 km |
| `corner4-s1` … `s6` (share 0.4) | 39, 6, 0, 3, 5, 48 | 16, 0, 0, 0, 0, 20 | laps in s1 and s6; the others stop at 1.22–1.24 km |

* **Corner starts get Monaco lapped**, which no run managed before: 155 of 720 timed runs against
  1 of 120. By the end, 4 of the 12 drivers lap it reliably (2 per share); the other 8 stop in front
  of the Loews hairpin, as before. Some had lapped it earlier and lost it again.
* **0.4 against 0.2**: 101 against 54 laps over all timed runs, 36 against 24 in the last 20 of each
  run. Slightly better, but within the spread between seeds.
* **The Monaco laps scrape the walls**: wall impact about 160–360 for the two laps of the final
  timed run (Monza and Spa: mostly 0–20). One lap of `corner4-s1`'s driver (97.8 s, wall 114): most contact
  is at 2.3–3.0 km, a run of 12–27 m corners on 8–9 m wide stretches; the Loews hairpin itself costs
  only 8.
* **New failure:** 3 of the 12 drivers (`corner2-s6`, `corner4-s5`, `corner4-s6`) stop at 0.33 km
  on `gen:1008`: a 14–23 m chicane on a street stretch (13 m wide, walls 2 m from the edge), not
  hard enough to get corner starts. Every earlier driver lapped this track.
* **A looser bar, 20 m** (`r20-s1` … `s6`, share 0.4): 78 corners instead of 22, but no better.
  Tracks completed in the last 20 timed runs of the 6 seeds (120 each), 15 m against 20 m: Monaco 36
  against 23, Spa 111 against 97, Monza 119 against 114, Baku 118 against 120, `gen:1008` 115 against
  113. Drivers that lap Monaco reliably by the end: 2 of 6 in both. The app keeps 15 m.
* The open circuits are unchanged: Monza 1:40–2:03, Spa 2:16–2:39, Baku 2:03–2:17.

## Wall cost ramp, on the new real-circuit layouts (18 December 2026, `experiments` branch)

Real circuits now come from the `osm-track-sides` work (widths, barriers and run-off measured from
OSM and TUM; Monaco's hairpin widened on the outside). 15 runs of 600 updates, corner starts at 0.4,
seeds 1–5 each, all with the start lines from before `c32ae9e` (Spa's line was then by the kart
track):

* `osm-base`: wall cost 0.3 throughout (the app's setting);
* `osm-ramp`: no wall cost until update 150, rising steadily to 0.3 at update 450 (`"wallRamp":[150,450]`);
* `osm-w01`: wall cost 0.1 throughout.

Timed runs with at least one lap, over the last 20 timed runs of the 5 seeds (100 per track), and
the median wall impact of those runs:

| Variant | Monza | Monaco | Spa | Baku | `gen:1008` |
|---|---|---|---|---|---|
| `osm-base` (0.3) | 91, wall 4 | 62, wall 156 | 67, wall 1 | 96, wall 106 | 98, wall 180 |
| `osm-ramp` (0 → 0.3) | 61, wall 127 | 35, wall 164 | 53, wall 82 | 97, wall 315 | 93, wall 299 |
| `osm-w01` (0.1) | 91, wall 53 | 88, wall 361 | 75, wall 77 | 100, wall 308 | 98, wall 272 |

* **The new layouts alone help Monaco a lot:** with the app's settings, 62 of 100 against 36 of 120
  on the old layouts (`corner4`), and the laps scrape less (`osm-base-s1`'s final timed run: 1:34.30
  / 1:32.65, wall 46).
* **The ramp is worse everywhere:** fewer laps on every circuit, and 30 times the wall contact on
  Monza, over 100 times on Spa (from almost none). Learning to drive with free walls left habits that 150 updates at the full cost
  did not undo. Monaco is lapped in the final timed run of 4 of 5 ramp drivers, but bouncing off the
  walls (wall 140–214).
* **A constant 0.1 laps Monaco most** (88 of 100; 3 of 5 drivers in all of their last 20), with no
  loss elsewhere, but by bouncing: 1.5–3 times the wall contact of 0.3 on Monaco, Baku and `gen:1008`,
  13 times on Monza, and Spa goes from almost none to 77. Training has no damage; in a race, with damage on, these drivers would retire.
* So the reward is not what stops the drivers: wall cost 0.3 still gets most of them round, and the
  laps that lower costs buy are paid for in wall contact. The app keeps 0.3, without a ramp.

## Corner starts chosen by speed drop (18 December 2026, `experiments` branch)

Option `cornerDrop` (km/h; removed from the code since, it is in the git history): a corner is also hard if its apex is at least that much slower than the
speed the car reaches before braking for it (`reachableSpeed` in `limits.js`: the speed limit, capped
by what the car can gain accelerating out of the corner before; the speed limit alone puts 360 km/h on
every straight). This catches the Bus Stop (334 → 60 km/h) and the `gen:1008` chicane (340 → 75),
which the 15 m bar missed, but not Monaco's Loews hairpin (141 → 43: tight but slowly approached).
5 seeds, 600 updates, compared with the first 600 updates of the `long` runs; timed runs with at least
one lap (timed runs 41–60, 100 per track) and their median wall impact:

| Hard corners | Monza | Monaco | Spa | Baku | `gen:1008` |
|---|---|---|---|---|---|
| radius < 15 m (app, 21 corners) | 87, wall 22 | 57, wall 90 | 51, wall 58 | 95, wall 128 | 98, wall 106 |
| radius < 15 m or drop ≥ 200 km/h (`drop200`, 64) | 87, wall 3 | 32, wall 76 | 60, wall 8 | 97, wall 45 | 99, wall 113 |
| drop ≥ 200 km/h only (`drop200only`, 47) | 92, wall 70 | 13, wall 82 | 52, wall 62 | 99, wall 42 | 98, wall 158 |

* **Both rules together:** slightly better at Spa (60 against 51) and much less wall contact on Monza,
  Spa and Baku, but Monaco drops from 57 to 32: with 64 corners to share the corner starts, Monaco's
  get a third as many. Monaco laps per seed (of 20): 12, 0, 1, 19, 0.
* **Speed drop alone** loses the Loews hairpin and Monaco collapses (13).
* **The Bus Stop is not fixed:** Spa still stops mostly there (6.57–6.60 km) and at La Source. Not for
  lack of practice of its braking zone: braking starts 144 m before the apex and corner starts begin
  20–150 m before it.
* So more corners dilute the practice the hardest ones get, as with the 20 m radius bar. The app keeps
  the 15 m radius only. A fairer split (e.g. corner starts shared per track, not per corner, or
  weighted by how often drivers fail there) would be the next thing to try.

## Longer training (18 December 2026, `experiments` branch)

5 runs of 3,000 updates (`long-s1` … `s5`, about 1 h 50 min each with up to 15 runs at once), app
settings (32-32, corner starts 0.4 with the 15 m bar, wall cost 0.3), final layouts and start lines.
Timed runs with at least one lap, out of 100 per track, and the median wall impact of those runs:

| Updates | Monza | Monaco | Spa | Baku | `gen:1008` | Monaco per seed (of 20) |
|---|---|---|---|---|---|---|
| 410–600 | 87, wall 22 | 57, wall 90 | 51, wall 58 | 95, wall 128 | 98, wall 106 | 18, 18, 0, 4, 17 |
| 1,410–1,600 | 92, wall 6 | 75, wall 106 | 59, wall 26 | 98, wall 114 | 98, wall 104 | 19, 17, 0, 19, 20 |
| 2,810–3,000 | 92, wall 10 | 74, wall 47 | 65, wall 24 | 87, wall 102 | 98, wall 129 | 20, 20, 0, 18, 16 |

* **Longer training helps:** 4 of 5 drivers lap Monaco reliably by 3,000 updates (seed 4 went from
  4 of 20 to 18–19), with half the wall contact, and much faster: final timed runs 1:25.05–1:35.85 at
  Monaco (the test driver: 1:39.0, at 78% of the grip), Monza 1:27.20–1:46.80.
* **One driver never gets there:** seed 3 laps Monza, Baku and `gen:1008` most of the time but stopped
  at Monaco's Loews hairpin (1.21–1.23 km) in all 300 of its timed runs. More training does not get it
  out of that habit.
* **Spa is still the weak track:** 65 of 100, stops at the Bus Stop (6.6 km) and La Source (0.27 km).
* So 600-update runs understate what the app reaches; compare variants at 600, but expect the app's
  teams (which train for as long as it runs) to do better.

## Network size (18 December 2026, `experiments` branch)

Never tested since the early Monza-only experiment (then: 32-32 with 3 passes learned as well as
64-64 with 6, the two changed together). New option `vfHidden`: the critic's own hidden layers.
Runs of 600 updates on the final layouts (new start lines), app settings, seeds 1–5; the baseline is
the first 600 updates of the `long` runs (a run's first updates do not depend on its length).
Timed runs with at least one lap, timed runs 41–60 (updates 410–600), 100 per track:

| Network | Monza | Monaco | Spa | Baku | `gen:1008` | Time per update (15 runs at once) |
|---|---|---|---|---|---|---|
| 32-32 (app) | 87 | 57 | 51 | 95 | 98 | 2.0 s |
| policy 32-32, critic 64-64 (`vf64`) | 92 | 38 | 58 | 98 | 98 | 3.3 s |
| both 64-64 (`net64`) | 75 | 33 | 39 | 91 | 97 | 4.3 s |

* **Bigger networks do not help** at this length: 64-64 is worse everywhere at twice the cost; a
  bigger critic alone is slightly better on the open circuits, worse on Monaco. The app keeps 32-32.
  (A bigger network may need more updates or another learning rate; not tested.)
* **The seed matters more than the size:** Monaco laps per seed (of 20), 32-32: 18, 18, 0, 4, 17;
  bigger critic: 18, 20, 0, 0, 0.
* **Spa with the corrected start line:** about half the timed runs fail to complete a lap. Most stop
  at 6.59–6.62 km, in the Bus Stop chicane (two bends of 15–17 m after the fastest part of the lap,
  wall 2 m away on one side) just before the line; others at 0.27 km, at the apex of La Source (11 m),
  the first corner from the standing start. The Bus Stop is just above the 15 m bar for corner
  starts. A better test of a hard corner may be how much speed it takes off (from the speed limit
  along the lap, `limits.js`) rather than its radius.

## Is a reliable lap possible with what the driver sees? (18 December 2026, `imitation-check` branch)

A knowledge check only; the test driver is never used to train the app's drivers. A 32-32 network
seeing only the 103 inputs was trained to copy the hand-written test driver (DAgger: the copy drives,
the test driver says what it would do in every state the copy visits, the copy retrains on all of
it; 6 rounds, 410,000 decisions, 6 minutes). `experiments/imitation-check.mjs` on that branch; log
`experiments/logs/imitation-check.txt`.

* **The test driver itself at 10 decisions a second** (it was written for 20): laps Monaco cleanly
  (102.3 / 99.0 s, no wall contact) and Spa (154.8 / 142.2 s), but only one lap of Silverstone and
  Baku, and it gets stuck on 4 generated tracks.
* **The copy laps Monaco cleanly** in round 4 (105.0 / 101.3 s, no wall contact), and Spa from round 2
  on (132–136 s, faster than its teacher). By round 6 it laps 14 of 20 tracks, some the teacher
  itself does not.
* **But not reliably:** tracks lapped per round 1, 13, 6, 12, 8, 14; Monaco lapped in rounds 2 and 4
  only, otherwise stopping at 2.49–2.51 km (the 2.3–3.0 km section where the learned drivers hit the
  walls) or 1.22 km. The fit is still improving slowly (error 0.108 to 0.092), and small changes in
  the network flip whole laps.
* **Conclusion:** the 103 inputs and a 32-32 network are enough for clean laps of Monaco and Spa. The
  drivers that stop are a learning problem (which situations get practised, and credit), not
  something missing from what they see or from the network's size. Driving these tracks is fragile
  for any network: small errors in a few places decide the lap.

## Track pools: mirrored and reversed circuits (18 December 2026, `experiments` branch)

New keys `real:<id>~m` (mirrored), `~r` (driven the other way), `~mr` (both): each side keeps its own
width, barrier and run-off surface, the start line stays put (walls checked in place to 0.01 m median;
the test driver laps all 30 cleanly). Baku and Zandvoort were held out of training to see how drivers
handle circuits they have never seen. 5 seeds, 600 updates, app settings otherwise; timed runs with at
least one lap (timed runs 41–60, 100 per track) and their median wall impact:

| Pool | Monza | Monaco | Spa | Baku (unseen) | Zandvoort (unseen) | `gen:1008` | Total |
|---|---|---|---|---|---|---|---|
| A: 8 real + 10 generated | 88, wall 9 | 59, wall 152 | 79, wall 22 | 98, wall 227 | 62, wall 8 | 98, wall 167 | 484 |
| B: 8 real × original, mirrored, reversed, both | 99, wall 0 | 64, wall 84 | 76, wall 0 | 96, wall 121 | 70, wall 4 | 88 (unseen), wall 177 | 493 |
| C: A and B together | 93, wall 2 | 67, wall 85 | 53, wall 6 | 95, wall 161 | 81, wall 2 | 99, wall 109 | 488 |

* **No clear winner overall** (484, 493, 488 of 600): the differences are within the spread between
  seeds.
* **Transforms make Monaco more even across seeds and halve its wall contact:** Monaco per seed (of
  20) A: 0, 20, 20, 0, 19; B: 12, 16, 4, 18, 14; C: 13, 18, 18, 0, 18.
* **Unseen circuits:** Baku is lapped by nearly every driver whatever the pool; Zandvoort is the hard
  one (stops at 0.36–0.37 and 0.76–0.77 km, and 3.1 km), best with both pools together (81).
* **Without generated tracks (B), `gen:1008`, unseen, still gets 88 of 100.**
* Spa is the odd one: 79 and 76 with A and B, but 53 with both (19, 3, 4, 10, 17 per seed), most
  likely seed noise.

## Settings search (18 December 2026, `experiments` branch)

`experiments/tune.mjs` draws random learning settings and trains each from scratch with a few seeds
(each seed with its own random car setup, as the app's teams). Training pool: every track but Zandvoort
and Silverstone, held out. Timed tracks: Zandvoort, Silverstone, Monaco, Spa and `gen:1010` (outside the
pool). Score: share of the timed runs in the second half of training with at least one lap. Searched:
`lr` 1e-4–1e-3, `entCoef` 0 or 1e-4–1e-2, `logStdMin` −3 to −1 (floor on the exploration noise),
`gamma` 0.98–0.995, `targetKL` 0.01–0.05. Tables: `experiments/logs/tune-r1.md`, `-r2.md`, `-r3.md`.

| Round | Sets x seeds, updates | Result |
|---|---|---|
| 1 | 16 x 2, 400 (36 min) | the current settings 13th of 16 (40%); best c04 70%, c01 61%, c08 61%. 6 of the top 8 have `logStdMin` −1.1 to −1.8; all 4 sets with `entCoef` above 1e-3 in the bottom half |
| 2 | 4 x 4 new seeds, 600 (27 min) | no clear winner: c01 56%, c04 52%, base 47%, c08 47%, seeds overlapping. c04 the fastest (Spa about 10 s quicker than base), base never laps Monaco with 2 of 4 seeds |
| 3 | c04 and base x 4 new seeds, 1,500 (32 min) | **c04 68%, base 46%**; c04 better with every seed (73/58/61/78 against 63/36/27/56) and on every track, faster on most |

Final check, laps in the timed runs after update 750 (* never trained on):

| Set | Zandvoort* | Silverstone* | Monaco | Spa | `gen:1010`* | Median first lap, Zandvoort / `gen:1010` |
|---|---|---|---|---|---|---|
| c04 | 70% | 36% | 66% | 74% | 93% | 94–100 s / 91–96 s |
| base | 61% | 27% | 50% | 42% | 49% | 103–113 s / 97–106 s |

* **c04 is now the default** (`teamsConfig()`): `lr` 4.33e-4, `entCoef` 4.76e-4, `logStdMin` −1.74,
  `gamma` 0.98, `targetKL` 0.037. Its advantage shows with longer training (a draw at 600 updates in
  round 2, clear at 1,500), which is how the app trains. Runs saved before keep their own settings.
* **Picking the best of many flatters it:** round 1's leaders lost most of their lead with new seeds in
  round 2. Only round 3, on seeds no earlier round used, is the honest comparison.
* **One seed per set still never laps Monaco**, so more exploration narrows the seed problem without
  solving it.
* **A driver is tied to its car setup:** drivers that lap with the setup they trained with often stop
  early with another (c04 seed 1: Spa 2 laps with its own setup, stops at 6.6 km with the default one).
  Each seed also gets a different car, so part of the spread between seeds comes from the car.
* The settings were tuned for 32-32 networks and the current reward; retune after changing either.
* **Decision (18 December): no more held-out tracks.** Knowing the track is a large part of driving it
  fast, for people too, so drivers train on every track of the pool, as the app's teams do. `tune.mjs`
  now trains on the whole pool and times Zandvoort, Silverstone, Monaco, Spa and `gen:1008`. Comparisons
  still use several paired seeds: the spread between seeds remains the main source of noise.

## Damage, first small test (18 December 2026, `experiments` branch)

Pre-season phase 2, first look. Base drivers: `base-p1-s11` and `-s12` in `experiments/checkpoints` (frozen
copies of the c04 drivers of `tune-own1`, 1,500 updates; runs started from them with `"init"` only read
them). Each continued 400 updates on every track, with damage rising from 0 to a race's over the first 200
(`p2-dmg`) or without damage (`p2-ctrl`). Timed runs with a race's damage, updates 201-400 (20 per track):

| | At least one lap | Retired (race-ending damage) | Per seed, lap / retired |
|---|---|---|---|
| without damage (`p2-ctrl`) | 34% and 18% | 60% and 78% | Monaco never lapped by either |
| with damage (`p2-dmg`) | 66% and 58% | 48% and 58% | Spa 100% / 10% (seed 11); Monaco 70-90% |

* **Drivers trained without damage mostly retire** once damage is on: they bounce off walls.
* **200 updates with damage roughly double the laps**, but most timed runs still end in retirement, often
  in the second lap. `gen:1008` (narrow) ends in retirement every time for all four.
* Lap times do not change. Practice episodes end more often (stuck or crashed 18% against 9%).
* Two seeds and 400 updates: a first look, not a result.

### Damage over 1,500 updates (18 December 2026)

The same from all four base drivers (`base-p1-s11` to `-s14`), 1,500 updates, damage rising to a race's over
the first 200 (`p2long-dmg-s*`) or none (`p2long-ctrl-s*`). Timed runs with a race's damage, mean of the
four seeds (25 timed runs per track and window):

| Updates | At least one lap: no damage / damage | Retired: no damage / damage |
|---|---|---|
| 201-500 | 25% / 62% | 65% / 51% |
| 501-1,000 | 16% / 71% | 76% / 40% |
| 1,001-1,500 | 19% / **77%** (70, 74, 82, 80 per seed) | 70% / **40%** |

* **Training with damage works, and every seed gains:** in the last 500 updates the four drivers lap in
  70-82% of timed runs, against 9-30% for the same drivers trained on without damage.
* **Retirements fall to about 40% by update 1,000, then flatten.** Many come in the second lap after a
  completed first one. Monaco: lapped 92-100%, retired 4-40%; Spa 48-88% / 4-64%.
* **`gen:1008` (narrow) still ends in retirement 88-100% of the time,** though the drivers now often
  complete its first lap.
* Lap times are unchanged; wall impact in practice falls a little (7-9 per update against 9-13).
* Drivers trained on without damage do not get better at surviving it: they need damage in practice.
* Next: retirements flatten while wall contact stays, so the wall cost in the reward (0.3) is the next thing
  to raise alongside damage.

### Wall cost with damage (18 December 2026)

Phase-2 bases frozen: `base-p2-s11` to `-s14` (the `p2long-dmg` drivers: 1,500 updates without damage, then
1,500 with). Each continued 1,000 updates with a race's damage and a wall cost of 1.0 (`p2wall-w10`) or the
current 0.3 (`p2wall-w03`). Timed runs with damage, updates 501-1,000, mean of the four seeds:

| Wall cost | At least one lap | Both laps, no retirement | Retired | Wall impact per timed run (median) | Practice wall impact per update |
|---|---|---|---|---|---|
| 0.3 | 73% | 40% (45, 28, 42, 44) | 44% | 36 | 8.5 |
| **1.0** | **86%** | **56%** (44, 49, 73, 58) | **30%** | **20** | **4.3** |

* **A higher wall cost helps once damage is on:** fewer retirements and less wall contact with every seed,
  more clean two-lap runs with three of four (one even). Without damage it had not helped (wall cost ramp,
  above): with damage a hit also ends the episode, so avoiding walls is now worth learning.
* `gen:1008` improves the most for two seeds (retired 36% and 56% against 96%), but still the hardest.
* Lap times mostly unchanged (within 3 s), one exception: seed 11 at Silverstone 14 s slower.
* Next: adopt 1.0 for phase 2; a higher value (2.0) is worth one more comparison.

### Phase 3, first practice races (18 December 2026): drivers learn to stop

`web/js/rl/pack.js`: the learner races 4 frozen rivals (the other phase-2 drivers and a copy of itself, each
with its own car) with collisions, dirty air and damage; standing starts from a random grid slot or all cars
scattered within 150 m and moving; half of its practice cars race, half drive alone. From `base-p2-s11` to
`-s14`, 400 updates, wall cost 1, contact cost 1 (`p3-c1`) or 0 (`p3-c0`). Measured at every timed run: a
2-lap race on each timed track from pole and from last.

* **Bug found first:** inputs that never varied (rivals, dirty air, slipstream; also floor damage and
  punctures) were divided by their ~0 spread, so the first car within 80 m sent them to the +-5 limit,
  through untrained random weights: every phase-2 driver twitched near another car, and the whole field
  crashed at the first corner. Fixed in `ppo.js` (such inputs pass through unscaled; `clearUnseenInputs()`
  zeroes their weights before practice races). Also matters in phase 2, where damage inputs first appear.
* **Practice races improve** (learner out of the episode 65% to 45-58%, contact halved with the contact cost),
  **but the driver learns to stop.** Measured races finished from pole fall from about 30% to 5%; solo timed
  runs with a lap fall from 80-96% to 40-66% (contact cost 1), the car braking to a standstill on open
  track (Silverstone, 0.85 km, every run) and lapping 20 s slower.
* **Not the rival inputs and not the input scaling:** with the rival inputs blanked the car stops at the same
  places; swapping the scaling between the phase-2 and phase-3 networks changes nothing. The weights learned it.
* **Why:** the frozen rivals cannot see the learner (their rival weights are cleared), so they drive into it:
  about 60-65% of its contact is their fault. Being hit cannot be avoided and retiring costs the same as
  stopping, so when going on mostly means being hit, stopping is the cheapest choice, and it carries over
  to driving alone.
* **Next:** rivals that see and react, learning alongside (each practice race's rivals the learner's own
  latest network on their own cars, refreshed every round, as the app's teams would race each other's latest
  drivers); contact cost only for contact the learner caused; stopping costlier than carrying on.

### Phase 3, second batch: rivals that react, fault-only contact cost, stop cost (18 December 2026)

Same as the first batch, with every rival driving the learner's own latest network on its own car
(`pack.selfPlay`). `p3s-all`: also contact cost only for contact the learner caused (`contactFaultOnly`) and
stopping costing 10 instead of 5 (`stopCost`); `p3s-self`: self-play rivals only. Updates 300-400:

| | Practice races: learner out | Measured races finished, from pole / from last | Solo timed runs with a lap | Both laps, no retirement |
|---|---|---|---|---|
| no practice races (`p2wall-w10`) | | | 80-96% | 34-70% |
| first batch, contact cost 1 (`p3-c1`) | 46-52% | about 5% / 7-30% | 40-66% | 2-36% |
| self-play rivals only (`p3s-self`) | 48-59% | 0-20% / 3-13% | 24-50% | 10-20% |
| **all three changes (`p3s-all`)** | **30-42%** | **7-47% / 10-33%** | 52-70% | 18-28% |

* All three together are clearly better in races (the most measured races finished, the fewest practice
  races ended); rivals that react are not enough on their own.
* **Solo driving still gets worse.** Traced stops (`stoptrace`): the car runs wide at a corner onto the
  grass, slows there, then holds a light brake (pedal -0.05 to -0.25) instead of throttle and stops at or
  beyond the edge. The phase-2 drivers rarely stop (0-2 of 8 tracks); after practice races 2-5 of 8.
* Not the reverse request: phase-2 drivers ask for reverse at speed as often (26-51% of decisions above
  54 km/h), and it was engaged in 2 of 27 stops.
* Next to try: fewer race episodes (a quarter of the practice cars instead of half), and practice starts
  on the grass beside the track to learn rejoining; then a longer run.

### Phase 3, third batch: grass starts, fewer race episodes (18 December 2026)

Second batch's three changes kept, plus practice starts on the run-off beside the track near hard corners
(`env.grassShare` 0.4; where there is room, so about 1 practice start in 10), with half (`p3g-h`) or a quarter
(`p3g-q`) of the practice cars racing. Solo timed runs over updates 201-400, and an extra check (2 laps alone on
8 tracks per driver, `revdiag`):

| | Solo runs with a lap | Clean two-lap solo runs | Stops in the extra check (4 drivers) |
|---|---|---|---|
| no practice races (`p2wall-w10`) | 80-96% | 34-70% | 3 of 32 |
| second batch (`p3s-all`, half racing) | 52-70% | 18-28% | 12 of 32 |
| grass starts, half racing (`p3g-h`) | 58-72% | 10-42% | 7 of 32 |
| **grass starts, a quarter racing (`p3g-q`)** | **64-84%** | **26-48%** | 7 of 32 |

* **Grass starts halve the stops** (12 to 7 of 32): drivers learn to rejoin.
* **Fewer race episodes keep more of the solo driving**; still below the drivers that never raced.
* Races (measured from pole and from last, practice races) about the same as the second batch: no loss from
  racing a quarter of the time instead of half.
* Next: a longer run (1,000 updates) with grass starts and a quarter racing, to see whether solo driving
  comes back as the drivers learn races, or keeps sliding.

### Wall cost 2.0 and 3.0 with damage (18 December 2026)

The same comparison as above (from `base-p2-s11` to `-s14`, 1,000 updates, damage 1) at 2.0 (`p2wall-w20`) and
3.0 (`p2wall-w30`). Timed runs with damage, updates 501-1,000, mean of the four seeds:

| Wall cost | At least one lap | Both laps, no retirement | Retired | Wall impact (median) | Monaco lapped | Median lap, Zandvoort / Silverstone / Monaco / Spa / `gen:1008` |
|---|---|---|---|---|---|---|
| 0.3 | 73% | 40% | 44% | 36 | 83% | 95.5 / 117.5 / 92.0 / 130.8 / 97.8 s |
| **1.0** | **86%** | **56%** | 30% | 20 | **89%** | 97.0 / 119.5 / 93.0 / 131.0 / 98.5 s |
| 2.0 | 70% | 45% | **23%** | 11 | 81% | 97.5 / 121.3 / 97.0 / 129.0 / 98.5 s |
| 3.0 | 64% | 39% | 26% | 10 | 45% | 99.0 / 126.0 / 97.5 / 135.0 / 99.8 s |

* **1.0 stays the best.** Above it, drivers retire a little less and touch the walls half as much, but they
  stop more often (fewer laps, fewer clean runs) and drive slower: at Monaco 4-5 s a lap, and at 3.0 its laps
  collapse (45%, one seed 12%) as drivers stop short of the walls rather than risk them.
* The spread between seeds is wide at 2.0 (clean runs 27-67%): two of the four drivers do as well as at 1.0
  with fewer retirements, two do clearly worse.
* The app keeps 0.3 to 1.0 with the damage ramp.

### Wall cost ramped with damage (18 December 2026)

From the phase-1 bases (`base-p1-s11` to `-s14`), damage ramped over updates 0-200 as in `p2long-dmg`, 600
updates. Wall cost 0.3 throughout (`p2long-dmg`, the control), ramped 0.3 to 1.0 with the damage
(`p2wr-ramp`), or 1.0 from the start (`p2wr-fixed`). Timed runs with damage, mean of four seeds:

| Wall cost | Updates | At least one lap | Both laps, no retirement | Retired | Wall impact per timed run (median) |
|---|---|---|---|---|---|
| 0.3 | 1-200 | 31% | 10% | 64% | 39 |
| 0.3 to 1.0 with damage | 1-200 | 34% | 16% | 46% | 24 |
| 1.0 from the start | 1-200 | 44% | 18% | 50% | 33 |
| 0.3 | 201-600 | 65% | 30% | 48% | 38 |
| **0.3 to 1.0 with damage** | 201-600 | 60% | 30% | **31%** | **15** |
| 1.0 from the start | 201-600 | 57% | 29% | 34% | 17 |

* **A wall cost of 1.0 cuts retirements by a third and wall contact by more than half**, ramped or not.
  Over these 600 updates it does not yet add clean two-lap runs (30% for all three); the longer comparison
  above (1,000 more updates from the phase-2 bases) is where 1.0 pulled ahead on those too (56% against 40%).
* **Ramped and fixed end up alike** (differences within the seed-to-seed spread). The app ramps it with
  the damage (`teamsConfig().preseason`), which is kept: the gentler change, and the fewest retirements here.

## The first season runs (19-20 December 2026)

Measurements:

* **Readiness test** (2-lap races of all ten drivers on 3 circuits, warning below 60% finishing): the user's
  run of 18-19 December (4,018 rounds, phase 3 from round 4,000) scores 10-20%; in a 5-lap race at Monza
  all ten cars collided and retired within the first kilometre.
* **What practice gains** (that run's drivers, 300 rounds each on Monza, Monaco, Spa, with the earlier
  practice: half the cars racing 4 rivals in a bunch; 1.9 s a round at 12 threads):

  | Circuit | Cars setting a lap | Mean best lap | 2-lap race finishes (of 30) |
  |---|---|---|---|
  | Monza | 8 → 9-10 of 10 | 96.1 → about 93 s within 25 rounds, then flat | 1-6, no trend |
  | Monaco | 5 → 9-10 | 93.3 → 90-91.5 s, gradually | 0-3 |
  | Spa | 5 → 7-9 (noisy) | no clear gain (about 130 s) | 0-3 |

  Practice makes drivers faster and more reliable on the circuit, mostly within 50-100 rounds; it does not
  teach them to race. Default 100 rounds. Not yet measured with the current practice (all cars spread
  around the lap) or with drivers that can race.
* **Freezes in phase 3** (seen in Firefox, cured by pause and play; not reproduced in 315 rounds in Node and
  Chromium, cause unknown): the worker pool restarts a job whose thread stops answering for over 10 times the
  slowest job (at least 60 s), and the session log says so. Tested with a frozen job: restarted, same result.

## Smooth steering, pedal reverse, damage from the start (20 December 2026, now the defaults)

Found by measuring trained drivers: every team's steering and pedal noise sat at the floor (0.18), and
with that practice noise the drivers finished a third of 2-lap runs; the reverse output drifted while
moving (no effect, so nothing to learn) and in 10-car races 40% of the stuck cars sat braking in reverse
gear, unable to release it. Tests (`ppo-drive.mjs`, logs `nr-*`; `quick.mjs`, `quick-q1-race.json`), 4 seeds
unless noted, completions over each seed's last 10 timed runs on 5 circuits:

| Test | Result |
|---|---|
| Noise floor falling to 0.05 or 0.10 | steering on straights 5-10x calmer, laps faster, but 3-4x more stops: kept at 0.18 |
| Steering change cost 0.1 + last requests as inputs (floor 0.18) | as calm, and 96% of runs completed (2 seeds) against 92% |
| Damage from round 0 (ramp 300) without / with the steering cost, solo runs with damage | 97 / **144** of 200, against 106 for damage after 3,000 rounds (4,500 updates) |
| + pedal reverse, then 1,000 updates of 4-car practice races | **121 of 200 races finished** (seeds 33, 18, 33, 37), against 71 (current path) and 75 (without pedal reverse) |

Now the defaults: the reverse output is gone (reverse from the pedal, physics.md), the driver sees its last
steering and pedal request (`last_steer`, `last_pedal`; 105 inputs, 2 outputs), steering changes cost 0.1
per unit in solo practice (`env.steerChangeCost`), and damage with the 1.0 wall cost ramps in over the first
300 rounds (`preseason.damageFrom` 0). Runs saved before this cannot be loaded. Also fixed: rolling starts
moved the car without updating where it is across the track, so their first input was wrong.

Still open: the tests raced 4 cars among drivers of the same path; the app's 10-car races are harder, and
damage stays the main cause of retirements (cumulative, never repaired). Whether practice or early season
races should use milder damage is a design question. The noise floor schedule (`ppo.logStdMinEnd`) remains
as an option.

## Training fixes from the ML review, short tests (20 December 2026, `experiments` branch)

Each fix was tested with `experiments/quick.mjs`: from the 5,769-round run (phase 3), all 10 teams train
15 rounds per arm, then greedy tests score them: solo timed runs (2 laps, damage 1) and 10-car grid races
(2 laps, damage 1) on Monza, Silverstone, Monaco and Spa. 2-4 seeds per arm, so only large effects count.
Logs: `experiments/logs/quick-*.json`.

| Change | Result | Kept |
|---|---|---|
| Warm start: each round drives every car 0-40 s into its episode first | practice covers whole episodes; race.out 1.00 → 0.37 | yes |
| Input scaling: a count per input, restarted when the input first varies | from unseen rival inputs: race finish 5% → 9%, contact −15% | yes |
| Stopping does not end a practice episode (`stopEnds: false`), idle cost 0.05 → 0.2 | solo 2-lap runs 26% → 33%, race finish 9% → 13%, contact −30% | yes |
| Stuck timeout 2 s; idle cost 0.2 alone; stuck cost 15 | no clear change | no |
| KL as (r − 1) − log r, checked per minibatch (`klK3`) | solo 33% → 36%, race finish 9% → 11% | yes |
| Reverse left out of the ratio when moving (`reverseMask`) | solo worse (33% → 28%) | no (option) |
| Noise floor 0.10 instead of 0.18 | no clear change | no |
| Pull policy means into [−1, 1] (`muBound`) | contact ×4 | no (option) |
| race_progress set to 0 (`OBS_OPTS.raceProgress`; its scale differed between practice and races) | solo 36% → 59%, race finish 11% → 14% | yes |
| Return normalisation (`retNorm`) | worse in 15 rounds (the critic must relearn its scale); needs a run from scratch | no (option) |
| 10-car practice races | worse in 15 rounds | no |

All kept changes together against the old code, 4 new seeds: solo 2-lap runs 25% → 64%, solo stops
44% → 21%, race finishes 9% → 21%, contact 113 → 56 m/s per car. Every seed with the changes beat every
seed without them on solo laps and race finishes.

Not done: several seeds inside each team (conflicts with "teams never copy each other" and triples the
cost), rivals from a pool of older snapshots (its benefit, avoiding drivers that only beat today's rivals,
cannot show in 15 rounds). Short tests started from one trained run; a run from scratch is the next check,
also for return normalisation and the lower noise floor.

## Does the car setup matter? (20 December 2026, `setup-check.mjs`, since removed; in the git history)

Before bringing back setup evolution: the 10 drivers of the 5,769-round run, solo 2-lap runs without
damage or noise, flying lap time, each setup value varied alone from 0 to 1 around the team's own setup.

| Track | Drivers (own setup) | Random setups (median range) | Brake bias (median range: the noise floor) |
|---|---|---|---|
| gen:1008 | 94-104 s, 9/10 lap | 3.7 s | 0.8 s |
| Monaco | 94-102 s, 6/10 | 4.4 s | 1.0 s |
| Monza | 88-100 s, 5/10 | 9.5 s | 4.3 s |
| Spa | 121-140 s, 7/10 | 10.4 s | 6.5 s |

Brake bias changes nothing on average, so its spread is how much any small change of the car moves a
brittle driver's lap (and whether it laps at all). Above that floor, three values have the same best
setting on every track:

* camber 0 is fastest everywhere (2-5 s faster than 1);
* rear wing 1 is fastest everywhere, Monza and Spa included, and low rear wing loses laps (Spa: 1/10
  complete at 0, 8/10 at 1);
* suspension balance 1 is fastest on 3 of 4 tracks.

So setup moves lap time by a few seconds, about a third of the gap between drivers, but there is no
trade-off between tracks: maximum downforce and minimum camber win even at Monza. Evolution now would
only push every team to the same corner of the setup space. First give the physics its trade-offs (wing
drag against downforce, so Monza wants less wing; a cost for low camber), then repeat this check.

### Physics trade-offs, and the check again (20 December 2026)

Changes (config.js, physics.js): rear wing drag `cdaRear` 0.35 → 0.9 (on an ideal lap, from the speed
limit, power and drag: low wing now wins at Monza and Spa, full wing at Monaco and Zandvoort; before, full
wing won everywhere but Monza); suspension balance now takes front grip in exchange (front x1.08 at 0 to
x0.92 at 1, unchanged at 0.5); camber grip with diminishing returns, `camberGrip` 0.04 x (2c - c²) (+3% at
0.5, +4% at 1), extra heat 30% → 15% (`camberHeat`).

The 5,769-round run's drivers, after 30 rounds on the new car (2 seeds, 20 drivers; solo 2-lap runs 66%, as
before the change), fastest setting per value (number of drivers fastest at 0 / 0.25 / 0.5 / 0.75 / 1):

| Value | gen:1008 | Monaco | Monza | Spa |
|---|---|---|---|---|
| rear wing | 0 5 5 4 4 | 0 3 1 3 5 | 1 2 10 2 5 | 1 1 6 4 5 |
| camber | 13 4 0 0 1 | 6 5 0 1 0 | 3 3 7 5 2 | 2 6 3 6 1 |
| suspension balance | 0 1 4 9 4 | 0 0 2 1 9 | 0 3 9 6 1 | 2 3 3 8 1 |
| front wing | 7 5 4 2 0 | 8 1 3 0 0 | 4 3 5 2 6 | 2 2 4 5 5 |

No value has one best setting on every track any more, so the check passes. Low rear wing still costs
completed laps (Monza: 2 of 20 at 0, 20 of 20 at 1): drivers trained with a heavy-downforce car cannot yet
handle a light one; a run from scratch on the new car will show whether they learn to.

## Car setups that change during training, short tests (20 December 2026, `experiments` branch)

The staged plan: default setup while learning to drive, then each team's own preset reached over about 100
rounds, then the setup evolves. It is now an option, `setup` in `teamsConfig` (stages in `SETUP_STAGES`),
off by default, so the app is unchanged. While it is on:
* each practice car drives the team setup plus its own random offset of up to ±`spread` on each of the 5
  setup values (cars in pairs with opposite offsets);
* from `evolveFrom`, the team setup moves each round by `lr` times the mean offset, weighted by the cars'
  centred reward ranks (an evolution strategy);
* the history records `setup` per team per round.

Tests: `experiments/quick.mjs` from the user's round-5769 run, on the new physics, with the run's setups
as presets.
* setup1: 30 rounds, seeds 1-2.
* setup2: 60 rounds, seeds 3-4.

| Test | Arm | Setup moved (mean per value) | Solo 2-lap runs completed | Race finish | Contact |
|---|---|---|---|---|---|
| setup1 | fixed setup | 0 | 0.66 | 0.15 | 90 |
| setup1 | offsets ±0.1, no evolution | 0 | 0.66 | 0.16 | 87 |
| setup1 | evolution, lr 0.2 | 0.02 | 0.51 | 0.30 | 66 |
| setup1 | evolution, lr 0.5 | 0.06 | 0.69 | 0.24 | 59 |
| setup2 | fixed setup | 0 | 0.55 | 0.18 | 59 |
| setup2 | evolution, lr 0.5 | 0.08 | 0.76 | 0.18 | 67 |
| setup2 | evolution, lr 1 | 0.12 | 0.68 | 0.20 | 57 |
| setup2 | evolution, lr 0.5, offsets ±0.2 | 0.15 | 0.73 | 0.21 | 61 |

* **Random offsets cost nothing.** With them, drivers completed as many solo runs as without (0.66
  both), so the drivers can learn to read their car without losing driving.
* **The setups move in a real direction.** A team's setup moving the same way in both seeds is the test
  of signal:
  * rear wing went up in 8 of 10 teams (lr 0.5) and 8 of 8 (offsets ±0.2), by 0.07-0.17 on average;
  * suspension balance moved towards the rear, and camber up;
  * brake bias and front wing moved like noise.

  Wider offsets (±0.2) give the clearest signal.
* **Setup evolution didn't hurt driving or the practice races.** In setup2 every evolution arm beat the
  fixed setup on solo runs (0.68-0.76 against 0.55), with race finish and contact about the same. In
  setup1, lr 0.2 was worse on solo runs (0.51) but better in races. Two seeds per arm are noisy.
* **Not shown yet:**
  * the switch from the default setup to the presets (stage 1b), which needs a run from scratch;
  * whether the setups settle;
  * whether they differ by track type: the practice tracks are mixed, so each team converges to one
    compromise setup.

  These drivers learned on a high-downforce car, so "more rear wing" may mean "more stable for this
  driver" rather than "faster".

Suggested settings for a run from scratch: lr 0.5, offsets ±0.1 to 0.2.

## Training speed (20 December 2026, `performance` branch)

Measured with `experiments/bench.mjs` (3 teams of the 5,769-round run, one core). Where a round's time goes:
warm-up 28%, driving 37%, learning 25%, timed run 4%. Within driving, most of the time is the physics (12 steps
of 1/120 s per decision), the track lookups for walls and the inputs, then the networks.

| Change | Speed | Results |
|---|---|---|
| Practice cars' decisions in one batched network pass (`PPO.actMany`); aero sums and wheel surfaces without arrays in `integrate`; preview points ahead found by walking from the car's segment (`Track.segAt`) | about 5% faster | identical (same fingerprint) |
| Timed run every few rounds instead of every round | at most 4% | not done: too little for what the screens would lose |
| Physics at 60 Hz instead of 120 Hz | simulation 1.8x faster | not done: drivers trained at 120 Hz lap 3-4 s slower at 60 Hz (Monza 96.5 to 100.7 s median), so the car changes; only with a fresh run, after checking the physics at 60 Hz |
| Warm start `'short'` (only up to the age where the round's decisions fit in the episode; about 7 s of warm-up per car instead of 20) | rounds about 17% faster | A/B, 15 rounds, 3 seeds (`quick-perf-warm`): solo laps 0.68 to 0.66, race finishes 0.20 to 0.18, contact 46 to 66. Kept as an option, off by default |

The 32-bit network weights were not tried: JavaScript computes in 64-bit anyway, and results would change.

## Physics at 60 Hz (20 December 2026, `physics-60hz` branch)

`PHYSICS_HZ` in `config.js`: physics steps of 1/60 s instead of 1/120 s; drivers still decide 20 times a second
(10 with `repeat` 2), now every 3 steps instead of 6. Checked against a 240 Hz reference:

| | 240 Hz | 120 Hz | 60 Hz |
|---|---|---|---|
| Test driver lap, Monza / Monaco / Spa / Silverstone / `gen:1008` (s) | 103.87 / 101.61 / 134.87 / 121.41 / 107.21 | within 0.05 | within 0.13 |
| 0-200 km/h, braking 300-80 km/h, steady turn | 4.79 s, 90.0 m | same | 4.80 s, 90.2 m, same |
| Sudden steer at 250 km/h, peak yaw rate | 0.492 | +2% | +9% |
| Full lock at 5 m/s, yaw rate after 2 s | 0.760 | 0.760 | +12% |

60 Hz is about the lowest this tyre model allows: the tyres' sideways force settles within about 0.0026 x speed
(m/s) seconds, and a step longer than twice that oscillates. At 40 Hz that reaches 4.8 m/s, the edge of the
low-speed blend (full lock at 5 m/s: -26%), and drivers trained at 120 Hz lost 20+ s a lap at Monza.

* **Speed:** training rounds about 1.23x faster (bench.mjs, 3 teams x 3 rounds: 15.9 s to 12.9 s; driving and
  warm-up 1.4x, learning unchanged); a 10-car season race 1.26x.
* **Drivers trained at 120 Hz** lap 3-4 s slower at 60 Hz (they steer in sharp corrections tuned to the 120 Hz
  car): start a fresh run, or expect a dip while an old run adapts. Track records of an old run were set at 120 Hz.
* **Saved seasons:** each weekend keeps its physics rate (`hz`); weekends saved before have none and replay at
  120 Hz, exactly as they ran (checked: same race result as the old code).
* Not yet tested: a long run from scratch at 60 Hz.
