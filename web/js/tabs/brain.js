// The driver's view (a camera mode of the Train tab, and the experiment viewer): the selected team's driver
// in the live timed run: what it senses,
// drawn where it comes from, its network firing beside it, and what it decides. Each kind of input has one
// colour, shared by the drawing, the network and the full list; hovering (or tapping) any of them lights
// up that group everywhere.
import {OBS_LABELS, OBS_SIZE, PREVIEW, SIDE_PREVIEW, N_OPP, CORNER_WINDOWS} from '../brain.js';
import {TEAMS, COMPOUNDS} from '../config.js';
import {TrackView} from '../render.js';
import {diverging} from './colors.js';

const FONT = '"Bahnschrift", "Barlow Condensed", "Roboto Condensed", "Arial Narrow", sans-serif';
const GROUPS = [
  {g: 'motion', name: 'Motion', color: '#e9e9ee', test: l => /^(speed|lateral_speed|yaw_rate|steer_angle|reverse_gear)/.test(l),
    say: 'Speed, sliding and turning, the steering angle, and whether the car is in reverse gear.'},
  {g: 'where', name: 'Where the car is', color: '#7dd3fc', test: l => /^(track_offset|edge_|room_|surface|heading_)/.test(l),
    say: 'Where the car sits across the track, the room to the edge and to the wall on each side, the surface under each wheel, and its angle to the track.'},
  {g: 'ahead', name: 'Track ahead', color: '#2dd4bf', test: l => /^preview/.test(l),
    say: `Where the middle of the track is at ${PREVIEW.length} points ${PREVIEW[0]} to ${PREVIEW.at(-1)} m ahead.`},
  {g: 'sides', name: 'Edges, walls & run-off ahead', color: '#a3e635', test: l => /^ahead/.test(l),
    say: `On each side, ${SIDE_PREVIEW.join(', ')} m ahead: the distance to the track edge and to the wall, and the run-off surface in between.`},
  {g: 'tyres', name: 'Tyres', color: '#c084fc', test: l => /^(wear_|temp_|compound)/.test(l), say: 'Wear and temperature of the front and rear tyres, and which compound is fitted.'},
  {g: 'damage', name: 'Damage & air', color: '#fb923c', test: l => /^(dmg_|puncture|dirty_air|slipstream)/.test(l),
    say: 'Wing, floor and suspension damage, punctures, and whether the car is in another car\'s dirty air or slipstream.'},
  {g: 'rivals', name: 'Rivals', color: '#ff5ab4', test: l => /^opp/.test(l), say: `Where the ${N_OPP} nearest cars are, relative to this one, and how fast they are closing. In the timed run the driver is alone.`},
  {g: 'race', name: 'Race', color: '#94a3b8', test: l => /^(race_progress|laps_to_pit)/.test(l), say: 'How far through the race, and laps until the planned pit stop.'},
  {g: 'setup', name: 'Car setup', color: '#64748b', test: l => /^setup_/.test(l), say: 'This team\'s wing angles, brake bias, suspension balance and camber. They stay the same all race.'},
  {g: 'corners', name: 'Corners ahead', color: '#f5c518', test: l => /^corner/.test(l), say: 'How tight the tightest corner is in each of four stretches ahead.'},
];
const groupOf = OBS_LABELS.map(l => GROUPS.find(G => G.test(l)) ?? GROUPS[0]);
const OUTS = ['Steer', 'Pedal', 'Reverse'];
const nice = l => l.replace(/^preview(\d+)_x$/, 'line $1 m ahead, forward').replace(/^preview(\d+)_y$/, 'line $1 m ahead, sideways')
  .replace(/^ahead(\d+)_(\w+)_(left|right)$/, '$2 $3, $1 m ahead').replace(/^room_/, 'wall ').replace(/^opp(\d)_(\w+)$/, (_, k, f) => `rival ${+k + 1} ${({x: 'ahead', y: 'beside', vx: 'closing', vy: 'sideways speed', present: 'present'})[f]}`)
  .replace(/^corner(\d+)_(\d+)$/, 'tightest corner $1–$2 m ahead').replace(/^setup_/, 'setup: ').replace(/_/g, ' ');
const esc = s => String(s).replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[ch]);

// The driver's network on one observation: inputs (normalised as the network sees them), hidden
// layers (tanh) and the three outputs (steering, pedal, reverse request; clipped to -1..1 when applied).
function activations(ppo, raw) {
  const x = ppo.norm.apply(raw, new Float64Array(raw.length), 0, 0), net = ppo.pi;
  net.forward(x);
  return net.acts.map((a, l) => l === net.acts.length - 1 ? a.map(v => Math.max(-1, Math.min(1, v))) : Float64Array.from(a));
}

