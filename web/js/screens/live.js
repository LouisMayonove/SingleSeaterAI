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
import {Airflow} from './airflow.js';
import {team, drivingRace} from '../config.js';
import {speedProfile} from '../limits.js';
import {walls} from '../physics.js';
import {fmtLap} from '../rl/report.js';

const STEP = 0.05;   // simulated seconds per control step
const EVERY = 10;
const SESSION = 150, PACK_STUCK = 6;   // a practice session: s on track, s without progress before a car is stopped   // rounds of training between automatic restarts
const pref = (k, v) => { try { if (v !== undefined) localStorage.setItem('live.' + k, JSON.stringify(v)); return JSON.parse(localStorage.getItem('live.' + k)); } catch { return null; } };
const fmtDist = m => m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;

// a practice session's start, for watching only (training spreads its cars its own way, untouched): every car
// on the move in one bunch, GAP m apart in a random order, alternating sides of the track, so they meet and
// interact; each behind the line by its distance to it, so its first time over it starts a flying lap
const GAP = 35;
function spread(race, rng = Math.random) {
  const c = race.c, tr = race.track, L = tr.length, n = race.n, vmax = tr.vmax ??= speedProfile(tr);
  const order = [...Array(n).keys()].sort(() => rng() - 0.5), head = rng() * L;
  order.forEach((i, k) => {
    const at = Math.max(1, (((head - k * GAP) % L) + L) % L), s = race.startAt + at, j = tr.pointAt(s).i;
    const p = tr.pointAt(s, (k % 2 ? 0.35 : -0.35) * tr.hw[j]);
    c.x[i] = p.x; c.y[i] = p.y; c.yaw[i] = p.heading; c.seg[i] = p.i; c.vx[i] = 0.6 * Math.min(vmax[j], 80); c.vy[i] = 0; c.r[i] = 0;
    race.progress[i] = at - L;
  });
  walls(c, tr, 0, race.rng);
  race.prevS.set(c.s); race.bestProgress.set(race.progress);
}

export class Live {
  // what: 'Pre-season' or 'Practice', named over the tower
  constructor(el, trainerOf, {onPick = null, what = 'Pre-season'} = {}) {
    Object.assign(this, {el, trainerOf, onPick, what, focus: -1, acc: 0, last: 0, doneAt: 0, boardAt: 0, alive: true});
    el.innerHTML = `<div class="live"><canvas class="live-canvas" aria-label="The track: every team's latest timed run"></canvas>
      <div class="tower"><div class="tower-head"><b class="tw-track"></b><span class="tw-sub"></span></div><ol class="tw-rows"></ol></div>
      <div class="live-ctrl">
        <div class="seg" role="group" aria-label="Playback speed">${[1, 2, 5, 10].map(v => `<button data-speed="${v}">${v}×</button>`).join('')}</div>
        <button class="btn btn-sm lv-hold" aria-pressed="false" title="Keep watching this run: no automatic jump to newer drivers">Hold this run</button>
        <button class="btn btn-sm lv-latest" title="Start a run with the newest drivers now">Latest drivers</button>
        <span class="lv-note"></span>
      </div></div>`;
    this.q = s => el.querySelector(s);
    this.fx = new TrackFx();
    this.view = new TrackView(this.q('canvas'));
    this.view.fx = this.fx;
    this.air = new Airflow(); this.view.underlay = this.air.draw;   // slipstream and dirty air ribbons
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
    this.speed = pref('speed') ?? 10; this.hold = !!pref('hold');
    const sync = () => {
      el.querySelectorAll('[data-speed]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.speed === this.speed));
      this.q('.lv-hold').setAttribute('aria-pressed', this.hold);
    };
    el.querySelector('.seg').onclick = e => { const b = e.target.closest('[data-speed]'); if (b) { this.speed = +b.dataset.speed; pref('speed', this.speed); sync(); } };
    this.q('.lv-hold').onclick = () => { this.hold = !this.hold; pref('hold', this.hold); sync(); };
    this.q('.lv-latest').onclick = () => this.start();
    sync();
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
      return {ppo: d.drivers[i], obs: d.obs.subarray(i * L, (i + 1) * L), car: {c, i}, view: {i, cars: this.cars, race: this.race, names: this.race.names, fx: this.fx},
        state: c.dnf[i] ? 'Out of the run' : this.race.finished[i] ? 'Finished' : this.race.stopped?.[i] ? 'Stopped: no progress for a few seconds' : null};
    };
  }

