# Licence of `tum-widths.json`

`tum-widths.json` is derived from the **TUM racetrack database**
(<https://github.com/TUMFTM/racetrack-database>, Technical University of Munich, Institute of Automotive
Technology), which is licensed under the **GNU Lesser General Public License, version 3**. This file is
distributed under the same licence: see [`licences/LGPL-3.0.txt`](licences/LGPL-3.0.txt), which
supplements the GNU General Public License, version 3, in [`licences/GPL-3.0.txt`](licences/GPL-3.0.txt).

**Changes made to the original data:** each TUM track (centreline and width to each edge) was fitted onto
the OpenStreetMap centreline of `circuits.json` (rotation, shift and scale), and its edges were measured
along that centreline every 4 m. Where OpenStreetMap maps the track outline, the two widths were combined:
their mean where they agree within 2 m, OpenStreetMap's elsewhere. Widths under 10 m on permanent circuits
and stretches where the layouts differ were not used. The result is the track width at every point of the
`circuits.json` centreline. The program that does this is
[`tools/fetch-tracks.mjs`](../../tools/fetch-tracks.mjs) (`tumSides`), with
[`tools/tum-widths.mjs`](../../tools/tum-widths.mjs); run `npm run tracks` to rebuild the file.

This licence covers `tum-widths.json` only. `circuits.json` is a database derived from OpenStreetMap,
under the Open Database Licence; the program code of this project is under the MIT licence (`LICENSE`).
The app combines the files when it loads them; without `tum-widths.json` it uses OpenStreetMap widths only.
