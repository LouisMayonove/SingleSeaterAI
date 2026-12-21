// The team card (docs/redesign.md): the one panel that opens over a screen, by clicking a car or a tower
// row. A team's name and colour, its personality (traits measured from its network, tabs/probe.js), its
// brain at work on the car clicked (tabs/netview.js), and its season so far. Close returns to the screen.
//
//   openTeam(app, teamId, brain)   brain: () => {ppo, obs, state} for the clicked car, or null

import {team} from '../config.js';
import {esc} from '../util.js';
import {getTrack, circuitList} from '../tracks.js';
import {fmtLap, median, simHours} from '../rl/report.js';
import {probeTracks, measure, fieldTraits, TRAITS} from '../tabs/probe.js';
import {fmtTest} from './profiling.js';
import {activations} from '../tabs/brain.js';
import {NetView} from '../tabs/netview.js';
import {DriverView} from './driverview.js';
import {GROUPS, groupOf} from '../tabs/brain.js';
import {sayOutputs} from '../tabs/brainpanel.js';
import {COMPOUNDS} from '../config.js';
import {airEffect, Airflow} from './airflow.js';

let open = null;   // the card shown: {el, alive}
const profileOf = se => se.trialProfile ?? (se.ui.profile?.season === se.number ? se.ui.profile : null);

// every team's traits now (smoothed over rounds when the season keeps them), measured on three circuits
function personality(app) {
  const se = app.season, tt = se.practice ?? se.pre;
  const prof = profileOf(se);
  if (prof) return fieldTraits(tt.teams, prof.traits);       // measured on every circuit at the end of the pre-season
  const now = measure(tt.teams, probeTracks(circuitList).map(getTrack));
  return fieldTraits(tt.teams, se.ui.traitAvg && Object.keys(se.ui.traitAvg).length === tt.teams.length ? se.ui.traitAvg : now);
}


// The profiling at the end of the pre-season (profiling.js): its place in every test, strong and weak points marked
function profileSection(p, id) {
  const mine = p.teams[id] ?? {strong: [], weak: []};
  const rows = p.tests.map(T => {
    const k = T.rank.findIndex(x => x.team === id);
    if (k < 0 || T.rank.length < 2) return '';
    const cls = mine.strong.includes(T.id) ? 'good' : mine.weak.includes(T.id) ? 'bad' : '';
    return `<li class="${cls}" title="${esc(T.say)}"><span>${esc(T.name)}</span><span class="num">${fmtTest(T, T.rank[k].value)}</span><span class="num muted">${k + 1} of ${T.rank.length}</span></li>`;
  }).join('');
  return `<section><h3 class="label">Profile</h3><ul class="tc-prof">${rows}</ul>
    <p class="muted small">Tested at the end of the pre-season on every circuit, alone and in test races. Green: among the best three, clearly. Orange: among the worst three. Hover a test for what it measures.</p></section>`;
}

// A small line chart as SVG: series [{pts: [[x, y]], color, width, dash}], y from 0 to yMax; marks: [{x, label}]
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
// rolling mean over w points, then at most n points kept
function smoothDown(ys, w, n = 160) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < ys.length; i++) { sum += ys[i]; if (i >= w) sum -= ys[i - w]; out.push([i, sum / Math.min(i + 1, w)]); }
  const step = Math.max(1, Math.ceil(out.length / n));
  return out.filter((_, i) => i % step === 0 || i === out.length - 1);
}

