// Guide pages: the drivers (what a car senses, the network, personality). The sensing and network pages put a
// team's real network in the profiling's fixed situations (shared/probe.js), so they work at any time.
import {link} from '../guide.js';
import {esc} from '../../util.js';
import {team} from '../../config.js';
import {OBS_SIZE, OBS_LABELS, N_ACT} from '../../brain.js';
import {circuitList, getTrack, shortTrackName} from '../../tracks.js';
import {SITUATIONS, situation, obsFor, decide, TRAITS} from '../../shared/probe.js';
import {GROUPS, activations} from '../../shared/sensors.js';
import {NetView} from '../../shared/netview.js';
import {DriverView} from '../../screens/driverview.js';
import {PPO} from '../../rl/ppo.js';
import {DEFAULT_GENES} from '../../setup.js';

// the teams to show: the season's (practice drivers once the weekends start), or one untrained network
function teamsOf(app) {
  const se = app.season, tt = se && (se.practice ?? se.pre);
  if (tt) return tt.teams.map(t => ({id: t.id, name: team(t.id).name, color: team(t.id).color, ppo: t.ppo, genes: t.genes}));
  return [{id: 0, name: 'An untrained network', color: '#9aa0aa', ppo: new PPO(OBS_SIZE, N_ACT, {}, 1), genes: Float32Array.from(DEFAULT_GENES)}];
}
const sel = (cls, items, on) => `<div class="seg ${cls}" role="group">${items.map(([v, t]) => `<button data-v="${esc(v)}" aria-pressed="${v === on}">${esc(t)}</button>`).join('')}</div>`;

