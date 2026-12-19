# UX plan: the app as a season story

Proposal (December 2026), not built yet. Once agreed, the decisions move into `docs/ui.md`.

## Who it is for

Curious people on a desktop who like racing or AI a little. They come for the show: a "brain" that
goes from crashing every few metres to fighting for a championship. The app is told as a season story,
with almost no controls by default. Experts switch on Expert mode.

## Screens

**1. Landing (nothing runs until the visitor starts).**
* First visit: the title, one sentence ("Ten AI teams start knowing nothing and teach themselves to
  race"), three small pictures (crash, learn, race) and one button, **Start a season**.
* Returning visit: the visitor's saved runs (season, round, champion so far) with **Continue**, and
  **New season**.

**2. Season: the main screen.** It replaces Welcome, Season, Race and Train.
```
+---------------------------------------------------------------------+
| SingleSeaterAI   Pre-season > Qualifying > Races > Champion   [||]  |
|                                                 Explore  Expert [ ] |
+----------------------------------+----------------------------------+
|                                  |  BRAIN: Team 4                   |
|   LIVE TRACK                     |  sensors | network | decision    |
|   timing tower on the left       |                                  |
|   milestone banner shows here:   |  [Compare teams]                 |
|   "Team 4: first full lap!"      |  traits: late braker, tidy       |
|                                  |                                  |
+----------------------------------+----------------------------------+
| Standings / calendar (compact strip)                                |
+---------------------------------------------------------------------+
```
* The track and the brain get equal space. Clicking a car on the track or a row of the timing tower
  shows that team's brain.
* Milestones show on the track when they happen: first corner, a team's first lap, every team lapping,
  qualifying begins, first race win, a track record, the championship settled. Short factual banners,
  no commentary feed.
* Pre-season testing, when the cars crash all the time, is part of the show: the crash count and
  distance driven are on screen, and the first lap is a big moment.

**3. Explore** (a panel or page you open while training keeps going): Tracks, Physics and Teams.
These pages show how deep the simulation goes: the circuits, the car's physics, and what each team's
network has learned.

**4. Expert mode** (a switch in the header, remembered): the same screens with more panels. Training
settings, threads, track choice, charts, timeline, diagnostics, export and import, the full input list.

## Discovered personalities

A team's character comes from its network, not from a script.
* **Situation test:** a fixed set of situations the same for every team, for example: 150 m before a
  hairpin at top speed, mid-corner close to the outside wall, coming out of a slow corner, a long
  straight, another car right ahead. Every team's network gets the same inputs, and we record its
  steering, throttle and brake.
* **Traits** come from those answers: how early it brakes, how hard it accelerates out of corners,
  how far it keeps from the walls, how smooth it steers. They show as two or three words ("late
  braker", "cautious") and a small chart. They are measured again every round, so a personality
  *emerges*, and the visitor can watch it settle.
* **Compare teams** (the "golden tickets"): the same situation side by side for several teams, with
  each network's sensors, activity and decision, to see what the networks end up with.
* Team names and colours are made up (no real team names, see `docs/ui.md`).

The situation test needs the backend: building the inputs for a chosen situation (`brain.js`) and
running a saved network on them (`PPO`). Agree on that with the backend session before building it.

## Build order

1. Landing and run picker; nothing starts on its own.
2. The Season screen: merge Welcome, Season, Race and Train; add the Expert mode switch and move
   expert controls behind it.
3. Milestone banners on the track.
4. Brain panel next to the track, with switching between teams and comparing them.
5. Situation test and discovered personalities (with the backend).
6. Explore: Tracks, Physics, Teams.

## Still open

* How long a season should take (depends on how fast training gets competent drivers): keep the
  layout the same for short and long runs.
* How many teams by default (now ten).
