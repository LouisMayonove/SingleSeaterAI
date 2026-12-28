// Small SVG line chart in a panel: a header strip with the title, a one-line finding, thin lines on a
// recessive grid, direct labels at the line ends (a legend only when they would not fit), an optional
// shaded range (area) and stage bands, a crosshair tooltip on hover or touch, then "How to read it"
// and a table view for accessibility.

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent = null) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};

// Trailing moving average over the last k rows, per key (missing values are skipped, and stay missing).
export function smooth(rows, keys, k) {
  if (k <= 1) return rows;
  const sum = keys.map(() => 0), n = keys.map(() => 0);
  return rows.map((r, i) => {
    const o = {...r}, old = rows[i - k];
    keys.forEach((key, j) => {
      if (r[key] != null) { sum[j] += r[key]; n[j]++; }
      if (old?.[key] != null) { sum[j] -= old[key]; n[j]--; }
      o[key] = r[key] == null ? null : sum[j] / n[j];
    });
    return o;
  });
}

export function niceTicks(lo, hi, count = 4) {
  if (!(hi > lo)) hi = lo + 1;
  const step0 = (hi - lo) / count, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0 * 0.999);
  const t0 = Math.floor(lo / step + 1e-9) * step, out = [];
  for (let t = t0; ; t += step) { out.push(+t.toFixed(10)); if (t >= hi - step * 1e-6) break; }   // last tick at or above hi
  return out;
}

export class LineChart {
  // series: [{key, name, color, dash?}]; area: {lo, hi, name, color} (shaded range); fmt: y formatter.
  // title: the header strip; finding: one line that states what the chart shows (HTML, may be set later);
  // note: the method, behind "How to read it"; onHover(x | null): to link another view to the hovered x.
  constructor(root, {title = '', finding = '', note = '', series, area = null, fmt = v => v.toFixed(2), xName = 'Generation', xFmt = v => v,
    xInteger = true, yInteger = false, yMin = null, yMax = null, empty = 'No data yet', height = 180, label = '', onHover = null}) {
    Object.assign(this, {root, series, area, fmt, xName, xFmt, xInteger, yInteger, yMin, yMax, empty, height, onHover});
    root.classList.add('chart', 'panel');
    root.replaceChildren();
    const head = document.createElement('div'); head.className = 'panel-head chart-head';
    this.titleEl = document.createElement('h2'); this.titleEl.textContent = title; head.appendChild(this.titleEl);
    this.head = head;
    root.appendChild(head);
    const body = document.createElement('div'); body.className = 'panel-body'; root.appendChild(body);
    this.findingEl = document.createElement('p'); this.findingEl.className = 'finding'; body.appendChild(this.findingEl);
    this.setFinding(finding);
    this.box = document.createElement('div'); this.box.className = 'chart-box'; body.appendChild(this.box);
    this.tip = document.createElement('div'); this.tip.className = 'tip'; this.box.appendChild(this.tip);
    this.svg = el('svg', {height, role: 'img', 'aria-label': label || title}, this.box);
    this.renderLegend();
    if (note) {
      const how = document.createElement('details'); how.className = 'how';
      how.innerHTML = '<summary>How to read it</summary><p></p>';
      how.querySelector('p').textContent = note;
      body.appendChild(how);
    }
    this.table = document.createElement('details'); this.table.className = 'data chart-table';
    this.table.innerHTML = '<summary>Table</summary><div></div>';
    body.appendChild(this.table);
    this.table.addEventListener('toggle', () => this.renderTable());
    this.rows = []; this.bands = [];
    new ResizeObserver(() => this.render()).observe(this.box);
  }

  setFinding(html) { this.findingEl.innerHTML = html; this.findingEl.hidden = !html; }
  // end labels name the lines when there are 2 to 4 of them; otherwise a legend does
  get labelled() { return this.series.length > 1 && this.series.length <= 4; }
  // (Re)draw the legend, e.g. after series names changed.
  renderLegend() {
    this.head.querySelector('.legend')?.remove();
    const entries = [...(this.labelled ? [] : this.series.map(s => [s.color, s.name, s.dash])), ...(this.area ? [[this.area.color, this.area.name, false, true]] : [])];
    if (!entries.length || (entries.length < 2 && !this.area)) return;
    const legend = document.createElement('div'); legend.className = 'legend';
    for (const [c, name, dash, band] of entries)
      legend.insertAdjacentHTML('beforeend', `<span><i class="${dash ? 'dash' : band ? 'band' : ''}" style="--c:${c}"></i>${name}</span>`);
    this.head.appendChild(legend);
  }
  update(rows, bands = []) { this.rows = rows; this.bands = bands; this.render(); if (this.table.open) this.renderTable(); }

