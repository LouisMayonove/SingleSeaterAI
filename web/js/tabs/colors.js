// Chart colours (validated for the dark surface #191919 with the dataviz palette validator).
export const SLOTS = ['#338ced', '#e76624', '#00a888', '#d28e05'];          // categorical slots 1-4
export const WINGS = {0: '#9dc8f7', 0.5: '#338ced', 1: '#1b64be'};           // ordinal: low -> high wing
export const DIVERGING = {neg: [235, 98, 99], mid: [56, 56, 56], pos: [51, 140, 237]};   // red - grey - blue

// Diverging colour for v in [-1, 1].
export function diverging(v) {
  const t = Math.max(-1, Math.min(1, v)), end = t < 0 ? DIVERGING.neg : DIVERGING.pos, a = Math.abs(t);
  const c = DIVERGING.mid.map((m, i) => Math.round(m + (end[i] - m) * a));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
