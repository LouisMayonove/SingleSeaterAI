// Chart colours from the theme (docs/ui.md), checked for contrast on the dark surface #141417.
export const SLOTS = ['#2f8cff', '#ff8a1f', '#00b3a4', '#f5c518'];          // categorical slots 1-4
export const WINGS = {0: '#9ecbff', 0.5: '#2f8cff', 1: '#1556b8'};           // ordinal: low -> high wing
export const SERIES = {best: '#b46cff', median: '#ff8a1f'};                  // --series-best (purple: best overall), --series-median
export const DIVERGING = {neg: [255, 138, 31], mid: [52, 52, 60], pos: [47, 140, 255]};   // orange - grey - blue

// Diverging colour for v in [-1, 1].
export function diverging(v) {
  const t = Math.max(-1, Math.min(1, v)), end = t < 0 ? DIVERGING.neg : DIVERGING.pos, a = Math.abs(t);
  const c = DIVERGING.mid.map((m, i) => Math.round(m + (end[i] - m) * a));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

// The speed limit colour scale on maps: red where slowest, yellow, green where fastest (f in [0, 1]).
export function speedColor(f) {
  f = Math.max(0, Math.min(1, f));
  const stops = [[232, 32, 42], [245, 197, 24], [34, 197, 94]], i = f < 0.5 ? 0 : 1, u = f < 0.5 ? f * 2 : f * 2 - 1;
  return `rgb(${stops[i].map((c, j) => Math.round(c + (stops[i + 1][j] - c) * u)).join(',')})`;
}
