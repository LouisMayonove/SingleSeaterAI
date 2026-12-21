// The team card (docs/redesign.md): the one panel that opens over a screen, by clicking a car or a tower
// row. A team's name and colour, its personality (traits measured from its network, tabs/probe.js), its
// brain at work on the car clicked (tabs/netview.js), and its season so far. Close returns to the screen.
//
//   openTeam(app, teamId, brain)   brain: () => {ppo, obs, state} for the clicked car, or null

import {team} from '../config.js';
import {esc} from '../util.js';
import {getTrack, circuitList} from '../tracks.js';
import {fmtLap} from '../rl/report.js';
import {probeTracks, measure, fieldTraits, TRAITS} from '../tabs/probe.js';
import {activations} from '../tabs/brain.js';
import {NetView} from '../tabs/netview.js';
import {sayOutputs} from '../tabs/brainpanel.js';

let open = null;   // the card shown: {el, alive}

// every team's traits now (smoothed over rounds when the season keeps them), measured on three circuits
function personality(app) {
  const se = app.season, tt = se.practice ?? se.pre;
  const now = measure(tt.teams, probeTracks(circuitList).map(getTrack));
  return fieldTraits(tt.teams, se.ui.traitAvg && Object.keys(se.ui.traitAvg).length === tt.teams.length ? se.ui.traitAvg : now);
}

export function openTeam(app, id, brain = null) {
  open?.close();
  const se = app.season, tt = se.pre, t = tt.teams.find(x => x.id === id), T = team(id);
  const f = personality(app), words = f.words[id] ?? [], z = f.z[id] ?? {};
  const traitRows = TRAITS.map(tr => {
    const v = Math.max(-2.5, Math.min(2.5, z[tr.id] ?? 0)), w = Math.abs(v) / 2.5 * 50;
    return `<li title="${esc(tr.say)}"><span>${esc(tr.words[1])}</span><span class="tb"><i style="${v < 0 ? `right:50%` : 'left:50%'};width:${w}%"></i></span><span>${esc(tr.words[0])}</span></li>`;
  }).join('');
  let season = '';
  if (se.stage !== 'preseason') {
    const st = se.standings(), p = st.findIndex(r => r.team === id), r = st[p];
    season = r?.races ? `<p><b>P${p + 1}</b> in the championship · ${r.points} points · ${r.wins} win${r.wins === 1 ? '' : 's'} · ${r.podiums} podium${r.podiums === 1 ? '' : 's'}</p>` : '<p class="muted">No race watched yet.</p>';
  }
  const recs = Object.entries(t?.records ?? {}).filter(([k]) => k.startsWith('real:')).sort((a, b) => a[1].lap - b[1].lap);
  const el = document.createElement('aside');
  el.className = 'teamcard'; el.style.setProperty('--c', T.color);
  el.setAttribute('aria-label', `${T.name}: team card`);
  el.innerHTML = `
    <div class="tcard-head"><h2>${esc(T.name)}</h2><button class="btn btn-icon tc-close" aria-label="Close">✕</button></div>
    <div class="tcard-body">
      <section><h3 class="label">Personality</h3><p class="words">${words.map(w => `<span>${esc(w)}</span>`).join('')}</p>
        <ul class="traits">${traitRows}</ul>
        <p class="muted small">Measured by putting every team's network in the same situations and comparing what it decides. Nobody wrote it.</p></section>
      ${brain ? `<section><h3 class="label">Its brain, right now</h3><p class="tc-say"></p>
        <div class="tc-net-wrap"><canvas class="tc-net" role="img" aria-label="The network: inputs on the left, two layers of neurons, the decision on the right. Hover a neuron to see what feeds it."></canvas><div class="tip net-tip"></div></div>
        <p class="muted small">What the car senses on the left, its decision on the right. Blue pushes up, orange down. Hover a neuron to see what feeds it.</p></section>` : ''}
      <section><h3 class="label">So far</h3>${season}
        <p>${t?.firstLap ? `First lap in round ${(t.firstLap.round + 1).toLocaleString()}` : 'Has not completed a lap yet'}.</p>
        ${recs.length ? `<ul class="recs">${recs.slice(0, 5).map(([k, r]) => `<li><span>${esc(app.trackName(k))}</span><span class="num">${fmtLap(r.lap)}</span></li>`).join('')}</ul>` : ''}</section>
    </div>`;
  document.body.append(el);
  const card = {el, alive: true, close() { this.alive = false; el.remove(); if (open === this) open = null; }};
  open = card;
  el.querySelector('.tc-close').onclick = () => card.close();
  addEventListener('keydown', function esc(e) { if (e.key === 'Escape') { card.close(); removeEventListener('keydown', esc); } });
  if (brain) {
    const cv = el.querySelector('.tc-net'), net = new NetView(cv, el.querySelector('.net-tip'));
    let last = 0;
    const tick = now => {
      if (!card.alive) return;
      if (now - last > 120) {
        last = now;
        const b = brain();
        if (b) {
          const acts = activations(b.ppo, b.obs);
          net.draw(b.ppo, acts);
          el.querySelector('.tc-say').textContent = b.state ?? sayOutputs(acts.at(-1));
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  el.querySelector('.tc-close').focus();
}
export const closeTeam = () => open?.close();
