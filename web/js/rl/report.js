// The Train tab's plain-language readout of a team run: status headline, tiles, lap records, the
// teams table, the timeline of milestones and a text summary to paste into an AI assistant.
// Everything is read from the run's history, so it survives a reload. Rounds are 0-based in the data
// and shown counting from 1 (round 1 is the first round played).

import {team} from '../config.js';

export const teamName = t => team(t).name;
// m:ss.ss (or m:ss.s with digits 1); '–' when there is no time
export const fmtLap = (s, digits = 2) => {
  if (!Number.isFinite(s)) return '–';
  const m = Math.floor(s / 60), r = s - 60 * m;
  return `${m}:${r.toFixed(digits).padStart(digits + 3, '0')}`;
};
export const fmtKm = m => `${(Math.max(0, m) / 1000).toFixed(2)} km`;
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

export function status(tt, trackName, trackLen) {
  const h = tt.history, last = h.at(-1), n = tt.teams.length;
  if (!last) return {headline: `New run: ${n} teams, each with an untrained driver and its own random car setup. They learn only from their own driving. Press Start training.`, badge: ['Not started', 'neutral']};
  const L = trackLen(last.track), lapped = last.teams.filter(r => r.laps.length).length;
  const order = last.teams.map((r, t) => t).sort((a, b) => bestLap(last.teams[a]) - bestLap(last.teams[b]) || last.teams[b].dist - last.teams[a].dist);
  const top = order[0], tr = last.teams[top];
  let headline = `Round ${last.round + 1} on ${trackName(last.track)}: `;
  if (!lapped) headline += `no team completed a lap. Furthest: ${teamName(top)}, ${fmtKm(tr.dist)} (${Math.round(100 * tr.dist / L)}% of the lap) before ${tr.stuck ? 'it stopped' : 'time ran out'}.`;
  else headline += `${lapped} of ${n} teams completed ${lapped > 1 ? 'laps' : 'a lap'}. Fastest: ${teamName(top)}, ${fmtLap(bestLap(tr))}.`;
  // trend: median distance share over the last 10 rounds vs the 10 before
  const share = r => median(r.teams.map(x => Number.isFinite(bestLap(x)) ? 2 : x.dist / trackLen(r.track)));
  const a = h.slice(-10).map(share), b = h.slice(-20, -10).map(share), ma = a.reduce((s, v) => s + v, 0) / a.length, mb = b.length ? b.reduce((s, v) => s + v, 0) / b.length : NaN;
  const badge = !b.length ? ['Warming up', 'neutral'] : ma > mb * 1.05 + 0.01 ? ['Improving', 'good'] : ma < mb * 0.9 - 0.01 ? ['Slipping', 'warn'] : ['Steady', 'neutral'];
  return {headline, badge};
}

export function tiles(tt, trackLen) {
  const h = tt.history, last = h.at(-1), cfg = tt.cfg;
  const practice = tt.teams.reduce((s, t) => s + t.decisions, 0) / tt.teams.length;
  const {rec} = records(tt), lapTeams = tt.teams.filter(t => t.firstLap).length;
  return [
    {k: 'Rounds', v: String(tt.round), d: 'each team drives, learns, then is timed'},
    {k: 'Practice per team', v: `${simHours(practice, cfg).toFixed(1)} h`, d: `${(practice / 1e6).toFixed(2)} M decisions of simulated driving`},
    {k: 'Teams that have lapped', v: `${lapTeams} of ${tt.teams.length}`, d: 'completed a lap in a timed run at least once', key: true},
    {k: 'Furthest this round', v: last ? fmtKm(Math.max(...last.teams.map(r => r.dist))) : '–', d: last ? `${Math.round(100 * Math.max(...last.teams.map(r => r.dist)) / trackLen(last.track))}% of a lap, 2 laps max` : 'from the start line, no exploration'},
    {k: 'Track records', v: `${Object.keys(rec).length}`, d: 'tracks where some team has a lap time'},
  ];
}

