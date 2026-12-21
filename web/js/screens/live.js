// The live track, shared by the pre-season and practice screens: every team's latest timed run, replayed in
// the page from the trainer's current networks (alone on track, no exploration noise, as the training times
// them), with the timing tower over it. When a run ends, the next one starts from the latest round's drivers.
// Click a car to follow it, click it again (or the empty track) to see the whole circuit.
//
//   const live = new Live(el, () => trainer, {onPick});   live.destroy();

import {Race} from '../race.js';
import {getTrack, shortTrackName} from '../tracks.js';
import {TrackView, TrackFx} from '../render.js';
import {timedRunConfig, DrivenRace} from '../rl/rollout.js';
import {team} from '../config.js';
import {fmtLap} from '../rl/report.js';

const STEP = 0.05;   // simulated seconds per control step
const fmtDist = m => m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;

export class Live {
  // what: 'Pre-season' or 'Practice', named over the tower
  constructor(el, trainerOf, {onPick = null, what = 'Pre-season'} = {}) {
    Object.assign(this, {el, trainerOf, onPick, what, focus: -1, acc: 0, last: 0, doneAt: 0, boardAt: 0, alive: true});
    el.innerHTML = `<div class="live"><canvas class="live-canvas" aria-label="The track: every team's latest timed run"></canvas>
      <div class="tower"><div class="tower-head"><b class="tw-track"></b><span class="tw-sub"></span></div><ol class="tw-rows"></ol></div>
      <p class="live-hint">Click a car to follow it</p></div>`;
    this.q = s => el.querySelector(s);
    this.fx = new TrackFx();
    this.view = new TrackView(this.q('canvas'));
    this.view.fx = this.fx;
    this.view.enablePanZoom();
    this.view.onDetach = () => { this.focus = -1; this.view.mode = 'fit'; };
    this.view.onTap = (x, y, px) => {
      let best = -1, bd = (24 / px) ** 2;
      (this.cars || []).forEach((c, i) => { const d = (c.x - x) ** 2 + (c.y - y) ** 2; if (d < bd) { bd = d; best = i; } });
      this.follow(best === this.focus ? -1 : best);
    };
    this.q('.tw-rows').addEventListener('click', e => {
      const li = e.target.closest('li[data-i]'); if (!li) return;
      this.follow(+li.dataset.i === this.focus ? -1 : +li.dataset.i);
    });
    this.tick = this.tick.bind(this);
    requestAnimationFrame(this.tick);
  }
  destroy() { this.alive = false; }

  follow(i) {
    this.focus = i;
    this.view.mode = i >= 0 ? 'follow' : 'fit';
    this.view.view = null; this.view.cam = null;
    if (i >= 0) this.onPick?.(this.teams[i], this.brainOf(i));
    this.boardAt = 0;
  }

  // the network and inputs of car i now, for the team card
  brainOf(i) {
    return () => {
      const d = this.drive, n = this.race.n, L = d.obs.length / n, c = this.race.c;
      return {ppo: d.drivers[i], obs: d.obs.subarray(i * L, (i + 1) * L),
        state: c.dnf[i] ? 'Out of the run' : this.race.finished[i] ? 'Finished' : this.race.stopped?.[i] ? 'Stopped: no progress for a few seconds' : null};
    };
  }

  // a new timed run from the trainer's latest drivers, on the track of its latest round
  start() {
    const tt = this.trainerOf(), r = Math.max(0, tt.round - 1), ph = tt.phase(r), cfg = tt.cfg;
    const key = tt.trackFor(r), tr = getTrack(key), n = tt.teams.length;
    const race = new Race(tr, n, 1, timedRunConfig({laps: cfg.evalLaps, timeCap: cfg.evalCap, damage: ph.damage, tyreWear: ph.tyreWear || 0, stuckTimeout: cfg.env.stuckTimeout}),
      {genes: tt.teams.map(t => t.genes), seed: 1, names: tt.teams.map(t => team(t.id).name), timing: true});
    this.drive = new DrivenRace(race, tt.teams.map(t => t.ppo), cfg.env.repeat || 1);
    Object.assign(this, {of: tt, race, round: tt.round, key, teams: tt.teams.map(t => t.id), prev: null, acc: 0, doneAt: 0, boardAt: 0});
    if (this.view.track !== tr) this.view.setTrack(tr);
    this.fx.clear();
    this.q('.tw-track').textContent = shortTrackName(key);
    this.q('.tw-sub').textContent = tt.round === 0 ? (this.what === 'Practice' ? 'Practice starts from the pre-season drivers' : 'Untrained drivers') : `${this.what} round ${tt.round.toLocaleString()} · timed run`;
  }