  // a new timed run from the trainer's latest drivers, on the track of its latest round
  start() {
    const tt = this.trainerOf(), r = Math.max(0, tt.round - 1), ph = tt.phase(r), cfg = tt.cfg;
    const key = tt.trackFor(r), tr = getTrack(key), n = tt.teams.length;
    // from phase 3 (learning to race), and in a weekend's practice: a practice session, every car on track at
    // once with collisions on, as the teams now train; before, the timed run alone
    const session = ph.phase === 3, opts = {genes: tt.teams.map(t => t.genes), seed: 1 + tt.round, names: tt.teams.map(t => team(t.id).name), timing: true};
    const race = session
      ? new Race(tr, n, n, drivingRace({mode: 'time', timeLimit: SESSION, stewards: false, damageScale: ph.damage, tyreWear: ph.tyreWear || 0, stuckTimeout: PACK_STUCK}), opts)
      : new Race(tr, n, 1, timedRunConfig({laps: cfg.evalLaps, timeCap: cfg.evalCap, damage: ph.damage, tyreWear: ph.tyreWear || 0, stuckTimeout: cfg.env.stuckTimeout}), {...opts, seed: 1});
    if (session) spread(race);
    this.session = session; this.flying = new Uint8Array(n);
    this.drive = new DrivenRace(race, tt.teams.map(t => t.ppo), cfg.env.repeat || 1);
    Object.assign(this, {of: tt, race, round: tt.round, key, teams: tt.teams.map(t => t.id), prev: null, acc: 0, doneAt: 0, boardAt: 0});
    if (this.view.track !== tr) this.view.setTrack(tr);
    this.fx.clear();
    this.q('.tw-track').textContent = shortTrackName(key);
    const whose = tt.round === 0 ? (this.what === 'Practice' ? 'the pre-season drivers' : 'untrained drivers') : `${this.what.toLowerCase()} round ${tt.round.toLocaleString()} drivers`;
    this.q('.tw-sub').textContent = session ? `Practice session, contact on · ${whose}` : `Timed run, alone · ${whose}`;
  }

  // in a timed run: finished first (best lap), then by distance; stopped cars last. In a session: the best
  // flying lap, then those without one by distance; cars out last
  order() {
    const r = this.race, c = r.c, idx = [...Array(r.n).keys()];
    if (this.session) {
      const lap = i => Number.isFinite(r.bestLap[i]) ? r.bestLap[i] : Infinity;
      return idx.sort((a, b) => (c.dnf[a] - c.dnf[b]) || lap(a) - lap(b) || r.progress[b] - r.progress[a]);
    }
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
      this.acc += dt * this.speed;
      let n = 0;
      while (this.acc >= STEP && !r.done && n++ < 400) {
        const c = r.c;
        this.prev = {x: Float64Array.from(c.x), y: Float64Array.from(c.y), yaw: Float64Array.from(c.yaw)};
        this.drive.step(); this.fx.step(r); this.acc -= STEP;
        // a session: a car's first time over the line starts its flying lap (it began behind it)
        if (this.session) for (let i = 0; i < r.n; i++) if (!this.flying[i] && r.progress[i] >= 0) { this.flying[i] = 1; r.lapStart[i] = r.t; }
      }
    } else if (!this.doneAt) this.doneAt = t;
    // the next run, from the latest drivers: after EVERY rounds, or once this one has ended and a newer round exists
    if (!this.hold && (tt.round - this.round >= EVERY || (this.doneAt && t - this.doneAt > 1500 && tt.round > this.round))) this.start();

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
    this.air.update(this.race.c, this.cars);
    this.view.draw(this.cars, {focus: this.focus >= 0 ? this.focus : order[0], note: ''});
    if (t - this.boardAt > 250) { this.boardAt = t; this.board(order); this.note(tt); }
    requestAnimationFrame(this.tick);
  }

  // which drivers are shown, and when the next ones come
  note(tt) {
    const behind = tt.round - this.round, r = this.race;
    this.q('.lv-note').textContent = this.hold ? (behind ? `Held · training is ${behind} round${behind === 1 ? '' : 's'} further on` : 'Held')
      : r.done ? 'Run over · next drivers after the round under way'
      : `Newer drivers in ${Math.max(1, EVERY - behind)} round${EVERY - behind === 1 ? '' : 's'}${behind ? ` · ${behind} behind training` : ''}`;
  }

  board(order) {
    const r = this.race, c = r.c;
    this.q('.tw-rows').innerHTML = order.map((i, k) => {
      const out = c.dnf[i] || r.stopped[i];
      const val = r.finished[i] || Number.isFinite(r.bestLap[i]) ? fmtLap(r.bestLap[i])
        : this.session ? (out ? 'Out' : this.flying[i] ? 'on a lap' : 'out lap')
        : out ? `Out · ${fmtDist(Math.max(0, r.progress[i]))}` : fmtDist(Math.max(0, r.progress[i]));
      return `<li data-i="${i}" class="${i === this.focus ? 'on' : ''}${out ? ' out' : ''}"><span class="pos">${k + 1}</span><i style="background:${team(this.teams[i]).color}"></i><span class="nm">${r.names[i]}${(s => s ? ` <small class="air ${s}">${s === 'tow' ? 'tow' : 'dirty air'}</small>` : '')(this.air.state(i))}</span><span class="v">${val}</span></li>`;
    }).join('');
  }
}