// a situation, a team and a group lit: the driver view and the network side by side, linked
function bench(el, app, {net}) {
  const teams = teamsOf(app), circ = circuitList().map(c => c.key);
  const st = {track: 'real:monza', sit: 'entry', team: teams[0].id, hover: null, pinned: null};
  el.insertAdjacentHTML('beforeend', `<div class="gd-bench">
    <div class="gd-pick">
      <label class="label">Circuit</label><select class="gd-track">${circ.map(k => `<option value="${k}">${esc(shortTrackName(k))}</option>`).join('')}</select>
      <label class="label">Situation</label>${sel('gd-sit', SITUATIONS.filter(s => s.id !== 'brake').map(s => [s.id, s.name]), st.sit)}
      ${teams.length > 1 ? `<label class="label">Team</label><select class="gd-team">${teams.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select>` : ''}
    </div>
    <p class="gd-sitsay muted small"></p>
    <div class="gd-pair">
      <div class="dv-wrap"><canvas class="dv-track" aria-hidden="true"></canvas><canvas class="dv-see" role="img" aria-label="What the car senses in this situation"></canvas></div>
      ${net ? '<div class="tc-net-wrap"><canvas class="tc-net" role="img" aria-label="The network in this situation"></canvas><div class="tip net-tip"></div></div>' : ''}
    </div>
    <div class="dv-keys">${GROUPS.map(G => `<button data-g="${G.g}" style="--g:${G.color}">${G.name}</button>`).join('')}</div>
    <p class="gd-groupsay small"></p>
    <p class="gd-decision"></p></div>`);
  const $ = s => el.querySelector(s);
  const dv = new DriverView($('.dv-track'), $('.dv-see'), {range: 90});
  const lit = () => st.hover ?? st.pinned;
  const nv = net ? new NetView($('.tc-net'), $('.net-tip'), {lit, onGroup: (g, click) => { if (click) st.pinned = st.pinned !== g ? g : null; else st.hover = g; draw(); }}) : null;
  let cur = null;
  function compute() {
    const tr = getTrack(st.track), s = situation(tr, st.sit), t = teams.find(x => x.id === st.team);
    const o = obsFor(t.genes, s.obs), c = s.race.c;
    cur = {o, t, tr, s, cars: [{x: c.x[0], y: c.y[0], yaw: c.yaw[0], color: t.color, ghost: false, label: ''}]};
    $('.gd-sitsay').textContent = SITUATIONS.find(x => x.id === st.sit).say(s.lm) + '.';
    const [steer, pedal] = decide(t.ppo, t.genes, s.obs);
    $('.gd-decision').innerHTML = `<b>${esc(t.name)}</b> decides: steer ${Math.abs(steer) < 0.02 ? 'straight' : `${Math.round(Math.abs(steer) * 100)}% ${steer > 0 ? 'left' : 'right'}`}, ${pedal >= 0 ? `throttle ${Math.round(pedal * 100)}%` : `brake ${Math.round(-pedal * 100)}%`}.`;
    draw();
  }
  function draw() {
    if (!cur) return;
    const g = lit(), G = GROUPS.find(x => x.g === g);
    el.querySelectorAll('.dv-keys [data-g]').forEach(b => b.classList.toggle('on', b.dataset.g === g));
    $('.gd-groupsay').innerHTML = G ? `<b>${esc(G.name)}</b>: ${esc(G.say)} (${OBS_LABELS.filter(l => G.test(l)).length} inputs)` : '<span class="muted">Hover a colour, or an input of the network, to light it up in both.</span>';
    dv.draw({o: cur.o, i: 0, cars: cur.cars, race: cur.s.race, names: ['']}, g);
    if (nv) nv.draw(cur.t.ppo, activations(cur.t.ppo, cur.o));
  }
  $('.gd-track').value = st.track;
  $('.gd-track').onchange = e => { st.track = e.target.value; compute(); };
  $('.gd-team')?.addEventListener('change', e => { st.team = +e.target.value; compute(); });
  $('.gd-sit').onclick = e => { const b = e.target.closest('button'); if (!b) return; st.sit = b.dataset.v; el.querySelectorAll('.gd-sit button').forEach(x => x.setAttribute('aria-pressed', x === b)); compute(); };
  const keys = $('.dv-keys');
  keys.addEventListener('pointerover', e => { st.hover = e.target.closest('[data-g]')?.dataset.g ?? null; draw(); });
  keys.addEventListener('pointerleave', () => { st.hover = null; draw(); });
  keys.addEventListener('click', e => { const g = e.target.closest('[data-g]')?.dataset.g; st.pinned = g && st.pinned !== g ? g : null; draw(); });
  const ro = new ResizeObserver(() => draw()); ro.observe($('.dv-wrap'));
  compute();
  return {destroy() { ro.disconnect(); }};
}

export const pages = {
  sensing(el, {app}) {
    el.innerHTML = `
      <p>A driver does not see a picture. Ten times a second it is given ${OBS_SIZE} numbers about the car and what is around it,
      and answers with two: steering and pedal. Every number belongs to one of these groups (one colour each, here, in the
      ${link('network', 'network')} and in the team card):</p>
      <ul class="gd-groups">${GROUPS.map(G => `<li><i style="background:${G.color}"></i><b>${esc(G.name)}</b> <span class="muted">(${OBS_LABELS.filter(l => G.test(l)).length})</span><br>${esc(G.say)}</li>`).join('')}</ul>
      <p>Below, a car placed in one of the ${link('profiling', 'profiling')}'s situations, drawn nose up as in the team card: every line
      is decoded from its own inputs, so it is the track as the network knows it. Tyres and damage have no place on the
      track: the team card shows them on its drawing of the car.</p>`;
    return bench(el, app, {net: false});
  },

  network(el, {app}) {
    el.innerHTML = `
      <p>The driver is a small neural network: ${OBS_SIZE} inputs, two layers of 32 neurons, two outputs. Each neuron adds up the
      neurons before it, each times a weight, and squashes the sum between −1 and 1. The weights, about ${(OBS_SIZE * 32 + 32 * 32 + 64 + 66).toLocaleString()}
      numbers, are the driver: random at first, nudged after every training round (${link('learning', 'how')}).</p>
      <p>The outputs are the <b>steering</b> (−1 full right, 1 full left) and the <b>pedal</b> (1 full throttle, −1 full brake;
      braking held at a standstill selects reverse). Steering is not instant: the wheels turn at a limited rate, and changing
      the request costs a little reward, so drivers learn to steer smoothly.</p>
      <p>Below, a team's real network in a fixed situation. Blue connections push a neuron up, orange push it down; hover a
      neuron to see what feeds it, or a group of inputs to light it in the drawing too.</p>`;
    return bench(el, app, {net: true});
  },

  personality(el, {app}) {
    el.innerHTML = `
      <p>Nobody writes a team's style. It is measured: every team's network is put in exactly the same situations, and what
      it decides is compared with the rest of the field. A team gets a word where it stands far from the others (at least 0.8
      standard deviations); otherwise it is an all-rounder. Teams that have not completed a lap yet are "still learning to drive".</p>
      <table class="tbl gd-tbl"><tr><th>Trait</th><th>The two ends</th><th>How it is measured</th></tr>
        ${TRAITS.map(T => `<tr><td>${esc(T.name)}</td><td>${T.words.map(esc).join(' · ')}</td><td>${esc(T.say)}</td></tr>`).join('')}</table>
      <p>During the pre-season the traits are measured on two or three circuits each round and smoothed. After the
      ${link('profiling', 'profiling')} they come from all circuits at once, and the profiling adds what the driver actually does on
      track: speed in each kind of corner, consistency, overtakes, contact.</p>
`;
  },
};
