// Brain tab: the selected team's driver in the live run - what it sees, its network firing, its decisions.
import {OBS_LABELS, OBS_SIZE, PREVIEW, SIDE_PREVIEW, N_OPP} from '../brain.js';
import {TEAMS} from '../config.js';
import {diverging, SLOTS} from './colors.js';

const GROUPS = [
  ['Motion', l => /^(speed|lateral_speed|yaw_rate|steer_angle)/.test(l)],
  ['Where the car is', l => /^(track_offset|edge_|room_|surface|heading_)/.test(l)],
  ['Track ahead', l => /^preview/.test(l)],
  ['Edges, walls & run-off ahead', l => /^ahead/.test(l)],
  ['Tyres', l => /^(wear_|temp_|compound)/.test(l)],
  ['Damage & air', l => /^(dmg_|puncture|dirty_air|slipstream)/.test(l)],
  ['Rivals', l => /^opp/.test(l)],
  ['Race', l => /^(race_progress|laps_to_pit)/.test(l)],
  ['Car setup', l => /^setup_/.test(l)],
  ['Corners ahead', l => /^corner/.test(l)],
];
const nice = l => l.replace(/^preview(\d+)_x$/, 'line $1 m ahead, forward').replace(/^preview(\d+)_y$/, 'line $1 m ahead, sideways')
  .replace(/^ahead(\d+)_(\w+)_(left|right)$/, '$2 $3, $1 m ahead').replace(/^room_/, 'wall ').replace(/^opp(\d)_(\w+)$/, (_, k, f) => `rival ${+k + 1} ${({x: 'ahead', y: 'beside', vx: 'closing', vy: 'sideways speed', present: 'present'})[f]}`)
  .replace(/^corner(\d+)_(\d+)$/, 'tightest corner $1-$2 m ahead').replace(/^setup_/, 'setup: ').replace(/_/g, ' ');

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
  const pick = root.querySelector('.driver-pick'), see = root.querySelector('canvas.see'), net = root.querySelector('canvas.net');
  const outEl = root.querySelector('.outputs'), inEl = root.querySelector('.inputs'), sub = root.querySelector('.brain-sub');
  let sel = 0, raceSeen = null, visible = false, last = 0;

  inEl.innerHTML = GROUPS.map(([g, f]) => `<div class="in-group"><h3>${g}</h3>${OBS_LABELS.map((l, i) => f(l) ? `<div class="in-row" data-i="${i}"><span>${nice(l)}</span><i><b></b></i><em></em></div>` : '').join('')}</div>`).join('');
  const rows = [...inEl.querySelectorAll('.in-row')].map(r => ({i: +r.dataset.i, bar: r.querySelector('b'), val: r.querySelector('em')}));

  function buildPick() {
    const s = ctx.show;
    raceSeen = s.race;
    sel = Math.min(sel, s.race.n - 1);
    pick.innerHTML = s.race.names.map((nm, i) => `<button data-i="${i}" class="${i === sel ? 'on' : ''}"><i style="background:${TEAMS[s.teams[i] % TEAMS.length].color}"></i>${nm}</button>`).join('');
    sub.textContent = `One driver per team on ${ctx.trackName(s.key)} · ${s.ppos[0].pi.sizes.join(' → ')} neurons · the driver decides 10 times a second; this view updates as often`;
  }
  pick.onclick = e => { const b = e.target.closest('button'); if (!b) return; sel = +b.dataset.i; buildPick(); };

  function drawSee(o, c, i) {
    const dpr = fitCanvas(see), g = see.getContext('2d'), W = see.width, H = see.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#16201a'; g.fillRect(0, 0, W, H);
    const s = H * 0.88 / 310, cx = W / 2, cy = H - 30 * dpr;
    const P = (fwd, left) => [cx - left * s, cy - fwd * s];
    // track centre ahead (points are stored divided by their distance)
    const IP = OBS_LABELS.indexOf(`preview${PREVIEW[0]}_x`), IE = OBS_LABELS.indexOf(`ahead${SIDE_PREVIEW[0]}_edge_left`);
    // the track frame at the car, from its inputs: track direction (tf, tl) and left normal (nf, nl) in the
    // car frame, and its offset from the centreline; distances across the track run along that normal
    const ix = n => OBS_LABELS.indexOf(n), he = Math.atan2(o[ix('heading_sin')], o[ix('heading_cos')]);
    const tf = Math.cos(he), tl = -Math.sin(he), nf = Math.sin(he), nl = Math.cos(he), off = (o[ix('edge_right')] - o[ix('edge_left')]) * 10 / 2;
    const pts = [[-off * nf, -off * nl], ...PREVIEW.map((d, k) => [o[IP + 2 * k] * d, o[IP + 1 + 2 * k] * d])];
    const hw = SIDE_PREVIEW.map((d, k) => o[IE + 6 * k] * 10);
    const hwAt = f => { let w = hw[0]; SIDE_PREVIEW.forEach((d, k) => { if (f >= d) w = hw[k]; }); return w; };
    g.lineWidth = 1.5 * dpr; g.lineJoin = 'round';
    for (const side of [1, -1]) {
      g.strokeStyle = '#d9dde3'; g.beginPath();
      pts.forEach(([f, l], k) => {
        const nx = k ? pts[k][0] - pts[k - 1][0] : tf, ny = k ? pts[k][1] - pts[k - 1][1] : tl, L = Math.hypot(nx, ny) || 1;
        const [x, y] = P(f - ny / L * side * hwAt(f), l + nx / L * side * hwAt(f));
        if (k) g.lineTo(x, y); else g.moveTo(x, y);
      });
      g.stroke();
    }
    g.fillStyle = SLOTS[0];
    pts.slice(1).forEach(([f, l]) => { const [x, y] = P(f, l); g.beginPath(); g.arc(x, y, 3.5 * dpr, 0, 7); g.fill(); });
    // walls beside the car
    g.strokeStyle = '#9aa3ad'; g.lineWidth = 3 * dpr;
    for (const [room, sgn] of [[o[ix('room_left')] * 20, 1], [o[ix('room_right')] * 20, -1]]) {
      const f = sgn * room * nf, l = sgn * room * nl, [x1, y1] = P(f - 5 * tf, l - 5 * tl), [x2, y2] = P(f + 5 * tf, l + 5 * tl);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    }
    // rivals
    const base = OBS_LABELS.indexOf('opp0_x');
    for (let k = 0; k < N_OPP; k++) {
      const b = base + 5 * k;
      if (!o[b + 4]) continue;
      const [x, y] = P(o[b] * 50, o[b + 1] * 15);
      g.strokeStyle = SLOTS[1]; g.lineWidth = 2 * dpr; g.strokeRect(x - 5 * dpr, y - 9 * dpr, 10 * dpr, 18 * dpr);
    }
    // the car
    g.fillStyle = TEAMS[ctx.show.teams[i] % TEAMS.length].color;
    g.beginPath(); g.moveTo(cx, cy - 12 * dpr); g.lineTo(cx + 5 * dpr, cy + 10 * dpr); g.lineTo(cx - 5 * dpr, cy + 10 * dpr); g.closePath(); g.fill();
    g.fillStyle = '#9c9c9c'; g.font = `${11 * dpr}px system-ui`;
    g.fillText(`${(c.speed(i) * 3.6).toFixed(0)} km/h`, 8 * dpr, H - 10 * dpr);
  }

  function drawNet(acts, p, LAYERS) {
    const dpr = fitCanvas(net), g = net.getContext('2d'), W = net.width, H = net.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    const left = 150 * dpr, right = W - 70 * dpr, top = 10 * dpr, bottom = H - 10 * dpr;
    const xs = LAYERS.map((_, l) => left + (right - left) * l / (LAYERS.length - 1));
    const pos = LAYERS.map((n, l) => Array.from({length: n}, (_, k) => [xs[l], n === 1 ? (top + bottom) / 2 : top + (bottom - top) * (k + 0.5) / n]));
    // strongest incoming contributions per neuron
    let o = 0;
    for (let l = 0; l < LAYERS.length - 1; l++) {
      const a = LAYERS[l], b = LAYERS[l + 1];
      for (let u = 0; u < b; u++) {
        const contrib = [];
        for (let q = 0; q < a; q++) contrib.push([q, p[o + q * b + u] * acts[l][q]]);
        contrib.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
        for (const [q, v] of contrib.slice(0, l === 0 ? 4 : 3)) {
          g.strokeStyle = diverging(Math.sign(v)); g.globalAlpha = Math.min(0.85, 0.15 + Math.abs(v));
          g.lineWidth = Math.min(3, 0.5 + 2 * Math.abs(v)) * dpr;
          g.beginPath(); g.moveTo(...pos[l][q]); g.lineTo(...pos[l + 1][u]); g.stroke();
        }
      }
      o += a * b + b;
    }
    g.globalAlpha = 1;
    g.font = `${9 * dpr}px system-ui`; g.textBaseline = 'middle';
    pos.forEach((layer, l) => layer.forEach(([x, y], k) => {
      const r = (l === 0 ? 3 : l === LAYERS.length - 1 ? 7 : 5) * dpr;
      g.fillStyle = diverging(Math.max(-1, Math.min(1, l === 0 ? acts[l][k] / 2 : acts[l][k]))); g.strokeStyle = '#555'; g.lineWidth = 1;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke();
      if (l === 0) { g.fillStyle = '#9c9c9c'; g.textAlign = 'right'; g.fillText(nice(OBS_LABELS[k]).slice(0, 26), x - 7 * dpr, y); }
      if (l === LAYERS.length - 1) { g.fillStyle = '#efefef'; g.textAlign = 'left'; g.font = `${12 * dpr}px system-ui`; g.fillText(['steer', 'pedal', 'reverse'][k], x + 12 * dpr, y); g.font = `${9 * dpr}px system-ui`; }
    }));
  }

  function update() {
    const s = ctx.show;
    if (!s.race) return;
    if (s.race !== raceSeen) buildPick();
    const r = s.race, c = r.c, i = sel, o = s.obs.subarray(i * OBS_SIZE, (i + 1) * OBS_SIZE);
    const ppo = s.ppos[i], acts = activations(ppo, o), out = acts[acts.length - 1];
    drawSee(o, c, i);
    drawNet(acts, ppo.pi.p, ppo.pi.sizes);
    const status = c.dnf[i] ? 'retired' : r.finished[i] ? 'finished' : r.stopped[i] ? 'stopped' : 'driving';
    outEl.innerHTML = [['Steering', out[0], out[0] < -0.05 ? 'right' : out[0] > 0.05 ? 'left' : 'straight'],
      ['Pedal', out[1], out[1] >= 0 ? 'throttle' : 'brake'],
      ['Reverse', out[2], c.reverse[i] ? 'in reverse gear' : out[2] > 0.5 ? 'asking for reverse' : 'forward gear']].map(([k, v, w]) =>
      `<div class="out-row"><span>${k}</span><i><b style="left:${v < 0 ? 50 + 50 * v : 50}%;width:${50 * Math.abs(v)}%;background:${diverging(v)}"></b></i><em>${v.toFixed(2)} ${w}</em></div>`).join('')
      + `<p class="muted">${r.names[i]} is ${status}${c.dnf[i] ? '' : ` at ${(c.speed(i) * 3.6).toFixed(0)} km/h`}.</p>`;
    for (const row of rows) {
      const v = o[row.i], cl = Math.max(-1, Math.min(1, v));
      row.bar.style.left = (cl < 0 ? 50 + 50 * cl : 50) + '%'; row.bar.style.width = 50 * Math.abs(cl) + '%'; row.bar.style.background = diverging(cl);
      row.val.textContent = v.toFixed(2);
    }
  }

  ctx.frameHooks.push(t => { if (visible && t - last > 100) { last = t; update(); } });
  return {show() { visible = true; update(); }, hide() { visible = false; }};
}
