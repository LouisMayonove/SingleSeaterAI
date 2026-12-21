// A race as a broadcast: the race is fully determined by its spec (rl/weekend.js), so the page re-simulates
// it from the lights with RaceRunner, with the timing tower, play / pause, a timeline to seek, speed and the
// race's messages. onFinish() is called once when the flag falls (or Skip to result is pressed).
//
//   const b = new Broadcast(el, spec, track, result, {title, sub, onFinish});   b.destroy();

import {TrackView, TrackFx} from '../render.js';
import {Airflow} from './airflow.js';
import {team} from '../config.js';
import {esc} from '../util.js';
import {RaceRunner} from '../rl/weekend.js';
import {fmtLap} from '../rl/report.js';

const STEP = 0.05, SLICE = 400;
const code = t => team(t).name.slice(0, 3).toUpperCase();
const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const KIND = {overtake: 'Overtake', contact: 'Contact', penalty: 'Penalty', retire: 'Retired', fastestLap: 'Fastest lap', finish: 'Finish'};
const ICON = {
  play: '<svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1l9 5-9 5z" fill="currentColor"/></svg>',
  pause: '<svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="3.5" height="10" fill="currentColor"/><rect x="7.5" y="1" width="3.5" height="10" fill="currentColor"/></svg>',
};
function say(e) {
  const c = team(e.car).name, o = e.other != null ? team(e.other).name : '';
  switch (e.type) {
    case 'overtake': return `${c} passes ${o} for P${e.detail}`;
    case 'contact': return `${c} and ${o} touch`;
    case 'penalty': return `${c}: ${e.detail} s penalty for causing a collision`;
    case 'retire': return `${c} retires (${e.reason === 'stuck' ? 'stuck' : 'damage'})`;
    case 'fastestLap': return `${c} sets the fastest lap, ${fmtLap(e.detail)}`;
    case 'finish': return `Chequered flag: ${c} wins`;
    default: return `${c}: ${e.type}`;
  }
}

export class Broadcast {
  constructor(el, spec, track, result, {title = '', sub = '', onFinish = null, onPick = null} = {}) {
    Object.assign(this, {el, spec, track, res: result, onFinish, onPick, playing: true, speed: 2, acc: 0, prev: null, seekTo: null,
      focus: -1, last: 0, boardAt: 0, nEvents: -1, finished: false, alive: true});
    el.innerHTML = `
      <div class="bc">
        <div class="live bc-stage"><canvas class="live-canvas"></canvas>
          <div class="tower"><div class="tower-head"><b>${esc(title)}</b><span class="bc-lap"></span></div><ol class="tw-rows"></ol></div></div>
        <div class="bc-ctrl">
          <button class="btn btn-icon bc-play" aria-label="Pause"></button>
          <input class="bc-scrub" type="range" min="0" step="1" aria-label="Race time">
          <span class="bc-clock num"></span>
          <div class="seg" role="group" aria-label="Speed">${[1, 2, 5, 10].map(s => `<button data-speed="${s}" aria-pressed="${s === 2}">${s}×</button>`).join('')}</div>
          <button class="btn bc-skip">Skip to result</button>
        </div>
        <aside class="bc-side"><p class="muted small">${esc(sub)}</p><h2 class="label">Race messages</h2><ol class="bc-feed"></ol></aside>
      </div>`;
    this.q = s => el.querySelector(s);
    this.fx = new TrackFx();
    this.view = new TrackView(this.q('canvas'));
    this.view.fx = this.fx; this.view.enablePanZoom();
    this.air = new Airflow(); this.view.underlay = this.air.draw;   // slipstream and dirty air ribbons
    this.view.onDetach = () => { this.focus = -1; };
    this.view.setTrack(track);
    this.view.onTap = (x, y, px) => {
      const c = this.rr.race.c; let best = -1, bd = (24 / px) ** 2;
      for (let i = 0; i < c.n; i++) { const d = (c.x[i] - x) ** 2 + (c.y[i] - y) ** 2; if (d < bd) { bd = d; best = i; } }
      this.follow(best === this.focus ? -1 : best);
    };
    this.q('.bc-scrub').max = Math.round(result.duration * 10);
    this.q('.bc-play').onclick = () => { if (this.rr.done) this.restart(); this.playing = !this.playing; this.boardAt = 0; };
    this.q('.bc-scrub').oninput = e => { this.seek(+e.target.value / 10); };
    this.q('.bc-skip').onclick = () => { this.seek(result.duration); this.playing = false; this.finish(); };
    for (const b of el.querySelectorAll('[data-speed]')) b.onclick = () => {
      this.speed = +b.dataset.speed;
      el.querySelectorAll('[data-speed]').forEach(x => x.setAttribute('aria-pressed', x === b));
    };
    this.q('.tw-rows').onclick = e => { const li = e.target.closest('li[data-i]'); if (li) this.follow(+li.dataset.i === this.focus ? -1 : +li.dataset.i); };
    this.q('.bc-feed').onclick = e => { const b = e.target.closest('button[data-t]'); if (b) { this.seek(+b.dataset.t - 3); this.playing = true; } };
    this.restart();
    this.tick = this.tick.bind(this);
    requestAnimationFrame(this.tick);
  }
  destroy() { this.alive = false; }

