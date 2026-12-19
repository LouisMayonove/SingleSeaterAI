// The brain panel of the Live tab, under the track (docs/ux.md): the followed car's network as it drives (or
// the leader's), neurons and links to explore by hand (tabs/netview.js), then what it decides, in plain words, and the
// personality discovered for its team (tabs/probe.js). The full driver's view (tabs/brain.js) is one click away.
import {activations, fitCanvas} from './brain.js';
import {diverging} from './colors.js';
import {team} from '../config.js';
import {esc} from '../util.js';
import {NetView} from './netview.js';

const FONT = '600 11px "Bahnschrift", "Barlow Condensed", "Roboto Condensed", "Arial Narrow", sans-serif';
const NAMES = ['Senses', 'Thinking', 'Thinking', 'Decision'];

// A network's layers (activations(): inputs, hidden layers, outputs) as blocks of cells, left to right, every
// block `rows` cells tall. labels: a caption under each block.
export function drawLayers(cv, acts, {rows = 16, labels = true} = {}) {
  const dpr = fitCanvas(cv), g = cv.getContext('2d'), W = cv.width / dpr, H = cv.height / dpr;
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const cols = acts.map(a => Math.ceil(a.length / rows)), gap = 18, foot = labels ? 16 : 0;
  const cell = Math.max(2, Math.min((W - gap * (acts.length - 1)) / cols.reduce((a, b) => a + b, 0), (H - foot) / rows));
  const total = cols.reduce((a, b) => a + b, 0) * cell + gap * (acts.length - 1);
  let x = (W - total) / 2;
  const top = (H - foot - rows * cell) / 2;
  acts.forEach((a, l) => {
    const n = a.length, last = l === acts.length - 1, r = last ? n : rows, y0 = last ? top + (rows - n) * cell / 2 : top;
    for (let k = 0; k < n; k++) {
      const cx = x + Math.floor(k / r) * cell, cy = y0 + (k % r) * cell;
      g.fillStyle = diverging(a[k]);
      g.fillRect(cx + 0.5, cy + 0.5, cell - 1, cell - 1);
    }
    const w = cols[l] * cell;
    if (labels) {
      g.font = FONT; g.fillStyle = '#8c8c96'; g.textAlign = 'center'; g.textBaseline = 'bottom';
      g.textAlign = last ? 'right' : 'center';                // the last caption ends at the block, inside the canvas
      g.fillText(l === 0 ? `${NAMES[0]} ${n}` : last ? NAMES[3] : `${n}`, last ? Math.min(W - 1, x + w + 8) : x + w / 2, H - 1);
    }
    if (!last) {                                             // a faint arrow to the next layer
      g.strokeStyle = '#34343c'; g.lineWidth = 1.5; g.beginPath();
      const ay = top + rows * cell / 2, ax = x + w + 5;
      g.moveTo(ax, ay - 4); g.lineTo(ax + 6, ay); g.lineTo(ax, ay + 4); g.stroke();
    }
    x += w + gap;
  });
}

// What the outputs mean, in a few words: [steer (-1 right .. 1 left), pedal (-1 brake .. 1 throttle)]
export function sayOutputs(out) {
  const [s, p] = out;
  const pedal = p > 0.6 ? 'Full throttle' : p > 0.15 ? 'On the throttle' : p < -0.6 ? 'Braking hard' : p < -0.15 ? 'Braking' : 'Coasting';
  const steer = s > 0.5 ? 'turning hard left' : s > 0.12 ? 'turning left' : s < -0.5 ? 'turning hard right' : s < -0.12 ? 'turning right' : 'straight on';
  return `${pedal}, ${steer}`;
}
// a centred bar for a value in -1..1
export function setBar(el, v) {
  const c = Math.max(-1, Math.min(1, v)), b = el.querySelector('b');
  b.style.left = (c < 0 ? 50 + 50 * c : 50) + '%'; b.style.width = 50 * Math.abs(c) + '%';
}
export const chips = words => words.map(w => `<span class="trait${/Still learning/.test(w) ? ' muted' : ''}">${esc(w)}</span>`).join('');

export function init(root, ctx) {
  const q = s => root.querySelector(s);
  const cv = q('.bp-net'), name = q('.bp-name'), sw = q('.bp-sw'), traits = q('.bp-traits'), say = q('.bp-say');
  const steer = q('.bp-steer'), pedal = q('.bp-pedal'), who = q('.bp-who');
  let last = 0, shownTeam = -1, wordsKey = '';
  const net = new NetView(cv, q('.bp-tip'));
  q('.bp-full').onclick = () => ctx.driverView();

  function update() {
    const s = ctx.show;
    if (!s.race || !s.ppos) return;
    const i = s.focus >= 0 ? s.focus : ctx.leader(), id = s.teams[i];
    const o = s.obs.subarray(i * s.obs.length / s.race.n, (i + 1) * s.obs.length / s.race.n);
    const acts = activations(s.ppos[i], o), out = acts.at(-1);
    net.draw(s.ppos[i], acts);
    if (id !== shownTeam) { shownTeam = id; name.textContent = team(id).name; sw.style.background = team(id).color; wordsKey = ''; }
    who.textContent = s.focus >= 0 ? 'Followed car' : 'Leading car · click a car to switch';
    const w = ctx.traits()?.words[id] ?? [], k = w.join('|');
    if (k !== wordsKey) { wordsKey = k; traits.innerHTML = chips(w); }
    const r = s.race, c = r.c;
    say.textContent = c.dnf[i] ? 'Out of the run' : r.finished[i] ? 'Finished' : r.stopped[i] ? 'Stopped: no progress for a few seconds' : sayOutputs(out);
    setBar(steer, -out[0]); setBar(pedal, out[1]);       // steering drawn left to the left
  }
  ctx.frameHooks.push(t => {
    if (!ctx.visible('train') || ctx.show.cam === 'driver' || root.hidden) return;
    if (t - last > 120) { last = t; update(); }
  });
  return {refresh() { wordsKey = ''; }};
}
