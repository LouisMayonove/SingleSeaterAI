// What the clicked car senses, for the team card (adapted from the lab's driver's view, tabs/brain.js): the real
// track under it, turned so the car always points straight up and the track moves around it, and over it every
// sensor decoded from the driver's own inputs (so where a sensor is drawn is where the network thinks it is).
// One input group can be lit (hl): the others fade, as in the network drawing beside it.
//
//   const dv = new DriverView(trackCanvas, seeCanvas);   dv.draw({o, i, cars, race, names, fx}, hl)

import {OBS_LABELS, PREVIEW, SIDE_PREVIEW, N_OPP, CORNER_WINDOWS} from '../brain.js';
import {TrackView} from '../render.js';
import {GROUPS, fitCanvas} from '../tabs/brain.js';

const FONT = '"Bahnschrift", "Barlow Condensed", "Roboto Condensed", "Arial Narrow", sans-serif';
const col = name => GROUPS.find(G => G.g === name).color;
const ix = n => OBS_LABELS.indexOf(n);

export class DriverView {
  constructor(trackCv, see, {range = 70, anchor = 0.72} = {}) {
    Object.assign(this, {see, range, anchor, trackSeen: null});
    this.tv = new TrackView(trackCv);
    this.tv.mode = 'driver'; this.tv.heading = null;      // the car's own heading points up
  }

  // o: the car's inputs; i: its index in cars (the positions drawn); hl: the input group lit, or null
  draw({o, i, cars, race, names, fx = null}, hl = null) {
    const see = this.see, range = this.range, anchor = this.anchor, tr = race.track;
    const alpha = g => !hl || hl === g ? 1 : 0.13;
    const dpr = fitCanvas(see), g = see.getContext('2d'), W = see.width, H = see.height;
    const me = cars[i], sc = anchor * H / range;            // device pixels per metre: `range` metres from the car to the top
    if (this.trackSeen !== tr) { this.tv.setTrack(tr); this.trackSeen = tr; }
    this.tv.zoom = sc / dpr; this.tv.anchor = anchor; this.tv.fx = fx;
    this.tv.draw(cars.map((c, k) => ({...c, label: '', ghost: k !== i})), {focus: i});
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    // the car's frame on screen: x forward (up), y left, in metres
    const M = new DOMMatrix().translate(W / 2, H * anchor).scale(sc, -sc).rotate(90);
    const P = (fwd, left) => { const q = M.transformPoint(new DOMPoint(fwd, left)); return [q.x, q.y]; };
    const px = dpr;
    const label = (x, y, text, color, a, align = 'left') => {
      g.globalAlpha = a; g.font = `600 ${11 * dpr}px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = align;
      g.lineWidth = 3 * dpr; g.strokeStyle = '#0f1012'; g.strokeText(text, x, y); g.fillStyle = color; g.fillText(text, x, y); g.globalAlpha = 1;
    };
    const line = (pts, color, w, a, dash) => {
      g.globalAlpha = a; g.strokeStyle = color; g.lineWidth = w; g.setLineDash(dash ?? []);
      g.beginPath(); pts.forEach(([x, y], k) => k ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
    };
    const r = {names};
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
        label(x + e + 6 * px, y, `${who >= 0 ? names[who] : 'Car'} ${f >= 0 ? '+' : '−'}${Math.abs(f).toFixed(0)} m`, col('rivals'), A);
      }
    }
  }
}
