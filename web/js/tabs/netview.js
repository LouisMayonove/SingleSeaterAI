// The driver's network as neurons and links, to explore by hand (the Live tab's brain panel, docs/ux.md).
// Inputs on the left in their groups (the driver's view colours), the two hidden layers, the two outputs.
// At rest every neuron shows its strongest pull right now. Hovering a neuron lights up what feeds it, with
// the strongest pulls named in a tip; an input says what it measures. A click keeps a neuron selected.
import {OBS_LABELS} from '../brain.js';
import {GROUPS, groupOf, nice, OUTS, fitCanvas} from './brain.js';
import {diverging} from './colors.js';
import {esc} from '../util.js';

const FONT = '"Bahnschrift", "Barlow Condensed", "Roboto Condensed", "Arial Narrow", sans-serif';
const OUT_SAY = ['−1 steers right, +1 left', '−1 brakes, +1 full throttle; braking 1 s at a standstill selects reverse'];
const SHOW = 10;                     // incoming links drawn for the selected neuron; the tip names the first 5

export class NetView {
  // lit: optional () => the input group lit elsewhere (its key), which dims the other inputs while no neuron
  // is selected; onGroup(key, click): optional, called when a group name is hovered (key null on leaving) or clicked
  constructor(cv, tip, {lit = () => null, onGroup = null} = {}) {
    Object.assign(this, {cv, tip, lit, onGroup, hover: null, pinned: null, data: null, geo: null, overGroup: null});
    const at = e => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    const groupHover = (x, y, e) => {
      const gr = this.groupAt(x, y);
      if (this.onGroup && gr !== this.overGroup && e?.pointerType !== 'touch') { this.overGroup = gr; this.onGroup(gr, false); }
      return gr;
    };
    cv.addEventListener('pointermove', e => { const [x, y] = at(e); groupHover(x, y, e); this.hover = this.pick(x, y); this.redraw(); this.showTip(x, y); });
    cv.addEventListener('pointerleave', () => { if (this.overGroup) { this.overGroup = null; this.onGroup(null, false); } this.hover = null; this.redraw(); this.showTip(); });
    cv.addEventListener('click', e => {
      const [x, y] = at(e), gr = this.groupAt(x, y);
      if (gr && this.onGroup) { this.onGroup(gr, true); return; }
      const p = this.pick(x, y);
      this.pinned = p && !(this.pinned && p[0] === this.pinned[0] && p[1] === this.pinned[1]) ? p : null;
      this.redraw(); this.showTip(x, y);
    });
  }
  get sel() { return this.hover ?? this.pinned; }
  // ppo: the driver; acts: activations() of its current input
  draw(ppo, acts) { this.data = {ppo, acts}; this.redraw(); if (this.sel && !this.hover) this.showTip(); else if (this.hover) this.showTip(this.tipAt?.[0], this.tipAt?.[1]); }

  // the neuron nearest (x, y) in CSS pixels, within reach: [layer, index]
  pick(x, y) {
    const g = this.geo;
    if (!g) return null;
    let best = null, bd = Infinity;
    g.pos.forEach((layer, l) => {
      if (Math.abs(layer[0][0] - x) > 26) return;
      layer.forEach(([px, py], k) => { const d = (px - x) ** 2 + (py - y) ** 2; if (d < bd) { bd = d; best = [l, k]; } });
    });
    return best && bd < 26 ** 2 ? best : null;
  }

  // the input group whose name is at (x, y), left of the inputs
  groupAt(x, y) {
    const g = this.geo;
    return g && x < g.left - 6 ? g.brackets.find(b => y >= b.y0 - 4 && y <= b.y1 + 4)?.g ?? null : null;
  }

  // every incoming contribution into neuron u of layer l (> 0) right now: [[from, weight × value]], strongest first
  pulls(l, u) {
    const {ppo, acts} = this.data, net = ppo.pi, a = net.sizes[l - 1], b = net.sizes[l], o = net.offs[l - 1], p = net.p, out = [];
    for (let k = 0; k < a; k++) out.push([k, p[o + k * b + u] * acts[l - 1][k]]);
    return out.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
  }
  // and the outgoing ones from neuron k of layer l (< last)
  pushes(l, k) {
    const {ppo, acts} = this.data, net = ppo.pi, b = net.sizes[l + 1], o = net.offs[l], p = net.p, out = [];
    for (let u = 0; u < b; u++) out.push([u, p[o + k * b + u] * acts[l][k]]);
    return out.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
  }
  name(l, k) {
    const last = this.data.acts.length - 1;
    return l === 0 ? nice(OBS_LABELS[k]) : l === last ? OUTS[k] : `Layer ${l}, neuron ${k + 1}`;
  }

