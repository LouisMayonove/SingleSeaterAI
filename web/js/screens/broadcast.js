// A race as a broadcast: the race is fully determined by its spec (rl/weekend.js), so the page re-simulates
// it from the lights with RaceRunner, with the timing tower, play / pause, a timeline to seek, speed and the
// race's messages. onFinish() is called once when the flag falls (or Skip to result is pressed).
//
//   const b = new Broadcast(el, spec, track, result, {title, sub, onFinish});   b.destroy();

import {TrackView, TrackFx} from '../render.js';
import {team} from '../config.js';
import {esc} from '../util.js';
import {RaceRunner} from '../rl/weekend.js';
import {fmtLap} from '../rl/report.js';
import {Timer, Tower, code as tcode, fmtT, timeCell, chip, tyreCell, damageCell} from './timing.js';

const STEP = 0.05, SLICE = 400;
const code = tcode;
const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const KIND = {overtake: 'Overtake', contact: 'Contact', penalty: 'Penalty', retire: 'Retired', fastestLap: 'Fastest lap', finish: 'Finish'};
const ICON = {
  play: '<svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1l9 5-9 5z" fill="currentColor"/></svg>',
  pause: '<svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="3.5" height="10" fill="currentColor"/><rect x="7.5" y="1" width="3.5" height="10" fill="currentColor"/></svg>',
};
const PENALTY = {collision: 'causing a collision', cut: 'gaining time off the track', limits: 'track limits', pass: 'passing off the track'};
function say(e) {
  const c = team(e.car).name, o = e.other != null ? team(e.other).name : '';
  switch (e.type) {
    case 'overtake': return `${c} passes ${o} for P${e.detail}`;
    case 'contact': return `${c} and ${o} touch`;
    case 'penalty': return `${c}: ${e.detail} s penalty for ${PENALTY[e.reason] ?? PENALTY.collision}`;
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
          <div class="tower"></div></div>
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
    this.title = title; this.showGap = false;
    this.tower = new Tower(this.q('.tower'), {onPick: i => this.follow(i === this.focus ? -1 : i), onHead: k => { if (k === 'int') { this.showGap = !this.showGap; this.boardAt = 0; } }});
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
  restart() { this.rr = new RaceRunner(this.spec, this.track); this.timer = new Timer(this.rr.race); this.hist = Array.from({length: this.rr.race.n}, () => []); this.fx.clear(); this.prev = null; this.acc = 0; this.nEvents = -1; this.boardAt = 0; }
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
      for (let s = 0; s < SLICE && r.t < this.seekTo && !rr.done; s++) { rr.step(); this.timer.step(); }
      this.prev = null; this.fx.clear();
      if (r.t >= this.seekTo || rr.done) this.seekTo = null;
    } else if (this.playing && !rr.done) {
      this.acc += dt * this.speed;
      let n = 0;
      while (this.acc >= STEP && !rr.done && n++ < 400) {
        const c = r.c;
        this.prev = {x: Float64Array.from(c.x), y: Float64Array.from(c.y), yaw: Float64Array.from(c.yaw)};
        rr.step(); this.timer.step(); this.fx.step(r); this.acc -= STEP;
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
    this.view.draw(cars, {focus: this.focus >= 0 ? this.focus : order[0], note: ''});
    if (t - this.boardAt > 250 || this.seekTo !== null) { this.boardAt = t; this.board(order); }
  }

  // the race tower (timing.js): interval to the car ahead (click its heading for the gap to the leader), places
  // gained, tyres; [>] adds lap and sector times, stops, penalties, the gap's trend, air, overtakes, damage
  towerRows() {
    const rr = this.rr, r = rr.race, c = r.c, tm = this.timer, fl = rr.fastest.car;
    const fastest = Math.min(...Array.from(r.bestLap).filter(Number.isFinite));
    const ovt = new Map();
    for (const e of rr.events()) if (e.type === 'overtake') ovt.set(e.car, (ovt.get(e.car) ?? 0) + 1);
    const timing = rr.timing(), t = r.t, gapOf = x => x.gap, intOf = x => x.interval;
    const main = this.showGap ? gapOf : intOf, other = this.showGap ? intOf : gapOf;
    const sec = v => v == null ? '' : `+${v.toFixed(1)}`;
    const cols = [
      {k: 'pos', label: '', w: 18, narrow: true, cls: 'pos'}, {k: 'bar', label: '', w: 4, narrow: true, cls: 'tw-bar'},
      {k: 'gain', label: '', w: 24, narrow: true, cls: 'gain'}, {k: 'code', label: '', w: 34, narrow: true, cls: 'code'},
      {k: 'int', label: this.showGap ? 'Leader ⇄' : 'Interval ⇄', w: 58, narrow: true, cls: 'num', click: true, title: 'Click: interval to the car ahead, or gap to the leader'},
      {k: 'tyre', label: 'Tyre', w: 50, narrow: true}, {k: 'st', label: '', w: 40, narrow: true},
      {k: 'other', label: this.showGap ? 'Interval' : 'Leader', w: 50, cls: 'num'},
      {k: 'last', label: 'Last', w: 64, cls: 'num'}, {k: 'best', label: 'Best', w: 64, cls: 'num'},
      {k: 's1', label: 'S1', w: 38, cls: 'num'}, {k: 's2', label: 'S2', w: 38, cls: 'num'}, {k: 's3', label: 'S3', w: 38, cls: 'num'},
      {k: 'trend', label: 'Trend', w: 46, cls: 'num', title: 'Interval to the car ahead now, against 20 s ago: ▼ closing, ▲ dropping back'},
      {k: 'pits', label: 'Pits', w: 30, cls: 'num'}, {k: 'pen', label: 'Pen', w: 34, cls: 'num'},
      {k: 'air', label: 'Air', w: 50, title: 'In the slipstream (less drag) or the dirty air (less grip) of the car ahead'},
      {k: 'ovt', label: 'Passes', w: 42, cls: 'num', title: 'Overtakes made'}, {k: 'dmg', label: 'Damage', w: 72}, {k: 'top', label: 'Top', w: 36, cls: 'num', title: 'Top speed, km/h'},
    ];
    const rows = timing.map((x, k) => {
      const i = x.car, out = x.status === 'retired', fin = x.status === 'finished', h = this.hist[i];
      if (!out && x.interval != null && (!h.length || t - h.at(-1)[0] > 1)) { h.push([t, x.interval]); while (h.length > 40) h.shift(); }
      const old = h.find(p => p[0] >= t - 20), d = old && x.interval != null && t - old[0] > 8 ? x.interval - old[1] : 0;
      const gained = i + 1 - x.pos, iv = main(x);
      return {i, color: team(x.team).color, out, cells: {pos: x.pos, code: tcode(x.team),
        gain: out || !gained ? '' : `<span class="${gained > 0 ? 'up' : 'down'}">${gained > 0 ? '▲' : '▼'}${Math.abs(gained)}</span>`,
        int: out ? '' : k === 0 ? `<span class="t-lead">${fin ? 'Winner' : 'Leader'}</span>` : iv == null ? '' : `<span class="${!this.showGap && iv < 1 ? 't-range' : ''}">${sec(iv)}</span>`,
        tyre: out ? '' : tyreCell(c, i),
        st: out ? chip('DNF', 'bad') : r.inPit[i] ? chip('PIT', 'warn') : fin ? chip('FIN') : i === fl ? chip('FL', 'fl') : '',
        other: k === 0 || out ? '' : sec(other(x)), last: timeCell(r.lastLap[i], fastest, r.bestLap[i]), best: timeCell(r.bestLap[i], fastest, r.bestLap[i]),
        ...Object.fromEntries(tm.sectorCells(i).map((v, j) => [`s${j + 1}`, v])),
        trend: Math.abs(d) < 0.1 || k === 0 || out ? '' : `<span class="${d < 0 ? 'up' : 'down'}">${d < 0 ? '▼' : '▲'}${Math.abs(d).toFixed(1)}</span>`,
        pits: r.nStops[i] || '', pen: r.penalty[i] ? `<span class="t-warn">+${r.penalty[i]}s</span>` : '',
        air: out ? '' : c.slip[i] > 0.1 ? chip('TOW', 'tow') : c.wake[i] > 0.1 ? chip('DIRTY', 'dirty') : '',
        ovt: ovt.get(x.team) || '', dmg: out ? '' : damageCell(c, i), top: Math.round(tm.top[i] * 3.6)}};
    });
    return [cols, rows];
  }

  board(order) {
    const rr = this.rr, r = rr.race, laps = this.spec.laps, lap = Math.min(laps, r.laps[order[0]] + 1);
    this.tower.head(this.title, rr.done ? 'Finished' : `Lap ${lap} of ${laps}`);
    this.q('.bc-clock').textContent = this.seekTo !== null ? 'Seeking…' : `${clock(r.t)} / ${clock(this.res.duration)}`;
    this.q('.bc-play').innerHTML = this.playing ? ICON.pause : ICON.play;
    this.q('.bc-play').setAttribute('aria-label', this.playing ? 'Pause' : 'Play');
    if (document.activeElement !== this.q('.bc-scrub')) this.q('.bc-scrub').value = Math.round(r.t * 10);
    this.tower.render(...this.towerRows(), this.focus);
    const ev = rr.events();
    if (ev.length !== this.nEvents) {
      this.nEvents = ev.length;
      this.q('.bc-feed').innerHTML = ev.length ? ev.slice().reverse().map(e =>
        `<li><button data-t="${e.t}"><span class="num">${clock(e.t)}</span><b class="k-${e.type}">${KIND[e.type] ?? e.type}</b><span>${esc(say(e))}</span></button></li>`).join('')
        : '<li class="muted">Lights out. The race\'s messages appear here.</li>';
    }
  }
}
