# Redesign: a season you watch

Agreed 21 December 2026, built on branch `redesign`, now in `main`. It replaces an earlier plan: the app grew
from a lab, and its tabs, dialogs, Expert mode and menus sent the visitor back and forth. The new app
has one path through it, in the order the engine already runs (`rl/season.js`).

## The product

```
 1 START ──► 2 PRE-SEASON ──► 3 WEEKEND × N ──► 4 CHAMPION
```

The season runs by itself once started: training and weekends go on unattended, and the screen always
shows the latest thing worth watching (the newest race not yet seen, otherwise live training). The
visitor can leave and come back; the season is saved after every step.

**Header** (always): the season as one timeline, from the pre-season (shaded by phase) through the profiling
and every weekend to the flag. Red up to what is being watched, with a marker; lighter up to what the
computer has already done, since it runs ahead. Finished weekends can be watched again from their name. On
the right a status pill: what the computer is doing, when the next thing is ready, and Pause / Resume. Each
screen then has its own header: the pre-season its phase, the number of teams that complete a lap and its
phases as steps (the training figures in a Training card beside the track); a weekend its circuit and its
sessions as steps.

### 1. Start
* Title, one sentence ("AI teams start knowing nothing and teach themselves to race"), one choice
  of length and one button:
  * **Short season**: 6 teams, 3 circuits (Monza, Monaco, Spa) and a short pre-season (damage ramped
    in over 150 rounds, practice races from round 300 to 700: rougher racing than a full pre-season).
  * **Full season**: all 10 circuits, the lab's pre-season (practice races from round 3,000 to 4,000).
  * **Custom season** (28 December 2026): five sliders, teams (4-10), rounds learning to drive, rounds learning to race, race
    weekends (1-10) and practice rounds before each, with the time updated as they move. Kept in the browser.
  * Each shows its estimated time on this device and when the first race comes (`plan.js`; the device's speed is
    measured by a training round of under a second, `pace.worker.js`).
* **Start from a file**: a run exported by the lab, for example drivers trained for hours. A pre-season is
  planned with the chosen length (and ends at once if it has trained past it); a season carries on.
* A returning visitor sees their season as one card (stage, leader, time left) with **Continue**, and
  **New season** under it (confirm: the old season is replaced).

### 2. Pre-season: learning to drive
* The track takes the screen: every team's latest timed run, the timing tower on it.
* One line of progress: "Round 640 · 4 of 10 teams lap · first race in ~14 min".
* Milestones (first corner, a team's first lap, every team lapping, track records) in a short list
  beside the track, each with Watch.
* Clicking a car or a tower row opens the **team card**; closing it returns to the track.
* Ends on its own at the planned round; the first weekend starts.

### 2b. Profiling (between the pre-season and the first weekend)

Every team's final pre-season driver is tested on all circuits, read-only (`screens/profiling.js`): laps
alone (speed against the field on straights and in slow, medium and fast corners, street against other
circuits, lap-time spread, wall hits, time off the track, retirements), test races from random grids raced
forwards and reversed (overtakes, places gained, contact caused), and the personality's situation tests on
every circuit. It takes seconds. The screen shows each team's strong and weak points (best or worst three,
half a standard deviation from the middle) and every test's ranking, until Continue or a 90 s countdown; the
first weekend's practice is computed meanwhile. The team card gains a Profile section, and its personality
comes from these tests from then on. Kept in the season's `ui.profile`; seasons already past their first
weekend have none.

### 3. Weekend (one per circuit)
In order, each a state of the same screen, moving on by itself:
1. **Circuit intro**: map, length, corners, what makes it hard (the content of the old Tracks page).
2. **Practice**: shown like the pre-season, on this circuit.
3. **Qualifying**: the grid, with each team's best lap.
4. **Race 1, Race 2**: the race as a broadcast (timing tower, play, pause, seek, speed).
5. **Results**: points, the standings and how they moved.

When the visitor catches up with the computation, they watch live practice until the next race is ready.

### 4. Champion
Final standings, the champion's team card, the season's highlights (each replayable), **New season**.

### Timing tower

One component (`screens/timing.js`) for the live track and the broadcast, in the style of a real timing
screen. Narrow by default; `[>]` widens it into a table. Timed runs: distance, its record, top speed, wall
hits, time off, damage. Practice: best lap and gap, then last lap, sectors (thirds of the lap timed on the
page), laps, top speed, tyre, walls, damage. Race: places gained, interval to the car ahead (yellow under
1 s; click for the gap to the leader), tyre, status, then lap and sector times, trend of the interval,
stops, penalties, air, passes, damage. Qualifying is a timing sheet on the grid card, with each car's gain
over its pre-season driver.

### Team card (the one overlay)
A team's name and colour, its personality (traits discovered from its network, `tabs/probe.js`), its
brain at work (the network firing for the car on track, `netview.js`), its results so far, and the
driver's view as a button inside it. Close returns to where the visitor was.

### Guide (the other overlay)

Everything the app can explain, in one full-screen panel with its own contents and search (`guide/`): the
season, the drivers, how training works, physics, every circuit, a glossary, and a "what if" sandbox (a
team's driver in a changed car next to its unchanged ghost, on the page only, never in training). Opened
from the header's Guide button or from a `?` next to what it explains (team card sections, the pre-season's
phases, a weekend's circuit, the profiling's tests): it opens on that page. Each page has an address
(`#guide/tyres`), so Back goes back a page and closing returns to the app where it was. Charts call the
simulation's own formulas, so they cannot drift from it.

## What is not in the product

Expert mode, training settings, threads, Details, charts, timeline, diagnostics, the Runs menu and
several saved runs, export and import, Plan the season, Stop before, Check now, the phase stepper,
the Physics page, and Teams and Tracks as separate tabs (they live in the team card and circuit intro).

All of it stays in **`lab.html`**: today's app, kept as it is for experiments, linked only from a small
footer link. The product (`index.html`) never needs it.

## How it is built

* A new page shell: `web/index.html`, `web/css/app.css` rewritten, one module per screen under
  `web/js/screens/` (start, preseason, weekend, champion, teamcard) and a small controller that picks
  the screen from the season's stage.
* Reused as they are: the engine (`rl/`, `session.js`, workers), `render.js` (track, cars, effects),
  `tabs/tape.js` (replay), `tabs/netview.js`, `tabs/carview.js`, `tabs/probe.js`.
* Today's `index.html`, `app.js` and `tabs/` move behind `lab.html` unchanged.
* Rules from `docs/ui.md` still hold: no trademarks, no dependencies, works at 390 px.

## Build order

1. Move today's app to `lab.html`; empty shell for the new `index.html` with the season bar.
2. Controller and Start screen (length choice, Continue, New season).
3. Pre-season screen (track, tower, progress line, milestones).
4. Weekend screen (intro, practice, qualifying, races, results) and auto-advance.
5. Champion screen.
6. Team card.
7. Polish at 390 px and desktop; update `docs/ui.md`, `docs/files.md`, `README.md`; merge to `main`.
