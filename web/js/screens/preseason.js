// Pre-season (docs/redesign.md, screen 2): the teams learn to drive. The live track takes the screen; above
// it one line says where the pre-season is and when the first race comes; beside it the milestones, read
// from the training history (so they are there after a reload too).

import {Live} from './live.js';
import {team} from '../config.js';
import {fmtLap, records} from '../rl/report.js';
import {esc} from '../util.js';

const mins = s => s < 90 ? 'a minute' : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${String(Math.round(s % 3600 / 60)).padStart(2, '0')}`;

// The pre-season's milestones, latest first: {round, kind, text, color}
function milestones(tt, trackName) {
  const out = [], pre = tt.cfg.preseason ?? {};
  for (const t of tt.teams) if (t.firstLap) out.push({round: t.firstLap.round + 1, kind: 'First lap', color: team(t.id).color,
    text: `${team(t.id).name} drives a whole lap: ${trackName(t.firstLap.track)} in ${fmtLap(t.firstLap.lap)}.`});
  const all = tt.history.find(h => h.teams.every(r => r.laps.length));
  if (all) out.push({round: all.round + 1, kind: 'Every team laps', text: `All ${tt.teams.length} teams complete a lap of ${trackName(all.track)} in the same round.`});
  if (pre.racesFrom != null && tt.round > pre.racesFrom) out.push({round: pre.racesFrom + 1, kind: 'Practice races', text: 'The teams start practising against each other: contact now costs them.'});
  // the record of each circuit, as it stands
  const rec = records(tt).rec;
  for (const [k, r] of Object.entries(rec)) if (k.startsWith('real:')) out.push({round: r.round + 1, kind: 'Lap record', color: team(r.team).color,
    text: `${trackName(k)}: ${team(r.team).name}, ${fmtLap(r.lap)}.`});
  return out.sort((a, b) => b.round - a.round);
}

export function mount(root, app) {
  root.innerHTML = `
    <section class="pre">
      <div class="status"><p class="st-line"></p><div class="meter"><i></i></div></div>
      <div class="pre-body">
        <div class="pre-track"></div>
        <aside class="moments"><h2 class="label">Milestones</h2><ol class="mo-list"></ol></aside>
      </div>
    </section>`;
  const $ = s => root.querySelector(s);
  const live = new Live($('.pre-track'), () => app.season.pre, {onPick: (id, brain) => app.openTeam?.(id, brain)});
  let stepFrac = 0;

  const paint = () => {
    const se = app.season, tt = se.pre, info = se.info(), N = info.rounds;
    const lapping = tt.history.at(-1)?.teams.filter(r => r.laps.length).length ?? 0;
    const parts = [`<b>Pre-season</b>`, `round ${tt.round.toLocaleString()}${N ? ` of ${N.toLocaleString()}` : ''}`,
      tt.round ? `${lapping} of ${tt.teams.length} teams complete a lap` : 'the drivers know nothing yet'];
    if (N && tt.round >= N) parts.push('test races, then the first weekend');
    else if (info.eta != null) parts.push(`first race weekend in about ${mins(info.eta)}`);
    else if (!app.running) parts.push('paused');
    $('.st-line').innerHTML = parts.join(' · ');
    $('.meter i').style.width = N ? `${100 * Math.min(1, (tt.round + stepFrac) / N)}%` : '0%';
    const list = milestones(tt, app.trackName).slice(0, 12);
    $('.mo-list').innerHTML = list.length ? list.map(m => `<li><span class="mo-r">Round ${m.round.toLocaleString()}</span>
      <b${m.color ? ` style="--c:${m.color}"` : ''}>${m.kind}</b><span>${esc(m.text)}</span></li>`).join('')
      : '<li class="muted">The first car to drive a whole lap will show here. Expect crashes for a while.</li>';
  };
  paint();
  return {
    update(ev) {
      if (ev.type === 'progress') { stepFrac = ev.done / ev.total; $('.meter i').style.width = ''; paint(); }
      else { stepFrac = 0; paint(); }
    },
    destroy() { live.destroy(); },
  };
}
