# Tracks

Implemented in [`web/js/track.js`](../web/js/track.js) and [`web/js/tracks.js`](../web/js/tracks.js).
A track is a closed centreline sampled every 4 m, a half-width at every point, and the distance to
the barrier on each side. Cars are located by projecting them onto the centreline: distance along
the lap and offset from the centre.

Every track has a short key: `real:monza` for a real circuit, `gen:1003` for a generated one.

## Generated tracks

`Track.generate(seed)` makes a random closed spline 3.6–4.8 km long and smooths away corners tighter
than an 18 m radius: a flowing base layout. Then it replaces some of its straights with tight
corners, so drivers meet the kind of corner they will find on real circuits (Monaco's 7.7 m hairpin is
the extreme case):

* **1–2 hairpins**, teardrop-shaped: the track turns out, runs up a leg, turns back through a
  hairpin of radius 5.5–25 m as drawn (about 1 m wider once the track is smoothed, so the tightest
  measure just under Monaco's 7.7 m) and returns to where it left. Each is built from arcs and lines, with
  its own random radius, leg length and leg angle.
* **1–3 chicanes**: three bends, left-right-left or the mirror, each of radius 10–40 m.

A feature is only kept if the track stays clear of itself. The generator then rejects layouts where
two parts of the track come too close, puts the start line on the longest straight, and gives each
side a run-off that varies around the lap (3–19 m, less on the inside of tight corners and between
the legs of a hairpin).

**Width.** Each generated track has its own range of widths, between 7.5 m (Monaco's narrowest) and
15 m. Its narrowest width leans towards the narrow end, and the range spans 2–6 m. The lap is cut
into stretches of 150–600 m. Each stretch is at the narrowest width, the widest, or somewhere in
between, and the changes are blended over about 60 m, like the OpenStreetMap widths of real
circuits. Without this every generated track was 14 m wide, and drivers that had only seen 13–14 m
tracks braked to a stop on Monaco's 8 m (see [status.md](status.md)).

**Street circuits.** 40% of generated tracks get street run-off: walls 0–2 m from the track edge,
tarmac all round, like Monaco and Baku.

Width and street run-off come from their own random generator, so a seed's layout is the same as
before they were added. The training pool uses 10 generated tracks (`gen:1000` to `gen:1009`)
alongside the 10 real circuits. Their narrowest widths are 7.5–10.9 m (seven of them reach 8.3 m or
less). Three of them, `gen:1001`, `gen:1002` and `gen:1008`, are street circuits.

## Run-off surfaces

Between the kerb and the barrier, each side of every track has a run-off surface that changes along
the lap ([`web/js/track.js`](../web/js/track.js), `SURFACES`):

| Surface | Grip | Extra drag | Where |
|---|---|---|---|
| Tarmac | 75% | 0.03 g | outside of some corners (40%), some straights (25%), street circuits all round |
| Grass | 50% | 0.12 g | inside of corners, most straights; a car slides on over it |
| Gravel | 55% | 0.45 g | outside of the other corners (60%) and 60 m past their exit; it stops a car |

The choice is random per corner and per straight, but fixed for each track (seeded by its name or
seed). Real circuits take their surfaces from OpenStreetMap where it maps the ground beside the track
(see *Run-off* below) and these rules elsewhere; Monaco and Baku (run-off of 3 m or less) are tarmac all
round. The app draws each surface in its own colour.

## Real circuits

Ten circuits come from **OpenStreetMap**: Monza, Silverstone, Red Bull Ring, Monaco, Baku, Mexico
City, Spa-Francorchamps, Interlagos, Zandvoort and Montreal. They are stored in
[`web/tracks/circuits.json`](../web/tracks/circuits.json).

> Circuit layouts © OpenStreetMap contributors, available under the
> [Open Database Licence](https://www.openstreetmap.org/copyright). The app shows this credit
> wherever a real circuit is drawn. Track widths partly from the
> [TUM racetrack database](https://github.com/TUMFTM/racetrack-database) (LGPL-3.0), in their own file,
> `tum-widths.json`; the app's credit line names both.

### How they are imported

[`tools/fetch-tracks.mjs`](../tools/fetch-tracks.mjs) (run with `npm run tracks`, or
`npm run tracks -- monaco baku` for some of them) does, for every circuit:

1. Download from the Overpass API either the ways of the circuit's OSM **circuit relation** (street
   circuits and some permanent ones), or every `highway=raceway` way in a small bounding box.
   Responses are cached in `tools/.cache/`, and the script waits between requests.
2. Drop pit lanes ("pit lane", "Pitstraat", "Voie des stands"…) but keep racing straights that
   happen to contain the word, like Silverstone's National Pit Straight.
3. Chain the relation's ways into a loop; if that fails, split the ways into a graph at junctions
   and search for the closed loop whose length is closest to the official lap. Holes in a relation
   (Monaco has some) are filled with the shortest path along the real street network.
4. Orient the loop in the racing direction and convert latitude/longitude to metres.
5. Start the lap at the **start/finish line**: a node that OSM marks as the line (the circuit
   relation's `finish` or `start-finish` member, or a node tagged `raceway=start-finish` or named
   "Finish Line"), else a starter's tower within 80 m of the track. A mark more than 150 m from the
   main pit lane (the longest; much shorter "pit lanes" belong to something else) is skipped: Spa's
   kart track has its own start/finish line beside the circuit, 1 km from the pits. Where OSM has
   no usable mark (Monza, Spa and Montreal today), the line is estimated: the middle of the longest
   straight where the pit lane runs parallel to the track, 8–60 m away. The Tracks tab says which.
6. Smooth it, then measure the width, barriers and run-off surfaces at every point (below).

Every imported lap is within 1% of the official length. The polyline is then smoothed to remove kinks
where OSM segments meet, which shortens tight street circuits slightly (Monaco by 2.4%).

### Widths

The import ([`tools/fetch-tracks.mjs`](../tools/fetch-tracks.mjs)) smooths the OSM polyline into the
centreline the app uses (`smoothLoop` in `track.js`, a point every 4 m) and measures across it, along the
normal at every point ([`tools/track-sides.mjs`](../tools/track-sides.mjs)). Two sources measure the edges:

* **OSM track outline**: the track surface drawn as an area (`area:highway=raceway`, or a raceway with
  `area=yes`), traced by hand from aerial images. Few circuits have one.
* **TUM racetrack database** ([TUMFTM/racetrack-database](https://github.com/TUMFTM/racetrack-database),
  LGPL-3.0, [`tools/tum-widths.mjs`](../tools/tum-widths.mjs)): the width to each edge, measured on
  satellite images by image processing, for Monza, Silverstone, Red Bull Ring, Spa, Mexico City, Montreal,
  Interlagos and Zandvoort. Its tracks have no geographic position, so each is fitted onto the OSM
  centreline (rotation, shift and scale; the Tracks tab shows how closely, 1.4–3 m on average). TUM is
  only used where its centreline is within 6 m of ours: elsewhere the layouts differ (Zandvoort was
  rebuilt in 2020; the TUM data is older). Only its widths are used: its position on the map is known
  only as well as the fit, so the centreline stays where OSM puts it.

Per point:

| Sources | Width used |
|---|---|
| both, widths within 2 m of each other | their mean |
| both, further apart | the OSM outline; **flagged** |
| one of them | that one; TUM is **flagged** where it differs by over 2 m from an OSM `width` tag or lanes |
| neither | OSM `width` tag (≥ 9 m on a race circuit, ≥ 6 m on a street), lanes × 3.5 m on street circuits, else the circuit's default |

**Hand corrections.** Where the aerial photos show a corner wider than every source, a circuit's entry in
`CIRCUITS` (`fetch-tracks.mjs`) can widen it on the outside: `widen: [{at: [lat, lon], outside, span}]`
adds `outside` metres at the apex nearest `at`, fading out over `span` m each way (or `before` and `after`
the apex separately, after holding the full amount `hold` m past it); the centreline moves half of it
outwards, so the inside edge stays put. The width sources say how much of the lap they cover. Today:
Monaco's hairpin, 7.5 m from OSM's lanes: 1.5 m more on the way in, 2.25 m more from the apex to the exit
(9.8 m).

A measured width under 10 m on a permanent circuit is not used and is **flagged**: the FIA asks for about
12 m, and TUM's image processing gives 7.5–9.5 m for most of Monza. Where OSM maps the outline, the
centreline is moved to its middle (at most 4 m). Widths are median-filtered and blended over about 24 m.

Flags (`widthFlags`: where on the lap, what disagrees, both widths) are printed by the import and listed in
the Tracks tab. They are the places to check by hand.

**Two files, two licences.** OpenStreetMap data is under the ODbL and the TUM database under the LGPL-3.0,
two share-alike licences that cannot both apply to one file. So the import writes:

* [`web/tracks/circuits.json`](../web/tracks/circuits.json): OpenStreetMap only (centrelines, OSM widths,
  barriers, surfaces, start lines, OSM flags), ODbL;
* [`web/tracks/tum-widths.json`](../web/tracks/tum-widths.json): the combined width at every point of
  those centrelines, its sources and the flags involving TUM, LGPL-3.0, with
  [`LICENSE-TUM-widths.md`](../web/tracks/LICENSE-TUM-widths.md) and the licence texts beside it.

Every loader (the app, its workers, the experiments viewer and scripts, the checks) reads both and merges
them with `withTum` in [`web/js/tracks.js`](../web/js/tracks.js). Without `tum-widths.json` the circuits
use OSM widths only. The program code stays under the MIT licence.

### Run-off

Along the same normals, beyond the edge, the import finds:

* **the barrier**: the first wall, guard rail, fence, tyre wall, jersey barrier, building or water's
  edge in OSM, up to 80 m away. Where a pit lane runs beside the track the pit wall is taken to stand
  6 m before the pit lane's centreline (OSM rarely maps pit walls). Gaps of up to 40 m are bridged.
* **the surface**: the ground cover most often crossed between the kerb and the barrier (up to 20 m):
  tarmac (paved areas, parking), grass (`landuse=grass`, meadow, grassland, scrub) or gravel (`natural=sand`,
  `surface=gravel` and the like), using the smallest OSM area at each spot. Areas over 1 km² are land use
  around the circuit, not run-off, and are ignored.

Where OSM has nothing, the earlier rules apply: the circuit's typical run-off, less on the inside of tight
corners, and random surfaces per corner. Street circuits (Monaco, Baku) keep walls at most their typical
run-off away and tarmac all round, since their temporary barriers are not in OSM. The Tracks tab shows the
share of each circuit's lap with OSM barriers and surfaces. Barriers (as distances from the centreline,
so they do not depend on which width is used) and surfaces are stored in `circuits.json` (`sides`), so the
app does no measuring.

### Checking a circuit against aerial photos

In the Tracks tab, the large map of a circuit zooms (wheel or pinch) and pans (drag); double-click or
**Whole circuit** shows it all again, and a scale bar appears once it is zoomed. For real circuits,
**Aerial photo** puts photographs from above under the track (Esri World Imagery map tiles, placed through
the circuit's `origin` in `circuits.json` with the import's own conversion to metres), and the **Track**
slider sets how much of the photo shows through. Stretches where the width sources disagree are marked
in yellow just outside both edges. Three buttons draw the edges of each width source over the map: **OSM**
(blue: OpenStreetMap alone, from `circuits.json`), **TUM** (orange: TUM's own measured edges, `tumL` and
`tumR` in `tum-widths.json`, where its layout matches) and **Final** (teal: the edges the simulation uses).

The photos are off until asked for: turning them on sends requests to Esri's tile server. They are only
for looking; nothing from them is stored or used by the simulation. Esri's terms apply to their use.

### Adding a circuit

Add an entry to `CIRCUITS` in `tools/fetch-tracks.mjs` (bounding box, official length, direction,
default width and run-off, and the OSM circuit relation id if there is one), run
`npm run tracks -- <id>`, then `npm run check`. It joins the training rotation automatically.
