import {SURFACES} from './track.js';

// Draws a track and cars on a canvas. North is up; 1 unit = 1 metre in world space.
//
// Camera modes: 'fit' shows the whole circuit, 'follow' tracks one car (wheel or buttons to zoom).

export const THEME = {
  grass: '#16201a', runoff: '#3b3832', asphalt: '#2d3036', edge: '#d9dde3', wall: '#9aa3ad',
  start: '#f2f2f2', label: '#efefef', labelBg: 'rgba(16,18,22,0.75)',
};

export class TrackView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.mode = 'fit';
    this.zoom = 3;                  // pixels per metre in follow mode (CSS pixels)
    this.cam = null;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    canvas.addEventListener('wheel', e => {
      if (this.mode !== 'follow') return;
      e.preventDefault();
      this.zoom = Math.min(12, Math.max(0.6, this.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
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
    this.cam = null;
  }

  // cars: [{x, y, yaw, color, label, ghost, out}]; focus: index into cars (follow mode)
  draw(cars, {focus = 0, note = ''} = {}) {
    this.last = [cars, {focus, note}];
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height, dpr = this.dpr, tr = this.track;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = THEME.grass; ctx.fillRect(0, 0, W, H);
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
      s = Math.min(W / (b.x1 - b.x0), H / (b.y1 - b.y0)) * 0.94;
      cx = (b.x0 + b.x1) / 2; cy = (b.y0 + b.y1) / 2;
    }
    const ox = W / 2 - cx * s, oy = H / 2 + cy * s;
    ctx.setTransform(s, 0, 0, -s, ox, oy);
    SURFACES.forEach((sf, q) => { ctx.fillStyle = sf.color; ctx.fill(this.runoffP[q]); });
    ctx.fillStyle = THEME.asphalt; ctx.fill(this.asphalt, 'evenodd');
    ctx.lineJoin = 'round';
    ctx.strokeStyle = THEME.wall; ctx.lineWidth = Math.max(0.6, 1.5 * dpr / s);
    ctx.stroke(this.wallLp); ctx.stroke(this.wallRp);
    ctx.strokeStyle = THEME.edge; ctx.lineWidth = Math.max(0.25, 1 * dpr / s);
    ctx.stroke(this.edgeL); ctx.stroke(this.edgeR);
    // start / finish line
    ctx.strokeStyle = THEME.start; ctx.lineWidth = Math.max(1.2, 3 * dpr / s);
    ctx.beginPath();
    ctx.moveTo(tr.px[0] + tr.vnx[0] * tr.hw[0], tr.py[0] + tr.vny[0] * tr.hw[0]);
    ctx.lineTo(tr.px[0] - tr.vnx[0] * tr.hw[0], tr.py[0] - tr.vny[0] * tr.hw[0]);
    ctx.stroke();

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
        const sx = ox + c.x * s, sy = oy - c.y * s;
        ctx.fillStyle = c.color; ctx.strokeStyle = '#0c0d0f'; ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath(); ctx.arc(sx, sy, 5 * dpr, 0, 7); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    // labels in screen space
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.font = `${11 * dpr}px system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    for (const c of cars) {
      if (!c.label || c.out) continue;
      const sx = ox + c.x * s + 9 * dpr, sy = oy - c.y * s - 9 * dpr, w = ctx.measureText(c.label).width + 8 * dpr;
      ctx.fillStyle = THEME.labelBg; ctx.fillRect(sx, sy - 8 * dpr, w, 16 * dpr);
      ctx.fillStyle = c.color; ctx.fillRect(sx, sy - 8 * dpr, 3 * dpr, 16 * dpr);
      ctx.fillStyle = THEME.label; ctx.fillText(c.label, sx + 6 * dpr, sy);
    }
    if (note) {
      ctx.font = `${10 * dpr}px system-ui, sans-serif`; ctx.fillStyle = 'rgba(239,239,239,0.6)';
      ctx.textBaseline = 'bottom'; ctx.fillText(note, 8 * dpr, H - 6 * dpr);
    }
  }
}