// The team's learning curve and numbers from the pre-season's timed runs (one a round)
function training(se, id, trackLen, trackName) {
  const laps = v => v >= 2 ? 'both laps' : v >= 1 ? `1 lap + ${Math.round(100 * (v - 1))}%` : `${Math.round(100 * v)}% of a lap`;
  const tt = se.pre, h = tt.history, t = tt.teams.find(x => x.id === id);
  if (!h.length) return '<p class="muted">Nothing to show before the first round.</p>';
  const mine = h.map(r => { const row = r.teams[id]; return row ? Math.min(2, row.laps.length >= 2 ? 2 : row.dist / trackLen(r.track)) : 0; });
  const field = h.map(r => median(r.teams.map(row => Math.min(2, row.laps.length >= 2 ? 2 : row.dist / trackLen(r.track)))));
  const w = Math.max(1, Math.round(h.length / 25));
  const pre = tt.cfg.preseason ?? {}, marks = [];
  if (pre.racesFrom && pre.racesFrom < h.length) marks.push({x: pre.racesFrom, label: 'Races'});
  if (t?.firstLap) marks.push({x: t.firstLap.round, label: 'First lap'});
  const recent = h.slice(-50).map(r => r.teams[id]).filter(Boolean);
  const lapped = recent.filter(r => r.laps.length).length, crashed = recent.filter(r => r.dnf || r.stuck).length;
  const recs = Object.keys(t?.records ?? {}).filter(k => (tt.teams.every(o => o.id === id || !(o.records?.[k]?.lap < t.records[k].lap)) && t.records[k].lap)).length;
  const stat = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
  return `<p class="small muted">How far it gets in each round's timed run (2 laps), against the middle team of the field.</p>
    ${chart([{pts: smoothDown(field, w), color: '#6b6b75', width: 1.5, dash: true}, {pts: smoothDown(mine, w), color: 'var(--c)'}],
      {tipXs: smoothDown(mine, w).map(p => p[0]), tip: x => {
        const r = h[x], row = r.teams[id], lap = l => l == null ? '' : ` · best lap ${fmtLap(Math.min(...l))}`;
        return `<b>Round ${(r.round + 1).toLocaleString()}</b> · ${esc(trackName(r.track))}<br>${esc(team(id).name)}: ${laps(mine[x])}${row?.laps.length ? lap(row.laps) : row?.dnf ? ' · crashed out' : row?.stuck ? ' · stopped' : ''}<br>Middle of the field: ${laps(field[x])}`
          + (w > 1 ? `<br><span class="muted">Line averaged over ${w} rounds</span>` : '');
      }, yMax: 2, xMax: h.length - 1, xLabel: `round ${h.length.toLocaleString()}`, marks,
        yTicks: [{v: 0, label: '0'}, {v: 1, label: '1 lap'}, {v: 2, label: '2'}]})}
    <p class="legend"><span><i style="background:var(--c)"></i>${esc(team(id).name)}</span><span><i class="dash"></i>Middle of the field</span></p>
    <dl class="stats">
      ${stat('Driving practised', `${simHours(t?.decisions ?? 0, tt.cfg).toFixed(1)} h`)}
      ${stat('First lap', t?.firstLap ? `round ${(t.firstLap.round + 1).toLocaleString()}` : 'not yet')}
      ${stat('Laps in the last 50 runs', `${Math.round(100 * lapped / Math.max(1, recent.length))}%`)}
      ${stat('Crashed or stuck', `${Math.round(100 * crashed / Math.max(1, recent.length))}%`)}
      ${stat('Lap records held', recs)}
      ${stat('Wings front / rear', t ? `${Math.round(100 * t.genes[0])}% / ${Math.round(100 * t.genes[1])}%` : '–')}
    </dl>`;
}

// The team's races so far (watched only): finishing positions and points against the leader
function racing(se, id, trackName) {
  const races = [];
  for (const w of se.weekends) for (const which of ['race1', 'race2']) {
    const r = w[which]; if (!r?.result || !r.seen) continue;
    races.push({res: r.result, label: `${which === 'race1' ? 'Race 1' : 'Race 2'}`, track: w.track});
  }
  if (!races.length) return '';
  const n = se.pre.teams.length, pts = new Map(se.pre.teams.map(t => [t.id, 0])), mine = [], lead = [], pos = [];
  races.forEach((r, k) => {
    for (const c of r.res.cars) pts.set(c.team, pts.get(c.team) + c.points);
    const c = r.res.cars.find(x => x.team === id);
    mine.push([k + 1, pts.get(id)]); lead.push([k + 1, Math.max(...pts.values())]);
    if (c && c.status !== 'retired') pos.push([k + 1, c.pos]);
  });
  const top = Math.max(1, ...lead.map(p => p[1]));
  const dnfs = races.filter(r => r.res.cars.find(x => x.team === id)?.status === 'retired').length;
  return `<section><h3 class="label">Races</h3>
    <p class="small muted">Finishing position in each race watched (gaps: retired).</p>
    ${chart([{pts: pos, color: 'var(--c)', dots: true}], {tipXs: races.map((_, k) => k + 1), tip: x => {
        const r = races[x - 1], c = r.res.cars.find(y => y.team === id);
        return `<b>${esc(trackName(r.track))} · ${r.label}</b><br>${!c ? '–' : c.status === 'retired' ? `Retired on lap ${c.dnfLap}` : `P${c.pos} from P${c.grid}${c.points ? ` · ${c.points} points` : ''}`}`;
      }, yMax: n, invert: true, xMax: races.length + 1, xLabel: `${races.length} races`, H: 110,
      yTicks: [{v: 1, label: 'P1'}, {v: Math.ceil(n / 2), label: `P${Math.ceil(n / 2)}`}, {v: n, label: `P${n}`}]})}
    <p class="small muted">Points, against the leader's.</p>
    ${chart([{pts: [[0, 0], ...lead], color: '#6b6b75', width: 1.5, dash: true}, {pts: [[0, 0], ...mine], color: 'var(--c)'}],
      {tipXs: races.map((_, k) => k + 1), tip: x => `<b>After ${esc(trackName(races[x - 1].track))} ${races[x - 1].label}</b><br>${esc(team(id).name)}: ${mine[x - 1][1]} points<br>Leader: ${lead[x - 1][1]} points`,
        yMax: top, xMax: races.length, H: 110, xLabel: '', yTicks: [{v: 0, label: '0'}, {v: top, label: String(top)}]})}
    <p class="small muted">${dnfs} retirement${dnfs === 1 ? '' : 's'} in ${races.length} races.</p></section>`;
}

