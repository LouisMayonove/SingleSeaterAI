// Teams (an Explore page, docs/ui.md): every team's discovered personality, and its driver compared with the
// others in exactly the same situation: what each network decides there and how its neurons fire.
// The traits come from tabs/probe.js and are recomputed when the page is shown or a round ends.
import {SITUATIONS, TRAITS, situation, decide, obsFor} from '../shared/probe.js';
import {activations, sayOutputs} from '../shared/sensors.js';
import {drawLayers, setBar, chips} from './brainpanel.js';
import {TrackView} from '../render.js';
import {team} from '../config.js';
import {esc} from '../util.js';

const fmt = (T, v) => T.unit === 'm' ? `${Math.round(v)} m` : `${Math.round(v)}%`;

export function init(root, ctx) {
  const q = s => root.querySelector(s);
  let sit = 'brake', trackAt = 0, visible = false, seenRound = -1, view = null;
  const tracks = () => ctx.probeTracks();

  q('.tm-sits').innerHTML = SITUATIONS.map(S => `<button data-sit="${S.id}" aria-pressed="${S.id === sit}">${esc(S.name)}</button>`).join('');
  q('.tm-sits').onclick = e => { const b = e.target.closest('[data-sit]'); if (b) { sit = b.dataset.sit; paintCompare(); } };
  q('.tm-tracks').onchange = e => { trackAt = +e.target.value; paintCompare(); };
  q('.tm-defs').innerHTML = TRAITS.map(T => `<dt>${esc(T.name)}</dt><dd>${esc(T.say)}. High: “${esc(T.words[0])}”, low: “${esc(T.words[1])}”.</dd>`).join('');

  function paintCards(f) {
    const t = ctx.trainer, since = ctx.season.ui.traitSince ?? {};
    q('.tm-meta').textContent = `Measured on round ${t.round.toLocaleString()}'s drivers`;
    q('.tm-grid').innerHTML = t.teams.map(tm => {
      const z = f.z[tm.id], s = since[tm.id];
      return `<article class="tm-card card" style="--team:${team(tm.id).color}">
        <header><span class="tbar"></span><h2>${esc(team(tm.id).name)}</h2>${s && tm.firstLap ? `<span class="label">Since round ${(s.round + 1).toLocaleString()}</span>` : ''}</header>
        <div class="tm-traits">${chips(f.words[tm.id])}</div>
        <dl class="tm-bars">${TRAITS.map(T => {
          const v = Math.max(-2, Math.min(2, z[T.id] ?? 0));
          return `<dt title="${esc(T.say)}">${esc(T.name)}</dt><dd><i class="zbar"><b style="${v < 0 ? `right:50%;width:${25 * -v}%` : `left:50%;width:${25 * v}%`}"></b></i><span class="num">${fmt(T, f.values[tm.id][T.id])}</span></dd>`;
        }).join('')}</dl>
      </article>`;
    }).join('');
  }

  function paintCompare() {
    const t = ctx.trainer, keys = tracks(), tr = ctx.getTrack(keys[trackAt] ?? keys[0]), S = SITUATIONS.find(x => x.id === sit);
    for (const b of root.querySelectorAll('[data-sit]')) b.setAttribute('aria-pressed', b.dataset.sit === sit);
    const st = situation(tr, sit);
    q('.tm-say').innerHTML = `<b>${esc(S.name)} · ${esc(ctx.trackName(tr.key))}</b>${esc(S.say(st.lm))}. Every team's driver sees exactly this, with its own car setup.`;
    // the situation drawn: the car where it is placed, close up
    view ??= new TrackView(q('.tm-sit-cv'));
    view.setTrack(tr);
    const c = st.race.c;
    view.mode = 'follow'; view.cam = null; view.zoom = 6;
    view.draw([{x: c.x[0], y: c.y[0], yaw: c.yaw[0], color: '#f2f2f4', label: ''}], {focus: 0});
    q('.tm-rows').innerHTML = t.teams.map(tm => `<div class="tm-row" data-t="${tm.id}">
      <span class="who"><span class="tbar" style="background:${team(tm.id).color}"></span>${esc(team(tm.id).name)}</span>
      <canvas class="tm-net" aria-hidden="true"></canvas>
      <span class="tm-out"><span class="label">Steer</span><i class="bp-bar"><b></b></i><span class="label">Pedal</span><i class="bp-bar"><b></b></i></span>
      <span class="tm-say-out"></span></div>`).join('');
    t.teams.forEach((tm, k) => {
      const row = q('.tm-rows').children[k], o = obsFor(tm.genes, st.obs), acts = activations(tm.ppo, o), out = decide(tm.ppo, tm.genes, st.obs);
      drawLayers(row.querySelector('canvas'), acts, {rows: 8, labels: false});
      const bars = row.querySelectorAll('.bp-bar');
      setBar(bars[0], -out[0]); setBar(bars[1], out[1]);
      row.querySelector('.tm-say-out').textContent = sayOutputs(out);
    });
  }

  function paint() {
    const f = ctx.traits();
    if (!f) return;
    seenRound = ctx.trainer.round;
    paintCards(f);
    paintCompare();
  }

  return {
    show() {
      visible = true;
      const sel = q('.tm-tracks');
      if (!sel.options.length) sel.innerHTML = tracks().map((k, i) => `<option value="${i}">${esc(ctx.trackName(k))}</option>`).join('');
      requestAnimationFrame(paint);                    // after the page is visible, so the canvases have their size
    },
    hide() { visible = false; },
    refresh() { if (visible && ctx.trainer.round !== seenRound) paint(); },
  };
}
