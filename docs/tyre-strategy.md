# Tyres and strategy: to address later

Written 21 December 2026 from the redesign session, after the user asked why the timing tower always shows
0% tyre wear and how compounds are chosen. Nothing here is decided; it records the situation and the
options. Most of the work is in backend files (`config.js`, `race.js`, `rl/weekend.js`, `rl/teams.js`), so
it is a backend feature, to agree with the backend session.

## The situation

**Wear is off almost everywhere the app shows it.**

* Season races and qualifying: off on purpose. `drivingRace()` in `config.js` forces `tyreWear: 0, fuelKg: 0,
  pitstops: false`; `rl/weekend.js` notes the decision of 19 December: "No pit stops, tyre wear or fuel in
  season races: the drivers do not choose a strategy yet."
* Pre-season: wear starts at round `wearFrom` (2,200), ramped over `wearRamp` (500) rounds
  (`teamsConfig().preseason`, added 20 December). The app's **Short** season ends its pre-season around round
  700 (`main.js`, `LENGTHS.short`: damage ramp 150, practice races from 300, 400 rounds of phase 3), so its
  drivers never meet worn tyres. A **Full** season does, from round 2,200.
* Weekend practice: counts its own rounds from 0, so it is below `wearFrom` too.

**Compounds are not chosen.** Every team's start-tyre gene is pinned to 0.5 in `teamGenes()` (`rl/teams.js`:
"mediums (wear is off for now)"), which `decodeStrategy()` (`race.js`) turns into mediums (below 1/3 soft,
1/3 to 2/3 medium, above hard). The other strategy genes (second tyre, number of stops, stop laps) are unused
since pit stops are off.

**What exists already:** the physics of all three compounds (grip 100 / 97.5 / 95%, best temperature 95 /
100 / 105 °C, wear rate 1.7 / 1.0 / 0.6×, the wear cliff past 70%), tyre temperature (live in every race),
the strategy genes and their decoding, pit stops in `race.js` (20 s, +3 s for a wing; early stops for a
puncture, a broken wing or worn-out tyres), the drivers' tyre inputs (`wear_*`, `temp_*`, `compound`), the
Guide's Tyres page, the sandbox's compound and wear controls, and the timing tower's compound and wear cell.

Without wear a compound choice has no trade-off (softs would simply be better), so compound choice, wear in
races and pit stops come together.

## Options

1. **Short season meets wear in its pre-season** (frontend setting only, `main.js`): for example
   `'preseason.wearFrom': 200, 'preseason.wearRamp': 150` in `LENGTHS.short.params`, so drivers learn worn
   tyres before racing. New seasons only. Useful on its own, and needed before option 2.
2. **Wear in season races**, without pit stops: tyres degrade over the 5 laps (wear is accelerated:
   `raceConfig` `tyreWear: 1.0`, "races are short"). Reverses the 19 December decision.
3. **Full strategy**: wear, pit stops and compound choice in races. Choice could come from each team's random
   strategy genes (as the setup does), from a rule the user picks at the start, or be learnt later. Needs the
   drivers to cope with pit stops (pit entry is automatic in `race.js`) and the tower and broadcast to show
   stops (the tower already has PIT and Pits columns).
4. **Meanwhile, in the display:** hide the wear figure where wear is off (races, qualifying, practice), so the
   tower does not look broken.

Suggested order: 4 and 1 now (frontend), then 2 or 3 as the next backend feature.
