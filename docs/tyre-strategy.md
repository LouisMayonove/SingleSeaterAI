# Tyres and strategy: what is left to do

First written 21 December 2026 from the redesign session, when the timing tower showed 0% wear and mediums on
every car. Updated the same day after the backend session's tyre change (`2d5c2cf`), which settled most of it.
What is left, pit stops, is backend work (`race.js`, `config.js`, `rl/weekend.js`, `rl/teams.js`).

## Where tyres stand

* **Compounds:** soft, medium and hard, grip 1.000 / 0.965 / 0.940, wear rate 1.30 / 0.60 / 0.28. A 5-lap
  race wears them about 96 / 52 / 24%.
* **Pre-season:** wear ramps in with damage (rounds 0 to 300). Each car starts a run with its tyres already
  0 to 100% worn, drawn with density P(x) = 0.02 − 0.0002x (fresh tyres most likely). The reward charges
  `wearCost` (10) for each worn-out set (`params.js`, group 'wear').
* **Compound choice:** each team's start compound (gene `tyre1`) is random, drawn with its setup at the start
  of the season, so the tower shows S, M and H.
* **Season:** wear is on in every session (practice, qualifying, races; the `drivingRace` default). There are
  no pit stops, so a car keeps its start set to the flag.

## What is left: pit stops (and a real strategy)

`race.js` already has pit stops (20 s, +3 s for a wing; early stops for a puncture, a broken wing or worn-out
tyres) and the strategy genes for them (`stops`, `pit1`, `pit2`, `tyre2`, `tyre3`), decoded by
`decodeStrategy()`. Turning them on in season races needs:

* the drivers to cope with pit entry and exit (pit entry is automatic) and with a fresh set mid-race;
* a way to choose the strategy: the team's random genes as now, a rule picked by the user at the start, or
  learnt later;
* the tower and broadcast to show stops (the tower already has PIT and Pits columns) and the Guide to explain
  them.

With softs nearly worn out after 5 laps, a one-stop on softs against no stop on hards is already a real
trade-off.

The earlier options (wear in the Short pre-season, wear in races, hiding the wear figure while it was always
0%) are done or no longer needed.
