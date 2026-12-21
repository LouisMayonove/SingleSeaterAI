// Champion (docs/redesign.md, screen 4): the title, the final standings, every race's winner (each one
// replayable), and New season.

import {team} from '../config.js';
import {esc} from '../util.js';
import {openReplay} from './replay.js';

const tname = t => team(t).name;
const chip = t => `<i class="tc" style="background:${team(t).color}"></i>`;
const winner = res => { const c = res?.cars.find(x => x.pos === 1); return c && c.classified ? c.team : null; };

export function mount(root, app) {
  const se = app.season, st = se.standings(), champ = st[0], second = st[1];
  const margin = champ.points - (second?.points ?? 0);
  const rows = st.map((r, p) => `<tr><td class="num">${p + 1}</td><td>${chip(r.team)}${tname(r.team)}</td><td class="num muted">${r.wins} win${r.wins === 1 ? '' : 's'}</td><td class="num muted">${r.podiums} podium${r.podiums === 1 ? '' : 's'}</td><td class="num"><b>${r.points}</b></td></tr>`).join('');
  const races = se.weekends.map(w => `<li><span class="hl-track">${esc(app.trackName(w.track))}</span>
    ${['race1', 'race2'].map((r, i) => { const t = winner(w[r]?.result); return `<button class="hl" data-k="${w.index}" data-r="${r}"><span class="muted">Race ${i + 1}</span>${t != null ? `${chip(t)}${tname(t)}` : 'No winner'}</button>`; }).join('')}</li>`).join('');
  root.innerHTML = `
    <section class="champ" style="--c:${team(champ.team).color}">
      <div class="champ-head"><span class="label">Season ${se.number} champion</span>
        <h1>${champ.points ? esc(tname(champ.team)) : 'Nobody'}</h1>
        <p class="muted">${!champ.points ? 'No car completed enough of a race to score: the drivers needed a longer pre-season.' : `${champ.points} points`}${!champ.points ? '' : `, ${champ.wins} win${champ.wins === 1 ? '' : 's'}${second ? `, ${margin ? `${margin} ahead of ${esc(tname(second.team))}` : `level with ${esc(tname(second.team))} and ahead on countback`}` : ''}. Its driver started the pre-season knowing nothing.`}</p></div>
      <div class="res-cols">
        <div><h3 class="label">Final standings</h3><table class="tbl">${rows}</table></div>
        <div><h3 class="label">Every race (click to watch again)</h3><ol class="hl-list">${races}</ol></div>
      </div>
      <div><button class="btn btn-primary btn-big" data-act="new">New season</button></div>
    </section>`;
  root.addEventListener('click', e => {
    const h = e.target.closest('.hl'); if (h) openReplay(app, +h.dataset.k, h.dataset.r);
    if (e.target.closest('[data-act=new]')) app.toStart();
  });
  return {};
}
