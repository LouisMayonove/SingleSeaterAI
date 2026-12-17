// Shared mockup helpers: line charts and track maps in SVG, in the theme of theme.css.
// Mockup code: plain functions on window, no modules, so the pages open straight from disk.

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.append(e);
  return e;
};
const niceStep = span => { const p = 10 ** Math.floor(Math.log10(span / 4)), m = span / 4 / p; return p * (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10); };

// Line chart. rows: [{x, key: value...}]; series: [{key, name, color, dash}].
// opts: height, yMin, yMax, fmt (y labels), xFmt, xName, onHover(x | null), endLabels (default true)
function lineChart(box, rows, series, opts = {}) {
  box.classList.add('chart-wrap');
  const svg = svgEl('svg', {class: 'chart-svg', role: 'img', 'aria-label': opts.label || series.map(s => s.name).join(', ')}, box);
  const tip = document.createElement('div'); tip.className = 'chart-tip'; tip.hidden = true; box.append(tip);
  const H = opts.height || 200, fmt = opts.fmt || (v => v), xFmt = opts.xFmt || (v => v);
  const vals = rows.flatMap(r => series.map(s => r[s.key])).filter(v => v !== null && v !== undefined && Number.isFinite(v));
  const y0 = opts.yMin ?? Math.min(...vals), y1 = opts.yMax ?? Math.max(...vals);
  const x0 = rows[0].x, x1 = rows[rows.length - 1].x;
  const endW = opts.endLabels === false ? 8 : 92;
  function draw() {
    const W = Math.max(260, box.clientWidth), L = 46, R = W - endW, T = 10, B = H - 26;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
    svg.textContent = '';
    const X = x => L + (x - x0) / (x1 - x0 || 1) * (R - L), Y = v => B - (v - y0) / (y1 - y0 || 1) * (B - T);
    const ys = niceStep(y1 - y0);
    for (let v = Math.ceil(y0 / ys) * ys; v <= y1 + 1e-9; v += ys) {
      svgEl('line', {x1: L, x2: R, y1: Y(v), y2: Y(v), stroke: '#26262c'}, svg);
      svgEl('text', {x: L - 6, y: Y(v) + 4, 'text-anchor': 'end'}, svg).textContent = fmt(+v.toFixed(6));
    }
    const xs = niceStep(x1 - x0);
    for (let v = Math.ceil(x0 / xs) * xs; v <= x1 + 1e-9; v += xs) svgEl('text', {x: X(v), y: H - 8, 'text-anchor': 'middle'}, svg).textContent = xFmt(+v.toFixed(6));
    const ends = [];
    for (const s of series) {
      let d = '', pen = false, last = null;
      for (const r of rows) {
        const v = r[s.key];
        if (v === null || v === undefined || !Number.isFinite(v)) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${X(r.x).toFixed(1)},${Y(v).toFixed(1)}`; pen = true; last = r;
      }
      svgEl('path', {d, fill: 'none', stroke: s.color, 'stroke-width': s.width || 2, 'stroke-linejoin': 'round', 'stroke-dasharray': s.dash ? '5 4' : 'none'}, svg);
      if (last && opts.endLabels !== false) ends.push({y: Y(last[s.key]), x: X(last.x), name: s.name, color: s.color});
    }
    // end labels, pushed apart so they never overlap
    ends.sort((a, b) => a.y - b.y);
    for (let k = 1; k < ends.length; k++) ends[k].y = Math.max(ends[k].y, ends[k - 1].y + 13);
    for (const e of ends) {
      svgEl('circle', {cx: e.x, cy: Math.min(e.y, B), r: 2.5, fill: e.color}, svg);
      svgEl('text', {x: R + 8, y: e.y + 4, class: 'end'}, svg).textContent = e.name;
    }
    const cross = svgEl('line', {y1: T, y2: B, stroke: '#6f6f78', 'stroke-dasharray': '2 3', visibility: 'hidden'}, svg);
    svg.onpointermove = e => {
      const rect = svg.getBoundingClientRect(), px = (e.clientX - rect.left) * W / rect.width;
      if (px < L || px > R) { svg.onpointerleave(); return; }
      const x = x0 + (px - L) / (R - L) * (x1 - x0);
      const r = rows.reduce((b, q) => Math.abs(q.x - x) < Math.abs(b.x - x) ? q : b);
      cross.setAttribute('x1', X(r.x)); cross.setAttribute('x2', X(r.x)); cross.setAttribute('visibility', 'visible');
      tip.innerHTML = `<div class="label">${opts.xName ? opts.xName + ' ' : ''}${xFmt(r.x)}</div>` + series.filter(s => r[s.key] != null)
        .map(s => `<div><span style="display:inline-block;width:10px;height:3px;background:${s.color};vertical-align:middle;margin-right:6px"></span>${s.name} <b>${fmt(r[s.key])}</b></div>`).join('');
      tip.hidden = false;
      const left = X(r.x) / W * rect.width;
      tip.style.left = `${Math.min(left + 12, rect.width - tip.offsetWidth)}px`; tip.style.top = '4px';
      opts.onHover?.(r.x);
    };
    svg.onpointerleave = () => { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; opts.onHover?.(null); };
  }
  draw();
  new ResizeObserver(draw).observe(box);
}

// Track map. t: a track from data.js ({pts: [[x, y]], edges: [[halfWidth, wallL, wallR]]}).
// opts: kerbs (default true), speed (colour the centreline by the speed limit), thin (thumbnails)
function trackMap(svg, t, opts = {}) {
  svg.textContent = '';
  const n = t.pts.length, P = t.pts;
  const nrm = k => {   // left-hand normal at point k (SVG y points down)
    const a = P[(k + n - 1) % n], b = P[(k + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    return [dy / l, -dx / l];
  };
  const loop = off => P.map((p, k) => { const [nx, ny] = nrm(k), d = off(k); return `${k ? 'L' : 'M'}${(p[0] + nx * d).toFixed(1)},${(p[1] + ny * d).toFixed(1)}`; }).join('') + 'Z';
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  P.forEach(([x, y], k) => { const r = Math.max(t.edges[k][1], t.edges[k][2]); x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y0 = Math.min(y0, y - r); y1 = Math.max(y1, y + r); });
  const pad = (x1 - x0) * 0.03;
  svg.setAttribute('viewBox', `${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const wallL = loop(k => t.edges[k][1]), wallR = loop(k => -t.edges[k][2]), edgeL = loop(k => t.edges[k][0]), edgeR = loop(k => -t.edges[k][0]);
  if (!opts.thin) {
    svgEl('path', {d: wallL + wallR, fill: '#17171b', 'fill-rule': 'evenodd'}, svg);
    svgEl('path', {d: wallL + wallR, fill: 'none', stroke: '#4a4a52', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke'}, svg);
  }
  svgEl('path', {d: edgeL + edgeR, fill: '#2b2b31', 'fill-rule': 'evenodd'}, svg);
  svgEl('path', {d: edgeL + edgeR, fill: 'none', stroke: opts.thin ? '#8c8c96' : '#d7d7de', 'stroke-width': opts.thin ? 1 : 1.2, 'vector-effect': 'non-scaling-stroke'}, svg);
  if (opts.kerbs !== false && !opts.thin) {
    const g = svgEl('g', {}, svg);
    let k2 = 0;
    for (let k = 0; k < n; k++) {
      const a = nrm((k + n - 3) % n), b = nrm((k + 3) % n), bend = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
      if (bend < 0.18) continue;
      const [nx, ny] = nrm(k), hw = t.edges[k][0], deg = Math.atan2(-nx, ny) * 180 / Math.PI;
      for (const side of [1, -1]) {
        const x = P[k][0] + nx * side * (hw - 0.6), y = P[k][1] + ny * side * (hw - 0.6);
        svgEl('rect', {x: -2, y: -0.6, width: 4, height: 1.2, fill: k2 % 2 ? '#f2f2f4' : '#e8202a', transform: `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${deg.toFixed(0)})`}, g);
      }
      k2++;
    }
  }
  if (opts.speed && t.prof) {
    // centreline coloured by the speed limit: red where slowest, yellow, green where fastest
    const lo = t.slowest, hi = t.top, col = v => {
      const f = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
      const stops = [[232, 32, 42], [245, 197, 24], [34, 197, 94]], i = f < 0.5 ? 0 : 1, u = f < 0.5 ? f * 2 : f * 2 - 1;
      return `rgb(${stops[i].map((c, j) => Math.round(c + (stops[i + 1][j] - c) * u)).join(',')})`;
    };
    const g = svgEl('g', {}, svg);
    for (let k = 0; k < n; k++) {
      const a = P[k], b = P[(k + 1) % n];
      svgEl('line', {x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: col(t.prof[k][1]), 'stroke-width': 3, 'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round'}, g);
    }
  }
  if (!opts.thin) {
    // chequered start line across the track at the first point
    const [nx, ny] = nrm(0), hw = t.edges[0][0], deg = Math.atan2(ny, nx) * 180 / Math.PI;
    const g = svgEl('g', {transform: `translate(${P[0][0]} ${P[0][1]}) rotate(${deg.toFixed(1)})`}, svg);
    for (let i = 0; i < Math.round(hw); i++) for (const j of [0, 1]) {
      svgEl('rect', {x: -hw + i * 2, y: -2 + j * 2, width: 2, height: 2, fill: (i + j) % 2 ? '#0b0b0d' : '#f2f2f4'}, g);
    }
  }
  return {
    // a marker that can be moved to a distance (km) along the lap
    marker() {
      const m = svgEl('circle', {r: 1, fill: '#f2f2f4', stroke: '#e8202a', 'stroke-width': 3, 'vector-effect': 'non-scaling-stroke', visibility: 'hidden'}, svg);
      return km => {
        if (km === null) { m.setAttribute('visibility', 'hidden'); return; }
        const k = t.prof.reduce((b, p, i) => Math.abs(p[0] - km) < Math.abs(t.prof[b][0] - km) ? i : b, 0);
        const vb = svg.viewBox.baseVal, r = 8 * Math.max(vb.width / svg.clientWidth, vb.height / svg.clientHeight);   // 8 px on screen
        m.setAttribute('cx', P[k][0]); m.setAttribute('cy', P[k][1]); m.setAttribute('r', r); m.setAttribute('visibility', 'visible');
      };
    },
  };
}
