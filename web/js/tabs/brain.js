// The driver's view (a camera mode of the Train tab, and the experiment viewer): the selected team's driver
// in the live timed run: what it senses,
// drawn where it comes from, its network firing beside it, and what it decides. Each kind of input has one
// colour, shared by the drawing, the network and the full list; hovering (or tapping) any of them lights
// up that group everywhere.
import {OBS_LABELS, OBS_SIZE, PREVIEW, SIDE_PREVIEW, N_OPP} from '../brain.js';
import {TEAMS} from '../config.js';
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
      : '<span class="muted">Hover or tap a colour, in the drawing, the network or the list of inputs, to see what it is and light up its other side.</span>';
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
    q('.brain-net').textContent = `Network ${s.ppos[0].pi.sizes.join(' → ')} · decides 10 times a second`;
    q('.hud-who .team').style.background = TEAMS[s.teams[sel] % TEAMS.length].color;
    q('.who-name').textContent = s.race.names[sel];
  }
  if (pick) pick.onclick = e => { const b = e.target.closest('button'); if (!b) return; sel = +b.dataset.i; buildPick(); update(); };

  // ------------------------------------------------------------ what the driver sees, from its own inputs; the car points up
  function drawSee(o, c, i) {
    const dpr = fitCanvas(see), g = see.getContext('2d'), W = see.width, H = see.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#0f1012'; g.fillRect(0, 0, W, H);
    const s = H * 0.80 / 310, cx = W / 2, cy = H - 120 * dpr;
    const P = (fwd, left) => [cx - left * s, cy - fwd * s];
    const col = name => GROUPS.find(G => G.g === name).color;
    const IP = OBS_LABELS.indexOf(`preview${PREVIEW[0]}_x`), IE = OBS_LABELS.indexOf(`ahead${SIDE_PREVIEW[0]}_edge_left`);
    // the track frame at the car, from its inputs: track direction (tf, tl) and left normal (nf, nl) in the
    // car frame, and its offset from the centreline; distances across the track run along that normal
    const ix = n => OBS_LABELS.indexOf(n), he = Math.atan2(o[ix('heading_sin')], o[ix('heading_cos')]);
    const tf = Math.cos(he), tl = -Math.sin(he), nf = Math.sin(he), nl = Math.cos(he), off = (o[ix('edge_right')] - o[ix('edge_left')]) * 10 / 2;
    const pts = [[-off * nf, -off * nl], ...PREVIEW.map((d, k) => [o[IP + 2 * k] * d, o[IP + 1 + 2 * k] * d])];
    const hw = SIDE_PREVIEW.map((d, k) => o[IE + 6 * k] * 10);
    const hwAt = f => { let w = hw[0]; SIDE_PREVIEW.forEach((d, k) => { if (f >= d) w = hw[k]; }); return w; };
    const label = (x, y, text, color, a, align = 'left') => {
      g.globalAlpha = a; g.font = `600 ${12 * dpr}px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = align;
      g.lineWidth = 3 * dpr; g.strokeStyle = '#0f1012'; g.strokeText(text, x, y); g.fillStyle = color; g.fillText(text, x, y); g.globalAlpha = 1;
    };
    // track edges ahead (from the edge inputs)
    g.lineWidth = 1.5 * dpr; g.lineJoin = 'round';
    g.globalAlpha = alpha('sides'); g.strokeStyle = col('sides');
    for (const side of [1, -1]) {
      g.beginPath();
      pts.forEach(([f, l], k) => {
        const nx = k ? pts[k][0] - pts[k - 1][0] : tf, ny = k ? pts[k][1] - pts[k - 1][1] : tl, L = Math.hypot(nx, ny) || 1;
        const [x, y] = P(f - ny / L * side * hwAt(f), l + nx / L * side * hwAt(f));
        if (k) g.lineTo(x, y); else g.moveTo(x, y);
      });
      g.stroke();
    }
    // the centreline points ahead
    g.globalAlpha = alpha('ahead'); g.strokeStyle = col('ahead'); g.fillStyle = col('ahead'); g.setLineDash([4 * dpr, 4 * dpr]);
    g.beginPath(); pts.forEach(([f, l], k) => { const [x, y] = P(f, l); if (k) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke(); g.setLineDash([]);
    pts.slice(1).forEach(([f, l], k) => {
      const [x, y] = P(f, l); g.beginPath(); g.arc(x, y, 4 * dpr, 0, 7); g.fill();
      if ([2, 5, 9].includes(k)) label(x + 9 * dpr, y, `${PREVIEW[k]} m`, col('ahead'), alpha('ahead'));
    });
    // walls beside the car, with the room to each
    g.globalAlpha = alpha('where'); g.strokeStyle = col('where'); g.lineWidth = 3 * dpr;
    for (const [room, sgn] of [[o[ix('room_left')] * 20, 1], [o[ix('room_right')] * 20, -1]]) {
      const f = sgn * room * nf, l = sgn * room * nl, [x1, y1] = P(f - 5 * tf, l - 5 * tl), [x2, y2] = P(f + 5 * tf, l + 5 * tl);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
      const [lx, ly] = P(f, l); label(lx + (sgn > 0 ? -8 : 8) * dpr, ly, `${room.toFixed(0)} m`, col('where'), alpha('where'), sgn > 0 ? 'right' : 'left');
    }
    // rivals
    const base = OBS_LABELS.indexOf('opp0_x');
    g.strokeStyle = col('rivals'); g.lineWidth = 2 * dpr; g.globalAlpha = alpha('rivals');
    for (let k = 0; k < N_OPP; k++) {
      const b = base + 5 * k;
      if (!o[b + 4]) continue;
      const [x, y] = P(o[b] * 50, o[b + 1] * 15);
      g.strokeRect(x - 6 * dpr, y - 10 * dpr, 12 * dpr, 20 * dpr);
    }
    // the car
    g.globalAlpha = 1;
    g.save(); g.translate(cx, cy); g.rotate(-Math.PI / 2); g.scale(5.6 * dpr, 5.6 * dpr);
    g.fillStyle = '#0c0d0f';
    for (const [wx, wy] of [[1.6, 0.85], [1.6, -0.85], [-1.9, 0.85], [-1.9, -0.85]]) g.fillRect(wx - 0.36, wy - 0.3, 0.72, 0.6);
    g.fillStyle = TEAMS[ctx.show.teams[i] % TEAMS.length].color;
    g.beginPath(); g.moveTo(2.8, 0); g.lineTo(1.2, 0.45); g.lineTo(-1.4, 0.75); g.lineTo(-2.4, 0.6); g.lineTo(-2.4, -0.6); g.lineTo(-1.4, -0.75); g.lineTo(1.2, -0.45); g.closePath(); g.fill();
    g.fillRect(2.35, -1, 0.45, 2); g.fillRect(-2.8, -0.85, 0.45, 1.7);
    g.restore();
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
    drawSee(o, c, i);
    drawNet(acts, ppo.pi.p, ppo.pi.sizes);
    const state = c.dnf[i] ? 'Retired' : r.finished[i] ? 'Finished' : r.stopped[i] ? 'Stopped' : 'Driving';
    q('.who-state').textContent = `${state} · ${r.laps[i] ? `lap ${Math.min(r.laps[i] + 1, r.cfg.nLaps)}` : 'lap 1'}`;
    q('.out-speed').textContent = c.dnf[i] ? 0 : (c.speed(i) * 3.6).toFixed(0);
    const words = [out[0] < -0.05 ? 'right' : out[0] > 0.05 ? 'left' : 'straight', out[1] >= 0 ? 'throttle' : 'brake', c.reverse[i] ? 'reverse' : out[2] > 0.5 ? 'asks' : 'forward'];
    outEl.innerHTML = OUTS.map((k, j) => {
      const v = out[j];
      return `<div class="o"><span class="label">${k}</span><i><b style="left:${v < 0 ? 50 + 50 * v : 50}%;width:${50 * Math.abs(v)}%;background:${diverging(v)}"></b></i><span class="num">${v.toFixed(2)} <span class="muted">${words[j]}</span></span></div>`;
    }).join('');
    if (!inEl.hidden) for (const row of rows) {
      const v = o[row.i], cl = Math.max(-1, Math.min(1, v));
      row.bar.style.left = (cl < 0 ? 50 + 50 * cl : 50) + '%'; row.bar.style.width = 50 * Math.abs(cl) + '%'; row.bar.style.background = diverging(cl);
      row.val.textContent = v.toFixed(2);
    }
  }

  ctx.frameHooks.push(t => { if (visible && t - last > (still.matches ? 1000 : 100)) { last = t; update(); } });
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
