// Guide pages: the circuits (all of them side by side; one page each with its map, its corners sorted as the
// profiling sorts them, and this season's records there).
import {link} from '../guide.js';
import {esc} from '../../util.js';
import {team} from '../../config.js';
import {circuitList, getTrack, shortTrackName} from '../../tracks.js';
import {stats} from '../../shared/trackstats.js';
import {pointKinds, STREET} from '../../screens/profiling.js';
import {TrackView} from '../../render.js';
import {fmtLap} from '../../rl/report.js';

const km = m => `${(m / 1000).toFixed(2)} km`;
// corners: runs of corner points (kinds 1-3, kinks between them included), each as its slowest kind
function corners(tr) {
  const k = pointKinds(tr), n = k.length, out = [0, 0, 0];
  let start = k.findIndex(v => v === 0);
  if (start < 0) start = 0;
  let cur = 0;
  for (let j = 1; j <= n; j++) {
    const v = k[(start + j) % n];
    if (v > 0) cur = cur ? Math.min(cur, v) : v;
    else if (v === 0 && cur) { out[cur - 1]++; cur = 0; }
  }
  if (cur) out[cur - 1]++;
  return out;
}
const cache = new Map();
const info = key => {
  if (!cache.has(key)) { const tr = getTrack(key), s = stats(tr); cache.set(key, {tr, s, c: corners(tr), street: STREET.has(key)}); }
  return cache.get(key);
};

// this season's best laps on a circuit: pre-season timed runs, and the weekend's qualifying and races there
function records(se, key) {
  if (!se) return [];
  const out = [];
  for (const t of se.pre.teams) { const r = t.records?.[key]; if (r?.lap) out.push({team: t.id, lap: r.lap, where: 'Pre-season timed run'}); }
  for (const w of se.weekends.filter(x => x.track === key)) {
    for (const q of w.quali ?? []) if (q.best) out.push({team: q.team, lap: q.best, where: 'Qualifying'});
    for (const [r, name] of [['race1', 'Race 1'], ['race2', 'Race 2']]) for (const c of w[r]?.seen ? w[r].result.cars : []) if (c.bestLap) out.push({team: c.team, lap: c.bestLap, where: name});
  }
  return out.sort((a, b) => a.lap - b.lap);
}

export const pages = {
  circuits(el, {app}) {
    const keys = circuitList().map(c => c.key), cal = new Set(app.season?.cfg.calendar ?? []);
    el.innerHTML = `
      <p>Ten real circuits, traced from OpenStreetMap with their real widths where known. Every team practises on all of them
      in the ${link('preseason', 'pre-season')}; the season's weekends use ${cal.size ? 'the ones marked' : 'some or all of them'}. Click a circuit for its page.</p>
      <div class="gd-scroll"><table class="tbl gd-tbl gd-circ"><tr><th>Circuit</th><th>Length</th><th>Corners: slow · medium · fast</th><th>Longest straight</th><th>Ideal lap</th></tr>
      ${keys.map(k => { const {s, c, street} = info(k); return `<tr><td>${link(`circuit/${k}`, esc(shortTrackName(k)))}${street ? ' <span class="muted small">street</span>' : ''}${cal.has(k) ? ' <span class="gd-tag">this season</span>' : ''}</td>
        <td class="num">${km(getTrack(k).length)}</td><td class="num">${c.join(' · ')}</td><td class="num">${Math.round(s.straight)} m</td><td class="num">${fmtLap(s.lap)}</td></tr>`; }).join('')}</table></div>
      <p class="muted small">Corners are sorted by the fastest speed the car can carry through them: slow below 110 km/h, medium to 180, fast
      above (as in the ${link('profiling', 'profiling')}). The ideal lap is the car's limit at every point with mid wings and fresh tyres:
      no driver reaches it.</p>`;
  },

  circuit(el, {app, id}) {
    const key = id.slice(8), meta = circuitList().find(c => c.key === key), {tr, s, c, street} = info(key), recs = records(app.season, key);
    el.innerHTML = `
      <div class="gd-circ-top"><div class="gd-map"><canvas></canvas></div>
        <dl class="gd-facts">
          <div><dt>Country</dt><dd>${esc(meta?.country ?? '–')}</dd></div>
          <div><dt>Length</dt><dd>${km(tr.length)}</dd></div>
          <div><dt>Corners</dt><dd>${c[0]} slow · ${c[1]} medium · ${c[2]} fast</dd></div>
          <div><dt>Tightest corner</dt><dd>${Math.round(s.radius)} m radius</dd></div>
          <div><dt>Longest straight</dt><dd>${Math.round(s.straight)} m</dd></div>
          <div><dt>Width</dt><dd>${s.wMin.toFixed(0)} to ${s.wMax.toFixed(0)} m</dd></div>
          <div><dt>Run-off</dt><dd>${street ? 'Street circuit: walls at the edge' : `At least ${Math.max(0, s.runoffMin).toFixed(0)} m`}</dd></div>
          <div><dt>Ideal lap</dt><dd>${fmtLap(s.lap)}</dd></div>
        </dl></div>
      <h3>This season's fastest laps here</h3>
      ${recs.length ? `<table class="tbl gd-tbl">${recs.slice(0, 8).map((r, k) => `<tr><td class="num">${k + 1}</td><td><i class="tc" style="background:${team(r.team).color}"></i>${esc(team(r.team).name)}</td><td class="num">${fmtLap(r.lap)}</td><td class="muted">${r.where}</td></tr>`).join('')}</table>
        <p class="muted small">${(s.lap / recs[0].lap * 100).toFixed(1)}% of the ideal lap's pace for the fastest.</p>` : `<p class="muted">${app.season ? 'No lap here yet this season.' : 'Start a season to see its laps here.'}</p>`}
      <p class="muted small">${link('circuits', 'All circuits')} · Layout © OpenStreetMap contributors (ODbL).</p>`;
    const cv = el.querySelector('canvas'), view = new TrackView(cv);
    view.setTrack(tr); view.mode = 'fit';
    const draw = () => view.draw([], {note: ''});
    const ro = new ResizeObserver(draw); ro.observe(cv.parentElement); draw();
    return {destroy() { ro.disconnect(); }};
  },
};
