// Reads a run's history for the screens: track records, and formats lap times. Rounds are 0-based in the data and shown
// counting from 1 (round 1 is the first round played).

// m:ss.ss (or m:ss.s with digits 1); '–' when there is no time
export const fmtLap = (s, digits = 2) => {
  if (!Number.isFinite(s)) return '–';
  const m = Math.floor(s / 60), r = s - 60 * m;
  return `${m}:${r.toFixed(digits).padStart(digits + 3, '0')}`;
};
export const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
// simulated time behind a number of decisions
export const simHours = (decisions, cfg) => decisions * (cfg.env.repeat || 1) * 0.05 / 3600;
const bestLap = row => row.laps.length ? Math.min(...row.laps) : Infinity;

// Overall lap record per track (any team), and every time it was beaten.
export function records(tt) {
  const rec = {}, events = [];
  for (const h of tt.history) {
    let t = -1, lap = Infinity;                       // the round's fastest lap
    h.teams.forEach((row, k) => { const l = bestLap(row); if (l < lap) { lap = l; t = k; } });
    const r = rec[h.track];
    if (t >= 0 && (!r || lap < r.lap)) {
      events.push({round: h.round, track: h.track, team: t, lap, prev: r ? {...r} : null});
      rec[h.track] = {lap, team: t, round: h.round};
    }
  }
  return {rec, events};
}
