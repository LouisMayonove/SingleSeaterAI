// The setup lab's side view of the car: an open-wheel single-seater drawn to scale (the simulation's 3.6 m
// wheelbase, 103 px per metre), facing left, with
//   - its wings' elements tilted by the front and rear wing angles (upside-down wings: the trailing edge
//     rises as the angle grows),
//   - front and rear downforce pressing on the wings and drag pulling back, as arrows drawn to scale,
//   - the air flowing past it: streamlines that lift over the car, run fastest under the floor, are thrown
//     up behind the rear wing (more with more wing) and churn in a wake that grows with drag. Their speed
//     and strength follow the car's speed. Static when the visitor prefers reduced motion.
// createCarView(figure) -> {update({fw, rw, kmh, front, rear, drag, color}), start(), stop()}

const NS = 'http://www.w3.org/2000/svg';
const W = 820, H = 268, GROUND = 254;
const FRONT = {cx: 215, cy: 217, r: 37}, REAR = {cx: 585, cy: 215, r: 39};
const ARROW = 6;                     // px per kN
const STREAMS = [58, 94, 120, 144, 168, 194];    // heights above the ground (px) of the streamlines over the car

// top of the car seen from the side (screen y), x by x, for the streamlines to flow over
const BODY_TOP = [[112, 210], [210, 192], [300, 180], [334, 174], [360, 152], [384, 152], [404, 166], [414, 150], [452, 146], [462, 154], [600, 186], [668, 200], [670, 254]];
function topAt(x) {
  let y = GROUND;
  if (x >= 96 && x <= 182) y = Math.min(y, 214);                                     // front wing endplate
  if (x >= 618 && x <= 704) y = Math.min(y, 138);                                    // rear wing endplate
  for (const w of [FRONT, REAR]) if (Math.abs(x - w.cx) < w.r) y = Math.min(y, w.cy - Math.sqrt(w.r ** 2 - (x - w.cx) ** 2));
  for (let i = 1; i < BODY_TOP.length; i++) {
    const [x0, y0] = BODY_TOP[i - 1], [x1, y1] = BODY_TOP[i];
    if (x >= x0 && x <= x1) y = Math.min(y, y0 + (y1 - y0) * (x - x0) / (x1 - x0));
  }
  return y;
}
const XS = Array.from({length: W / 6 + 1}, (_, i) => i * 6);
const smooth = (a, s) => a.map((_, i) => { let t = 0, n = 0; for (let k = -s; k <= s; k++) { const j = i + k; if (j >= 0 && j < a.length) { const w = Math.exp(-(k * k) / (s * s / 2)); t += a[j] * w; n += w; } } return t / n; });
const HEIGHT = smooth(XS.map(x => GROUND - topAt(x)), 7);       // the car's outline, softened: air starts rising before it