// whole seconds as m:ss, for an axis (fmtLap's digits = 0 pads the seconds to three places)
const mss = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

// Lap times on one circuit, round by round: the team's best lap in each timed run there (pre-season), then in
// each practice round of a weekend there, against the best lap of the whole field in the same run.
export function lapChart(se, id, key) {
  const best = row => row?.laps?.length ? Math.min(...row.laps) : null;
  const runs = se.pre.history.filter(h => h.track === key).map(h => ({round: h.round, h, label: 'pre'}));
  for (const w of se.weekends) if (w.track === key && w.practice?.history) for (const h of w.practice.history) runs.push({round: h.round, h, label: 'practice'});
  const pts = [], field = [];
  runs.forEach((r, k) => {
    const mine = best(r.h.teams[id]), all = r.h.teams.map(best).filter(v => v != null);
    if (mine != null) pts.push([k, mine]);
    if (all.length) field.push([k, Math.min(...all)]);
  });
  if (!pts.length) return '<p class="muted small">No full lap in a timed run here yet.</p>';
  const ys = [...pts, ...field].map(p => p[1]), lo = Math.min(...ys), hi = Math.max(...ys), pad = Math.max(1, (hi - lo) * 0.08);
  const yMin = Math.floor(lo - pad), yMax = Math.ceil(hi + pad);
  const firstPractice = runs.findIndex(r => r.label === 'practice');
  const marks = firstPractice > 0 ? [{x: firstPractice, label: 'Weekend practice'}] : [];
  const lastPre = runs.filter(r => r.label === 'pre').at(-1);
  const tip = k => {
    const r = runs[k], mine = best(r.h.teams[id]), f = field.find(p => p[0] === k)?.[1];
    return `<b>${r.label === 'pre' ? `Pre-season round ${(r.round + 1).toLocaleString()}` : `Weekend practice, round ${r.round + 1}`}</b><br>${esc(team(id).name)}: ${mine != null ? fmtLap(mine) : 'no lap'}<br>Fastest of the field: ${f != null ? fmtLap(f) : '–'}`;
  };
  return `${chart([{pts: field, color: '#6b6b75', width: 1.5, dash: true}, {pts, color: 'var(--c)', dots: pts.length < 40}],
      {tip, tipXs: runs.map((_, k) => k), yMin, yMax, xMax: Math.max(1, runs.length - 1), marks, H: 140, xLabel: `${runs.length} timed run${runs.length === 1 ? '' : 's'} here${lastPre ? `, last in round ${(lastPre.round + 1).toLocaleString()}` : ''}`,
        yTicks: [{v: yMin, label: mss(yMin)}, {v: yMax, label: mss(yMax)}]})}
    <p class="legend"><span><i style="background:var(--c)"></i>${esc(team(id).name)}'s best lap</span><span><i class="dash"></i>Fastest of the field</span></p>
    <p class="muted small">Each point is a timed run on this circuit (the training visits it every ${se.pre.pool?.length ?? '?'} rounds). Lower is faster.</p>`;
}

