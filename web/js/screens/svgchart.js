// Small SVG line charts with hover tips, for the team card and the guide (screens/, guide/).
//
//   el.innerHTML = chart(series, opts);   chartTips(container)   (once per container: tips on every chart in it)

import {esc} from '../util.js';

export // A small line chart as SVG: series [{pts: [[x, y]], color, width, dash}], y from 0 to yMax; marks: [{x, label}]
// tip: optional x => html for the hover tip at x; tipXs: the x values it snaps to
function chart(series, {yMin = 0, yMax, yTicks = [], xMax, xLabel = '', marks = [], invert = false, H = 130, tip = null, tipXs = []} = {}) {
  const W = 390, L = 34, R = W - 6, T = 8, B = H - 20;
  const X = x => L + (R - L) * x / Math.max(1, xMax), Y = y => invert ? T + (B - T) * (y - 1) / Math.max(1, yMax - 1) : B - (B - T) * (Math.min(y, yMax) - yMin) / Math.max(1e-9, yMax - yMin);
  const grid = yTicks.map(t => `<line x1="${L}" x2="${R}" y1="${Y(t.v)}" y2="${Y(t.v)}" class="gl"/><text x="${L - 4}" y="${Y(t.v) + 3}" text-anchor="end">${t.label}</text>`).join('');
  const mk = marks.map(m => `<line x1="${X(m.x)}" x2="${X(m.x)}" y1="${T}" y2="${B}" class="mk"/><text x="${X(m.x) + 3}" y="${T + 8}" class="mkt">${esc(m.label)}</text>`).join('');
  const lines = series.map(sr => sr.pts.length ? `<polyline fill="none" stroke="${sr.color}" stroke-width="${sr.width ?? 2}"${sr.dash ? ' stroke-dasharray="3 3"' : ''} points="${sr.pts.map(([x, y]) => `${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(' ')}"/>`
    + (sr.dots ? sr.pts.map(([x, y]) => `<circle cx="${X(x).toFixed(1)}" cy="${Y(y).toFixed(1)}" r="3" fill="${sr.color}"/>`).join('') : '') : '').join('');
  const svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}${mk}${lines}<text x="${R}" y="${H - 4}" text-anchor="end">${esc(xLabel)}</text>`
    + (tip ? `<line class="guide" y1="${T}" y2="${B}" x1="-9" x2="-9"/>` : '') + '</svg>';
  if (!tip) return svg;
  const tips = tipXs.map(x => [+(X(x) / W).toFixed(4), tip(x)]);
  return `<div class="chart-wrap" data-tips="${esc(JSON.stringify(tips))}">${svg}<div class="ctip" hidden></div></div>`;
}

// hover tips on the charts in el: the nearest point's values, a guide line at it
export function chartTips(el) {
  const hover = e => {
    const wrap = e.target.closest?.('.chart-wrap');
    for (const w of el.querySelectorAll('.chart-wrap')) if (w !== wrap) { w.querySelector('.ctip').hidden = true; w.querySelector('.guide').setAttribute('x1', -9); w.querySelector('.guide').setAttribute('x2', -9); }
    if (!wrap) return;
    const tips = wrap._tips ??= JSON.parse(wrap.dataset.tips), b = wrap.getBoundingClientRect(), f = (e.clientX - b.left) / b.width;
    if (!tips.length) return;
    const near = tips.reduce((a, t) => Math.abs(t[0] - f) < Math.abs(a[0] - f) ? t : a);
    const tipEl = wrap.querySelector('.ctip'), g = wrap.querySelector('.guide'), vx = near[0] * 390;
    g.setAttribute('x1', vx); g.setAttribute('x2', vx);
    tipEl.innerHTML = near[1]; tipEl.hidden = false;
    const left = near[0] * b.width, wTip = tipEl.offsetWidth;
    tipEl.style.left = `${Math.max(0, Math.min(b.width - wTip, left - wTip / 2))}px`;
  };
  el.addEventListener('pointermove', hover);
  el.addEventListener('pointerleave', () => hover({target: el}));
}
