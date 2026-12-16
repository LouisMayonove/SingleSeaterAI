// Small SVG line chart: thin lines, recessive grid, legend + direct end labels, stage bands,
// crosshair tooltip on hover, and a table view for accessibility.

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent = null) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};

function niceTicks(lo, hi, count = 4) {
  if (!(hi > lo)) { hi = lo + 1; }
  const step0 = (hi - lo) / count, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0);
  const t0 = Math.floor(lo / step) * step, out = [];
  for (let t = t0; ; t += step) { out.push(+t.toFixed(10)); if (t >= hi - step * 1e-6) break; }   // last tick at or above hi
  return out;
}

export class LineChart {
  // series: [{key, name, color}]; fmt: value formatter
  constructor(root, {title, series, fmt = v => v.toFixed(2), xName = 'Generation', empty = 'No data yet', height = 180}) {
    Object.assign(this, {root, series, fmt, xName, empty, height});
    root.classList.add('chart');
    const head = document.createElement('div'); head.className = 'chart-head';
    head.innerHTML = `<h3>${title}</h3>`;
    const legend = document.createElement('div'); legend.className = 'legend';
    for (const s of series) legend.insertAdjacentHTML('beforeend', `<span><i style="background:${s.color}"></i>${s.name}</span>`);
    if (series.length > 1) head.appendChild(legend);
    root.appendChild(head);
    this.box = document.createElement('div'); this.box.className = 'chart-box'; root.appendChild(this.box);
    this.tip = document.createElement('div'); this.tip.className = 'tip'; this.box.appendChild(this.tip);
    this.svg = el('svg', {height}, this.box);
    this.table = document.createElement('details'); this.table.className = 'chart-table';
    this.table.innerHTML = '<summary>Table</summary><div></div>';
    root.appendChild(this.table);
    this.table.addEventListener('toggle', () => this.renderTable());
    this.rows = []; this.bands = [];
    new ResizeObserver(() => this.render()).observe(this.box);
  }

  update(rows, bands = []) { this.rows = rows; this.bands = bands; this.render(); if (this.table.open) this.renderTable(); }

  renderTable() {
    const rows = this.rows.slice(-60).reverse();
    this.table.querySelector('div').innerHTML = `<table><tr><th>${this.xName}</th>${this.series.map(s => `<th>${s.name}</th>`).join('')}</tr>`
      + rows.map(r => `<tr><td>${r.x}</td>${this.series.map(s => `<td>${r[s.key] == null ? '–' : this.fmt(r[s.key])}</td>`).join('')}</tr>`).join('')
      + '</table>' + (this.rows.length > 60 ? '<p>Latest 60 rows.</p>' : '');
  }

  render() {
    const svg = this.svg, W = this.box.clientWidth, H = this.height;
    if (!W) return;
    svg.setAttribute('width', W);
    svg.replaceChildren();
    const rows = this.rows.filter(r => this.series.some(s => r[s.key] != null));
    if (!rows.length) {
      el('text', {x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'empty'}, svg).textContent = this.empty;
      return;
    }
    const m = {l: 44, r: this.series.length > 1 ? 74 : 16, t: 16, b: 22};
    const xs = rows.map(r => r.x), x0 = Math.min(...xs), x1 = Math.max(x0 + 1, ...xs);
    let lo = Infinity, hi = -Infinity;
    for (const r of rows) for (const s of this.series) if (r[s.key] != null) { lo = Math.min(lo, r[s.key]); hi = Math.max(hi, r[s.key]); }
    const ticks = niceTicks(lo, hi);
    const y0 = ticks[0], y1 = ticks[ticks.length - 1];
    const X = x => m.l + (x - x0) / (x1 - x0) * (W - m.l - m.r);
    const Y = v => H - m.b - (v - y0) / (y1 - y0 || 1) * (H - m.t - m.b);
    // stage bands
    for (const b of this.bands) {
      const a = X(Math.max(b.from, x0)), e = X(Math.min(b.to, x1));
      if (e <= a && b.to < x0) continue;
      el('rect', {x: a, y: m.t - 12, width: Math.max(e - a, 1), height: H - m.b - m.t + 12, class: 'band' + (b.alt ? ' alt' : '')}, svg);
      el('text', {x: a + 4, y: m.t - 3, class: 'band-label'}, svg).textContent = b.label;
    }
    for (const t of ticks) {
      el('line', {x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: 'grid'}, svg);
      el('text', {x: m.l - 6, y: Y(t), 'text-anchor': 'end', 'dominant-baseline': 'middle', class: 'axis'}, svg).textContent = this.fmt(t);
    }
    for (const t of niceTicks(x0, x1, Math.min(6, x1 - x0)).filter(t => t >= x0 && t <= x1 && Number.isInteger(t)))
      el('text', {x: X(t), y: H - 6, 'text-anchor': 'middle', class: 'axis'}, svg).textContent = t;
    const ends = [];
    for (const s of this.series) {
      const pts = rows.filter(r => r[s.key] != null);
      if (!pts.length) continue;
      let d = '', prev = null;
      for (const r of pts) { d += (prev !== null && r.x - prev > 1 ? 'M' : d ? 'L' : 'M') + X(r.x).toFixed(1) + ',' + Y(r[s.key]).toFixed(1); prev = r.x; }
      el('path', {d, class: 'line', stroke: s.color}, svg);
      if (pts.length === 1) el('circle', {cx: X(pts[0].x), cy: Y(pts[0][s.key]), r: 4, fill: s.color}, svg);
      const last = pts[pts.length - 1];
      ends.push({s, y: Y(last[s.key]), x: X(last.x)});
    }
    if (this.series.length > 1) {       // direct labels at the line ends, pushed apart
      ends.sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
      for (const e of ends) el('text', {x: e.x + 6, y: e.y, 'dominant-baseline': 'middle', class: 'end-label'}, svg).textContent = e.s.name;
    }
    // hover: crosshair + tooltip
    const cross = el('line', {y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden'}, svg);
    const dots = this.series.map(s => el('circle', {r: 4, fill: s.color, class: 'dot', visibility: 'hidden'}, svg));
    const hit = el('rect', {x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: 'transparent'}, svg);
    hit.addEventListener('mousemove', ev => {
      const px = ev.offsetX, gx = x0 + (px - m.l) / (W - m.l - m.r) * (x1 - x0);
      let r = rows[0];
      for (const q of rows) if (Math.abs(q.x - gx) < Math.abs(r.x - gx)) r = q;
      cross.setAttribute('x1', X(r.x)); cross.setAttribute('x2', X(r.x)); cross.setAttribute('visibility', 'visible');
      this.series.forEach((s, i) => {
        if (r[s.key] == null) { dots[i].setAttribute('visibility', 'hidden'); return; }
        dots[i].setAttribute('cx', X(r.x)); dots[i].setAttribute('cy', Y(r[s.key])); dots[i].setAttribute('visibility', 'visible');
      });
      this.tip.innerHTML = `<b>${this.xName} ${r.x}</b>` + (r.note ? `<span class="muted">${r.note}</span>` : '')
        + this.series.filter(s => r[s.key] != null).map(s => `<div><i style="background:${s.color}"></i>${s.name}<span>${this.fmt(r[s.key])}</span></div>`).join('');
      this.tip.style.display = 'block';
      const left = X(r.x) + 14, tw = this.tip.offsetWidth;
      this.tip.style.left = (left + tw > W ? X(r.x) - tw - 14 : left) + 'px';
      this.tip.style.top = '8px';
    });
    hit.addEventListener('mouseleave', () => {
      cross.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); this.tip.style.display = 'none';
    });
  }
}