// ---------------------------------------------------------------- the car right now: damage and tyres
// A top view of the car (nose up): each tyre coloured by its temperature against the compound's best
// (blue cold, green right, red hot), the bodywork by its damage (grey none, red heavy), with the numbers.
const CAR_SVG = `<svg class="car-top" viewBox="0 0 120 200" aria-hidden="true">
  <rect data-g="damage" class="part p-wing" x="22" y="6" width="76" height="12" rx="2"/>
  <rect data-g="damage" class="part p-chassis" x="44" y="18" width="32" height="150" rx="12"/>
  <rect data-g="damage" class="part p-floor" x="34" y="70" width="52" height="86" rx="6"/>
  <rect data-g="damage" class="part p-chassis2" x="48" y="74" width="24" height="40" rx="8"/>
  <path data-g="damage" class="part p-susp" d="M28 44 H92 M28 150 H92" stroke-width="4"/>
  <rect data-g="damage" class="part p-rwing" x="26" y="178" width="68" height="14" rx="2"/>
  <rect data-g="tyres" class="tyre t-fl" x="8" y="28" width="20" height="34" rx="5"/><rect data-g="tyres" class="tyre t-fr" x="92" y="28" width="20" height="34" rx="5"/>
  <rect data-g="tyres" class="tyre t-rl" x="6" y="130" width="22" height="38" rx="5"/><rect data-g="tyres" class="tyre t-rr" x="92" y="130" width="22" height="38" rx="5"/>
</svg>`;
const mix = (a, b, f) => a.map((v, k) => Math.round(v + (b[k] - v) * f));
const rgb = a => `rgb(${a.join(',')})`;
function tempColour(t, opt) {
  const d = t - opt, cold = [80, 140, 255], ok = [34, 197, 94], hot = [255, 70, 60];
  return rgb(d < 0 ? mix(ok, cold, Math.min(1, -d / 30)) : mix(ok, hot, Math.min(1, d / 25)));
}
const dmgColour = v => rgb(mix([70, 70, 80], [232, 32, 42], Math.min(1, v)));
const pct = v => `${Math.round(100 * v)}%`;
function carState(el, c, i) {
  const cmp = COMPOUNDS[c.compound[i]], q = s => el.querySelector(s);
  const tyre = (cls, t, punct) => { const r = q(cls); r.style.fill = punct ? '#111' : tempColour(t, cmp.tOpt); r.style.stroke = punct ? 'var(--red)' : 'none'; };
  tyre('.t-fl', c.tempF[i], c.punctF[i]); tyre('.t-fr', c.tempF[i], c.punctF[i]);
  tyre('.t-rl', c.tempR[i], c.punctR[i]); tyre('.t-rr', c.tempR[i], c.punctR[i]);
  q('.p-wing').style.fill = dmgColour(c.dmgWing[i]);
  q('.p-floor').style.fill = dmgColour(c.dmgFloor[i]);
  q('.p-chassis').style.fill = q('.p-chassis2').style.fill = q('.p-rwing').style.fill = dmgColour(c.dmgChassis[i]);
  q('.p-susp').style.stroke = dmgColour(c.dmgSusp[i]);
  const kmh = Math.round(Math.hypot(c.vx[i], c.vy[i]) * 3.6);
  const row = (k, v, bad = 0) => `<li><span>${k}</span><span class="cs-bar"><i style="width:${Math.min(100, 100 * bad)}%"></i></span><span class="num">${v}</span></li>`;
  q('.cs-tyres').innerHTML = `<li class="cs-head"><span>${cmp.name[0].toUpperCase() + cmp.name.slice(1)} tyres · best at ${cmp.tOpt} °C</span></li>`
    + row('Front temperature', `${Math.round(c.tempF[i])} °C`, Math.abs(c.tempF[i] - cmp.tOpt) / 30)
    + row('Rear temperature', `${Math.round(c.tempR[i])} °C`, Math.abs(c.tempR[i] - cmp.tOpt) / 30)
    + row('Front wear', c.punctF[i] ? 'puncture' : pct(c.wearF[i]), c.punctF[i] || c.wearF[i])
    + row('Rear wear', c.punctR[i] ? 'puncture' : pct(c.wearR[i]), c.punctR[i] || c.wearR[i]);
  q('.cs-dmg').innerHTML = row('Front wing', pct(c.dmgWing[i]), c.dmgWing[i]) + row('Floor', pct(c.dmgFloor[i]), c.dmgFloor[i])
    + row('Suspension', pct(c.dmgSusp[i]), c.dmgSusp[i]) + row('Chassis', pct(c.dmgChassis[i]), c.dmgChassis[i]);
  const air = airEffect(c, i);
  q('.cs-air').innerHTML = row('Slipstream: drag', air.drag > 0.005 ? `−${pct(air.drag)}` : '–', air.drag / 0.35)
    + row('Dirty air: downforce', air.down > 0.005 ? `−${pct(air.down)}` : '–', air.down / 0.4);
  q('.cs-speed').textContent = c.dnf[i] ? 'Out' : `${kmh} km/h`;
}

