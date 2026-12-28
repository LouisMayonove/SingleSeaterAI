// Chart colours from the theme (docs/ui.md), checked for contrast on the dark surface #141417.
export const SLOTS = ['#2f8cff', '#ff8a1f', '#00b3a4', '#f5c518'];          // categorical slots 1-4
export const DIVERGING = {neg: [255, 138, 31], mid: [52, 52, 60], pos: [47, 140, 255]};   // orange - grey - blue

// Diverging colour for v in [-1, 1].
export function diverging(v) {
  const t = Math.max(-1, Math.min(1, v)), end = t < 0 ? DIVERGING.neg : DIVERGING.pos, a = Math.abs(t);
  const c = DIVERGING.mid.map((m, i) => Math.round(m + (end[i] - m) * a));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
