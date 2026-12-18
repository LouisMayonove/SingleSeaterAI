// Tracks tab: every track in the library, with a detail view (map, stats, speed and width along the lap).
import {TrackView} from '../render.js';
import {LineChart} from '../chart.js';
import {reachableSpeed} from '../limits.js';
import {defaultPool} from '../tracks.js';
import {SLOTS, speedColor} from './colors.js';

// Where the track width comes from, in three kinds, always in this order: measured (the TUM racetrack
// database, the track's outline or a width tag on OpenStreetMap), estimated (from the number of lanes,
// or corrected by hand) and default (the circuit's usual width). Whole percentages that add up to 100.
const WIDTH_KIND = {'TUM': 'measured', 'OSM outline': 'measured', 'OSM outline + TUM': 'measured', 'width tag': 'measured',
  'lanes': 'estimated', 'hand correction': 'estimated', 'default': 'default'};
function widthSummary(sources) {
  const kinds = ['measured', 'estimated', 'default'], share = {measured: 0, estimated: 0, default: 0};
  for (const [k, v] of Object.entries(sources)) share[WIDTH_KIND[k] ?? 'estimated'] += parseFloat(v) || 0;
  const total = kinds.reduce((a, k) => a + share[k], 0) || 1;
  const pct = kinds.map(k => ({k, exact: 100 * share[k] / total})).map(o => ({...o, v: Math.floor(o.exact)}));
  for (const o of [...pct].sort((a, b) => (b.exact - b.v) - (a.exact - a.v)).slice(0, 100 - pct.reduce((a, o) => a + o.v, 0))) o.v++;   // largest remainders
  return pct.filter(o => o.v > 0).map(o => `${o.v}%\u00a0${o.k}`).join(' · ');      // wraps between the parts, not inside one
}

