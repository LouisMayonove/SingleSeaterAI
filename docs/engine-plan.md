# Engine plan: ready for the game (27 December 2026, branch `engine`)

Goal: finish and test the physics and learning code the game will stand on, then freeze it. In the game the
player starts with a barebones car and a tiny driver, trains it, races, and buys upgrades for both.

Rules: short screens first, long validation only for what survives; at most 8 training runs at once on the
machine, including other sessions'; every result here says how many seeds it rests on; a failed pass mark is
reported as failed.

## Stages and estimated times (this computer)

| # | Stage | Estimate | Pass mark |
|---|---|---|---|
| 1 | Build: a spec per car, a list of inputs per driver (with memory), growing drivers, game tracks, sprint finishes | 25 min | app training bit-for-bit unchanged; self-checks pass |
| 2 | Physics range: weakest to strongest car, 60 Hz against 240 Hz | 5 min | stable; times within 1% |
| 3 | Short screens: each level's driver on its own tracks, 2-3 seeds | 20 min | learns something useful; picks inputs, sizes, noise |
| 4 | Short screens: upgrades, memory, racing with 2, 4 and 10 cars | 35 min | a clear direction for each |
| 5 | Browser speed (Firefox here; phones need the user) | 10 min | update time measured |
| 6 | Validation, learning: 6 levels x 8 seeds | 45 min | 7 of 8 seeds reach the level's target |
| 7 | Validation, upgrade chains: 8 seeds, 2 orders | 50 min | recovers within 50 updates; beats a fresh driver |
| 8 | Validation, value of each upgrade against none | 45 min | faster after training |
| 9 | Validation, racing: 2, 4, 10 cars | 60 min | at least 80% of cars finish |
| 10 | Write-up, automatic checks, freeze list | 10 min | |

Total: about 5 hours, most of it unattended training.

## Results

(filled in as stages finish)
