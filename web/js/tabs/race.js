// Race replay (#race/3/1: weekend 3, race 1), shown as the Live tab. A race is fully determined by its spec
// (rl/weekend.js), so the page re-simulates it from the start with RaceRunner, at 1x to 8x; seeking is
// fast-forwarding in slices (or starting again for a moment already passed). Watching to the flag, or
// "Skip to result", marks the race as seen (season.markSeen): only then does it count in the standings.
// Design: mockups/season.html (#race).

import {TrackView, TrackFx} from '../render.js';
import {TEAMS} from '../config.js';
import {RaceRunner} from '../rl/weekend.js';
import {fmtLap} from '../rl/report.js';
import {code, carCell, resultTable} from './season.js';

const STEP = 0.05, SLICE = 400;          // s per control step; steps per frame while seeking
const color = t => TEAMS[t % TEAMS.length].color;
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const KIND = {overtake: 'Overtake', contact: 'Contact', penalty: 'Penalty', retire: 'Retired', fastestLap: 'Fastest lap', finish: 'Finish'};
const ICON = {
  play: '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1l9 5-9 5z" fill="currentColor"/></svg>',
  pause: '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="3.5" height="10" fill="currentColor"/><rect x="7.5" y="1" width="3.5" height="10" fill="currentColor"/></svg>',
};

function text(e) {
  const c = code(e.car), o = e.other != null ? code(e.other) : '';
  switch (e.type) {
    case 'overtake': return `${c} passes ${o} for P${e.detail}`;
    case 'contact': return `${c} and ${o} touch, racing incident`;
    case 'penalty': return `${c}: ${e.detail} s time penalty for causing a collision`;
    case 'retire': return `${c} retires: ${e.reason === 'stuck' ? 'stuck' : 'race-ending damage'}`;
    case 'fastestLap': return `${c} fastest lap, ${fmtLap(e.detail)}`;
    case 'finish': return `Chequered flag: ${c} wins`;
    default: return `${c}: ${e.type}`;
  }
}

