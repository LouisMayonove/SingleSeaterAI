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
  view.enablePanZoom();
  // aerial photographs under real circuits, for checking them (off until asked for)
  const aerialBtn = detail.querySelector('.aerial'), alphaBox = detail.querySelector('.track-alpha'), alpha = alphaBox.querySelector('input');
  let aerialOn = false;
  const applyAerial = () => {
    const origin = current && ctx.circuits.circuits.find(c => `real:${c.id}` === current)?.origin;
    aerialBtn.hidden = !origin;
    alphaBox.hidden = !(origin && aerialOn);
    aerialBtn.setAttribute('aria-pressed', String(aerialOn));
    view.aerial = origin && aerialOn ? {origin, alpha: alpha.value / 100} : null;
    view.redraw();
  };
  aerialBtn.onclick = () => { aerialOn = !aerialOn; applyAerial(); };
  alpha.oninput = applyAerial;
  // outlines: OpenStreetMap alone, TUM, and the final edges, each from the centreline of the track shown
  const OUTLINE_COLORS = {osm: SLOTS[0], tum: SLOTS[1], final: SLOTS[2]}, shown = new Set();
  const outlineBtns = [...detail.querySelectorAll('[data-outline]')];
  const applyOutlines = () => {
    const tr = view.track, meta = current && ctx.circuits.circuits.find(c => `real:${c.id}` === current);
    if (!tr) return;
    const sources = {
      osm: meta?.sides && meta.pts.length === tr.n ? meta.pts.map(p => p[2] / 2) : null,
      tum: meta?.tum?.tumL?.length === tr.n ? {left: meta.tum.tumL, right: meta.tum.tumR} : null,
      final: Array.from(tr.hw),
    };
    for (const b of outlineBtns) {
      const k = b.dataset.outline;
      b.hidden = !sources[k];
      b.setAttribute('aria-pressed', String(shown.has(k) && !!sources[k]));
    }
    view.outlines = [...shown].filter(k => sources[k]).map(k => {
      const src = sources[k];
      return {color: OUTLINE_COLORS[k], left: src.left ?? src, right: src.right ?? src};
    });
    view.redraw();
  };
  for (const b of outlineBtns) b.onclick = () => { const k = b.dataset.outline; if (shown.has(k)) shown.delete(k); else shown.add(k); applyOutlines(); };
  detail.querySelector('.reset-view').onclick = () => { view.view = null; view.redraw(); };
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
    if (key !== view.track?.key) view.view = null;
    view.setTrack(tr);
    view.highlights = [...(meta?.widthFlags ?? []), ...(meta?.tum?.widthFlags ?? [])].map(f => [f.from * 1000, f.to * 1000]);
    view.draw([], {note: real ? 'Circuit layout © OpenStreetMap contributors' : ''});
    applyOutlines();
    applyAerial();
    detail.querySelector('h2').textContent = ctx.trackName(key);
    detail.querySelector('.sub').textContent = real
      ? `${meta.country} · real circuit from OpenStreetMap · official lap ${(meta.officialLength / 1000).toFixed(3)} km`
      : `Generated from seed ${tr.seed}${tr.meta.street ? ' · street circuit: walls close to the track' : ''}`;
    const kv = [['Length', `${(tr.length / 1000).toFixed(3)} km`], ['Corners', s.corners], ['Tightest corner radius', `${s.radius.toFixed(0)} m`], ['Longest straight', `${(s.straight / 1000).toFixed(2)} km`],
      ['Track width', s.wMin === s.wMax ? `${s.wMin.toFixed(1)} m` : `${s.wMin.toFixed(1)} – ${s.wMax.toFixed(1)} m`], ['Narrowest run-off', `${s.runoffMin.toFixed(1)} m`],
      ['Training rotation', ctx.trainer.pool.includes(key) ? 'Yes' : 'No']];
    const widthSources = meta?.tum?.widthSources ?? meta?.widthSources;
    if (widthSources) kv.push(['Width data', Object.entries(widthSources).map(([k, v]) => `${v} ${k}`).join(', ')]);
    if (meta?.runoffSources) kv.push(['Run-off data', `barriers from OSM on ${meta.runoffSources.barriers} of the lap, surfaces on ${meta.runoffSources.surfaces}; estimated elsewhere`]);
    if (meta?.tum) kv.push(['TUM fit', `${meta.tum.tum}: within ${meta.tum.fit.rms} m of the OSM centreline on average`]);
    const flags = [...(meta?.widthFlags ?? []), ...(meta?.tum?.widthFlags ?? [])].sort((a, b) => a.from - b.from);
    if (flags.length) kv.push(['Width sources disagree', flags.map(f => `${f.from.toFixed(2)}–${f.to.toFixed(2)} km: ${f.kind}`
      + (f.osm || f.tum ? ` (${[f.osm && `OSM ${f.osm} m`, f.tum && `TUM ${f.tum} m`].filter(Boolean).join(', ')})` : '')).join('; ')]);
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