  redraw() {
    if (!this.data) return;
    const {cv} = this, {acts} = this.data, dpr = fitCanvas(cv), g = cv.getContext('2d'), W = cv.width / dpr, H = cv.height / dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const last = acts.length - 1, narrow = W < 520;
    const left = narrow ? 92 : 150, right = W - (narrow ? 70 : 96), top = 10, bottom = H - 10;
    const xs = acts.map((_, l) => left + (right - left) * l / last);
    // inputs: one column, a small gap between groups
    const gaps = groupOf.reduce((n, G, i) => n + (i && G !== groupOf[i - 1] ? 1 : 0), 0), unit = (bottom - top) / (acts[0].length + 2.5 * gaps);
    let y = top + unit / 2;
    const pos = [Array.from(acts[0], (_, i) => { if (i && groupOf[i] !== groupOf[i - 1]) y += 2.5 * unit; const p = [xs[0], y]; y += unit; return p; })];
    for (let l = 1; l <= last; l++) {
      const n = acts[l].length;
      pos.push(Array.from(acts[l], (_, k) => [xs[l], l === last ? top + (bottom - top) * (k + 1) / (n + 1) : top + (bottom - top) * (k + 0.5) / n]));
    }
    const brackets = [];
    this.geo = {pos, left, brackets};
    const sel = this.sel, litG = sel ? null : this.lit(), ga = k => !litG || groupOf[k].g === litG ? 1 : 0.13, line = (p, q, v, alpha) => {
      g.strokeStyle = diverging(Math.sign(v)); g.globalAlpha = alpha; g.lineWidth = Math.min(3.5, 0.6 + 2.5 * Math.abs(v));
      g.beginPath(); g.moveTo(...p); g.lineTo(...q); g.stroke();
    };
    // links: at rest each neuron's strongest pull; with a neuron selected, what feeds it (and, for an input, what it feeds)
    const lit = new Set();
    if (sel) {
      const [l, k] = sel;
      if (l > 0) for (const [j, v] of this.pulls(l, k).slice(0, SHOW)) { line(pos[l - 1][j], pos[l][k], v, Math.min(1, 0.35 + Math.abs(v))); lit.add(`${l - 1}:${j}`); }
      if (l < last) for (const [u, v] of this.pushes(l, k).slice(0, l === 0 ? 6 : 4)) { line(pos[l][k], pos[l + 1][u], v, 0.25); lit.add(`${l + 1}:${u}`); }
    } else {
      for (let l = 1; l <= last; l++) for (let u = 0; u < acts[l].length; u++) {
        for (const [j, v] of this.pulls(l, u).slice(0, l === last ? 4 : 1)) line(pos[l - 1][j], pos[l][u], v, Math.min(0.7, 0.12 + 0.6 * Math.abs(v)) * (l === 1 ? ga(j) : litG ? 0.35 : 1));
      }
    }
    g.globalAlpha = 1;
    // group names and brackets
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const G of GROUPS) {
      const idx = groupOf.map((x, i) => x === G ? i : -1).filter(i => i >= 0);
      if (!idx.length) continue;
      const y0 = pos[0][idx[0]][1] - unit / 2, y1 = pos[0][idx.at(-1)][1] + unit / 2, on = sel ? sel[0] === 0 && groupOf[sel[1]] === G : litG === G.g;
      brackets.push({g: G.g, y0, y1});
      g.globalAlpha = sel && !on ? 0.55 : litG && !on ? 0.13 : 1;
      g.strokeStyle = G.color; g.lineWidth = 2;
      g.beginPath(); g.moveTo(left - 8, y0); g.lineTo(left - 12, y0); g.lineTo(left - 12, y1); g.lineTo(left - 8, y1); g.stroke();
      g.fillStyle = on ? '#f2f2f4' : '#a3a3ad'; g.font = `600 ${narrow ? 10 : 11}px ${FONT}`;
      const name = G.name.toUpperCase(), maxW = left - 20;
      if (y1 - y0 >= 8) g.fillText(g.measureText(name).width > maxW ? name.split(/[ ,&]/)[0] : name, left - 17, (y0 + y1) / 2);
    }
    // neurons
    pos.forEach((layer, l) => layer.forEach(([x, y], k) => {
      const r = l === 0 ? Math.max(1.6, Math.min(3, unit * 0.42)) : l === last ? 8 : Math.max(2.4, Math.min(5, (bottom - top) / layer.length * 0.38));
      const me = sel && sel[0] === l && sel[1] === k, dim = sel && !me && !lit.has(`${l}:${k}`);
      g.globalAlpha = dim ? 0.35 : l === 0 ? ga(k) : 1;
      g.fillStyle = diverging(Math.max(-1, Math.min(1, l === 0 ? acts[l][k] / 2 : acts[l][k])));
      g.strokeStyle = l === 0 ? groupOf[k].color : '#0b0b0d'; g.lineWidth = l === 0 ? 0.8 : 1.2;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke();
      if (me) { g.globalAlpha = 1; g.strokeStyle = '#f2f2f4'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, r + 3, 0, 7); g.stroke(); }
      if (this.pinned && this.pinned[0] === l && this.pinned[1] === k && !me) { g.globalAlpha = 1; g.strokeStyle = '#f5c518'; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, r + 3, 0, 7); g.stroke(); }
      if (l === last) {
        g.globalAlpha = 1; g.textAlign = 'left'; g.fillStyle = '#f2f2f4'; g.font = `700 13px ${FONT}`;
        g.fillText(OUTS[k].toUpperCase(), x + 13, y - 6);
        g.fillStyle = '#a3a3ad'; g.font = `600 12px ${FONT}`; g.fillText(acts[l][k].toFixed(2), x + 13, y + 8);
      }
    }));
    g.globalAlpha = 1;
  }

  // the tip for the selected neuron, under the drawing at (x) or, for a kept one, under the neuron itself
  showTip(x, y) {
    const tip = this.tip, sel = this.sel;
    if (!sel || !this.data || !this.geo) { tip.style.display = 'none'; return; }
    if (x === undefined) [x, y] = this.geo.pos[sel[0]][sel[1]];
    this.tipAt = [x, y];
    const [l, k] = sel, {acts} = this.data, last = acts.length - 1, v = acts[l][k];
    let html;
    if (l === 0) {
      const G = groupOf[k];
      html = `<b style="color:${G.color}">${esc(G.name)}</b><div>${esc(nice(OBS_LABELS[k]))}<span>${v.toFixed(2)}</span></div><p>${esc(G.say)}</p>
        <p class="muted">Value as the network sees it: 0 is this input's usual value, ±1 a usual swing from it.</p>`;
    } else {
      const rows = this.pulls(l, k).slice(0, 5).map(([j, c]) => `<li><span>${esc(this.name(l - 1, j))}</span><span class="${c >= 0 ? 'pos' : 'neg'}">${c >= 0 ? '+' : '−'}${Math.abs(c).toFixed(2)}</span></li>`).join('');
      html = `<b>${l === last ? `Output: ${OUTS[k]}` : `Layer ${l}, neuron ${k + 1}`}</b><div>${l === last ? esc(OUT_SAY[k]) : 'Value'}<span>${v.toFixed(2)}</span></div>
        <p class="muted">Strongest pulls right now (weight × value):</p><ul>${rows}</ul>`;
    }
    tip.innerHTML = html + (this.pinned ? '<p class="muted">Kept selected: click it again to let go.</p>' : '<p class="muted">Click to keep it selected.</p>');
    tip.style.display = 'block';
    // under the drawing, never over it: a neuron's links run across the whole height between the layers, so a
    // tip beside the cursor hides the very connections it describes
    // (above it when the window has no room below)
    const box = this.cv.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.max(0, Math.min(box.width - w, x - w / 2))}px`;
    tip.style.top = `${box.bottom + 6 + h > innerHeight && box.top - 6 - h >= 0 ? -h - 6 : box.height + 6}px`;
  }
}
