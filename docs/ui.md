# UI guidelines

How the app should look and behave. Read this before changing anything under `web/` that a person
sees.

**Two pages (December 2026).** The app, `web/index.html`, follows `docs/redesign.md`: one path (start,
pre-season, race weekends, champion), a season bar that is not navigation, one panel over a screen (the
team card), no tabs, menus, settings or Expert mode (the one exception: the custom season's five sliders on the start screen). Its styles are `web/css/app.css`, its screens
`web/js/screens/`. Do not add controls to it that send the visitor elsewhere; anything for experiments
belongs in the lab. The rules below on naming, colours, phone width and dependencies hold for both pages.

The **lab**, `web/lab.html` (`css/lab.css`, `js/app.js`, `js/tabs/`), is the earlier app, kept for
experiments. The rest of this file describes it.

### What the lab shows

* **The season story**: the app opens on a landing page (Start a season, or Continue a
  saved one); nothing runs before the visitor presses a button. Start a season plans a default season (all
  real circuits, the pre-season to 1,000 rounds after practice races begin, or now if a run is past that) and starts it. The navigation is
  Live, Championship, then Explore: Teams, Tracks, Physics.
* **Expert mode** (header switch, remembered in the browser): `body.expert`; anything with the class `x-only`
  shows only then (threads, track choice, Details, key numbers, the phase stepper and pace, training
  settings, export and import, Stop before). Without it, the start button plans and starts a season.
* **Live:** one control deck on top, in three groups by purpose (Training: start, round, progress; Season: the
  story stepper, the status line, teams lapped; Run: the Runs menu, Settings and Details in Expert mode). Then
  the viewer, the whole width, with only what controls the view on it: what to watch, the circuit, the camera
  above; the timing tower over the track (the whole-track view fits beside it, `TrackView.insetLeft`), zoom;
  a playback bar under it (to the start, back and forward 10 s, pause, speed, a timeline to drag; Space, ← →
  and Home too), recorded by `tabs/tape.js` (a copy of the race every 5 s, a jump replays from the nearest
  copy). Under the viewer the brain panel (`tabs/brainpanel.js`, the network drawn by `tabs/netview.js`:
  hover a neuron for what feeds it, an input for what it measures, click to keep it; the driver's view draws its network the same way) beside the Moments
  feed; a strip with the pre-season's plan or the championship's top five; a Moments feed (first
  lap, every team lapping, track records, the season's moments), never on top of it: Watch replays a training
  moment's own timed run (the drivers of that round, kept in memory) following its team, and a season
  moment opens its race replay or page; the count of cars
  driving, finished and crashed or stopped under the clock.
* **What to watch** (Live, from pre-season phase 3, and in a season): Time trial (the timed run, alone), Practice
  (every team's latest driver on track at once, spread round the lap, flying laps, 2.5 min) or Race (2 laps from a
  grid in the order of the latest timed run, contact and the round's damage). Computed in the page from the
  current drivers; nothing is trained from them. Reaching phase 3 adds a moment whose Watch opens the race.
* **Phase 3 training mix** (Training settings and Plan the season): races, practice sessions and time trial
  as three shares. The run still stores `preseason.raceShare` (races + practice) and `gridShare` (races'
  part of it); their own rows are hidden behind the mix.
* **Teams:** personalities discovered from the networks (`tabs/probe.js`), never written by hand; a team that
  has not lapped is "still learning to drive".
* **Train:** rounds instead of generations; no stages, pass streak, autopilot or target line. The
  progress bar has one segment per team (no rev lights). The status lights are the teams that have
  completed a lap. The timing tower shows distance or gap and best lap, not tyres (the timed run has
  no tyre wear). Details holds the timeline, the lap chart, the teams and records tables and how
  training works.
* **Training settings** (Run menu, `tabs/settings.js`): grouped rows of label, one-line explanation,
  slider and number box (shares in %, rounds counted from 1), a yellow edge on settings that differ from
  the default with a "Default x" button, and the run's list of changes. Edits apply together from the next
  round. The number of teams and whether to keep changed settings are chosen in New run.
* **Pre-season phases**: phase 3 (practice races) is in the app; the stepper, chart bands, welcome
  season and Physics tags (dirty air from `racesFrom`) follow the run's own settings. The teams table
  gains a Practice races column (share not finished, contact caused) once a round has had races.
* **Skid marks, smoke and spray** (`TrackFx` in `render.js`, on the race map and the driver's view):
  from the simulation's drawing fields (`slideF`/`slideR`, `spinR`, `lockF`, the surface under each
  wheel). Rubber marks and smoke on tarmac from about 70 kW of front sliding or 28 kW of rear (normal
  cornering stays below), ruts and thrown grass or gravel off track. Cleared with each new timed run.
* **Time estimates** (status strip): each phase still to come shows "in ~25 min" in the stepper, and a
  note beside it gives the pace and what 1,000 more rounds take (`timeEstimate` in `rl/teams.js`, from
  recent rounds; marked rough under 5 rounds). Updated after every round, setting change and thread change.
* **Race map** (Train tab): drag to pan, scroll or pinch to zoom, double-click (or Whole track) for the
  whole circuit; dragging while following a car lets go of it and keeps the view where it is; clicking
  a car follows it (`TrackView.enablePanZoom`, `onDetach`, `onTap`).
* **Driver's view** (the Train tab's third camera mode, in place of the track; it was the Brain tab): the timing board picks the driver, and the list of every input is
  in Details. The real track turns around the car (the car points up, `TrackView` mode `'driver'`);
  every sensor on it is decoded from the driver's own inputs, not from the track geometry, so where a
  sensor is drawn is where the network thinks it is. Beside it: the car's state (tyres, air, race,
  setup), a minimap, and the outputs as a steering wheel, throttle, brake and reverse; 10 input groups
  and 2 outputs (reverse comes from the pedal), as in `web/js/brain.js`. Near and All sensors set how far ahead it shows.
* **Saved runs** (Run menu, and the Season hub on a fresh run): the app opens on a fresh run every time.
  A run gets its own saved entry (`store.js`) after its first step and is saved to it after each step;
  New run and Import make new entries, so nothing is overwritten. The dialog lists each run's name,
  progress and last save, with Open, Rename and Delete (confirmed; deleting the open run starts a new one).
* **Season** (`tabs/season.js`; the engine is `rl/season.js` and `session.js`):
  the first tab, and the start page once a season has begun. The hub has one "Next" card with one main
  button (set up the season, start practice, run qualifying, start a race, or watch a race that is ready), the
  weekend's sessions, a "Stop before" setting, the calendar strip, the standings and the pre-season card.
  `#season/setup` is Plan the season: the pre-season (its length as an end round with +500 to +5,000 presets,
  the phase 2 and 3 start rounds, the share of practice cars racing, a bar of the phases, a warning under
  1,000 rounds of practice races, race readiness now), the calendar picker and the weekend format, then one
  button, Launch the season, with the total time. It plans the season (`season.plan`) and runs it to the end
  without stopping (`stopBefore: 'nothing'`); the readiness check runs on its own when the pre-season ends. `#season/w3` is a weekend's
  results: practice gain, qualifying against the pre-season driver, both races and a lap chart.
  **Spoilers:** a race that has been computed but not watched or skipped shows as "?" everywhere, and does not
  count in the standings (`season.markSeen`, `season.standings()`).
* **Race replay** (`tabs/race.js`, `#race/3/1`; highlighted as the Live tab): the race is re-simulated in the page
  from its spec, at 1× to 8×, with a timeline whose marks show events (only those already reached until the race
  is seen), a timing tower with interval, gap and DNF / penalty / fastest-lap tags, a race-control feed that
  seeks to its moment, and the result once seen.
* **Live** is the old Train tab (`#train`): pre-season training, or a weekend's practice. During a season its
  phase stepper is hidden and a line says which session is next.
* **Tracks:** the map is the canvas renderer (`render.js`) with run-off surfaces, the fastest possible
  speed (`reachableSpeed` in `limits.js`) as a coloured centreline, and a dot that follows the hovered point of either chart.

## Philosophy

* **A scientific lab with a motorsport broadcast look.** Measurements first, presented the way a
  race broadcast presents timing: dark surfaces, condensed uppercase labels, tabular numbers, red
  rules. It should feel precise, not playful.
* **Both audiences, layered.** A newcomer sees a few large, plain figures and one picture. An expert
  can open the detail (every input, every curve, the raw table) without leaving the page. Never
  make the newcomer read the expert layer to understand the page.
* **Text on demand.** Each view gets a short headline that says what it shows or what was found
  ("Downforce grows with the square of speed"). Explanations live behind a `details` element
  ("How to read it"), an info button or a hover. No paragraphs in the default view.
* **Show the same situation once.** If two panels describe the same moment (the track and the
  network, for example), draw them together and link them, rather than repeating it in separate
  windows. The driver's view is the model: the sensors are drawn on the track, and hovering an input
  group highlights it in both the track view and the network.
* **Only show what the simulation has.** Do not decorate with things the model does not simulate.
  There are no gears, no engine revs, no rev lights, no DRS, no fuel. If a control or readout has
  no counterpart in `web/js/`, leave it out.

## Hard constraints

* **No trademarks.** Never write "F1", "Formula 1", "Formula One" or "Grand Prix" in anything a user
  sees, and do not use a racing series' logos, fonts, team liveries or exact brand colours. Use
  generic motorsport conventions only: timing colours, chequered flags, kerbs, tyre compound
  colours, broadcast-style strips. "Single-seater" and "open-wheel" are fine.
  (Some older text still breaks this: `README.md` and `docs/physics.md`, `docs/training.md`.)
* **No build, no dependencies.** Plain HTML, CSS and ES modules. No frameworks, no CSS
  preprocessors, no web fonts to download, no npm packages, no CDNs. Charts and maps are hand-drawn
  SVG or canvas.
  One exception: the Tracks tab can show aerial photographs (map tiles from Esri) under a real circuit,
  off until the person asks for them, to check the track by eye (see [tracks.md](tracks.md)).
* **Mobile matters.** Every page must work at 390 px wide with touch only. See [Phone](#phone).
* **UI work stays UI work.** Do not change the physics, training, tracks or saved data to make a
  screen look better. If the screen needs data the engine does not expose, say so.

## Visual language

All values are CSS variables at the top of `web/css/app.css`. Use the variables, not raw hex values.

### Colour

| Role | Variable | Use |
|---|---|---|
| Background, surfaces | `--bg`, `--surface`, `--surface-raised`, `--stage` | Dark only; the app has no light theme |
| Text | `--text`, `--text-2`, `--text-3`, `--label` | From most to least important |
| Accent | `--red` | The one brand colour: header stripe, panel rules, the primary button, the current tab |
| Best | `--purple` | Best overall (fastest lap, best run, best series) |
| Good | `--green` | Passed, improved, yes |
| Caution | `--yellow` | Warnings, near a limit |
| Blue flag | `--blue-flag` | Being lapped, information about other cars |
| Tyres | `--soft`, `--medium`, `--hard` | Compound rings and labels only |

* Colour always carries the same meaning across tabs. Do not use purple for anything except "best".
* Red is an accent, not a fill. Large red areas are reserved for the primary action.
* Team colours come from `web/js/config.js`; use them for cars and their series, as a thin stripe
  or a line, never as a panel background.
* Never rely on colour alone: pair it with a label, a position or a shape.

### Type

* `--display` (Bahnschrift, condensed with `font-stretch: 85%`) for labels, headings, buttons, tabs
  and every number. Labels are uppercase with wide letter spacing (`.label`).
* `--sans` (Segoe UI / system) for sentences.
* Numbers use `.num` (tabular figures) so columns and live values do not jitter.
* Give units every time, in the label or after the value: `km/h`, `m`, `kN`, `s`.

### Shape and space

* Spacing steps `--s1` to `--s6` (4 to 32 px). Radius `--radius` (4 px); keep corners nearly square.
* Speed is suggested with a skew (`skewX(-8deg)` to `-20deg`) on the wordmark, the kicker and the
  primary button only. Do not skew text blocks or panels.
* No shadows, gradients or glows, except a faint fill to show intensity on a map.

## Components

Reuse these from `theme.css` before inventing new ones.

| Component | Class | Notes |
|---|---|---|
| Header | `.top`, `.wordmark`, `.tabs` | Red top stripe, italic wordmark, tabs underlined in red when current |
| Phone tab bar | `.tabs.bottom` | Fixed bottom bar, shown under 720 px |
| Page heading | `.page-head`, `.kicker`, `h1`, `p` | Kicker label with a red slash, a big condensed title, one line under it |
| Panel | `.panel`, `.panel-head`, `.panel-body` | Dark header strip with a red bottom rule |
| Key / value list | `.kv` | Label left, number right; use it for facts and specifications |
| Table | `table.tbl` | Thin rules, uppercase headers, `.num` cells right-aligned |
| Buttons | `.btn`, `.btn-primary`, `.btn-icon`, `.info` | One `.btn-primary` per view at most |
| Segmented control | `.seg` with `aria-pressed` | For 2 to 4 mutually exclusive views |
| Driver picker | `.pick` | Team colour stripe and driver code |
| Tyre badge | `.tyre` | Coloured ring with the compound letter |
| Chip | `.chip` | Short status tags |
| Legend | `.legend` | Line samples that match the chart's strokes |

## Charts and maps

Use the app's own helpers:

* `LineChart` (`web/js/chart.js`) sizes itself from its container, redraws on resize, shows a
  crosshair and a tooltip on hover or tap, and labels each line at its end. Prefer end labels to a
  legend. Each chart sits in a panel with its finding, "How to read it" and a table view.
* `TrackView` (`web/js/render.js`) draws walls, asphalt, edges, kerbs and the chequered start line,
  with the whole-track and follow cameras; it can colour the line by speed, mark a point (to link a
  chart hover to a place on the track) and draw a thumbnail.

Rules:

* Every chart has a headline that states the finding, units on both axes, and a "How to read it"
  section for the method.
* Link views that share an axis: hovering a distance on a chart moves a dot on the map; hovering
  an input group highlights it everywhere it appears.
* Track geometry is in metres and must stay to scale. Do not stretch a track to fill a box.
* Real circuits come from OpenStreetMap: show the attribution wherever one is drawn.

## Motion

* Cameras and needles ease towards their target (for example `x += (target - x) * min(1, dt * k)`);
  they never snap, and rotation wraps through the short way round.
* Animate at the display rate; redraw heavy parts (the network, tables) about 10 times a second.
* Respect `prefers-reduced-motion`: stop easing and slow redraws to about once a second.

## Phone

* Breakpoint at 720 px: the header tabs move to `.tabs.bottom`, and `main` gets bottom padding so
  nothing hides under the bar.
* Touch targets at least 40 px high (44 px for icon buttons).
* Hover has a tap equivalent: tapping pins what hovering would show.
* Panels stack in one column; charts keep their full width and shrink in height, not in text size.
* Nothing scrolls sideways except deliberate strips (the track picker).

## Accessibility

* Every control is a real `button` or `a`, reachable by keyboard, with a visible `:focus-visible`
  outline. Toggles use `aria-pressed`; the current tab uses `aria-current="page"`.
* SVG charts get an `aria-label` that states the finding, and the data is available as a table.
* Text contrast at least 4.5:1 against its surface; `--label` is the dimmest text allowed.

## Checking your change

Serve the app, with nothing to install (use another port if 8000 is taken by another session):

```sh
node tools/serve.mjs 8001   # the app: http://127.0.0.1:8001/
```

Check that the console is clean, and check the page at desktop width and at 390 px. Add `?v=2` to
the URL if the browser serves an old script. Stop the server you started when you are done.