  // in a timed run: finished first (best lap), then by distance; stopped cars last
  order() {
    const r = this.race, c = r.c, idx = [...Array(r.n).keys()];
    const cls = i => r.finished[i] ? 0 : c.dnf[i] || r.stopped[i] ? 2 : 1;
    return idx.sort((a, b) => cls(a) - cls(b) || (r.finished[a] && r.finished[b] ? r.bestLap[a] - r.bestLap[b] : r.progress[b] - r.progress[a]));
  }

  tick(t) {
    if (!this.alive) return;
    const dt = Math.min(0.1, (t - this.last) / 1000 || 0);
    this.last = t;
    const tt = this.trainerOf();
    if (!this.race || this.of !== tt) this.start();
    const r = this.race;
    if (!r.done) {
      this.acc += dt;
      let n = 0;
      while (this.acc >= STEP && !r.done && n++ < 400) {
        const c = r.c;
        this.prev = {x: Float64Array.from(c.x), y: Float64Array.from(c.y), yaw: Float64Array.from(c.yaw)};
        this.drive.step(); this.fx.step(r); this.acc -= STEP;
      }
    } else if (!this.doneAt) this.doneAt = t;
    else if (t - this.doneAt > 3000) this.start();     // the next run: the latest round's drivers

    const c = this.race.c, a = this.race.done ? 1 : Math.min(1, this.acc / STEP), p = this.prev;
    this.fx.now = this.race.t - (1 - a) * STEP;
    const order = this.order(), rank = new Int32Array(c.n);
    order.forEach((i, k) => { rank[i] = k; });
    this.cars = Array.from({length: c.n}, (_, i) => {
      let x = c.x[i], y = c.y[i], yaw = c.yaw[i];
      if (p && c.active[i]) {
        x = p.x[i] + (x - p.x[i]) * a; y = p.y[i] + (y - p.y[i]) * a;
        let d = yaw - p.yaw[i]; d = Math.atan2(Math.sin(d), Math.cos(d)); yaw = p.yaw[i] + d * a;
      }
      const labelled = this.view.mode === 'follow' || rank[i] < 3 || i === this.focus;
      return {x, y, yaw, color: team(this.teams[i]).color, ghost: true,
        out: c.dnf[i] || this.race.finished[i] || this.race.stopped[i], label: labelled ? this.race.names[i] : ''};
    });
    this.view.insetLeft = this.el.clientWidth > 600 ? this.q('.tower').offsetWidth + 12 : 0;
    this.view.draw(this.cars, {focus: this.focus >= 0 ? this.focus : order[0], note: this.key.startsWith('real:') ? '© OpenStreetMap contributors' : ''});
    if (t - this.boardAt > 250) { this.boardAt = t; this.board(order); }
    requestAnimationFrame(this.tick);
  }

  board(order) {
    const r = this.race, c = r.c;
    this.q('.tw-rows').innerHTML = order.map((i, k) => {
      const out = c.dnf[i] || r.stopped[i];
      const val = r.finished[i] || Number.isFinite(r.bestLap[i]) ? fmtLap(r.bestLap[i]) : out ? `Out · ${fmtDist(Math.max(0, r.progress[i]))}` : fmtDist(Math.max(0, r.progress[i]));
      return `<li data-i="${i}" class="${i === this.focus ? 'on' : ''}${out ? ' out' : ''}"><span class="pos">${k + 1}</span><i style="background:${team(this.teams[i]).color}"></i><span class="nm">${r.names[i]}</span><span class="v">${val}</span></li>`;
    }).join('');
  }
}