  follow(i) {
    this.focus = i; this.view.view = null; this.view.mode = i >= 0 ? 'follow' : 'fit'; this.view.cam = null; this.boardAt = 0;
    if (i >= 0) this.onPick?.(this.rr.teams[i], this.brainOf(i));
  }
  // the network and inputs of car i now, for the team card
  brainOf(i) {
    return () => {
      const d = this.rr.drive, n = this.rr.race.n, L = d.obs.length / n, c = this.rr.race.c;
      return {ppo: d.drivers[i], obs: d.obs.subarray(i * L, (i + 1) * L), car: {c, i}, view: {i, cars: this.cars, race: this.rr.race, names: this.rr.teams.map(t => team(t).name), fx: this.fx},
        state: c.dnf[i] ? 'Out of the run' : this.rr.race.finished[i] ? 'Finished' : this.rr.race.stopped?.[i] ? 'Stopped: no progress for a few seconds' : null};
    };
  }
  restart() { this.rr = new RaceRunner(this.spec, this.track); this.fx.clear(); this.prev = null; this.acc = 0; this.nEvents = -1; this.boardAt = 0; }
  seek(t) {
    t = Math.max(0, Math.min(this.res.duration, t));
    if (t < this.rr.race.t) this.restart();
    this.seekTo = t;
  }
  finish() { if (this.finished) return; this.finished = true; this.onFinish?.(); }

  tick(t) {
    if (!this.alive) return;
    const dt = Math.min(0.1, (t - this.last) / 1000 || 0); this.last = t;
    const rr = this.rr, r = rr.race;
    if (this.seekTo !== null) {
      for (let s = 0; s < SLICE && r.t < this.seekTo && !rr.done; s++) rr.step();
      this.prev = null; this.fx.clear();
      if (r.t >= this.seekTo || rr.done) this.seekTo = null;
    } else if (this.playing && !rr.done) {
      this.acc += dt * this.speed;
      let n = 0;
      while (this.acc >= STEP && !rr.done && n++ < 400) {
        const c = r.c;
        this.prev = {x: Float64Array.from(c.x), y: Float64Array.from(c.y), yaw: Float64Array.from(c.yaw)};
        rr.step(); this.fx.step(r); this.acc -= STEP;
      }
    }
    if (rr.done && this.playing) { this.playing = false; this.boardAt = 0; this.finish(); }
    this.draw(t);
    requestAnimationFrame(this.tick);
  }

  draw(t) {
    const r = this.rr.race, c = r.c, a = this.prev ? Math.min(1, this.acc / STEP) : 1, order = r.order(0), p = this.prev;
    const top = new Set(order.slice(0, 3));
    this.fx.now = r.t - (1 - a) * STEP;
    const cars = Array.from({length: c.n}, (_, i) => {
      let x = c.x[i], y = c.y[i], yaw = c.yaw[i];
      if (p && c.active[i]) {
        x = p.x[i] + (x - p.x[i]) * a; y = p.y[i] + (y - p.y[i]) * a;
        let d = yaw - p.yaw[i]; d = Math.atan2(Math.sin(d), Math.cos(d)); yaw = p.yaw[i] + d * a;
      }
      const labelled = this.view.mode === 'follow' || top.has(i) || i === this.focus;
      return {x, y, yaw, color: team(this.rr.teams[i]).color, out: c.dnf[i] || r.finished[i], label: labelled ? code(this.rr.teams[i]) : ''};
    });
    this.view.insetLeft = this.el.clientWidth > 600 ? this.q('.tower').offsetWidth + 12 : 0;
    this.cars = cars;
    this.air.update(r.c, cars);
    this.view.draw(cars, {focus: this.focus >= 0 ? this.focus : order[0], note: ''});
    if (t - this.boardAt > 250 || this.seekTo !== null) { this.boardAt = t; this.board(order); }
  }

  board(order) {
    const rr = this.rr, r = rr.race, laps = this.spec.laps, lap = Math.min(laps, r.laps[order[0]] + 1);
    this.q('.bc-lap').textContent = rr.done ? 'Finished' : `Lap ${lap} of ${laps}`;
    this.q('.bc-clock').textContent = this.seekTo !== null ? 'Seeking…' : `${clock(r.t)} / ${clock(this.res.duration)}`;
    this.q('.bc-play').innerHTML = this.playing ? ICON.pause : ICON.play;
    this.q('.bc-play').setAttribute('aria-label', this.playing ? 'Pause' : 'Play');
    if (document.activeElement !== this.q('.bc-scrub')) this.q('.bc-scrub').value = Math.round(r.t * 10);
    const fl = rr.fastest.car, s1 = v => v == null ? '' : `+${v.toFixed(1)}`;
    this.q('.tw-rows').innerHTML = rr.timing().map((x, k) => {
      const i = x.car, out = x.status === 'retired', fin = x.status === 'finished';
      const v = out ? 'Out' : k === 0 ? (fin ? 'Winner' : 'Leader') : s1(x.interval);
      return `<li data-i="${i}" class="${i === this.focus ? 'on' : ''}${out ? ' out' : ''}"><span class="pos">${x.pos}</span><i style="background:${team(x.team).color}"></i>`
        + `<span class="nm">${team(x.team).name}${r.penalty[i] ? ` <small class="pen">+${r.penalty[i]}s</small>` : ''}${i === fl ? ' <small class="fl">FL</small>' : ''}${(s => s ? ` <small class="air ${s}">${s === 'tow' ? 'tow' : 'dirty air'}</small>` : '')(this.air.state(i))}</span><span class="v">${v}</span></li>`;
    }).join('');
    const ev = rr.events();
    if (ev.length !== this.nEvents) {
      this.nEvents = ev.length;
      this.q('.bc-feed').innerHTML = ev.length ? ev.slice().reverse().map(e =>
        `<li><button data-t="${e.t}"><span class="num">${clock(e.t)}</span><b class="k-${e.type}">${KIND[e.type] ?? e.type}</b><span>${esc(say(e))}</span></button></li>`).join('')
        : '<li class="muted">Lights out. The race\'s messages appear here.</li>';
    }
  }
}
