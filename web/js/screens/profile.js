// Profiling (docs/redesign.md): between the pre-season and the first race weekend. While the tests run, what
// they are and how far they have got; then each team's strong and weak points, and every test's ranking.
// The first weekend's practice is computed meanwhile; Continue (or the countdown) goes on to it.

import {team} from '../config.js';
import {esc} from '../util.js';
import {fieldTraits} from '../shared/probe.js';
import {fmtTest, LAPS, RACE_LAPS, GRIDS} from './profiling.js';

const WAIT = 90;   // s before going on by itself
const chip = t => `<i class="tc" style="background:${team(t).color}"></i>`;
const ord = n => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

export function mount(root, app) {
  root.innerHTML = '<section class="prof"></section>';
  const el = root.querySelector('.prof');
  let shown = null, timer = null, left = WAIT;

  function render() {
    const se = app.season, p = se.trialProfile ?? (se.ui.profile?.season === se.number ? se.ui.profile : null), n = app.circuits.circuits.length;
    const key = p ? 'done' : 'running';
    if (key === shown) return progress();
    shown = key;
    if (!p) {
      el.innerHTML = `<div class="prof-run">
        <h2>Profiling the teams</h2>
        <p class="st-line"></p><div class="meter"><i></i></div>
        <p>${app.trialRunning ? 'Trial profiling (?profile): training is paused and goes on after the tests. ' : 'The pre-season is over. '}Before the first race weekend every team's driver, as the pre-season left it, is tested on all ${n} circuits, to find out what kind of driver it has become. Nothing is learnt during the tests.</p>
        <ul class="prof-what">
          <li><b>${LAPS} laps alone</b> on each circuit, with damage: speed on the straights and in slow, medium and fast corners against the rest of the field, lap times and how much they vary, wall hits, time off the track, retirements.</li>
          <li><b>${2 * GRIDS} test races</b> of ${RACE_LAPS} laps on each circuit, from random grids each raced forwards and reversed: overtakes, places gained, contact caused.</li>
          <li><b>The situation tests</b> of the personality, on every circuit instead of two or three: braking point, throttle on exits, commitment in corners, margin to the walls, steering.</li>
        </ul></div>`;
      return progress();
    }
    const tt = se.practice ?? se.pre, f = fieldTraits(tt.teams, p.traits);
    const T = Object.fromEntries(p.tests.map(t => [t.id, t]));
    const place = (id, t) => T[id].rank.findIndex(x => x.team === t) + 1;
    const cards = tt.teams.map(t => t.id).map(id => {
      const pr = p.teams[id] ?? {strong: [], weak: []};
      return `<button class="prof-team" data-team="${id}" style="--c:${team(id).color}"><b>${chip(id)}${esc(team(id).name)}</b>
        <span class="prof-words">${(f.words[id] ?? []).map(w => `<i>${esc(w)}</i>`).join('')}</span>
        ${pr.strong.map(s => `<span class="good">${esc(T[s].good)} <em>${ord(place(s, id))}</em></span>`).join('')}
        ${pr.weak.map(s => `<span class="bad">${esc(T[s].bad)} <em>${ord(place(s, id))}</em></span>`).join('')}
        ${!pr.strong.length && !pr.weak.length ? '<span class="muted">Middle of the field everywhere</span>' : ''}</button>`;
    }).join('');
    const rows = p.tests.filter(t => t.rank.length >= 2).map(t => `<tr title="${esc(t.say)}"><th>${esc(t.name)}</th>${t.rank.map(x => `<td>${chip(x.team)}<span class="num">${fmtTest(t, x.value)}</span></td>`).join('')}</tr>`).join('');
    el.innerHTML = `${p.trial ? `<p class="prof-trial">Trial profiling (?profile) of the drivers after ${p.round.toLocaleString()} pre-season rounds. Not saved; the season's own profiling still runs when the pre-season ends.</p>` : ''}<div class="prof-head"><h2>What the pre-season made of them</h2>
        <p class="muted">Every team's driver tested on all ${n} circuits: ${LAPS} laps alone and ${2 * GRIDS} test races on each, and the situation tests. Strong and weak points are where a team is among the best or worst three, clearly apart from the rest. Click a team for its card.</p></div>
      <div class="prof-teams">${cards}</div>
      <div class="prof-tests"><h3 class="label">Every test, best first <a class="gd-q" data-guide="profiling" href="#guide/profiling" title="In the guide">?</a> <span class="muted small">(hover a test for what it measures)</span></h3>
        <div class="prof-scroll"><table class="tbl prof-tbl">${rows}</table></div>
        ${p.tests.some(t => t.rank.length < 2) ? `<p class="muted small">No result yet for: ${p.tests.filter(t => t.rank.length < 2).map(t => esc(t.name.toLowerCase())).join(', ')}. Too few cars completed laps or drove far enough.</p>` : ''}</div>
      <div class="res-next"><button class="btn btn-primary btn-big pf-go">${p.trial ? 'Close the trial' : 'Go to the first race weekend'}</button><span class="muted small pf-count"></span><button class="link pf-stay">Stay here</button></div>`;
    el.querySelector('.pf-go').onclick = () => app.profileSeen();
    el.querySelector('.pf-stay').onclick = () => { clearInterval(timer); timer = null; el.querySelector('.pf-count').textContent = ''; el.querySelector('.pf-stay').hidden = true; };
    left = WAIT; clearInterval(timer);
    const tickDown = () => { el.querySelector('.pf-count').textContent = `on by itself in ${left} s`; if (left-- <= 0) app.profileSeen(); };
    tickDown(); timer = setInterval(tickDown, 1000);
  }
  function progress() {
    const pr = app.profiling, line = el.querySelector('.st-line');
    if (!line) return;
    line.innerHTML = pr ? `<b>Testing</b> · ${pr.done} of ${pr.total} tests done` : app.running ? '<b>Starting the tests</b>' : '<b>Paused</b> · the tests start when training resumes';
    el.querySelector('.meter i').style.width = `${pr ? 100 * pr.done / pr.total : 0}%`;
  }
  el.addEventListener('click', e => { const b = e.target.closest('[data-team]'); if (b) app.openTeam(+b.dataset.team); });
  render();
  return {update: render, destroy() { clearInterval(timer); }};
}
