// Guide page: the "what if" sandbox. A team's current driver drives a car the user changes (wings, compound, tyre
// wear and temperature, damage) next to a ghost of itself in the unchanged car, both alone on the circuit. It
// runs here on the page, on copies of the drivers: nothing here reaches training or the season.
import {link} from '../guide.js';
import {esc} from '../../util.js';
import {team, COMPOUNDS} from '../../config.js';
import {circuitList, getTrack, shortTrackName} from '../../tracks.js';
import {Race} from '../../race.js';
import {timedRunConfig, DrivenRace} from '../../rl/rollout.js';
import {driverFrom, driverState} from '../../rl/pack.js';
import {TrackView} from '../../render.js';
import {fmtLap} from '../../rl/report.js';

const STEP = 0.05, LAPS = 3;
const KNOBS = [
  ['fw', 'Front wing', 0, 100, '%'], ['rw', 'Rear wing', 0, 100, '%'], ['wear', 'Tyre wear', 0, 100, '%'],
  ['temp', 'Tyre temperature at the start', 30, 150, ' °C'], ['wing', 'Front wing damage', 0, 100, '%'],
  ['floor', 'Floor damage', 0, 100, '%'], ['susp', 'Suspension damage', 0, 95, '%'],
];

export const pages = {
  sandbox(el, {app}) {
    const se = app.season, tt = se && (se.practice ?? se.pre);
    el.innerHTML = `
      <p>Change a car and watch its driver cope. The driver is the team's current network, unchanged: it was trained on its own
      car with fresh-ish tyres, so changes it never met show what it really learnt. A ghost of the same driver in the unchanged
      car runs alongside (they cannot touch), so the gap is the cost of the change. Nothing here reaches training or the season.</p>
      ${tt ? '' : '<p class="gd-box">The sandbox needs drivers: start a season first, and come back once they can get round (after the first laps of the pre-season).</p>'}`;
    if (!tt) return;
    const circ = circuitList().map(c => c.key);
    el.insertAdjacentHTML('beforeend', `<div class="sb">
      <div class="sb-ctrl">
        <label class="label">Circuit</label><select class="sb-track">${circ.map(k => `<option value="${k}">${esc(shortTrackName(k))}</option>`).join('')}</select>
        <label class="label">Team</label><select class="sb-team">${tt.teams.map(t => `<option value="${t.id}">${esc(team(t.id).name)}</option>`).join('')}</select>
        <label class="label">Compound</label><div class="seg sb-cmp">${COMPOUNDS.map((c, k) => `<button data-k="${k}">${c.name}</button>`).join('')}</div>
        ${KNOBS.map(([k, name, lo, hi, u]) => `<label class="sb-knob">${name} <input type="range" min="${lo}" max="${hi}" data-k="${k}"><output data-u="${u}"></output></label>`).join('')}
        <div class="sb-btns"><button class="btn btn-primary sb-go">Restart with these</button><button class="btn sb-reset">Reset the car</button></div>
        <div class="seg sb-speed" role="group" aria-label="Speed">${[1, 2, 5, 10].map(s => `<button data-s="${s}" aria-pressed="${s === 2}">${s}×</button>`).join('')}</div>
      </div>
      <div class="sb-view"><canvas></canvas><div class="sb-read"></div></div></div>
      <p class="muted small">The wings are part of what the driver senses (its setup inputs), so changing them also changes what it is told about its car, as it
      would in real life. See ${link('car', 'the car and its setup')}, ${link('tyres', 'tyres')} and ${link('damage', 'damage')} for what each change does.</p>`);
    const $ = s => el.querySelector(s), knobs = [...el.querySelectorAll('.sb-knob input')];
    const view = new TrackView($('.sb-view canvas'));
    view.mode = 'follow'; view.enablePanZoom?.();
    let st = {track: se.weekend?.track ?? 'real:monza', team: tt.teams[0].id, cmp: 1}, sim = null, speed = 2, raf = 0, last = 0, lastRead = 0, alive = true;
    $('.sb-track').value = st.track;
    const teamOf = () => tt.teams.find(t => t.id === st.team);
    function resetKnobs() {
      const g = teamOf().genes, v = {fw: Math.round(g[0] * 100), rw: Math.round(g[1] * 100), wear: 0, temp: 85, wing: 0, floor: 0, susp: 0};
      for (const i of knobs) i.value = v[i.dataset.k];
      st.cmp = 1; paintKnobs();
    }
    function paintKnobs() {
      for (const i of knobs) i.nextElementSibling.textContent = i.value + i.nextElementSibling.dataset.u;
      el.querySelectorAll('.sb-cmp button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.k === st.cmp));
    }
    function start() {
      const t = teamOf(), tr = getTrack(st.track), K = Object.fromEntries(knobs.map(i => [i.dataset.k, +i.value]));
      const genes = Float32Array.from(t.genes), mine = Float32Array.from(t.genes);
      mine[0] = K.fw / 100; mine[1] = K.rw / 100;
      const race = new Race(tr, 2, 1, timedRunConfig({laps: LAPS, timeCap: 200 * LAPS, damage: 1, tyreWear: 0, stuckTimeout: 8}), {genes: [mine, genes], seed: 1});
      const c = race.c, d = driverFrom(driverState(t.ppo));
      c.compound[0] = st.cmp; c.wearF[0] = c.wearR[0] = K.wear / 100; c.tempF[0] = c.tempR[0] = K.temp;
      c.dmgWing[0] = K.wing / 100; c.dmgFloor[0] = K.floor / 100; c.dmgSusp[0] = K.susp / 100;
      if (view.track !== tr) view.setTrack(tr);
      sim = {race, drive: new DrivenRace(race, [d, driverFrom(driverState(t.ppo))], 2), acc: 0, done: false, name: team(t.id).name, color: team(t.id).color};
    }
    function frame(now) {
      if (!alive) return;
      const dt = Math.min(0.1, (now - last) / 1000 || 0); last = now;
      const s = sim, r = s.race, c = r.c;
      if (!s.done) { s.acc += dt * speed; let n = 0; while (s.acc >= STEP && !s.done && n++ < 400) { s.done = s.drive.step(); s.acc -= STEP; } }
      view.draw([0, 1].map(i => ({x: c.x[i], y: c.y[i], yaw: c.yaw[i], color: s.color, ghost: i === 1, out: !!(c.dnf[i] || r.stopped[i]), label: i ? 'Ghost' : s.name})), {focus: 0, note: ''});
      if (now - lastRead > 150) { lastRead = now; read(s); }
      raf = requestAnimationFrame(frame);
    }
    const lapsOf = (s, i) => s.drive.lapTimes(i, LAPS);
    function read(s) {
      const r = s.race, c = r.c, gap = r.progress[1] - r.progress[0], v = Math.max(5, Math.hypot(c.vx[1], c.vy[1]));
      const state = i => c.dnf[i] ? 'Retired' : r.stuck[i] ? 'Stuck' : r.finished[i] ? 'Finished' : `lap ${Math.min(LAPS, r.laps[i] + 1)} of ${LAPS}`;
      const best = i => { const l = lapsOf(s, i); return l.length ? fmtLap(Math.min(...l)) : '–'; };
      $('.sb-read').innerHTML = `<div><b>Changed car</b> · ${state(0)} · best ${best(0)} · ${Math.round(Math.hypot(c.vx[0], c.vy[0]) * 3.6)} km/h · tyres ${Math.round(c.tempF[0])} °C</div>
        <div class="muted"><b>Ghost</b> · ${state(1)} · best ${best(1)} · ${Math.round(v * 3.6)} km/h</div>
        <div>${Math.abs(gap) < 1 ? 'Level with the ghost' : `${Math.abs(gap).toFixed(0)} m ${gap > 0 ? 'behind' : 'ahead of'} the ghost (about ${(Math.abs(gap) / v).toFixed(1)} s)`}</div>`;
    }
    $('.sb-track').onchange = e => { st.track = e.target.value; start(); };
    $('.sb-team').onchange = e => { st.team = +e.target.value; resetKnobs(); start(); };
    $('.sb-cmp').onclick = e => { const b = e.target.closest('button'); if (b) { st.cmp = +b.dataset.k; paintKnobs(); } };
    el.querySelector('.sb-ctrl').addEventListener('input', paintKnobs);
    $('.sb-go').onclick = start;
    $('.sb-reset').onclick = () => { resetKnobs(); start(); };
    $('.sb-speed').onclick = e => { const b = e.target.closest('button'); if (!b) return; speed = +b.dataset.s; el.querySelectorAll('.sb-speed button').forEach(x => x.setAttribute('aria-pressed', x === b)); };
    resetKnobs(); start(); raf = requestAnimationFrame(frame);
    return {destroy() { alive = false; cancelAnimationFrame(raf); }};
  },
};
