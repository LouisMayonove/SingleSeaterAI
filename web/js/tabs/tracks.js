// Tracks tab: every track in the library, with a detail view (map, stats, speed and width along the lap).
import {TrackView} from '../render.js';
import {LineChart} from '../chart.js';
import {speedProfile} from '../limits.js';
import {defaultPool} from '../tracks.js';
import {SLOTS} from './colors.js';

function stats(tr) {
  const n = tr.n, prof = speedProfile(tr, 1);
  let lap = 0, kmax = 0, corners = 0, inCorner = false, straight = 0, run = 0;
  let wMin = Infinity, wMax = 0, rMin = Infinity;
  for (let i = 0; i < n; i++) {
    lap += tr.segLen[i] / prof[i];
    const k = Math.abs(tr.curv[i]);
    kmax = Math.max(kmax, k);
    if (k > 1 / 150 && !inCorner) corners++;
    inCorner = k > 1 / 300 ? (inCorner || k > 1 / 150) : false;
    run = k < 1 / 500 ? run + tr.segLen[i] : 0; straight = Math.max(straight, run);
    wMin = Math.min(wMin, 2 * tr.hw[i]); wMax = Math.max(wMax, 2 * tr.hw[i]);
    rMin = Math.min(rMin, tr.wallL[i] - tr.hw[i], tr.wallR[i] - tr.hw[i]);
  }
  return {prof, lap, radius: 1 / kmax, corners, straight, wMin, wMax, runoffMin: rMin};
}

export function init(root, ctx) {
  const list = root.querySelector('.track-grid'), detail = root.querySelector('.track-detail');
  const view = new TrackView(detail.querySelector('canvas'));
  const speedChart = new LineChart(detail.querySelector('.speed'), {title: 'Speed limit along the lap: the most the car\'s grip allows, braking in time for every corner',
    series: [{key: 'v', name: 'Speed', color: SLOTS[0]}], xName: 'Distance (km)', xFmt: v => v.toFixed(2), xInteger: false, fmt: v => v.toFixed(0) + ' km/h', yMin: 0, height: 170});
  const widthChart = new LineChart(detail.querySelector('.width'), {title: 'Track width along the lap',
    series: [{key: 'w', name: 'Width', color: SLOTS[0]}], xName: 'Distance (km)', xFmt: v => v.toFixed(2), xInteger: false, fmt: v => v.toFixed(1) + ' m', yMin: 0, height: 140});
  const thumbs = [];
  let built = false, current = null;

  function select(key) {
    current = key;
    const tr = ctx.getTrack(key), s = stats(tr), real = key.startsWith('real:');
    const meta = real ? ctx.circuits.circuits.find(c => `real:${c.id}` === key) : null;
    view.setTrack(tr);
    view.draw([], {note: real ? 'Circuit layout © OpenStreetMap contributors' : ''});
    detail.querySelector('h2').textContent = ctx.trackName(key);
    detail.querySelector('.sub').textContent = real
      ? `${meta.country} · real circuit from OpenStreetMap · official lap ${(meta.officialLength / 1000).toFixed(3)} km`
      : `Generated from seed ${tr.seed}${tr.meta.street ? ' · street circuit: walls close to the track' : ''}`;
    const kv = [['Length', `${(tr.length / 1000).toFixed(3)} km`], ['Corners', s.corners], ['Tightest corner radius', `${s.radius.toFixed(0)} m`], ['Longest straight', `${(s.straight / 1000).toFixed(2)} km`],
      ['Track width', s.wMin === s.wMax ? `${s.wMin.toFixed(1)} m` : `${s.wMin.toFixed(1)} – ${s.wMax.toFixed(1)} m`], ['Narrowest run-off', `${s.runoffMin.toFixed(1)} m`],
      ['Training rotation', ctx.trainer.pool.includes(key) ? 'Yes' : 'No']];
    if (meta?.widthSources) kv.push(['Width data', Object.entries(meta.widthSources).map(([k, v]) => `${v} ${k}`).join(', ')]);
    if (meta?.startSource) kv.push(['Start line', meta.startSource === 'pit straight' ? 'estimated: beside the pits' : meta.startSource]);
    const esc = v => String(v).replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[ch]);
    detail.querySelector('.kv').innerHTML = kv.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('');
    const step = Math.max(1, Math.round(tr.n / 400));
    const rows = [];
    for (let i = 0; i < tr.n; i += step) rows.push({x: tr.cum[i] / 1000, v: s.prof[i] * 3.6, w: 2 * tr.hw[i]});
    speedChart.update(rows); widthChart.update(rows);
    for (const t of thumbs) t.el.classList.toggle('on', t.key === key);
  }

  function build() {
    built = true;
    const keys = [...ctx.circuits.circuits.map(c => `real:${c.id}`), ...defaultPool().filter(k => k.startsWith('gen:')),
      ...ctx.trainer.pool.filter(k => k.startsWith('gen:'))].filter((k, i, a) => a.indexOf(k) === i);
    for (const key of keys) {
      const el = document.createElement('button'); el.className = 'thumb';
      el.innerHTML = `<canvas></canvas><span>${ctx.trackName(key)}</span><small></small>`;
      list.appendChild(el);
      thumbs.push({key, el});
      el.onclick = () => select(key);
    }
    // draw thumbnails progressively (generating tracks takes a moment)
    let k = 0;
    const next = () => {
      if (k >= thumbs.length) return;
      const t = thumbs[k++], tr = ctx.getTrack(t.key), v = new TrackView(t.el.querySelector('canvas'));
      v.setTrack(tr); v.draw([]);
      t.el.querySelector('small').textContent = `${(tr.length / 1000).toFixed(2)} km`;
      setTimeout(next, 0);
    };
    next();
    select(keys[0]);
  }

  return {show() { if (!built) build(); else if (current) select(current); }};
}