function fitCanvas(cv) {
  const dpr = window.devicePixelRatio || 1, w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  return dpr;
}

export function init(root, ctx) {
  const q = sel => root.querySelector(sel);
  const pick = q('.driver-pick'), see = q('canvas.see'), net = q('canvas.net'), tip = q('.net-tip');
  const outEl = q('.outs'), inEl = q('.inputs'), caption = q('.caption'), inBtn = q('.in-btn');
  let sel = 0, raceSeen = null, visible = false, last = 0, hover = null, pinned = null, netGeo = null;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const hl = () => hover ?? pinned;
  const alpha = g => !hl() || hl() === g ? 1 : 0.13;

  // ------------------------------------------------------------ the full list of inputs, by group
  inEl.innerHTML = GROUPS.map(G => `<div class="in-group" data-g="${G.g}"><h3><span class="sw" style="background:${G.color}"></span>${G.name}</h3>${OBS_LABELS.map((l, i) =>
    G.test(l) ? `<div class="in-row" data-i="${i}"><span>${nice(l)}</span><i><b></b></i><em></em></div>` : '').join('')}</div>`).join('');
  const rows = [...inEl.querySelectorAll('.in-row')].map(r => ({i: +r.dataset.i, bar: r.querySelector('b'), val: r.querySelector('em')}));
  inBtn.onclick = () => { inEl.hidden = !inEl.hidden; inBtn.textContent = inEl.hidden ? 'Show' : 'Hide'; inBtn.setAttribute('aria-expanded', !inEl.hidden); update(); };
  q('#inTitle').textContent = `All ${OBS_SIZE} inputs`;

  // ------------------------------------------------------------ linking: one group lit everywhere
  function setHl() {
    const G = GROUPS.find(x => x.g === hl());
    caption.innerHTML = G ? `<span class="sw" style="background:${G.color}"></span><b>${G.name}</b><span>${esc(G.say)}</span>`
      : '<span class="muted">Hover or tap a colour, in the car panel, the network or the list of inputs, to see what it is and light up its other side.</span>';
    inEl.classList.toggle('linked', !!hl());
    for (const d of inEl.children) d.classList.toggle('hl', d.dataset.g === hl());
    update();
  }
  inEl.addEventListener('pointerover', e => { const d = e.target.closest('[data-g]'); if (d) { hover = d.dataset.g; setHl(); } });
  inEl.addEventListener('pointerleave', () => { hover = null; setHl(); });
  inEl.addEventListener('click', e => { const d = e.target.closest('[data-g]'); pinned = d && pinned !== d.dataset.g ? d.dataset.g : null; setHl(); });

  // ------------------------------------------------------------ driver picker
  // With a .driver-pick in the markup (the experiment viewer) the driver is picked there; without one (the
  // Train tab) it is the car the Train tab has selected, ctx.show.focus.
  function buildPick() {
    const s = ctx.show;
    raceSeen = s.race;
    sel = Math.min(sel, s.race.n - 1);
    if (pick) pick.innerHTML = s.race.names.map((nm, i) => `<button data-i="${i}" aria-pressed="${i === sel}"><i style="background:${TEAMS[s.teams[i] % TEAMS.length].color}"></i>${esc(nm)}</button>`).join('');
    q('.brain-title').textContent = `${s.race.names[sel]} · ${ctx.trackName(s.key)}`;
    q('.brain-net').textContent = `Network ${s.ppos[0].pi.sizes.join(' → ')}${s.repeat ? ` · decides ${20 / s.repeat} times a second` : ''}`;   // 20 control steps a second, each decision held for `repeat`
    q('.hud-who .team').style.background = TEAMS[s.teams[sel] % TEAMS.length].color;
    q('.who-name').textContent = s.race.names[sel];
  }
  if (pick) pick.onclick = e => { const b = e.target.closest('button'); if (!b) return; sel = +b.dataset.i; buildPick(); update(); };

  // ------------------------------------------------------------ what the driver sees
  // The real track turns around the car (canvas.see-track, when the markup has one), and on top of it every
  // sensor is drawn from the driver's own inputs, in its own frame: where the inputs put a point is where the
  // network thinks it is. Without the track canvas (an older copy of the markup) the sensors stand alone.
  const trackCv = q('canvas.see-track'), miniCv = q('canvas.mini'), stateEl = q('.hud-state');
  const tv = trackCv ? new TrackView(trackCv) : null, mini = miniCv ? new TrackView(miniCv) : null;
  if (tv) tv.mode = 'driver';
  if (mini) mini.thin = true;
  let range = 300, camTh = null, camFor = -1, trackSeen = null;
  const rangeBtns = [...root.querySelectorAll('[data-range]')];
  for (const b of rangeBtns) b.onclick = () => { range = +b.dataset.range; rangeBtns.forEach(x => x.setAttribute('aria-pressed', x === b)); };
  const col = name => GROUPS.find(G => G.g === name).color;
  const ix = n => OBS_LABELS.indexOf(n);
  const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
  // where each car is drawn this frame: the Train tab's smoothed positions when it shares them, else the simulation's
  const carsNow = s => s.cars ?? Array.from({length: s.race.n}, (_, k) => ({x: s.race.c.x[k], y: s.race.c.y[k], yaw: s.race.c.yaw[k],
    color: TEAMS[s.teams[k] % TEAMS.length].color, ghost: true, out: s.race.c.dnf[k] || s.race.finished[k] || s.race.stopped[k], label: ''}));

  function drawSee(o, i) {
    const s = ctx.show, r = s.race, tr = r.track, dpr = fitCanvas(see), g = see.getContext('2d'), W = see.width, H = see.height;
    const cars = carsNow(s).map(c => ({...c, label: ''})), me = cars[i], anchor = see.clientWidth < 500 ? 0.52 : 0.66;   // clear of the output panel, taller on phones
    // the camera follows the track's direction (smoothed), so the car visibly turns and slides within it
    const sNow = r.c.s[i], a0 = tr.pointAt(sNow - 10), a1 = tr.pointAt(sNow + 22), target = Math.atan2(a1.y - a0.y, a1.x - a0.x);
    if (camTh === null || camFor !== i || Math.abs(wrapA(target - camTh)) > 1.2) { camTh = target; camFor = i; } else camTh += wrapA(target - camTh) * 0.12;
    const sc = anchor * H / range;                          // device pixels per metre: `range` metres from the car to the top
    if (tv) {
      if (trackSeen !== tr) { tv.setTrack(tr); mini?.setTrack(tr); trackSeen = tr; }
      tv.zoom = sc / dpr; tv.heading = camTh; tv.anchor = anchor;
      tv.fx = ctx.show?.fx ?? null;
      tv.draw(cars.map((c, k) => k === i ? {...c, ghost: false} : c), {focus: i});
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (tv) g.clearRect(0, 0, W, H); else { g.fillStyle = '#0f1012'; g.fillRect(0, 0, W, H); }
    // the car's frame on screen: x forward, y left, in metres
    const M = new DOMMatrix().translate(W / 2, H * anchor).scale(sc, -sc).rotate((Math.PI / 2 - camTh + (tv ? me.yaw : camTh)) * 180 / Math.PI);
    const P = (fwd, left) => { const q = M.transformPoint(new DOMPoint(fwd, left)); return [q.x, q.y]; };
    const px = dpr;
    const label = (x, y, text, color, a, align = 'left') => {
      g.globalAlpha = a; g.font = `600 ${12 * dpr}px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = align;
      g.lineWidth = 3 * dpr; g.strokeStyle = '#0f1012'; g.strokeText(text, x, y); g.fillStyle = color; g.fillText(text, x, y); g.globalAlpha = 1;
    };
    const line = (pts, color, w, a, dash) => {
      g.globalAlpha = a; g.strokeStyle = color; g.lineWidth = w; g.setLineDash(dash ?? []);
      g.beginPath(); pts.forEach(([x, y], k) => k ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
    };
    // the track's frame at the car, from its inputs: direction (tf, tl), left normal (nf, nl), offset from the centreline
    const he = Math.atan2(o[ix('heading_sin')], o[ix('heading_cos')]);
    const tf = Math.cos(he), tl = -Math.sin(he), nf = Math.sin(he), nl = Math.cos(he), off = (o[ix('edge_right')] - o[ix('edge_left')]) * 10 / 2;
    const IP = ix(`preview${PREVIEW[0]}_x`), IE = ix(`ahead${SIDE_PREVIEW[0]}_edge_left`);
    const ctr = [{d: 0, f: -off * nf, l: -off * nl}, ...PREVIEW.map((d, k) => ({d, f: o[IP + 2 * k] * d, l: o[IP + 1 + 2 * k] * d}))];
    const hw = SIDE_PREVIEW.map((d, k) => o[IE + 6 * k] * 10);
    const hwAt = d => { let w = hw[0]; SIDE_PREVIEW.forEach((x, k) => { if (d >= x) w = hw[k]; }); return w; };
    // a point on the decoded centreline d metres ahead, and the left normal there
    const along = d => {
      let k = 1; while (k < ctr.length - 1 && ctr[k].d < d) k++;
      const A = ctr[k - 1], B = ctr[k], t = Math.max(0, Math.min(1, (d - A.d) / (B.d - A.d || 1)));
      const df = B.f - A.f, dl = B.l - A.l, L = Math.hypot(df, dl) || 1;
      return {f: A.f + df * t, l: A.l + dl * t, nf: -dl / L, nl: df / L};
    };
    const across = (d, w) => { const c = along(d); return [P(c.f + c.nf * w, c.l + c.nl * w), P(c.f - c.nf * w, c.l - c.nl * w)]; };
    const step = d => Array.from({length: Math.ceil(d / 4) + 1}, (_, k) => Math.min(d, k * 4));

    // corners ahead: each stretch shaded by how tight its tightest bend is, with its radius
    CORNER_WINDOWS.forEach(([a, b], w) => {
      const v = o[ix(`corner${a}_${b}`)], R = v > 0.01 ? 40 / (v * v) : Infinity, A = alpha('corners');
      const pts = step(b - a).map(t => { const c = along(a + t); return P(c.f, c.l); });
      g.lineCap = 'butt'; g.lineJoin = 'round';
      line(pts, col('corners'), 2 * hwAt(a) * sc, (0.04 + 0.22 * Math.min(1, v * v)) * A);
      const [e1, e2] = across(b, hwAt(b) + 2);
      line([e1, e2], col('corners'), 1.5 * px, A, [3 * px, 3 * px]);
      if (R < 300) {
        const m = along((a + b) / 2), side = m.l >= 0 ? 1 : -1, [x, y] = P(m.f + m.nf * side * (hwAt(a) + 4), m.l + m.nl * side * (hwAt(a) + 4));
        label(x, y, `R ${Math.round(R)} m`, col('corners'), A, x < W / 2 ? 'right' : 'left');
      }
    });
    // edges, walls and run-off ahead: the width the driver is told at each distance, as a bar across the track
    {
      const A = alpha('sides');
      for (const side of [1, -1]) line(step(PREVIEW.at(-1)).map(d => { const c = along(d), w = hwAt(d) * side; return P(c.f + c.nf * w, c.l + c.nl * w); }), col('sides'), 1.5 * px, A);
      SIDE_PREVIEW.forEach((d, k) => {
        line(across(d, hw[k]), col('sides'), 2 * px, A);
        for (const [side, wall] of [[1, o[IE + 6 * k + 2] * 20], [-1, o[IE + 6 * k + 3] * 20]]) {
          const c = along(d), w = wall * side, [x1, y1] = P(c.f + c.nf * w - c.nl * 0, c.l + c.nl * w);
          g.globalAlpha = A; g.fillStyle = col('sides'); g.fillRect(x1 - 2 * px, y1 - 2 * px, 4 * px, 4 * px); g.globalAlpha = 1;
        }
      });
    }
    // the centreline ahead: the points the driver is given
    {
      const A = alpha('ahead');
      line(ctr.map(c => P(c.f, c.l)), col('ahead'), 1.5 * px, 0.6 * A, [4 * px, 4 * px]);
      ctr.slice(1).forEach((c, k) => {
        const [x, y] = P(c.f, c.l);
        g.globalAlpha = A; g.fillStyle = col('ahead'); g.strokeStyle = '#0b0b0d'; g.lineWidth = 1.5 * px;
        g.beginPath(); g.arc(x, y, 4.5 * px, 0, 7); g.fill(); g.stroke(); g.globalAlpha = 1;
        if (range < 200 ? PREVIEW[k] <= 110 : [35, 80, 150, 300].includes(PREVIEW[k])) label(x + 9 * px, y, `${PREVIEW[k]} m`, col('ahead'), A);
      });
    }
    // where the car is: the room to the wall on each side
    {
      const A = alpha('where');
      for (const [room, sgn] of [[o[ix('room_left')] * 20, 1], [o[ix('room_right')] * 20, -1]]) {
        const f = sgn * room * nf, l = sgn * room * nl, [x0, y0] = P(0, 0), [x, y] = P(f, l), [t1x, t1y] = P(f - 3 * tf, l - 3 * tl), [t2x, t2y] = P(f + 3 * tf, l + 3 * tl);
        line([[x0, y0], [x, y]], col('where'), 1.5 * px, A, [4 * px, 3 * px]);
        line([[t1x, t1y], [t2x, t2y]], col('where'), 3 * px, A);
        label(x + (x < x0 ? -6 : 6) * px, y, `${room.toFixed(0)} m`, col('where'), A, x < x0 ? 'right' : 'left');
      }
    }
    // rivals: the nearest cars the driver senses, bracketed, with how far ahead or behind
    {
      const A = alpha('rivals'), base = ix('opp0_x'), cy = Math.cos(me.yaw), sy = Math.sin(me.yaw);
      for (let k = 0; k < N_OPP; k++) {
        const b = base + 5 * k;
        if (!o[b + 4]) continue;
        const f = o[b] * 50, l = o[b + 1] * 15, [x, y] = P(f, l), [x0, y0] = P(0, 0), e = 12 * px, m = 5 * px;
        // which car it is: the one nearest the sensed position
        const wx = me.x + f * cy - l * sy, wy = me.y + f * sy + l * cy;
        let who = -1, bd = 1e9;
        cars.forEach((c, j) => { const dd = (c.x - wx) ** 2 + (c.y - wy) ** 2; if (j !== i && dd < bd) { bd = dd; who = j; } });
        line([[x0, y0], [x, y]], col('rivals'), 1.2 * px, A, [2 * px, 4 * px]);
        g.globalAlpha = A; g.strokeStyle = col('rivals'); g.lineWidth = 2 * px; g.beginPath();
        for (const [sx, sy2] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          g.moveTo(x + sx * e, y + sy2 * (e - m)); g.lineTo(x + sx * e, y + sy2 * e); g.lineTo(x + sx * (e - m), y + sy2 * e);
        }
        g.stroke(); g.globalAlpha = 1;
        label(x + e + 6 * px, y, `${who >= 0 ? r.names[who] : 'Car'} ${f >= 0 ? '+' : '−'}${Math.abs(f).toFixed(0)} m`, col('rivals'), A);
      }
    }
    // without the track underneath, the car itself
    if (!tv) {
      const [x, y] = P(0, 0);
      g.save(); g.translate(x, y); g.rotate(-Math.PI / 2); g.scale(5.6 * dpr, 5.6 * dpr);
      g.fillStyle = '#0c0d0f';
      for (const [wx, wy] of [[1.6, 0.85], [1.6, -0.85], [-1.9, 0.85], [-1.9, -0.85]]) g.fillRect(wx - 0.36, wy - 0.3, 0.72, 0.6);
      g.fillStyle = TEAMS[s.teams[i] % TEAMS.length].color;
      g.beginPath(); g.moveTo(2.8, 0); g.lineTo(1.2, 0.45); g.lineTo(-1.4, 0.75); g.lineTo(-2.4, 0.6); g.lineTo(-2.4, -0.6); g.lineTo(-1.4, -0.75); g.lineTo(1.2, -0.45); g.closePath(); g.fill();
      g.fillRect(2.35, -1, 0.45, 2); g.fillRect(-2.8, -0.85, 0.45, 1.7);
      g.restore();
    }
  }

  // ------------------------------------------------------------ the car's state: the inputs with no place on the track
  const ROWS = [
    {g: 'tyres', name: 'Tyres', val: o => (COMPOUNDS.reduce((b, C) => Math.abs(C.grip - (0.975 + 0.025 * o[ix('compound')])) < Math.abs(b.grip - (0.975 + 0.025 * o[ix('compound')])) ? C : b)).name,
      meters: o => [o[ix('wear_front')], o[ix('wear_rear')]], tip: 'Bars: front and rear wear'},
    {g: 'damage', name: 'Air', val: o => o[ix('slipstream')] > 0.05 ? 'Slipstream' : o[ix('dirty_air')] > 0.05 ? 'Dirty air' : 'Clean',
      meters: o => [Math.max(o[ix('dmg_wing')], o[ix('dmg_floor')], o[ix('dmg_susp')], o[ix('puncture')])], tip: 'Bar: worst damage'},
    {g: 'race', name: 'Race', val: o => `${Math.round(o[ix('race_progress')] * 100)}%`, meters: o => [o[ix('race_progress')]]},
    {g: 'setup', name: 'Setup', val: () => 'Fixed', meters: () => []},
  ];
  if (stateEl) {
    stateEl.innerHTML = ROWS.map(R => `<div class="row" data-g="${R.g}"${R.tip ? ` title="${R.tip}"` : ''}><span class="label"><span class="sw" style="background:${col(R.g)}"></span>${R.name}</span><b></b>${
      R.meters(new Float64Array(OBS_SIZE)).map(() => `<span class="meter"><i style="background:${col(R.g)}"></i></span>`).join('')}</div>`).join('');
    stateEl.addEventListener('pointerover', e => { const d = e.target.closest('[data-g]'); if (d) { hover = d.dataset.g; setHl(); } });
    stateEl.addEventListener('pointerleave', () => { hover = null; setHl(); });
    stateEl.addEventListener('click', e => { const d = e.target.closest('[data-g]'); pinned = d && pinned !== d.dataset.g ? d.dataset.g : null; setHl(); });
  }
  function drawState(o) {
    if (!stateEl) return;
    [...stateEl.children].forEach((el, k) => {
      const R = ROWS[k]; el.querySelector('b').textContent = R.val(o);
      el.style.opacity = alpha(R.g) < 1 ? 0.35 : 1;
      el.querySelectorAll('.meter i').forEach((m, j) => { m.style.width = `${Math.max(0, Math.min(1, R.meters(o)[j])) * 100}%`; });
    });
  }

  // ------------------------------------------------------------ what it decides: a steering wheel, throttle and brake
  outEl.innerHTML = `<div class="steer"><svg viewBox="-66 -66 132 114" aria-hidden="true">
      <path d="M-42.4,42.4 A60,60 0 1 1 42.4,42.4" fill="none" stroke="#26262c" stroke-width="7"/>
      <path class="steer-arc" fill="none" stroke="#f2f2f4" stroke-width="7"/>
      <line x1="0" y1="-66" x2="0" y2="-54" stroke="#6f6f78" stroke-width="2"/>
      <g class="wheel">
        <rect x="-52" y="-26" width="17" height="50" rx="8" fill="#0c0d0f" stroke="#3a3a42" stroke-width="1.5"/>
        <rect x="35" y="-26" width="17" height="50" rx="8" fill="#0c0d0f" stroke="#3a3a42" stroke-width="1.5"/>
        <path d="M-36,-22 H36 L40,14 Q41,26 30,26 H14 L8,20 H-8 L-14,26 H-30 Q-41,26 -40,14 Z" fill="#1f1f25" stroke="#4a4a52" stroke-width="1.5"/>
        <rect x="-15" y="-10" width="30" height="17" rx="2" fill="#0b0b0d" stroke="#34343c"/>
        <circle cx="-26" cy="-8" r="3.4" fill="#2f8cff"/><circle cx="26" cy="-8" r="3.4" fill="#f5c518"/>
        <circle cx="-26" cy="4" r="3.4" fill="#22c55e"/><circle cx="26" cy="4" r="3.4" fill="#e8202a"/>
        <circle cx="-20" cy="16" r="4.2" fill="#2b2b31" stroke="#6f6f78"/><circle cx="20" cy="16" r="4.2" fill="#2b2b31" stroke="#6f6f78"/>
        <rect x="-2" y="-26" width="4" height="6" fill="#e8202a"/>
      </g></svg>
      <div><span class="label">Steer</span><span class="num steer-v">0.00</span></div></div>
    <div class="pedals">
      <div class="p"><span class="label">Throttle</span><i><b class="thr"></b></i><span class="num thr-v">0%</span></div>
      <div class="p"><span class="label">Brake</span><i><b class="brk"></b></i><span class="num brk-v">0%</span></div>
      <div class="p rev"><span class="label">Reverse</span><span class="rev-v muted">Forward</span></div>
    </div>`;
  const oq = sel => outEl.querySelector(sel);
  function drawOut(out, reversing) {
    const st = out[0], deg = -st * 90, a = (deg - 90) * Math.PI / 180;   // steer > 0 is left: the wheel turns anticlockwise
    oq('.wheel').setAttribute('transform', `rotate(${deg.toFixed(1)})`);
    oq('.steer-arc').setAttribute('d', Math.abs(deg) < 0.5 ? '' : `M0,-60 A60,60 0 0 ${deg > 0 ? 1 : 0} ${(60 * Math.cos(a)).toFixed(1)},${(60 * Math.sin(a)).toFixed(1)}`);
    oq('.steer-v').textContent = Math.abs(st) < 0.005 ? '0.00' : `${st < 0 ? 'R' : 'L'} ${Math.abs(st).toFixed(2)}`;
    const thr = Math.max(0, out[1]), brk = Math.max(0, -out[1]);
    oq('.thr').style.width = `${thr * 100}%`; oq('.thr-v').textContent = `${Math.round(thr * 100)}%`;
    oq('.brk').style.width = `${brk * 100}%`; oq('.brk-v').textContent = `${Math.round(brk * 100)}%`;
    const rv = oq('.rev-v'); rv.textContent = reversing ? 'In reverse' : out[2] > 0.5 ? 'Asking' : 'Forward'; rv.classList.toggle('muted', !reversing && out[2] <= 0.5);
  }

  function drawMini(i) {
    if (!mini || !trackSeen) return;
    const cars = carsNow(ctx.show).map((c, k) => ({...c, label: '', ghost: k !== i}));
    mini.draw([...cars.filter((_, k) => k !== i), cars[i]], {});
  }

  // ------------------------------------------------------------ the network: input groups as brackets, hidden layers, outputs
  function drawNet(acts, p, LAYERS) {
    const dpr = fitCanvas(net), g = net.getContext('2d'), W = net.width, H = net.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    const left = (W / dpr < 480 ? 130 : 170) * dpr, right = W - 90 * dpr, top = 14 * dpr, bottom = H - 14 * dpr;
    const xs = LAYERS.map((_, l) => left + (right - left) * l / (LAYERS.length - 1));
    const last = LAYERS.length - 1;
    const pos = LAYERS.map((n, l) => Array.from({length: n}, (_, k) => [xs[l], l === last ? top + (bottom - top) * (k + 1) / (n + 1) : top + (bottom - top) * (k + 0.5) / n]));
    // strongest incoming contributions per neuron; from the inputs, coloured by group
    let o = 0;
    for (let l = 0; l < last; l++) {
      const a = LAYERS[l], b = LAYERS[l + 1];
      for (let u = 0; u < b; u++) {
        const contrib = [];
        for (let k = 0; k < a; k++) contrib.push([k, p[o + k * b + u] * acts[l][k]]);
        contrib.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
        for (const [k, v] of contrib.slice(0, l === 0 ? 4 : 3)) {
          const ga = l === 0 ? alpha(groupOf[k].g) : hl() ? 0.35 : 1;
          g.strokeStyle = diverging(Math.sign(v)); g.globalAlpha = Math.min(0.85, 0.15 + Math.abs(v)) * ga;
          g.lineWidth = Math.min(3, 0.5 + 2 * Math.abs(v)) * dpr;
          g.beginPath(); g.moveTo(...pos[l][k]); g.lineTo(...pos[l + 1][u]); g.stroke();
        }
      }
      o += a * b + b;
    }
    g.globalAlpha = 1;
    // group brackets and names, in the group's colour
    const brackets = [];
    g.textBaseline = 'middle'; g.textAlign = 'right';
    for (const G of GROUPS) {
      const idx = OBS_LABELS.map((l, i) => groupOf[i] === G ? i : -1).filter(i => i >= 0);
      if (!idx.length) continue;
      const y0 = pos[0][idx[0]][1] - 2 * dpr, y1 = pos[0][idx.at(-1)][1] + 2 * dpr;
      g.globalAlpha = alpha(G.g);
      g.strokeStyle = G.color; g.lineWidth = 2 * dpr;
      g.beginPath(); g.moveTo(left - 8 * dpr, y0); g.lineTo(left - 13 * dpr, y0); g.lineTo(left - 13 * dpr, y1); g.lineTo(left - 8 * dpr, y1); g.stroke();
      g.fillStyle = hl() === G.g ? '#f2f2f4' : '#c9c9d1'; g.font = `600 ${11.5 * dpr}px ${FONT}`;
      const name = G.name.toUpperCase(), maxW = left - 24 * dpr;
      g.fillText(g.measureText(name).width > maxW ? name.split(/[ ,&]/)[0] : name, left - 20 * dpr, (y0 + y1) / 2);
      brackets.push({g: G.g, y0: y0 / dpr - 4, y1: y1 / dpr + 4});
    }
    g.globalAlpha = 1;
    // neurons
    pos.forEach((layer, l) => layer.forEach(([x, y], k) => {
      const r = (l === 0 ? 2.6 : l === last ? 9 : 5) * dpr;
      g.globalAlpha = l === 0 ? alpha(groupOf[k].g) : 1;
      g.fillStyle = diverging(Math.max(-1, Math.min(1, l === 0 ? acts[l][k] / 2 : acts[l][k])));
      g.strokeStyle = l === 0 ? groupOf[k].color : '#0b0b0d'; g.lineWidth = (l === 0 ? 1 : 1.5) * dpr;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke();
      if (l === last) {
        g.globalAlpha = 1; g.textAlign = 'left'; g.fillStyle = '#f2f2f4'; g.font = `700 ${14 * dpr}px ${FONT}`;
        g.fillText(OUTS[k].toUpperCase(), x + 15 * dpr, y - 7 * dpr);
        g.fillStyle = '#a3a3ad'; g.font = `600 ${12 * dpr}px ${FONT}`; g.fillText(acts[l][k].toFixed(2), x + 15 * dpr, y + 9 * dpr);
      }
    }));
    g.globalAlpha = 1;
    netGeo = {pos, dpr, left: left / dpr, brackets, acts};
  }
  // hover the network: a group name lights its group; a neuron shows its value
  const groupAt = (x, y) => netGeo && x < netGeo.left - 6 ? netGeo.brackets.find(b => y >= b.y0 && y <= b.y1)?.g ?? null : null;
  net.addEventListener('pointermove', e => {
    if (!netGeo) return;
    const box = net.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
    const gr = groupAt(x, y);
    if (gr !== hover && e.pointerType === 'mouse') { hover = gr; setHl(); }
    let best = null, bd = 64;
    netGeo.pos.forEach((layer, l) => layer.forEach(([px, py], k) => { const d = (px / netGeo.dpr - x) ** 2 + (py / netGeo.dpr - y) ** 2; if (d < bd) { bd = d; best = [l, k]; } }));
    if (!best) { tip.style.display = 'none'; return; }
    const [l, k] = best, lastL = netGeo.pos.length - 1, v = netGeo.acts[l][k];
    tip.innerHTML = `<b>${l === 0 ? esc(groupOf[k].name) : l === lastL ? 'Output' : `Hidden layer ${l}`}</b><div>${l === 0 ? esc(nice(OBS_LABELS[k])) : l === lastL ? OUTS[k] : `Neuron ${k + 1}`}<span>${v.toFixed(2)}</span></div>`;
    tip.style.display = 'block';
    tip.style.left = `${Math.max(0, Math.min(x + 14, box.width - tip.offsetWidth - 4))}px`; tip.style.top = `${y + 12}px`;
  });
  net.addEventListener('pointerleave', () => { tip.style.display = 'none'; if (hover) { hover = null; setHl(); } });
  net.addEventListener('click', e => {
    const box = net.getBoundingClientRect(), gr = groupAt(e.clientX - box.left, e.clientY - box.top);
    pinned = gr && pinned !== gr ? gr : null; setHl();
  });

  // ------------------------------------------------------------ one update, about 10 times a second (once with reduced motion)
  function update() {
    const s = ctx.show;
    if (!visible || !s.race) return;
    if (!pick && s.focus >= 0 && s.focus !== sel) { sel = s.focus; raceSeen = null; }
    if (s.race !== raceSeen) buildPick();
    const r = s.race, c = r.c, i = sel, o = s.obs.subarray(i * OBS_SIZE, (i + 1) * OBS_SIZE);
    const ppo = s.ppos[i], acts = activations(ppo, o), out = acts[acts.length - 1];
    if (!tv) drawSee(o, i);
    drawNet(acts, ppo.pi.p, ppo.pi.sizes);
    drawState(o); drawMini(i);
    const state = c.dnf[i] ? 'Retired' : r.finished[i] ? 'Finished' : r.stopped[i] ? 'Stopped' : 'Driving';
    q('.who-state').textContent = `${state} · ${r.laps[i] ? `lap ${Math.min(r.laps[i] + 1, r.cfg.nLaps)}` : 'lap 1'}`;
    q('.out-speed').textContent = c.dnf[i] ? 0 : (c.speed(i) * 3.6).toFixed(0);
    drawOut(out, c.reverse[i]);
    if (!inEl.hidden) for (const row of rows) {
      const v = o[row.i], cl = Math.max(-1, Math.min(1, v));
      row.bar.style.left = (cl < 0 ? 50 + 50 * cl : 50) + '%'; row.bar.style.width = 50 * Math.abs(cl) + '%'; row.bar.style.background = diverging(cl);
      row.val.textContent = v.toFixed(2);
    }
  }

  // the network and the panels about 10 times a second; the track and the sensors on it every frame, so they move smoothly
  ctx.frameHooks.push(t => {
    if (!visible || !ctx.show.race) return;
    if (t - last > (still.matches ? 1000 : 100)) { last = t; update(); }
    if (tv && ctx.show.race === raceSeen) drawSee(ctx.show.obs.subarray(sel * OBS_SIZE, (sel + 1) * OBS_SIZE), sel);
  });
  setHl();
  return {
    show() {
      visible = true;
      if (ctx.brainPick >= 0) { sel = ctx.brainPick; ctx.brainPick = -1; raceSeen = null; }
      update();
    },
    hide() { visible = false; },
  };
}