function carMarkup() {
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Side view of the car: downforce on the front and rear wings and drag, drawn to scale, and the air flowing past">
  <g class="flow"></g>
  <line class="ground" x1="0" y1="${GROUND}" x2="${W}" y2="${GROUND}"/>
  <path class="floor" d="M262 240 L606 240 L664 224 L668 230 L612 246 L262 246 Z"/>
  <path class="body" d="M112 210 Q150 200 210 192 L300 180 Q318 176 334 174 L402 172 L414 152 Q430 145 452 147 L462 154 Q530 166 600 186 L652 196 L668 200 L668 212 L640 214 L300 224 L220 222 L150 219 L116 216 Z"/>
  <path class="pod" d="M296 198 L308 193 L470 195 Q522 200 550 226 L550 238 L296 238 Z"/>
  <path class="dark" d="M296 198 L308 193 L310 236 L296 238 Z"/>
  <path class="stripe" d="M214 196 L300 186 L402 178"/>
  <path class="stripe" d="M462 160 Q532 172 600 191"/>
  <path class="dark" d="M415 153 L431 150 L433 161 L417 163 Z"/>
  <path class="dark" d="M338 175 L400 173 L398 180 L340 181 Z"/>
  <circle class="helmet" cx="372" cy="164" r="11"/><path class="dark" d="M362 160 L374 158 L375 165 L362 166 Z"/>
  <path class="halo" d="M336 176 Q342 156 372 151 Q398 150 405 168"/>
  <line class="pylon" x1="150" y1="210" x2="150" y2="228"/>
  <line class="pylon" x1="642" y1="200" x2="654" y2="174"/>
  <rect class="plate" x="96" y="214" width="86" height="30" rx="3"/>
  <g class="wing" id="cvFwMain"><rect x="0" y="-2.5" width="60" height="5" rx="2"/></g>
  <g class="wing" id="cvFwFlap"><rect x="0" y="-2" width="34" height="4" rx="2"/></g>
  <rect class="plate" x="618" y="138" width="86" height="74" rx="3"/>
  <g class="wing" id="cvRwMain"><rect x="0" y="-3.5" width="58" height="7" rx="3"/></g>
  <g class="wing" id="cvRwFlap"><rect x="0" y="-2.5" width="40" height="5" rx="2"/></g>
  <rect class="wing" x="636" y="203" width="44" height="4" rx="2"/>
  ${[FRONT, REAR].map(w => `<circle class="tyre" cx="${w.cx}" cy="${w.cy}" r="${w.r - 5}"/><circle class="rim" cx="${w.cx}" cy="${w.cy}" r="${w.r * 0.58}"/><circle class="hub" cx="${w.cx}" cy="${w.cy}" r="6"/>`).join('')}
  <g class="force down" id="cvF"><line/><path/><text text-anchor="middle"/></g>
  <g class="force down" id="cvR"><line/><path/><text text-anchor="middle"/></g>
  <g class="force drag" id="cvD"><line/><path/><text/></g>
  <text class="cap" x="14" y="24"></text>
</svg>`;
}

export function createCarView(fig) {
  fig.innerHTML = carMarkup();
  const svg = fig.querySelector('svg'), q = s => svg.querySelector(s), flowG = q('.flow');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const lines = [...STREAMS.map(a => ({a})), {a: 6, floor: true}].map((l, i) => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('class', 'stream' + (l.floor ? ' under' : ''));
    flowG.appendChild(p);
    return {...l, i, el: p, off: Math.random() * 32};
  });
  let s = {fw: 0.5, rw: 0.5, kmh: 250, front: 0, rear: 0, drag: 0}, raf = 0, last = 0, phase = 0, running = false;

  // the streamlines for the current wings and drag; phase moves the wake
  function paths() {
    const wake = 2 + 1.6 * s.drag;                                          // px of churn behind the car
    const up = 6 + 20 * s.rw;                                               // the rear wing throws the air up behind it
    for (const l of lines) {
      if (l.floor) { l.el.setAttribute('d', `M0 ${GROUND - l.a} L${W} ${GROUND - l.a}`); continue; }
      const ys = XS.map((x, k) => {
        const h = HEIGHT[k];
        let a = l.a + Math.max(0, h + 12 - l.a) + h * 0.35 * Math.exp(-Math.max(0, l.a - h) / 45);
        if (x > 660) a += up * Math.exp(-(((l.a - 100) / 50) ** 2)) * Math.min(1, (x - 660) / 120);
        if (x > 690) a += wake * Math.exp(-(((l.a - 100) / 60) ** 2)) * Math.min(1, (x - 690) / 70) * Math.sin(x / 13 + l.i * 1.7 - phase);
        return a;
      });
      l.ys = smooth(ys, 6);
    }
    // streamlines never cross: each stays at least 11 px above the one below it
    const up2 = lines.filter(l => !l.floor);
    for (let k = 1; k < up2.length; k++) up2[k].ys = up2[k].ys.map((y, j) => Math.max(y, up2[k - 1].ys[j] + 9));
    for (const l of up2) l.el.setAttribute('d', 'M' + XS.map((x, k) => `${x} ${(GROUND - l.ys[k]).toFixed(1)}`).join(' L'));
  }

  function arrow(g, x, tip, len, label) {
    const [ln, hd, tx] = g.children, y0 = tip - len;
    ln.setAttribute('x1', x); ln.setAttribute('x2', x); ln.setAttribute('y1', y0); ln.setAttribute('y2', tip - 8);
    hd.setAttribute('d', `M${x - 7} ${tip - 11} L${x} ${tip} L${x + 7} ${tip - 11} Z`);
    tx.setAttribute('x', x); tx.setAttribute('y', y0 - 8); tx.textContent = label;
  }

  function update(next) {
    s = {...s, ...next};
    // upside-down wings: the trailing edge (towards the back, on the right) rises with the angle
    // each wing: a main plane tilting about its leading edge, and a flap that starts just above and ahead of
    // the main plane's trailing edge and tilts more steeply
    const wing = (main, flap, x, y, len, a0, a1, fa0, fa1, w) => {
      const am = -(a0 + (a1 - a0) * w), af = -(fa0 + (fa1 - fa0) * w), r = am * Math.PI / 180;
      q(main).setAttribute('transform', `translate(${x} ${y}) rotate(${am})`);
      q(flap).setAttribute('transform', `translate(${x + len * Math.cos(r) - 8} ${y + len * Math.sin(r) - 5}) rotate(${af})`);
    };
    wing('#cvFwMain', '#cvFwFlap', 98, 242, 60, 2, 7, 10, 28, s.fw);
    wing('#cvRwMain', '#cvRwFlap', 622, 184, 58, 3, 11, 12, 40, s.rw);
    arrow(q('#cvF'), 136, 211, Math.max(14, s.front * ARROW), `${s.front.toFixed(1)} kN`);
    arrow(q('#cvR'), 661, 134, Math.max(14, s.rear * ARROW), `${s.rear.toFixed(1)} kN`);
    const d = q('#cvD'), [ln, hd, tx] = d.children, x0 = 714, len = Math.max(14, s.drag * ARROW), y = 176;
    ln.setAttribute('x1', x0); ln.setAttribute('x2', x0 + len - 8); ln.setAttribute('y1', y); ln.setAttribute('y2', y);
    hd.setAttribute('d', `M${x0 + len - 11} ${y - 7} L${x0 + len} ${y} L${x0 + len - 11} ${y + 7} Z`);
    tx.setAttribute('x', x0); tx.setAttribute('y', y - 14); tx.textContent = `Drag ${s.drag.toFixed(1)} kN`;
    svg.style.setProperty('--team', s.color || 'var(--text-3)');
    q('.cap').textContent = `Air flowing past at ${s.kmh} km/h`;
    const vis = 0.18 + 0.55 * Math.min(1, s.kmh / 300);
    for (const l of lines) l.el.style.opacity = l.floor ? Math.min(1, vis + 0.15) : vis;
    paths();
    if (!running || still.matches) draw(0);
  }

  // one frame: dashes move with the air (faster under the floor), the wake churns
  function draw(dt) {
    const v = s.kmh * 1.1;                                                 // px/s on screen
    phase += dt * s.kmh / 40;
    for (const l of lines) { l.off -= dt * v * (l.floor ? 1.5 : 1); l.el.style.strokeDashoffset = l.off.toFixed(1); }
    if (dt) paths();
  }
  const loop = t => {
    if (!running) return;
    const dt = last ? Math.min(0.05, (t - last) / 1000) : 0; last = t;
    if (!still.matches) draw(dt);
    raf = requestAnimationFrame(loop);
  };
  return {
    update,
    start() { if (running) return; running = true; last = 0; raf = requestAnimationFrame(loop); },
    stop() { running = false; cancelAnimationFrame(raf); },
  };
}
