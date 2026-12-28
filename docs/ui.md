# UI guidelines

How the app should look and behave. Read this before changing anything under `web/` that a person
sees.

The app, `web/index.html`, follows `docs/redesign.md`: one path (start, pre-season, race weekends, champion), a season
bar that is not navigation, one panel over a screen (the team card, or the guide), no tabs, menus, settings or expert
mode. Two exceptions: the custom season's five sliders on the start screen, and saving the season to a file from the
footer. Its styles are `web/css/app.css`, its screens `web/js/screens/`. Do not add controls to it that send the visitor
elsewhere; anything for experiments belongs in `experiments/`, whose viewer has its own styles (`viewer.css`).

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
* **Mobile matters.** Every page must work at 390 px wide with touch only. See [Phone](#phone).
* **UI work stays UI work.** Do not change the physics, training, tracks or saved data to make a
  screen look better. If the screen needs data the engine does not expose, say so.

## Visual language

All values are CSS variables at the top of `web/css/app.css`. Use the variables, not raw hex values.

### Colour

| Role | Variable | Use |
|---|---|---|
| Background, surfaces | `--bg`, `--surface`, `--raised` | Dark only; the app has no light theme |
| Text | `--text`, `--text-2`, `--muted` | From most to least important |
| Accent | `--red` | The one brand colour: the wordmark, the primary button, how far the season has been watched |
| Best | `--purple` | Best overall (fastest lap, best run, best series) |
| Good | `--green` | Passed, improved, yes |
| Caution | `--yellow` | Warnings, near a limit |

* Colour always carries the same meaning on every screen. Do not use purple for anything except "best".
* Red is an accent, not a fill. Large red areas are reserved for the primary action.
* Team colours come from `web/js/config.js`; use them for cars and their series, as a thin stripe
  or a line, never as a panel background.
* Never rely on colour alone: pair it with a label, a position or a shape.

### Type

* `--display` (Bahnschrift, condensed) for headings, buttons and every number that matters. Sentence case, small
  muted captions (`.label`).
* `--sans` (Segoe UI / system) for sentences.
* Numbers use `.num` (tabular figures) so columns and live values do not jitter.
* Give units every time, in the label or after the value: `km/h`, `m`, `kN`, `s`.

### Shape and space

* Spacing steps `--s1` to `--s6` (4 to 40 px). Radius `--radius` (6 px); keep corners nearly square.
* No shadows, gradients or glows, except a faint fill to show intensity on a map.

## Components

Reuse these from `app.css` before inventing new ones.

| Component | Class | Notes |
|---|---|---|
| Header | `.top`, `.wordmark`, `.tl`, `.pill` | Wordmark, the season as one timeline, what the computer is doing with Pause |
| Buttons | `.btn`, `.btn-primary`, `.btn-danger`, `.btn-sm`, `.btn-icon`, `.link` | One `.btn-primary` per screen at most |
| Segmented control | `.seg` with `aria-pressed` | For 2 to 4 mutually exclusive views |
| Label and number | `.label`, `.num` | Small caption; tabular figures, right-aligned |
| Timing tower | `.tower` | Drawn by `screens/timing.js` over the track |
| Team stripe, tyre badge, chip | `.tc`, `.tyre-c`, `.chip-s` | Team colour, compound letter in a ring, short status |
| Legend | `.legend` | Line samples that match the chart's strokes |

## Charts and maps

Use the app's own helpers:

* `chart` (`web/js/screens/svgchart.js`) draws the small line charts of the team card and the guide, with hover tips;
  `LineChart` (`experiments/chart.js`) the experiment viewer's.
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

* Breakpoints at 900 px (one column) and 600 px (phones).
* Touch targets at least 40 px high (44 px for icon buttons).
* Hover has a tap equivalent: tapping pins what hovering would show.
* Panels stack in one column; charts keep their full width and shrink in height, not in text size.
* Nothing scrolls sideways except deliberate strips (the track picker).

## Accessibility

* Every control is a real `button` or `a`, reachable by keyboard, with a visible `:focus-visible`
  outline. Toggles use `aria-pressed`.
* SVG charts get an `aria-label` that states the finding, and the data is available as a table.
* Text contrast at least 4.5:1 against its surface; `--muted` is the dimmest text allowed.

## Checking your change

Serve the app, with nothing to install (use another port if 8000 is taken by another session):

```sh
node tools/serve.mjs 8001   # the app: http://127.0.0.1:8001/
```

Check that the console is clean, and check the page at desktop width and at 390 px. Add `?v=2` to
the URL if the browser serves an old script. Stop the server you started when you are done.