function stats(tr) {
  // the fastest the car can go at each point on a flying lap: grip in corners, braking for what comes
  // next, and what the engine can gain out of the corner before (mid wings, fresh tyres)
  const n = tr.n, prof = reachableSpeed(tr);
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
  const view = new TrackView(detail.querySelector('.map-panel canvas'));
  const q = sel => detail.querySelector(sel);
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
  detail.querySelector('.reset-view').onclick = () => { view.view = null; view.redraw(); };
  // hovering a chart marks the same place on the map
  const mark = km => { view.marker = km == null ? null : km * 1000; view.redraw(); };
  const speedChart = new LineChart(q('.speed'), {title: 'Fastest possible speed along the lap',
    note: 'The fastest the car can go at each point on a flying lap (mid wing settings, fresh tyres): no faster than its grip allows in the corners, braking in time for every corner ahead, and accelerating out of each corner as fast as its engine and grip allow. A perfect driver\'s speed, not the trained drivers\'. Hover or tap to find the spot on the map.',
    series: [{key: 'v', name: 'Fastest possible', color: '#22c55e'}], xName: 'At', xFmt: v => v.toFixed(2) + ' km', xInteger: false, fmt: v => v.toFixed(0) + ' km/h', yMin: 0, height: 190, onHover: mark,
    label: 'Fastest possible speed in km/h along the lap'});
  const widthChart = new LineChart(q('.width'), {title: 'Track width along the lap',
    note: 'Measured where possible (the TUM racetrack database, or the track\'s outline or a width tag on OpenStreetMap), estimated from the number of lanes or corrected by hand on a few street circuits, and the circuit\'s default width elsewhere. "Track width data" in the facts gives the share of each. Generated tracks vary their width on purpose.',
    series: [{key: 'w', name: 'Width', color: SLOTS[0]}], xName: 'At', xFmt: v => v.toFixed(2) + ' km', xInteger: false, fmt: v => v.toFixed(1) + ' m', yMin: 0, height: 150, onHover: mark,
    label: 'Track width in metres along the lap'});
  const thumbs = [];
  let built = false, current = null;

  function select(key) {
    current = key;
    const tr = ctx.getTrack(key), s = stats(tr), real = key.startsWith('real:');
    const meta = real ? ctx.circuits.circuits.find(c => `real:${c.id}` === key) : null;
    if (key !== view.track?.key) view.view = null;
    view.setTrack(tr);
    // the centreline coloured by the fastest possible speed, red where slowest to green where fastest
    let lo = Infinity, hi = 0;
    for (const v of s.prof) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    view.lineColors = Array.from(s.prof, v => speedColor((v - lo) / (hi - lo || 1)));
    view.marker = null;
    q('.lo').textContent = `${Math.round(lo * 3.6)} km/h`; q('.hi').textContent = `${Math.round(hi * 3.6)} km/h`;
    q('.v-top').innerHTML = `${Math.round(hi * 3.6)}<small>km/h</small>`; q('.v-low').innerHTML = `${Math.round(lo * 3.6)}<small>km/h</small>`;
    view.draw([], {note: real ? 'Circuit layout © OpenStreetMap contributors' : ''});
    applyAerial();
    q('#tdName').textContent = ctx.trackName(key);
    q('.td-kind').textContent = real ? 'Real circuit' : 'Generated track';
    q('.sub').textContent = real
      ? `${meta.country} · real circuit from OpenStreetMap · official lap ${(meta.officialLength / 1000).toFixed(3)} km`
      : `Generated from seed ${tr.seed}${tr.meta.street ? ' · street circuit: walls close to the track' : ''}`;
    const kv = [['Length', `${(tr.length / 1000).toFixed(3)} km`], ['Corners', s.corners], ['Tightest corner radius', `${s.radius.toFixed(0)} m`], ['Longest straight', `${(s.straight / 1000).toFixed(2)} km`],
      ['Track width', s.wMin === s.wMax ? `${s.wMin.toFixed(1)} m` : `${s.wMin.toFixed(1)} – ${s.wMax.toFixed(1)} m`], ['Narrowest run-off', `${s.runoffMin.toFixed(1)} m`],
      ['In training rotation', ctx.trainer.pool.includes(key) ? 'Yes' : 'No']];
    const widthSources = meta?.tum?.widthSources ?? meta?.widthSources;
    if (widthSources) kv.push(['Track width data', widthSummary(widthSources)]);
    // the same short form for every circuit: how much of the lap the map data covers (the rest is estimated)
    if (meta?.runoffSources) kv.push(['Barriers mapped', `${parseFloat(meta.runoffSources.barriers)}% of the lap`],
      ['Run-off mapped', `${parseFloat(meta.runoffSources.surfaces)}% of the lap`]);
    if (meta?.startSource) kv.push(['Start line', meta.startSource === 'pit straight' ? 'Estimated, by the pits' : 'Mapped']);
    const esc = v => String(v).replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[ch]);
    q('.kv').innerHTML = kv.map(([k, v]) => `<div><span>${esc(k)}</span><b class="${String(v).length > 30 ? 'long' : v === 'Yes' ? 'yes' : ''}">${esc(v)}</b></div>`).join('');
    const step = Math.max(1, Math.round(tr.n / 400));
    const rows = [];
    for (let i = 0; i < tr.n; i += step) rows.push({x: tr.cum[i] / 1000, v: s.prof[i] * 3.6, w: 2 * tr.hw[i]});
    speedChart.update(rows); widthChart.update(rows);
    for (const t of thumbs) t.el.setAttribute('aria-pressed', t.key === key);
  }

  function build() {
    built = true;
    const keys = [...ctx.circuits.circuits.map(c => `real:${c.id}`), ...defaultPool().filter(k => k.startsWith('gen:')),
      ...ctx.trainer.pool.filter(k => k.startsWith('gen:'))].filter((k, i, a) => a.indexOf(k) === i);
    for (const key of keys) {
      const el = document.createElement('button'); el.className = 'thumb'; el.setAttribute('aria-pressed', 'false');
      el.innerHTML = `<canvas aria-hidden="true"></canvas><b>${ctx.trackName(key)}</b><small></small>`;
      list.appendChild(el);
      thumbs.push({key, el});
      el.onclick = () => select(key);
    }
    // draw thumbnails progressively (generating tracks takes a moment)
    let k = 0;
    const next = () => {
      if (k >= thumbs.length) return;
      const t = thumbs[k++], tr = ctx.getTrack(t.key), v = new TrackView(t.el.querySelector('canvas'));
      v.thin = true; v.setTrack(tr); v.draw([]);
      t.el.querySelector('small').textContent = `${(tr.length / 1000).toFixed(2)} km`;
      setTimeout(next, 0);
    };
    next();
    select(keys[0]);
  }

  return {show() { if (!built) build(); else if (current) select(current); }};
}