export function openTeam(app, id, brain = null) {
  open?.close();
  const se = app.season, tt = se.pre, t = tt.teams.find(x => x.id === id), T = team(id);
  const f = personality(app), words = f.words[id] ?? [], z = f.z[id] ?? {};
  const traitRows = TRAITS.map(tr => {
    const v = Math.max(-2.5, Math.min(2.5, z[tr.id] ?? 0)), w = Math.abs(v) / 2.5 * 50;
    return `<li title="${esc(tr.say)}"><span>${esc(tr.words[1])}</span><span class="tb"><i style="${v < 0 ? `right:50%` : 'left:50%'};width:${w}%"></i></span><span>${esc(tr.words[0])}</span></li>`;
  }).join('');
  let season = '';
  if (se.stage !== 'preseason') {
    const st = se.standings(), p = st.findIndex(r => r.team === id), r = st[p];
    season = r?.races ? `<p><b>P${p + 1}</b> in the championship · ${r.points} points · ${r.wins} win${r.wins === 1 ? '' : 's'} · ${r.podiums} podium${r.podiums === 1 ? '' : 's'}</p>` : '<p class="muted">No race watched yet.</p>';
  }
  const recs = Object.entries(t?.records ?? {}).filter(([k, r]) => k.startsWith('real:') && r.lap).sort((a, b) => a[1].lap - b[1].lap);
  const el = document.createElement('aside');
  el.className = 'teamcard'; el.style.setProperty('--c', T.color);
  el.setAttribute('aria-label', `${T.name}: team card`);
  el.innerHTML = `
    <div class="tcard-head"><h2>${esc(T.name)}</h2><button class="btn btn-icon tc-close" aria-label="Close">✕</button></div>
    <div class="tcard-body">
      ${brain ? `<section><h3 class="label">What it sees</h3>
        <div class="dv-wrap"><canvas class="dv-track" aria-hidden="true"></canvas><canvas class="dv-see" role="img" aria-label="The track around the car, nose up, with what each of its sensors reports drawn where the network thinks it is"></canvas></div>
        <div class="dv-keys">${GROUPS.filter(G => ['ahead', 'sides', 'corners', 'where', 'rivals', 'tyres', 'damage'].includes(G.g)).map(G => `<button data-g="${G.g}" style="--g:${G.color}">${G.name}</button>`).join('')}</div>
        <p class="muted small dv-say">Drawn from the car's own inputs, so this is the track as its network knows it. Hover a colour here, an input of the network below, or the car's tyres and damage to light it up everywhere.</p></section>
      <section><h3 class="label">Its brain, right now</h3><p class="tc-say"></p>
        <div class="tc-net-wrap"><canvas class="tc-net" role="img" aria-label="The network: inputs on the left, two layers of neurons, the decision on the right. Hover a neuron to see what feeds it."></canvas><div class="tip net-tip"></div></div>
        <p class="muted small">What the car senses on the left, its decision on the right. Blue pushes up, orange down. Hover a neuron to see what feeds it.</p></section>` : ''}
      ${brain ? `<section><h3 class="label">The car, right now <span class="cs-speed"></span></h3>
        <div class="carstate" data-lit="">${CAR_SVG}<div><ul class="cs-list cs-tyres" data-g="tyres"></ul><h4 class="label">Damage</h4><ul class="cs-list cs-dmg" data-g="damage"></ul><h4 class="label">Air from the car ahead</h4><ul class="cs-list cs-air" data-g="damage"></ul></div></div>
        <p class="muted small">Tyres: blue too cold, green at their best, red too hot. Bodywork: grey intact, red badly damaged. Close behind another car, its slipstream cuts drag (faster on straights) and its dirty air cuts downforce (less grip in corners).</p></section>` : ''}
      <section><h3 class="label">Personality</h3><p class="words">${words.map(w => `<span>${esc(w)}</span>`).join('')}</p>
        <ul class="traits">${traitRows}</ul>
        <p class="muted small">${profileOf(se) ? 'Measured at the end of the pre-season by putting every team\'s network in the same situations on every circuit and comparing what it decides.' : 'Measured by putting every team\'s network in the same situations and comparing what it decides.'} Nobody wrote it.</p></section>
      ${profileOf(se) ? profileSection(profileOf(se), id) : ''}
      ${se.stage !== 'preseason' ? `<section><h3 class="label">Championship</h3>${season}</section>${racing(se, id, app.trackName)}` : ''}
      <section><h3 class="label">Learning</h3>${training(se, id, k => getTrack(k).length, app.trackName)}</section>
      ${recs.length ? `<section><h3 class="label">Best laps</h3><p class="muted small">Click a circuit for its lap times round by round.</p><ul class="recs">${recs.map(([k, r]) => `<li><button class="rec" data-k="${k}" aria-expanded="false"><span>${esc(app.trackName(k))}</span><span class="num">${fmtLap(r.lap)}</span></button><div class="lapchart" hidden></div></li>`).join('')}</ul></section>` : ''}
    </div>`;
  document.body.append(el);
  const card = {el, alive: true, close() { this.alive = false; el.remove(); if (open === this) open = null; }};
  open = card;
  el.querySelector('.tc-close').onclick = () => card.close();
  // hover tips on the charts: the nearest point's values, a guide line at it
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
  el.addEventListener('click', e => {
    const b = e.target.closest('button.rec'); if (!b) return;
    const box = b.nextElementSibling, on = box.hidden;
    if (on && !box.innerHTML) box.innerHTML = lapChart(se, id, b.dataset.k);
    box.hidden = !on; b.setAttribute('aria-expanded', on);
  });
  addEventListener('keydown', function esc(e) { if (e.key === 'Escape') { card.close(); removeEventListener('keydown', esc); } });
  if (brain) {
    // one input group lit everywhere: the keys under the driver view, the network's inputs and group names,
    // and the car's tyres and damage (whose inputs they are)
    let hover = null, pinned = null;
    const lit = () => hover ?? pinned ?? (net.sel?.[0] === 0 ? groupOf[net.sel[1]].g : null);
    const cv = el.querySelector('.tc-net'), net = new NetView(cv, el.querySelector('.net-tip'), {lit: () => hover ?? pinned,
      onGroup: (gr, click) => { if (click) pinned = pinned !== gr ? gr : null; else hover = gr; }});
    const dv = new DriverView(el.querySelector('.dv-track'), el.querySelector('.dv-see'));
    const air = new Airflow(); dv.tv.underlay = air.draw;   // slipstream and dirty air: in this view only
    const groupAt = e => e.target.closest('[data-g]')?.dataset.g ?? null;
    for (const box of [el.querySelector('.dv-keys'), el.querySelector('.carstate')]) {
      box.addEventListener('pointerover', e => { hover = groupAt(e); });
      box.addEventListener('pointerleave', () => { hover = null; });
      box.addEventListener('click', e => { const g = groupAt(e); pinned = g && pinned !== g ? g : null; });
    }
    let shownHl;
    const light = () => {
      const g = lit();
      if (g === shownHl) return;
      shownHl = g;
      el.querySelectorAll('.dv-keys [data-g]').forEach(b => b.classList.toggle('on', b.dataset.g === g));
      el.querySelector('.carstate').dataset.lit = g ?? '';
      const G = GROUPS.find(x => x.g === g);
      el.querySelector('.dv-say').textContent = G ? `${G.name}: ${G.say}` : "Drawn from the car's own inputs, so this is the track as its network knows it. Hover a colour here, an input of the network below, or the car's tyres and damage to light it up everywhere.";
    };
    let last = 0;
    const tick = now => {
      if (!card.alive) return;
      const bv = brain();
      if (bv?.view?.cars) { light(); air.update(bv.car.c, bv.view.cars); try { dv.draw({...bv.view, o: bv.obs}, lit()); } catch (err) { console.error(err); } }
      if (now - last > 120) {
        last = now;
        const b = bv;
        if (b) {
          const acts = activations(b.ppo, b.obs);
          net.draw(b.ppo, acts);
          el.querySelector('.tc-say').textContent = b.state ?? sayOutputs(acts.at(-1));
          if (b.car) carState(el, b.car.c, b.car.i);
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  el.querySelector('.tc-close').focus();
}
export const closeTeam = () => open?.close();
