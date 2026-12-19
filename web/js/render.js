import {SURFACES} from './track.js';
import {wheelPositions} from './physics.js';

// Draws a track and cars on a canvas. North is up; 1 unit = 1 metre in world space.
//
// Camera modes: 'fit' shows the whole circuit, 'follow' tracks one car (wheel or buttons to zoom), 'driver'
// sits behind one car and turns with it, the car pointing up at (0.5, anchor) of the canvas (the driver's view).

export const THEME = {   // the colours of docs/ui.md (--stage, --text, --yellow, --red)
  grass: '#0f1012', runoff: '#3b3832', asphalt: '#2b2b31', edge: '#d7d7de', wall: '#8c8c96',
  start: '#f2f2f4', label: '#f2f2f4', labelBg: 'rgba(11,11,13,0.85)', marker: '#e8202a',
};
const FONT = '"Bahnschrift", "Barlow Condensed", "Roboto Condensed", "Arial Narrow", sans-serif';

// Aerial photographs for checking real circuits (the Tracks tab, off until asked for): Esri World Imagery tiles.
// Loading them sends requests to Esri; nothing from them is stored or used by the simulation.
export const AERIAL = {
  url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  maxZoom: 19,
  credit: 'Aerial imagery: Esri, Maxar, Earthstar Geographics and the GIS User Community',
};

// Skid marks, tyre smoke and run-off spray, from the fields the simulation writes for drawing
// (physics.js: slideF/slideR in W, spinR, lockF, the surface under each wheel, wheelPositions).
// step(race) after every physics step records what happened; a TrackView with .fx draws it at the
// simulated time fx.now: marks under the cars, smoke under them, thrown grass and gravel over them.
// Particles move as a pure function of their age, so any number of views draw the same moment.
// Thresholds from the backend's measurements (three tracks, a phase-2 driver): normal cornering stays
// under 70 kW of front sliding and 28 kW of rear; marks start there and are full at 180 / 45 kW.
const SURF_KEYS = ['surfFL', 'surfFR', 'surfRL', 'surfRR'];
const MARK_COLOR = ['4,4,6', '4,4,6', '13,29,17', '38,32,22'];      // by surface: track, tarmac run-off, grass, gravel
const SPRAY = {2: ['#3f7a45', '#5a4630', '#4f8a4a'], 3: ['#8a7a5c', '#6b5f48', '#a39373']};
const MAX_MARKS = 6000, MAX_PARTS = 1500;
const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

export class TrackFx {
  constructor() { this.wp = new Float64Array(8); this.clear(); }
  clear() { this.marks = []; this.last = new Map(); this.parts = []; this.now = 0; this.seed = 12345; }
  rnd() { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }

  step(race) {
    const c = race.c, t = race.t, wp = this.wp;
    for (let i = 0; i < race.n; i++) {
      if (!c.active[i] || c.dnf[i]) { for (let w = 0; w < 4; w++) this.last.delete(4 * i + w); continue; }
      wheelPositions(c, i, wp);
      const [vx, vy] = c.worldVel(i), sp = Math.hypot(vx, vy), pedal = Math.max(0, c.pedal[i]);
      const sF = clamp01((c.slideF[i] - 70e3) / 110e3), sR = clamp01((c.slideR[i] - 28e3) / 17e3);
      for (let w = 0; w < 4; w++) {
        const front = w < 2, surf = c[SURF_KEYS[w]][i], onTarmac = surf <= 1, key = 4 * i + w;
        const s = front ? Math.max(sF, c.lockF[i]) : Math.max(sR, c.spinR[i]);
        const x = wp[2 * w], y = wp[2 * w + 1], prev = this.last.get(key);
        // marks: rubber on tarmac when the tyre slides; ruts in grass and gravel whenever the wheel rolls there
        const a = onTarmac ? (s > 0 ? 0.25 + 0.5 * s : 0) : sp > 2 ? 0.3 + 0.35 * Math.max(s, front ? 0 : pedal) : 0;
        if (a > 0 && prev && (x - prev[0]) ** 2 + (y - prev[1]) ** 2 < 25) this.marks.push({x0: prev[0], y0: prev[1], x1: x, y1: y, a, col: surf});
        this.last.set(key, [x, y]);
        if (onTarmac) {
          // smoke from a hard slide, a lock-up or wheelspin: left behind, drifting a little with the car
          if (s > 0.25 && this.rnd() < s * 0.8) {
            const k = 0.15 + 0.15 * this.rnd();
            this.parts.push({kind: 0, x, y, vx: vx * k + (this.rnd() - 0.5) * 2, vy: vy * k + (this.rnd() - 0.5) * 2, t0: t, life: 1.1 + 0.9 * this.rnd(),
              r0: 0.35, r1: 2.2 + 2.2 * s, a: 0.1 + 0.16 * s, col: '214,214,220'});
          }
        } else if (sp > 3) {
          // spray: grass and gravel thrown back from the tyre, more with speed, throttle and wheelspin; gravel heavier and dustier
          const gravel = surf === 3, rate = Math.min(1.6, sp / 25) * (front ? 0.35 : 0.5 + pedal + 2 * c.spinR[i]) * (gravel ? 1.4 : 1);
          let n = Math.floor(rate * 2 + this.rnd());
          const cols = SPRAY[surf] ?? SPRAY[2];
          while (n-- > 0) {
            const k = (front ? 0.35 : 0.2) + 0.45 * this.rnd() - (front ? 0 : 0.5 * c.spinR[i]), ang = (this.rnd() - 0.5) * 1.2, cs = Math.cos(ang), sn = Math.sin(ang);
            this.parts.push({kind: 1, x, y, vx: (vx * cs - vy * sn) * k, vy: (vx * sn + vy * cs) * k, t0: t, life: (gravel ? 0.35 : 0.5) + 0.35 * this.rnd(),
              size: (gravel ? 0.13 : 0.18) + 0.14 * this.rnd(), fill: cols[(this.rnd() * cols.length) | 0]});
          }
          if (gravel && this.rnd() < 0.5 * rate) this.parts.push({kind: 0, x, y, vx: vx * 0.25, vy: vy * 0.25, t0: t, life: 1.4 + this.rnd(),
            r0: 0.5, r1: 3.5, a: 0.14, col: '163,147,115'});
        }
      }
    }
    if (this.marks.length > MAX_MARKS) this.marks.splice(0, this.marks.length - MAX_MARKS + 500);
    if (this.parts.length > MAX_PARTS || (race.t * 20 | 0) % 10 === 0) this.parts = this.parts.filter(p => t - p.t0 < p.life).slice(-MAX_PARTS);
  }

  // in world coordinates (the view's transform is set); sc: canvas pixels a metre
  drawMarks(ctx, sc) {
    if (!this.marks.length || 0.3 * sc < 0.4) return;           // narrower than half a pixel: not worth drawing
    ctx.lineWidth = 0.32; ctx.lineCap = 'round';
    const groups = new Map();
    for (const m of this.marks) {
      const k = m.col * 8 + Math.min(7, Math.round(m.a * 10));
      let p = groups.get(k);
      if (!p) groups.set(k, p = new Path2D());
      p.moveTo(m.x0, m.y0); p.lineTo(m.x1, m.y1);
    }
    for (const [k, p] of groups) { ctx.strokeStyle = `rgba(${MARK_COLOR[k >> 3] ?? MARK_COLOR[0]},${(k & 7) / 10})`; ctx.stroke(p); }
    ctx.lineCap = 'butt';
  }
  puff(ctx, col) {
    this.puffs ??= new Map();
    let g = this.puffs.get(col);
    if (!g) {
      g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, `rgba(${col},1)`); g.addColorStop(0.45, `rgba(${col},0.55)`); g.addColorStop(1, `rgba(${col},0)`);
      this.puffs.set(col, g);
    }
    return g;
  }
  drawParts(ctx, sc, kind) {
    if (!this.parts.length || sc < 1.5) return;
    const now = this.now;
    for (const p of this.parts) {
      if (p.kind !== kind) continue;
      const age = now - p.t0;
      if (age < 0 || age > p.life) continue;
      const f = age / p.life, tau = kind ? 0.3 : 0.7, d = tau * (1 - Math.exp(-age / tau));
      const x = p.x + p.vx * d, y = p.y + p.vy * d;
      if (kind === 0) {          // a soft puff: a radial gradient of radius 1, scaled
        const rr = p.r0 + (p.r1 - p.r0) * Math.sqrt(f);
        ctx.fillStyle = this.puff(ctx, p.col);
        ctx.globalAlpha = Math.min(1, 1.6 * p.a * (1 - f) * (1 - f));
        ctx.save(); ctx.translate(x, y); ctx.scale(rr, rr);
        ctx.beginPath(); ctx.arc(0, 0, 1, 0, 7); ctx.fill();
        ctx.restore();
      } else {
        ctx.globalAlpha = 1 - f * f; ctx.fillStyle = p.fill;
        ctx.fillRect(x - p.size / 2, y - p.size / 2, p.size, p.size);
      }
    }
    ctx.globalAlpha = 1;
  }
}

