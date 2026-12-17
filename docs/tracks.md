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
seed). Real circuits get the same rules: OpenStreetMap has no run-off data, so their surfaces are
invented, except Monaco and Baku (run-off of 3 m or less), which are tarmac all round. The app draws
each surface in its own colour.

## Real circuits

Ten circuits come from **OpenStreetMap**: Monza, Silverstone, Red Bull Ring, Monaco, Baku, Mexico
City, Spa-Francorchamps, Interlagos, Zandvoort and Montreal. They are stored in
[`web/tracks/circuits.json`](../web/tracks/circuits.json).

> Circuit layouts © OpenStreetMap contributors, available under the
> [Open Database Licence](https://www.openstreetmap.org/copyright). The app shows this credit
> wherever a real circuit is drawn.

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
   "Finish Line"), else a starter's tower within 80 m of the track. Where OSM has neither (Monza and
   Montreal today), the line is estimated: the middle of the stretch where the pit lane runs parallel
   to the track, 8–60 m away. The Tracks tab says which.
6. Record a width at every point (below).

Every imported lap is within 1% of the official length. When the track is built, the polyline is
smoothed to remove kinks where OSM segments meet, which shortens tight street circuits slightly
(Monaco by 2.4%).

### Widths

The width at each point comes from the OSM way it lies on:

1. its `width` tag, if plausible (at least 9 m on a race circuit, 6 m on a street);
2. on street circuits, its number of lanes × 3.5 m (at least 7.5 m);
3. otherwise the circuit's default from the table in `fetch-tracks.mjs`.

Widths are blended over about 60 m. Result: Baku 7.5–15 m, Monaco 7.5–9 m, Silverstone 14–15 m,
Zandvoort 10 m; Monza, Red Bull Ring, Mexico City, Spa and Interlagos use a 13 m default and
Montreal 12 m. Run-off widths are estimates per circuit. The Tracks tab of the app shows where each
circuit's widths came from.

### Adding a circuit

Add an entry to `CIRCUITS` in `tools/fetch-tracks.mjs` (bounding box, official length, direction,
default width and run-off, and the OSM circuit relation id if there is one), run
`npm run tracks -- <id>`, then `npm run check`. It joins the training rotation automatically.