  cols() {
    const c = this.series.map(s => [s.key, s.name]);
    if (this.area) c.push([this.area.lo, this.area.name + ' (low)'], [this.area.hi, this.area.name + ' (high)']);
    return c;
  }
  renderTable() {
    const rows = this.rows.length > 120 ? this.rows.slice(-120) : this.rows, cols = this.cols();
    this.table.querySelector('div').innerHTML = `<table><tr><th>${this.xName}</th>${cols.map(c => `<th>${c[1]}</th>`).join('')}</tr>`
      + rows.map(r => `<tr><td>${this.xFmt(r.x)}</td>${cols.map(([k]) => `<td>${r[k] == null ? '–' : this.fmt(r[k])}</td>`).join('')}</tr>`).join('')
      + '</table>' + (this.rows.length > 120 ? '<p>Latest 120 rows.</p>' : '');
  }

  render() {
    const svg = this.svg, W = this.box.clientWidth, H = this.height;
    if (!W) return;
    svg.setAttribute('width', W);
    svg.replaceChildren();
    const keys = this.cols().map(c => c[0]);
    const raw = this.rows.filter(r => keys.some(k => r[k] != null));
    // long runs: average over the last max(1, epochs/100) rows so the lines stay readable
    const win = Math.max(1, Math.floor(raw.length / 100)), rows = smooth(raw, keys, win);
    if (!rows.length) {
      el('text', {x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'empty'}, svg).textContent = this.empty;
      return;
    }
    const labelled = this.labelled, narrow = W < 420;
    const endW = labelled ? Math.min(narrow ? 70 : 104, 18 + 6.2 * Math.max(...this.series.map(s => s.name.length))) : 16;
    const m = {l: 46, r: endW, t: 16, b: 22};
    const xs = rows.map(r => r.x), x0 = Math.min(...xs), x1 = Math.max(x0 + (this.xInteger ? 1 : 1e-9), ...xs);
    let lo = Infinity, hi = -Infinity;
    for (const r of rows) for (const k of keys) if (r[k] != null) { lo = Math.min(lo, r[k]); hi = Math.max(hi, r[k]); }
    if (this.yMin != null) lo = this.yMin;
    if (this.yMax != null) hi = Math.max(this.yMax, this.yMin != null ? this.yMin + 1e-9 : -Infinity);
    let ticks = this.yMin != null && this.yMax != null ? niceTicks(this.yMin, this.yMax).filter(t => t >= this.yMin - 1e-9 && t <= this.yMax + 1e-9) : niceTicks(lo, hi);
    if (this.yInteger) ticks = ticks.filter(Number.isInteger);      // counts: whole numbers only
    const y0 = this.yMin ?? ticks[0], y1 = this.yMax ?? ticks[ticks.length - 1];
    const X = x => m.l + (x - x0) / (x1 - x0) * (W - m.l - m.r);
    const Y = v => H - m.b - (Math.min(Math.max(v, y0), y1) - y0) / (y1 - y0 || 1) * (H - m.t - m.b);
    for (const b of this.bands) {
      const a = X(Math.max(b.from, x0)), e = X(Math.min(b.to + 1, x1));
      el('rect', {x: a, y: m.t - 12, width: Math.max(e - a, 1), height: H - m.b - m.t + 12, class: 'band' + (b.alt ? ' alt' : '')}, svg);
      el('text', {x: a + 4, y: m.t - 3, class: 'band-label'}, svg).textContent = b.label;
    }
    for (const t of ticks) {
      el('line', {x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: 'grid'}, svg);
      el('text', {x: m.l - 6, y: Y(t), 'text-anchor': 'end', 'dominant-baseline': 'middle', class: 'axis'}, svg).textContent = this.fmt(t);
    }
    let xt = niceTicks(x0, x1, narrow ? 3 : 5).filter(t => t >= x0 - 1e-9 && t <= x1 + 1e-9);
    if (this.xInteger) xt = xt.filter(Number.isInteger);
    for (const t of xt) el('text', {x: X(t), y: H - 6, 'text-anchor': 'middle', class: 'axis'}, svg).textContent = this.xFmt(t);
    // shaded range
    if (this.area) {
      const pts = rows.filter(r => r[this.area.lo] != null && r[this.area.hi] != null);
      if (pts.length) {
        const d = pts.map((r, i) => (i ? 'L' : 'M') + X(r.x).toFixed(1) + ',' + Y(r[this.area.hi]).toFixed(1)).join('')
          + pts.slice().reverse().map(r => 'L' + X(r.x).toFixed(1) + ',' + Y(r[this.area.lo]).toFixed(1)).join('') + 'Z';
        el('path', {d, fill: this.area.color, 'fill-opacity': 0.22, stroke: 'none'}, svg);
      }
    }
    const ends = [];
    for (const s of this.series) {
      const pts = rows.filter(r => r[s.key] != null);
      if (!pts.length) continue;
      let d = '', prev = null;
      for (const r of pts) {
        const gap = prev === null || (this.xInteger && r.x - prev > 1);
        d += (gap ? 'M' : 'L') + X(r.x).toFixed(1) + ',' + Y(r[s.key]).toFixed(1); prev = r.x;
      }
      el('path', {d, class: 'line', stroke: s.color, 'stroke-dasharray': s.dash ? '5 4' : 'none'}, svg);
      if (pts.length === 1) el('circle', {cx: X(pts[0].x), cy: Y(pts[0][s.key]), r: 4, fill: s.color}, svg);
      const last = pts[pts.length - 1];
      ends.push({s, y: Y(last[s.key]), x: X(last.x)});
    }
    if (labelled) {         // direct labels at the line ends, pushed apart so they never overlap
      ends.sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
      for (const e of ends) {
        el('circle', {cx: e.x, cy: Math.min(e.y, H - m.b), r: 2.5, fill: e.s.color}, svg);
        // a name too long for the margin loses its bracketed part, then is cut (the tooltip keeps it whole)
        const fits = t => 8 + 6.2 * t.length <= endW;
        let name = e.s.name;
        if (!fits(name)) name = name.replace(/\s*\(.*\)\s*$/, '');
        while (!fits(name) && name.length > 4) name = name.slice(0, -2) + '…';
        const t = el('text', {x: e.x + 8, y: e.y, 'dominant-baseline': 'middle', class: 'end-label'}, svg);
        t.textContent = name;
        if (name !== e.s.name) el('title', {}, t).textContent = e.s.name;
      }
    }
    // hover or touch: crosshair, dots, tooltip
    const cross = el('line', {y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden'}, svg);
    const dots = this.series.map(s => el('circle', {r: 4, fill: s.color, class: 'dot', visibility: 'hidden'}, svg));
    const hit = el('rect', {x: m.l, y: 0, width: Math.max(1, W - m.l - m.r), height: H, fill: 'transparent'}, svg);
    const leave = () => {
      cross.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); this.tip.style.display = 'none';
      this.onHover?.(null);
    };
    const move = ev => {
      const box = svg.getBoundingClientRect(), px = ev.clientX - box.left;
      const gx = x0 + (px - m.l) / (W - m.l - m.r) * (x1 - x0);
      let r = rows[0];
      for (const q of rows) if (Math.abs(q.x - gx) < Math.abs(r.x - gx)) r = q;
      cross.setAttribute('x1', X(r.x)); cross.setAttribute('x2', X(r.x)); cross.setAttribute('visibility', 'visible');
      this.series.forEach((s, i) => {
        if (r[s.key] == null) { dots[i].setAttribute('visibility', 'hidden'); return; }
        dots[i].setAttribute('cx', X(r.x)); dots[i].setAttribute('cy', Y(r[s.key])); dots[i].setAttribute('visibility', 'visible');
      });
      const lines = this.series.filter(s => r[s.key] != null).map(s => `<div><i style="--c:${s.color}"></i>${s.name}<span>${this.fmt(r[s.key])}</span></div>`);
      if (this.area && r[this.area.lo] != null) lines.push(`<div><i class="band" style="--c:${this.area.color}"></i>${this.area.name}<span>${this.fmt(r[this.area.lo])} – ${this.fmt(r[this.area.hi])}</span></div>`);
      this.tip.innerHTML = `<b>${this.xName} ${this.xFmt(r.x)}</b>` + (r.note ? `<span class="muted">${r.note}</span>` : '')
        + (win > 1 ? `<span class="muted">Average of the last ${win}</span>` : '') + lines.join('');
      this.tip.style.display = 'block';
      const left = X(r.x) + 14, tw = this.tip.offsetWidth;
      this.tip.style.left = Math.max(0, left + tw > W ? X(r.x) - tw - 14 : left) + 'px';
      this.tip.style.top = '8px';
      this.onHover?.(r.x);
    };
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerdown', move);        // a tap pins the readout until the next tap elsewhere
    hit.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse') leave(); });
    if (!this.outside) {
      this.outside = ev => { if (!this.box.contains(ev.target)) this.leave?.(); };
      document.addEventListener('pointerdown', this.outside);
    }
    this.leave = leave;
  }
}
