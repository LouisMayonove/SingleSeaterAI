// Slipstream and dirty air, for watching only (reads the simulation's c.wake and c.slip, changes nothing).
// Drawn only in the team card's driver view (21 December 2026: on the main track it was too much).
// When a car is in another's wake, a thin see-through ribbon joins the car ahead to it, as strong as the
// effect, fading in and out. Its colour says what the air is doing to the follower now: blue on a straight
// (the slipstream cuts its drag), orange in a corner (the dirty air cuts its downforce). Drawn only when the
// cars are big enough on screen to read it (zoomed in or following a car).
//
//   const air = new Airflow();  each frame: air.update(c, cars);  view.underlay = air.draw

import {WAKE_DOWNFORCE, WAKE_DRAG} from '../physics.js';

const HALF_LEN = 2.8, RANGE = 160, SHOW = 0.04;     // m (as physics.js); the least effect worth drawing
const BLUE = [80, 160, 255], ORANGE = [255, 138, 40];
const CORNER = 8;                                    // m/s² of sideways acceleration from which it counts as a corner

export class Airflow {
  constructor() { this.links = new Map(); this.draw = this.draw.bind(this); }

  // c: the race's cars; cars: the positions drawn ({x, y, yaw}) for car i
  update(c, cars) {
    const seen = new Set();
    for (let f = 0; f < c.n; f++) {
      const strength = Math.max(c.wake[f], c.slip[f]);
      if (!c.active[f] || strength < SHOW) continue;
      // the car ahead whose wake it is in: aligned with it and closest ahead (the physics' own test)
      let lead = -1, best = Infinity;
      const hfx = Math.cos(c.yaw[f]), hfy = Math.sin(c.yaw[f]);
      for (let l = 0; l < c.n; l++) {
        if (l === f || !c.active[l]) continue;
        const hx = Math.cos(c.yaw[l]), hy = Math.sin(c.yaw[l]);
        if (hx * hfx + hy * hfy <= 0.5) continue;
        const d = -((c.x[f] - c.x[l]) * hx + (c.y[f] - c.y[l]) * hy) - HALF_LEN;
        if (d > 0 && d < RANGE && d < best) { best = d; lead = l; }
      }
      if (lead < 0) continue;
      const lat = Math.abs(c.r[f]) * Math.hypot(c.vx[f], c.vy[f]);
      const corner = Math.min(1, Math.max(0, (lat - CORNER / 2) / CORNER));
      const k = `${lead}>${f}`, cur = this.links.get(k) ?? {a: 0, corner};
      this.links.set(k, {lead, f, target: strength, a: cur.a, corner: cur.corner + (corner - cur.corner) * 0.2});
      seen.add(k);
    }
    for (const [k, L] of this.links) {
      if (!seen.has(k)) L.target = 0;
      L.a += (L.target - L.a) * 0.12;                 // about half a second to fade in or out
      if (L.a < 0.01 && !L.target) this.links.delete(k);
    }
    this.cars = cars;
  }

  // the tower's marker for car i: 'tow', 'dirty' or null
  state(i) {
    for (const L of this.links.values()) if (L.f === i && L.a > 0.3) return L.corner > 0.5 ? 'dirty' : 'tow';
    return null;
  }

  // TrackView underlay: in world coordinates, under the cars
  draw(ctx, xf) {
    const cars = this.cars, dpr = window.devicePixelRatio || 1;
    if (!cars || xf.s / dpr < 1.6) return;          // the whole track: cars too small to read it
    for (const L of this.links.values()) {
      const a = cars[L.lead], b = cars[L.f];
      if (!a || !b) continue;
      const ax = a.x - Math.cos(a.yaw) * HALF_LEN, ay = a.y - Math.sin(a.yaw) * HALF_LEN;
      const bx = b.x + Math.cos(b.yaw) * HALF_LEN, by = b.y + Math.sin(b.yaw) * HALF_LEN;
      const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
      const w0 = 0.9, w1 = 1.8;                        // half-widths: the wake widens behind the car
      const col = BLUE.map((v, k) => Math.round(v + (ORANGE[k] - v) * L.corner));
      const g = ctx.createLinearGradient(ax, ay, bx, by);
      g.addColorStop(0, `rgba(${col}, ${0.85 * L.a})`); g.addColorStop(1, `rgba(${col}, ${0.3 * L.a})`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(ax + nx * w0, ay + ny * w0); ctx.lineTo(bx + nx * w1, by + ny * w1);
      ctx.lineTo(bx - nx * w1, by - ny * w1); ctx.lineTo(ax - nx * w0, ay - ny * w0);
      ctx.closePath(); ctx.fill();
    }
  }
}

// What the air does to car i now, for the team card: drag and downforce lost, as shares
export const airEffect = (c, i) => ({drag: WAKE_DRAG * c.slip[i], down: WAKE_DOWNFORCE * c.wake[i]});