// The teams table: one row per team.
export function teamRows(tt) {
  const {rec} = records(tt), last = tt.history.at(-1);
  return tt.teams.map(t => {
    const row = last?.teams[t.id];
    return {team: t.id, name: teamName(t.id), front: t.genes[0], rear: t.genes[1], hours: simHours(t.decisions, tt.cfg),
      noise: t.ppo.logStd.map(v => Math.exp(v)), now: row ? (row.laps.length ? fmtLap(bestLap(row)) : `${fmtKm(row.dist)}${row.stuck ? ', stopped' : ''}`) : '–',
      firstLap: t.firstLap, records: Object.values(rec).filter(r => r.team === t.id).length};
  });
}

// Milestones, newest first: first laps, track records, and (optionally) a line per round.
export function timeline(tt, trackName, everyRound = false) {
  const out = [];
  for (const t of tt.teams) if (t.firstLap) out.push({gen: t.firstLap.round + 1, cls: 'good', text: `${teamName(t.id)} completed its first lap: ${trackName(t.firstLap.track)} in ${fmtLap(t.firstLap.lap)}.`});
  for (const e of records(tt).events) out.push({gen: e.round + 1, cls: 'share', text: `${trackName(e.track)} record: ${teamName(e.team)} ${fmtLap(e.lap)}${e.prev ? ` (was ${fmtLap(e.prev.lap)}, ${teamName(e.prev.team)})` : ''}.`});
  if (everyRound) for (const h of tt.history) {
    const lapped = h.teams.filter(r => r.laps.length).length;
    out.push({gen: h.round + 1, cls: 'gen', text: `${trackName(h.track)}: furthest ${fmtKm(Math.max(...h.teams.map(r => r.dist)))}, ${lapped} team${lapped === 1 ? '' : 's'} lapped (${h.seconds} s).`});
  }
  return out;
}

// A bounded text summary of the run for an AI assistant.
export function diagnostics(tt, trackName, trackLen) {
  const h = tt.history, lines = [];
  lines.push(`SingleSeater AI diagnostics - PPO teams run, round ${tt.round}`);
  lines.push(`config: ${JSON.stringify({teams: tt.cfg.teams, envs: tt.cfg.envs, steps: tt.cfg.steps, ppo: tt.cfg.ppo, env: tt.cfg.env, evalLaps: tt.cfg.evalLaps})}`);
  lines.push(`tracks: ${tt.pool.join(', ')}`);
  lines.push('');
  lines.push('teams: name | front/rear wing | practice h | exploration std steer/pedal | firstLap');
  for (const r of teamRows(tt)) lines.push(`  ${r.name} | ${(r.front * 100).toFixed(0)}/${(r.rear * 100).toFixed(0)} | ${r.hours.toFixed(1)} | ${r.noise.map(v => v.toFixed(2)).join('/')} | ${r.firstLap ? `round ${r.firstLap.round + 1} ${r.firstLap.track} ${fmtLap(r.firstLap.lap)}` : '-'}`);
  lines.push('');
  lines.push('track records:');
  for (const [k, r] of Object.entries(records(tt).rec)) lines.push(`  ${trackName(k)}: ${fmtLap(r.lap)} ${teamName(r.team)} (round ${r.round + 1})`);
  lines.push('');
  lines.push('rounds (timed run from the start line, no noise; per team: distance m or best lap s, s = stopped; then training: mean episode distance, stuck share, KL):');
  const pick = h.length <= 60 ? h : [...h.slice(0, -40).filter(r => r.round % 10 === 0), ...h.slice(-40)];
  for (const r of pick) {
    const L = trackLen(r.track);
    lines.push(`  r${r.round + 1} ${r.track} (${(L / 1000).toFixed(2)} km): ` + r.teams.map(x => x.laps.length ? `${bestLap(x).toFixed(1)}s` : `${x.dist.toFixed(0)}${x.stuck ? 's' : ''}`).join(' ')
      + ` | ep ${median(r.teams.map(x => x.epDist)).toFixed(0)} m, stuck ${(100 * median(r.teams.map(x => x.epStuck))).toFixed(0)}%, kl ${median(r.teams.map(x => x.kl)).toFixed(4)}`);
  }
  return lines.join('\n');
}