export function init(root, ctx) {
  const $ = sel => root.querySelector(sel);
  const view = new TrackView($('.rp-canvas')), fx = new TrackFx();
  view.fx = fx; view.enablePanZoom(); view.onDetach = () => { focus = -1; };
  let k = -1, which = 'race1', spec = null, track = null, rr = null, res = null, seen = false;
  let playing = false, speed = 4, acc = 0, prev = null, seekTo = null, focus = -1, last = 0, boardAt = 0, nEvents = -1;
  view.onTap = (x, y, px) => {
    if (!rr) return;
    const c = rr.race.c; let best = -1, bd = (24 / px) ** 2;
    for (let i = 0; i < c.n; i++) { const d = (c.x[i] - x) ** 2 + (c.y[i] - y) ** 2; if (d < bd) { bd = d; best = i; } }
    if (best >= 0) follow(best);
  };

  function follow(i) {
    focus = i; view.view = null; view.mode = i >= 0 ? 'follow' : 'fit'; view.cam = null;
    for (const b of root.querySelectorAll('[data-rcam]')) b.setAttribute('aria-pressed', (b.dataset.rcam === 'follow') === (i >= 0));
    boardAt = 0;
  }

  function open(wk, race) {
    const se = ctx.season, w = se.weekends[wk], r = w?.[race];
    k = wk; which = race;
    $('.rp-missing').hidden = !!r?.result; $('.rp-main').hidden = !r?.result;
    if (!r?.result) { $('.rp-missing-text').textContent = w ? `Race ${race === 'race1' ? 1 : 2} at ${ctx.trackName(w.track)} has not run yet.` : 'There is no such race in this season.'; rr = null; return; }
    res = r.result; seen = r.seen; spec = se.raceSpec(wk, race); track = ctx.getTrack(w.track);
    $('.rp-title').textContent = `${ctx.trackName(w.track).replace('-Francorchamps', '')} · Race ${race === 'race1' ? 1 : 2}`;
    $('.rp-sub').textContent = `Weekend ${wk + 1} · ${spec.laps} lap${spec.laps === 1 ? '' : 's'} · ${(track.length / 1000).toFixed(2)} km · ${race === 'race1' ? 'grid from qualifying' : `race 1 result, top ${w.cfg.reverseTop} reversed`}`;
    $('.rp-scrub').max = Math.round(res.duration * 10);
    $('.rp-laps').innerHTML = Array.from({length: spec.laps}, (_, l) => {
      // the moment the first car started lap l + 1
      const t = l ? Math.min(...Object.values(res.lapSeries).flatMap(s => s.filter(x => x[0] === l).map(x => x[1])), res.duration) : 0;
      if (l && t >= res.duration) return '';
      return `<span style="left:${(100 * t / res.duration).toFixed(1)}%">${l ? 'L' + (l + 1) : 'Start'}</span>`;
    }).join('');
    $('.rp-weekend').href = `#season/w${wk + 1}`;
    view.setTrack(track); follow(-1);
    restart(); playing = !seen; seekTo = null;
    showResult(seen);
  }
  function restart() { rr = new RaceRunner(spec, track); fx.clear(); prev = null; acc = 0; nEvents = -1; boardAt = 0; }
  function seek(t) {
    t = Math.max(0, Math.min(res.duration, t));
    if (t < rr.race.t) restart();
    seekTo = t;
  }
  async function markSeen() {
    if (seen) return;
    seen = true; ctx.season.markSeen(k, which); await ctx.save(); showResult(true);
  }
  function showResult(on) {
    $('.rp-result').hidden = !on;
    if (on) $('.rp-result-tbl').innerHTML = resultTable(res);
    const w = ctx.season.weekends[k], next = which === 'race1' && w.race2?.result && !w.race2.seen;
    $('.rp-next').textContent = next ? 'Watch race 2' : 'Back to the season';
    $('.rp-next').href = next ? `#race/${k + 1}/2` : '#season';
  }

  function stepOnce() {
    const c = rr.race.c;
    prev = {x: Float64Array.from(c.x), y: Float64Array.from(c.y), yaw: Float64Array.from(c.yaw)};
    rr.step(); fx.step(rr.race);
  }

  function frame(t) {
    const dt = Math.min(0.1, (t - last) / 1000 || 0); last = t;
    if (root.hidden || !rr) return;
    const r = rr.race;
    if (seekTo !== null) {
      for (let s = 0; s < SLICE && r.t < seekTo && !rr.done; s++) { rr.step(); }
      prev = null; fx.clear();
      if (r.t >= seekTo || rr.done) seekTo = null;
    } else if (playing && !rr.done) {
      acc += dt * speed;
      let n = 0;
      while (acc >= STEP && !rr.done && n++ < 400) { stepOnce(); acc -= STEP; }
    }
    if (rr.done && playing) { playing = false; markSeen(); }
    draw(t);
  }

  function draw(t) {
    const r = rr.race, c = r.c, a = prev ? Math.min(1, acc / STEP) : 1, order = r.order(0);
    const top = new Set(order.slice(0, 3));
    fx.now = r.t - (1 - a) * STEP;
    const cars = Array.from({length: c.n}, (_, i) => {
      let x = c.x[i], y = c.y[i], yaw = c.yaw[i];
      if (prev && c.active[i]) {
        x = prev.x[i] + (x - prev.x[i]) * a; y = prev.y[i] + (y - prev.y[i]) * a;
        let d = yaw - prev.yaw[i]; d = Math.atan2(Math.sin(d), Math.cos(d)); yaw = prev.yaw[i] + d * a;
      }
      const labelled = view.mode === 'follow' || (view.view?.k ?? 1) > 2.5 || top.has(i) || i === focus;
      return {x, y, yaw, color: color(rr.teams[i]), out: c.dnf[i] || r.finished[i], label: labelled ? code(rr.teams[i]) : ''};
    });
    view.draw(cars, {focus: focus >= 0 ? focus : order[0], note: spec.track.startsWith('real:') ? 'Circuit layout © OpenStreetMap contributors' : ''});
    if (t - boardAt > 250 || seekTo !== null) { boardAt = t; board(order); }
  }

  function board(order) {
    const r = rr.race, c = r.c, lead = order[0];
    const lap = Math.min(spec.laps, r.laps[lead] + 1), done = rr.done;
    $('.rp-clock').textContent = seekTo !== null ? `Seeking… ${clock(r.t)}` : `Lap ${lap}/${spec.laps} · ${clock(r.t)}`;
    $('.rp-lap').textContent = done ? 'Finished' : `Lap ${lap} / ${spec.laps}`;
    $('.rp-play').innerHTML = playing ? ICON.pause : ICON.play;
    $('.rp-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    if (document.activeElement !== $('.rp-scrub')) $('.rp-scrub').value = Math.round(r.t * 10);
    const fl = rr.fastest.car, gaps = order.map(i => r.gap(i));
    $('.rp-board').innerHTML = order.map((i, p) => {
      const out = c.dnf[i], fin = r.finished[i];
      const g = gaps[p], iv = p ? g - gaps[p - 1] : 0;
      const gap = out ? '' : p === 0 ? (fin ? 'Winner' : 'Leader') : Number.isFinite(g) ? `+${g.toFixed(1)}` : '';
      const ivs = out ? '' : p === 0 ? '' : Number.isFinite(iv) ? `+${Math.max(0, iv).toFixed(1)}` : '';
      const chips = (out ? '<span class="chip out">DNF</span>' : '') + (r.penalty[i] ? ` <span class="chip pen">+${r.penalty[i]}s</span>` : '') + (fin && !out ? ' <span class="chip">Fin</span>' : '') + (i === fl ? ' <span class="chip fl">FL</span>' : '');
      return `<tr data-i="${i}" class="${out ? 'out' : ''}${i === focus ? ' focus' : ''}"><td class="p num">${p + 1}</td><td class="code">${carCell(rr.teams[i])}</td><td class="gap num">${p ? ivs : gap}</td><td class="gap num wcol">${p ? gap : ''}</td><td class="chips">${chips}</td></tr>`;
    }).join('');
    const ev = rr.events();
    if (ev.length !== nEvents) {
      nEvents = ev.length;
      $('.rp-feed').innerHTML = ev.length ? ev.map((e, j) => [e, j]).reverse().map(([e]) =>
        `<li><button data-t="${e.t}"><span class="num t">${clock(e.t)}</span><span class="k ${e.type}">${KIND[e.type] ?? e.type}</span><span>${esc(text(e))}</span></button></li>`).join('')
        : '<li class="empty">Lights out. Messages appear here as the race goes on.</li>';
      $('.rp-head').textContent = ev.length ? text(ev.at(-1)) : `${spec.grid.length} cars, ${spec.laps} laps. Pole: ${code(spec.grid[0])}.`;
      // event ticks on the timeline: only those already reached until the race has been seen (no spoilers)
      const marks = seen ? res.events : ev;
      $('.rp-ticks').innerHTML = marks.map(e => `<i class="${e.type}" style="left:${(100 * e.t / res.duration).toFixed(2)}%" title="${esc(clock(e.t) + ' ' + text(e))}"></i>`).join('');
    }
  }

  // controls
  $('.rp-play').onclick = () => { if (rr.done) { restart(); } playing = !playing; boardAt = 0; };
  $('.rp-scrub').oninput = e => { seek(+e.target.value / 10); playing = false; };
  $('.rp-skip').onclick = () => { seek(res.duration); playing = false; markSeen(); };
  for (const b of root.querySelectorAll('[data-rspeed]')) b.onclick = () => {
    speed = +b.dataset.rspeed;
    root.querySelectorAll('[data-rspeed]').forEach(x => x.setAttribute('aria-pressed', x === b));
  };
  for (const b of root.querySelectorAll('[data-rcam]')) b.onclick = () => follow(b.dataset.rcam === 'follow' ? (focus >= 0 ? focus : rr.race.order(0)[0]) : -1);
  $('.rp-board').onclick = e => { const tr = e.target.closest('tr'); if (tr) follow(+tr.dataset.i); };
  $('.rp-feed').onclick = e => { const b = e.target.closest('button'); if (b) { seek(+b.dataset.t - 3); playing = true; } };
  ctx.frameHooks.push(frame);

  return {
    show(args = []) {
      const wk = +args[0] - 1, race = args[1] === '2' ? 'race2' : 'race1';
      if (wk !== k || race !== which || !rr) open(wk, race);
      requestAnimationFrame(() => view.resize());
    },
    hide() { playing = false; },
  };
}