export class TrackView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.mode = 'fit';
    this.zoom = 3;                  // pixels per metre in follow mode (CSS pixels)
    this.cam = null;
    this.insetLeft = 0;             // CSS px on the left covered by an overlay (the Live tab's timing tower): the whole track fits beside it
    this.view = null;               // fit mode, zoomed or panned by hand: {k: zoom over the fitted scale, cx, cy (m)}
    this.aerial = null;             // {origin: [lat, lon] of x = y = 0, alpha: opacity of the track drawn over it}
    this.lineColors = null;         // a colour per point to draw the centreline in (the speed limit on the Tracks tab), or null
    this.marker = null;             // a distance along the lap (m) to mark with a dot, or null
    this.fx = null;                 // a TrackFx: skid marks, smoke and spray to draw, or null
    this.thin = false;              // a thumbnail: the track alone on a transparent background
    this.heading = null;            // driver mode: the direction drawn pointing up (rad), or null for the car's own
    this.anchor = 0.72;             // driver mode: how far down the canvas the car sits
    this.scaleInset = 12;           // CSS pixels between the scale bar and the right edge (room for controls)
    this.tiles = new Map();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    canvas.addEventListener('wheel', e => {
      if (this.mode !== 'follow') return;
      e.preventDefault();
      this.zoom = Math.min(40, Math.max(0.6, this.zoom * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015))));
    }, {passive: false});
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    this.canvas.height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.last) this.draw(...this.last);          // resizing clears the canvas: redraw the last frame
  }

  setTrack(tr) {
    this.track = tr;
    const n = tr.n;
    const loop = off => {        // closed polyline at lateral offset off(i) (left +)
      const p = new Path2D();
      for (let i = 0; i <= n; i++) {
        const k = i % n, d = off(k), x = tr.px[k] + tr.vnx[k] * d, y = tr.py[k] + tr.vny[k] * d;
        if (i === 0) p.moveTo(x, y); else p.lineTo(x, y);
      }
      p.closePath();
      return p;
    };
    const ring = (a, b) => { const p = new Path2D(); p.addPath(a); p.addPath(b); return p; };
    this.edgeL = loop(k => tr.hw[k]); this.edgeR = loop(k => -tr.hw[k]);
    this.wallLp = loop(k => tr.wallL[k]); this.wallRp = loop(k => -tr.wallR[k]);
    this.asphalt = ring(this.edgeL, this.edgeR);
    // run-off between the track edge and the wall, one path per surface, one polygon per stretch
    this.runoffP = SURFACES.map(() => new Path2D());
    for (const [side, surf, wall] of [[1, tr.surfL, tr.wallL], [-1, tr.surfR, tr.wallR]]) {
      const at = (k, d) => [tr.px[k] + tr.vnx[k] * d * side, tr.py[k] + tr.vny[k] * d * side];
      let a = 0;
      while (a < n && surf[a] === surf[(a - 1 + n) % n]) a++;
      if (a === n) a = 0;
      for (let j = 0; j < n;) {
        const q = surf[(a + j) % n];
        let len = 1;
        while (j + len < n && surf[(a + j + len) % n] === q) len++;
        const idx = Array.from({length: len + 1}, (_, t) => (a + j + t) % n), p = this.runoffP[q];
        idx.forEach((k, t) => { const [x, y] = at(k, tr.hw[k]); if (t) p.lineTo(x, y); else p.moveTo(x, y); });
        for (const k of idx.reverse()) p.lineTo(...at(k, wall[k]));
        p.closePath();
        j += len;
      }
    }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) for (const d of [tr.wallL[i], -tr.wallR[i]]) {
      const x = tr.px[i] + tr.vnx[i] * d, y = tr.py[i] + tr.vny[i] * d;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    this.bounds = {x0, x1, y0, y1};
    this.cam = null; this.view = null;
  }

  // the scale (canvas pixels a metre) that fits the whole circuit, before any hand zoom
  fitScale() {
    const b = this.bounds;
    return Math.min((this.canvas.width - this.insetLeft * this.dpr) / (b.x1 - b.x0), this.canvas.height / (b.y1 - b.y0)) * 0.94;
  }

  // cars: [{x, y, yaw, color, label, ghost, out}]; focus: index into cars (follow mode)
  draw(cars, {focus = 0, note = ''} = {}) {
    this.last = [cars, {focus, note}];
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height, dpr = this.dpr, tr = this.track;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.thin) ctx.clearRect(0, 0, W, H); else { ctx.fillStyle = THEME.grass; ctx.fillRect(0, 0, W, H); }
    if (!tr) return;
    const b = this.bounds;
    let s, cx, cy;
    if (this.mode === 'follow' && cars[focus]) {
      s = this.zoom * dpr;
      const t = cars[focus];
      if (!this.cam) this.cam = {x: t.x, y: t.y};
      this.cam.x += (t.x - this.cam.x) * 0.25; this.cam.y += (t.y - this.cam.y) * 0.25;
      cx = this.cam.x; cy = this.cam.y;
    } else {
      s = this.fitScale() * (this.view?.k ?? 1);
      cx = this.view?.cx ?? (b.x0 + b.x1) / 2; cy = this.view?.cy ?? (b.y0 + b.y1) / 2;
    }
    const drv = this.mode === 'driver' && cars[focus];
    if (drv) { s = this.zoom * dpr; cx = cars[focus].x; cy = cars[focus].y; }
    const shift = this.mode === 'fit' ? this.insetLeft * dpr / 2 : 0;   // the whole track clear of an overlay on the left
    const ox = W / 2 + shift - cx * s, oy = H / 2 + cy * s;
    this.xf = {s, ox, oy};
    if (this.aerial && !drv) this.drawAerial(s, ox, oy);
    if (drv) {   // the car at (W/2, anchor·H), its heading up: rotate the world by 90° − heading about the car
      ctx.setTransform(1, 0, 0, 1, W / 2, H * this.anchor); ctx.scale(s, -s);
      ctx.rotate(Math.PI / 2 - (this.heading ?? cars[focus].yaw)); ctx.translate(-cx, -cy);
    } else ctx.setTransform(s, 0, 0, -s, ox, oy);
    const M = ctx.getTransform(), toScreen = (x, y) => { const q = M.transformPoint(new DOMPoint(x, y)); return [q.x, q.y]; };
    ctx.globalAlpha = this.aerial ? this.aerial.alpha : 1;
    if (!this.thin) SURFACES.forEach((sf, q) => { ctx.fillStyle = sf.color; ctx.fill(this.runoffP[q]); });   // thin: a thumbnail, the track alone
    ctx.fillStyle = THEME.asphalt; ctx.fill(this.asphalt, 'evenodd');
    ctx.lineJoin = 'round';
    ctx.strokeStyle = THEME.wall; ctx.lineWidth = Math.max(0.6, 1.5 * dpr / s);
    if (!this.thin) { ctx.stroke(this.wallLp); ctx.stroke(this.wallRp); }
    ctx.strokeStyle = THEME.edge; ctx.lineWidth = Math.max(0.25, 1 * dpr / s);
    ctx.stroke(this.edgeL); ctx.stroke(this.edgeR);
    ctx.globalAlpha = 1;
    // centreline coloured point by point
    if (this.lineColors) {
      ctx.lineWidth = Math.max(0.8, 3 * dpr / s); ctx.lineCap = 'round';
      for (let i = 0; i < tr.n; i++) {
        const k = (i + 1) % tr.n;
        ctx.strokeStyle = this.lineColors[i];
        ctx.beginPath(); ctx.moveTo(tr.px[i], tr.py[i]); ctx.lineTo(tr.px[k], tr.py[k]); ctx.stroke();
      }
      ctx.lineCap = 'butt';
    }
    // start / finish line
    ctx.strokeStyle = THEME.start; ctx.lineWidth = Math.max(1.2, 3 * dpr / s);
    ctx.beginPath();
    ctx.moveTo(tr.px[0] + tr.vnx[0] * tr.hw[0], tr.py[0] + tr.vny[0] * tr.hw[0]);
    ctx.lineTo(tr.px[0] - tr.vnx[0] * tr.hw[0], tr.py[0] - tr.vny[0] * tr.hw[0]);
    ctx.stroke();

    // skid marks and smoke on the track, under the cars
    if (this.fx && !this.thin) { this.fx.drawMarks(ctx, s / dpr); this.fx.drawParts(ctx, s / dpr, 0); }
    // optional: something drawn on the track but under the cars (the experiment viewer's trajectory)
    if (this.underlay) { ctx.save(); this.underlay(ctx, this.xf); ctx.restore(); }
    // cars: real shape when big enough, otherwise a dot
    const big = 5.6 * s > 14 * dpr;
    const order = cars.map((_, i) => i).sort((a, b) => (cars[b].out ? 1 : 0) - (cars[a].out ? 1 : 0));
    for (const i of order) {
      const c = cars[i];
      ctx.globalAlpha = c.out ? 0.35 : c.ghost ? 0.8 : 1;
      if (big) {
        ctx.save();
        ctx.translate(c.x, c.y); ctx.rotate(c.yaw);
        ctx.fillStyle = '#0c0d0f';
        for (const [wx, wy] of [[1.6, 0.85], [1.6, -0.85], [-1.9, 0.85], [-1.9, -0.85]]) ctx.fillRect(wx - 0.36, wy - 0.3, 0.72, 0.6);
        ctx.fillStyle = c.color;
        ctx.beginPath();
        ctx.moveTo(2.8, 0); ctx.lineTo(1.2, 0.45); ctx.lineTo(-1.4, 0.75); ctx.lineTo(-2.4, 0.6);
        ctx.lineTo(-2.4, -0.6); ctx.lineTo(-1.4, -0.75); ctx.lineTo(1.2, -0.45); ctx.closePath(); ctx.fill();
        ctx.fillRect(2.35, -1.0, 0.45, 2.0);                 // front wing
        ctx.fillRect(-2.8, -0.85, 0.45, 1.7);                // rear wing
        ctx.fillStyle = '#0c0d0f'; ctx.beginPath(); ctx.arc(-0.2, 0, 0.32, 0, 7); ctx.fill();   // cockpit
        ctx.restore();
      } else {
        ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
        const [sx, sy] = toScreen(c.x, c.y);
        ctx.fillStyle = c.color; ctx.strokeStyle = '#0c0d0f'; ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath(); ctx.arc(sx, sy, 5 * dpr, 0, 7); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    if (this.fx && !this.thin) this.fx.drawParts(ctx, s / dpr, 1);       // grass and gravel thrown over the cars
    // labels in screen space
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.font = `600 ${12 * dpr}px ${FONT}`;
    ctx.textBaseline = 'middle';
    for (const c of cars) {
      if (!c.label || c.out) continue;
      const [lx, ly] = toScreen(c.x, c.y), sx = lx + 9 * dpr, sy = ly - 9 * dpr, w = ctx.measureText(c.label).width + 8 * dpr;
      ctx.fillStyle = THEME.labelBg; ctx.fillRect(sx, sy - 8 * dpr, w, 16 * dpr);
      ctx.fillStyle = c.color; ctx.fillRect(sx, sy - 8 * dpr, 3 * dpr, 16 * dpr);
      ctx.fillStyle = THEME.label; ctx.fillText(c.label, sx + 6 * dpr, sy);
    }
    // the marked point of the lap, 8 px across on screen
    if (this.marker != null) {
      let k = 0;
      while (k < tr.n - 1 && tr.cum[k + 1] <= this.marker) k++;
      const [sx, sy] = toScreen(tr.px[k], tr.py[k]);
      ctx.fillStyle = THEME.label; ctx.strokeStyle = THEME.marker; ctx.lineWidth = 3 * dpr;
      ctx.beginPath(); ctx.arc(sx, sy, 7 * dpr, 0, 7); ctx.fill(); ctx.stroke();
    }
    if (this.view || this.aerial) this.scaleBar(s);
    if (this.aerial) note = [note, AERIAL.credit].filter(Boolean).join(' · ');
    if (note) {
      ctx.font = `${11 * dpr}px ${FONT}`;
      ctx.textBaseline = 'bottom';
      if (this.aerial) { ctx.fillStyle = 'rgba(12,13,15,0.7)'; ctx.fillRect(0, H - 20 * dpr, ctx.measureText(note).width + 16 * dpr, 20 * dpr); }
      ctx.fillStyle = 'rgba(242,242,244,0.6)'; ctx.fillText(note, 8 * dpr, H - 6 * dpr);
    }
  }

  redraw() { if (this.last) this.draw(...this.last); }

  // a scale bar, bottom right: the roundest length (1, 2 or 5 × 10^n m) about 120 screen pixels long
  scaleBar(s) {
    const ctx = this.ctx, d = this.dpr, W = this.canvas.width, H = this.canvas.height;
    const target = 120 * d / s, p = 10 ** Math.floor(Math.log10(target));
    const m = [5, 2, 1].map(f => f * p).find(v => v <= target), w = m * s, x1 = W - this.scaleInset * d, x0 = x1 - w, y = H - 30 * d;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = 'rgba(12,13,15,0.7)'; ctx.fillRect(x0 - 8 * d, y - 18 * d, w + 16 * d, 26 * d);
    ctx.strokeStyle = THEME.label; ctx.lineWidth = 2 * d;
    ctx.beginPath(); ctx.moveTo(x0, y - 4 * d); ctx.lineTo(x0, y); ctx.lineTo(x1, y); ctx.lineTo(x1, y - 4 * d); ctx.stroke();
    ctx.font = `600 ${12 * d}px ${FONT}`; ctx.fillStyle = THEME.label; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.fillText(m >= 1000 ? `${m / 1000} km` : `${m} m`, (x0 + x1) / 2, y - 4 * d);
    ctx.textAlign = 'left';
  }

  // Zoom (wheel, pinch) and pan (drag) the fitted view by hand; double-click or double-tap resets it.
  // Dragging in follow mode lets go of the car: the view stays where it is and onDetach() is called.
  // A click that does not move calls onTap(x, y) with the point in metres.
  enablePanZoom() {
    const cv = this.canvas, pts = new Map();
    let moved = 0;
    cv.style.touchAction = 'none';
    const free = () => {          // follow mode → a hand-held view at the same place and scale
      if (this.mode !== 'follow' || !this.xf || !this.cam) return this.mode === 'fit';
      this.view = {k: this.xf.s / this.fitScale(), cx: this.cam.x, cy: this.cam.y};
      this.mode = 'fit';
      this.onDetach?.();
      return true;
    };
    cv.addEventListener('wheel', e => {
      if (this.mode !== 'fit') return;
      e.preventDefault();
      this.zoomAt(e.offsetX * this.dpr, e.offsetY * this.dpr, Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
    }, {passive: false});
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.offsetX, e.offsetY]);
      if (pts.size === 1) moved = 0;
      cv.classList.add('grabbing');
    });
    const up = e => {
      if (pts.delete(e.pointerId) && !pts.size) {
        cv.classList.remove('grabbing');
        if (e.type === 'pointerup' && moved < 6 && this.xf && this.onTap) {
          const {s, ox, oy} = this.xf, d = this.dpr;
          this.onTap((e.offsetX * d - ox) / s, (oy - e.offsetY * d) / s, s / d);
        }
      }
    };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return;
      const d = this.dpr, [x0, y0] = pts.get(e.pointerId);
      moved += Math.hypot(e.offsetX - x0, e.offsetY - y0);
      if (moved < 6 && pts.size === 1) return;          // still a click
      if (!free()) return;
      if (pts.size === 1) this.panBy((e.offsetX - x0) * d, (e.offsetY - y0) * d);
      else if (pts.size === 2) {
        const [o] = [...pts].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
        const before = Math.hypot(x0 - o[0], y0 - o[1]), after = Math.hypot(e.offsetX - o[0], e.offsetY - o[1]);
        if (before > 0) this.zoomAt((e.offsetX + o[0]) / 2 * d, (e.offsetY + o[1]) / 2 * d, after / before);
      }
      pts.set(e.pointerId, [e.offsetX, e.offsetY]);
    });
    cv.addEventListener('dblclick', () => { if (this.mode === 'fit') { this.view = null; this.redraw(); } });
  }

  // zoom the hand-held view by f, keeping the point (px, py) in canvas pixels still (default: the centre)
  zoomAt(px = this.canvas.width / 2, py = this.canvas.height / 2, f) {
    if (!this.xf) return;
    const {s, ox, oy} = this.xf, k0 = this.view?.k ?? 1, k = Math.min(400, Math.max(0.5, k0 * f)), s1 = s * k / k0;
    const wx = (px - ox) / s, wy = (oy - py) / s, W = this.canvas.width, H = this.canvas.height;
    this.view = {k, cx: (W / 2 + this.insetLeft * this.dpr / 2 - (px - wx * s1)) / s1, cy: (py + wy * s1 - H / 2) / s1};
    this.redraw();
  }

  panBy(dx, dy) {                // in canvas pixels
    if (!this.xf) return;
    const {s} = this.xf, b = this.bounds;
    const v = this.view ?? {k: 1, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2};
    this.view = {k: v.k, cx: v.cx - dx / s, cy: v.cy + dy / s};
    this.redraw();
  }

  // Aerial photographs under the track: web map tiles (AERIAL), placed through the circuit's origin with the
  // same flat-earth conversion the import uses (tools/fetch-tracks.mjs, toLocal).
  drawAerial(s, ox, oy) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height, [lat0, lon0] = this.aerial.origin;
    const kx = Math.cos(lat0 * Math.PI / 180) * 111320, ky = 110540;
    const toLat = y => lat0 + y / ky, toLon = x => lon0 + x / kx;
    const fromLat = lat => (lat - lat0) * ky, fromLon = lon => (lon - lon0) * kx;
    // zoom level with tiles about as sharp as the screen (a tile pixel is 156543 cos(lat) / 2^z m; a screen pixel 1 / s)
    const z = Math.max(3, Math.min(AERIAL.maxZoom, Math.ceil(Math.log2(156543 * Math.cos(lat0 * Math.PI / 180) * s))));
    const N = 2 ** z, tx = lon => (lon + 180) / 360 * N, ty = lat => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * N;
    const lonOf = x => x / N * 360 - 180, latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / N))) * 180 / Math.PI;
    // the screen in metres, then in tiles
    const x0 = -ox / s, x1 = (W - ox) / s, y1 = oy / s, y0 = (oy - H) / s;
    const t0x = Math.floor(tx(toLon(x0))), t1x = Math.floor(tx(toLon(x1))), t0y = Math.floor(ty(toLat(y1))), t1y = Math.floor(ty(toLat(y0)));
    if ((t1x - t0x + 1) * (t1y - t0y + 1) > 150) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (let x = t0x; x <= t1x; x++) for (let y = t0y; y <= t1y; y++) {
      const img = this.tile(z, x, y);
      if (!img) continue;
      const sx0 = ox + fromLon(lonOf(x)) * s, sx1 = ox + fromLon(lonOf(x + 1)) * s;
      const sy0 = oy - fromLat(latOf(y)) * s, sy1 = oy - fromLat(latOf(y + 1)) * s;
      ctx.drawImage(img, sx0, sy0, sx1 - sx0 + 0.5, sy1 - sy0 + 0.5);
    }
  }

  // a loaded tile image, or null (starting the download; the view redraws when it arrives)
  tile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let t = this.tiles.get(key);
    if (!t) {
      t = {img: new Image(), ok: false};
      t.img.onload = () => { t.ok = true; this.redraw(); };
      t.img.src = AERIAL.url.replace('{z}', z).replace('{x}', x).replace('{y}', y);
      this.tiles.set(key, t);
      if (this.tiles.size > 600) this.tiles.delete(this.tiles.keys().next().value);
    }
    return t.ok ? t.img : null;
  }
}
