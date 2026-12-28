// Race weekend (docs/redesign.md, screen 3). The season is computed ahead of the viewer; this screen shows the
// next thing worth watching, in order:
//   race      the oldest race not yet seen: its grid first, then the broadcast;
//   results   that race's result and the championship, until Continue (or a countdown);
//   practice  nothing to watch yet: the circuit, and practice live on it;
//   waiting   qualifying or a race being computed (a few seconds).
// A race counts in the standings only once seen (season.markSeen), so the standings never spoil it.

import {Live} from './live.js';
import {Broadcast} from './broadcast.js';
import {team} from '../config.js';
import {getTrack, circuitList} from '../tracks.js';
import {TrackView} from '../render.js';
import {stats} from '../shared/trackstats.js';
import {fmtLap} from '../rl/report.js';
import {esc} from '../util.js';
import {timeCell, code as tcode} from './timing.js';

const RACE_NO = {race1: 1, race2: 2};
const mins = s => s < 90 ? 'about a minute' : `about ${Math.round(s / 60)} min`;
const tname = t => team(t).name;
const chip = t => `<i class="tc" style="background:${team(t).color}"></i>`;

// What to show: the first race not yet seen, the result just watched, or the weekend under way.
// qualifying as a timing sheet: best lap (purple for pole), gap to pole, every timed lap (purple: the session's
// fastest, green: the car's own best), and against its pre-season driver on the same laps (what practice gave it)
function qualiTable(grid, qual) {
  const all = [...qual.values()], pole = Math.min(...all.map(q => q.best ?? Infinity)), fastestLap = Math.min(...all.flatMap(q => q.laps ?? []));
  const n = Math.max(...all.map(q => (q.laps ?? []).length), 0);
  const rows = grid.map((t, p) => {
    const q = qual.get(t) ?? {}, laps = q.laps ?? [];
    const lapCells = Array.from({length: n}, (_, k) => `<td class="num">${timeCell(laps[k], fastestLap, q.best ?? Infinity)}</td>`).join('');
    const gain = q.best && q.base ? q.best - q.base : null;
    return `<tr><td class="num pos">${p + 1}</td><td><i class="tc" style="background:${team(t).color}"></i><b class="qcode">${tcode(t)}</b></td>
      <td class="num">${q.best ? timeCell(q.best, pole, q.best) : `<span class="t-none">${q.retired ? 'crashed' : 'no time'}</span>`}</td>
      <td class="num muted">${q.best && q.best > pole ? `+${(q.best - pole).toFixed(3)}` : ''}</td>${lapCells}
      <td class="num">${gain == null ? '' : `<span class="${gain < 0 ? 't-g' : 't-bad'}">${gain < 0 ? '−' : '+'}${Math.abs(gain).toFixed(2)}</span>`}</td></tr>`;
  }).join('');
  return `<div class="q-scroll"><table class="tbl qtbl"><tr><th></th><th></th><th class="num">Best</th><th class="num">Gap</th>${Array.from({length: n}, (_, k) => `<th class="num">Lap ${k + 1}</th>`).join('')}
    <th class="num" title="Its best lap against its pre-season driver's on the same laps: what the weekend's practice gave it">Practice</th></tr>${rows}</table></div>`;
}
const raceOnePos = (w, t) => { const c = w.race1?.result?.cars.find(x => x.team === t); return c ? (c.status === 'retired' ? 'race 1: DNF' : `race 1: P${c.pos}`) : ''; };

export function nextToWatch(se, app) {
  if (app.after) return {mode: 'results', ...app.after};
  for (const w of se.weekends) for (const which of ['race1', 'race2'])
    if (w[which]?.result && !w[which].seen) return {mode: 'race', k: w.index, which};
  if (se.stage === 'finished') return {mode: 'champion'};
  const info = se.info();
  return {mode: info.session === 'practice' ? 'practice' : 'waiting', k: info.weekend.index, session: info.session};
}

export function mount(root, app) {
  root.innerHTML = `<section class="wk"><div class="scr-head"><div class="sh-title"><span class="label sh-kick"></span><h1 class="sh-h"></h1></div>
    <ol class="sh-steps"></ol><p class="sh-eta"></p></div><div class="wk-body"></div></section>`;
  const $ = s => root.querySelector(s), body = $('.wk-body');
  let shown = null, part = null, timer = null, stepFrac = 0;
  const se = () => app.season;

  function clear() { app.closeTeam?.(); part?.destroy?.(); part = null; clearInterval(timer); timer = null; body.replaceChildren(); }

  function render() {
    const want = nextToWatch(se(), app), key = JSON.stringify(want);
    if (key !== shown) {
      shown = key; clear();
      body.dataset.mode = want.mode;
      ({practice, waiting, race, results}[want.mode] ?? (() => {}))(want);
    }
    status(want);
  }

  // the weekend's title and its sessions as steps: the one being watched marked, practice filled as it trains
  function status(want) {
    const s = se(), w = s.weekends[want.k], key = w?.track ?? s.cfg.calendar[want.k];
    if (key == null) return;
    const info = s.info();
    $('.sh-kick').textContent = `Weekend ${want.k + 1} of ${s.cfg.calendar.length}`;
    $('.sh-h').innerHTML = `${esc(app.trackName(key))} <a class="gd-q" data-guide="circuit/${key}" href="#guide/circuit/${key}" title="This circuit in the guide">?</a>`;
    const on = want.mode === 'practice' ? 0 : want.mode === 'waiting' ? 1 : want.which === 'race2' ? 3 : 2;
    const prac = want.mode === 'practice' ? Math.min(1, (info.round + stepFrac) / info.rounds) : 1;
    const steps = [['Practice', want.mode === 'practice' ? `round ${info.round + 1} of ${info.rounds}` : 'done'], ['Qualifying', ''],
      ['Race 1', ''], ['Race 2', '']];
    $('.sh-steps').innerHTML = steps.map(([name, sub], k) => `<li class="${k === on ? 'now' : k < on ? 'done' : ''}"><span class="st-n">${k < on ? '✓' : k + 1}</span>
      <span class="st-t"><b>${name}${k === on && want.mode === 'results' ? ', result' : ''}</b>${sub ? `<span>${sub}</span>` : ''}${k === 0 ? `<i><u style="width:${100 * prac}%"></u></i>` : ''}</span></li>`).join('');
    $('.sh-eta').innerHTML = want.mode === 'practice' && info.eta != null ? `Qualifying in ${mins(info.eta)} · <a data-guide="weekend" href="#guide/weekend">How a weekend works</a>`
      : '<a data-guide="weekend" href="#guide/weekend">How a weekend works</a>';
  }

  // ------------------------------------------------------------ practice: the circuit, and practice live
  function practice({k}) {
    const key = se().cfg.calendar[k], tr = getTrack(key), st = stats(tr), c = circuitList().find(x => x.key === key);
    const fmt = se().cfg;
    body.innerHTML = `<div class="split"><div class="pre-track"></div>
      <aside class="side">
        <div class="intro"><canvas class="thumb" aria-hidden="true"></canvas>
          <h2>${esc(c?.name ?? app.trackName(key))} <a class="gd-q" data-guide="circuit/${key}" href="#guide/circuit/${key}" title="This circuit in the guide">?</a></h2><p class="muted">${esc(c?.country ?? '')}</p>
          <dl class="facts"><div><dt>Lap</dt><dd>${(tr.length / 1000).toFixed(2)} km</dd></div><div><dt>Corners</dt><dd>${st.corners}</dd></div>
            <div><dt>Longest straight</dt><dd>${Math.round(st.straight)} m</dd></div><div><dt>Races</dt><dd>2 × ${fmt.raceLaps} laps</dd></div></dl></div>
        <ol class="programme">
          <li class="now"><b>Practice</b><span>The teams train on this circuit alone, with every other car on track.</span></li>
          <li><b>Qualifying</b><span>Best of ${fmt.qualiLaps} laps alone sets the grid.</span></li>
          <li><b>Race 1</b><span>From the qualifying grid.</span></li>
          <li><b>Race 2</b><span>Race 1's top ${fmt.reverseTop} start in reverse.</span></li>
        </ol>
        <div class="pbest"><h2 class="label">Fastest in practice</h2><ol></ol></div>
      </aside></div>`;
    const v = new TrackView(body.querySelector('.thumb')); v.thin = true; v.setTrack(tr); v.draw([]);
    const live = new Live(body.querySelector('.pre-track'), () => se().practice ?? live.of, {what: 'Practice', onPick: (id, brain) => app.openTeam?.(id, brain)});
    const best = () => {
      const p = se().practice; if (!p) return;
      const rows = p.teams.map(t => ({id: t.id, lap: t.records?.[key]?.lap})).filter(r => r.lap).sort((a, b) => a.lap - b.lap).slice(0, 5);
      body.querySelector('.pbest ol').innerHTML = rows.length ? rows.map(r => `<li>${chip(r.id)}<span>${tname(r.id)}</span><span class="num">${fmtLap(r.lap)}</span></li>`).join('')
        : '<li class="muted">No full lap yet.</li>';
    };
    best();
    part = {destroy: () => live.destroy(), step: best};
  }

  function waiting({session}) {
    body.innerHTML = `<div class="card-wait"><p>${session === 'qualifying' ? 'Qualifying: each car alone, its best lap sets the grid.' : 'The race is being run.'}</p><p class="muted">Ready in a few seconds.</p></div>`;
  }

  // ------------------------------------------------------------ a race: the grid, then the broadcast
  function race({k, which}) {
    const s = se(), w = s.weekends[k], r = w[which], spec = s.raceSpec(k, which), tr = getTrack(w.track);
    const qual = new Map((w.quali ?? []).map(q => [q.team, q]));
    const gridRows = which === 'race1' && w.quali ? qualiTable(r.grid, qual)
      : `<ol class="grid-list">${r.grid.map((t, p) => `<li><span class="pos">${p + 1}</span>${chip(t)}<span>${tname(t)}</span><span class="num muted">${raceOnePos(w, t)}</span></li>`).join('')}</ol>`;
    body.innerHTML = `<div class="race-wrap"></div>
      <div class="grid-card" role="dialog" aria-label="Starting grid">
        <span class="label">${which === 'race1' ? 'Qualifying result' : `Race 2 grid: race 1's top ${w.cfg.reverseTop} reversed`}</span>
        <h2>${which === 'race1' ? `Pole: ${esc(tname(r.grid[0]))}` : `${esc(tname(r.grid[0]))} starts first`}</h2>
        ${gridRows}
        <button class="btn btn-primary btn-big gc-go">Start the race</button><span class="muted small gc-count"></span></div>`;
    const bc = new Broadcast(body.querySelector('.race-wrap'), spec, tr, r.result, {
      title: `Race ${RACE_NO[which]}`, sub: `${w.cfg.raceLaps} laps · ${which === 'race1' ? 'grid from qualifying' : `top ${w.cfg.reverseTop} of race 1 reversed`}`,
      onPick: (id, brain) => app.openTeam?.(id, brain),
      onFinish: async () => {
        s.markSeen(k, which); app.after = {k, which};
        await app.save();
        setTimeout(render, 1500);       // a moment on the flag, then the result
      }});
    bc.playing = false;
    const card = body.querySelector('.grid-card');
    let left = 10;
    const go = () => { clearInterval(timer); card.remove(); bc.playing = true; };
    body.querySelector('.gc-go').onclick = go;
    const count = () => { body.querySelector('.gc-count').textContent = `Lights out in ${left} s`; if (left-- <= 0) go(); };
    count(); timer = setInterval(count, 1000);
    part = bc;
  }

  // ------------------------------------------------------------ the result just watched, and the championship
  function results({k, which}) {
    const s = se(), w = s.weekends[k], res = w[which].result;
    const now = s.standings(), pts = new Map(res.cars.map(c => [c.team, c.points]));
    const before = [...now].map(r => ({...r, points: r.points - (pts.get(r.team) ?? 0)})).sort((a, b) => b.points - a.points || a.team - b.team);
    const was = new Map(before.map((r, p) => [r.team, p]));
    const win = res.cars.find(c => c.pos === 1 && c.classified);
    const resRows = res.cars.map(c => {
      const out = c.status === 'retired', mv = out ? 0 : c.grid - c.pos;
      const time = out ? `Out, lap ${c.dnfLap}` : c.time == null ? `${c.laps} laps` : c.gap == null ? fmtLap(c.time) : `+${c.gap.toFixed(1)} s`;
      return `<tr class="${out ? 'out' : ''}"><td class="num">${out ? '–' : c.pos}</td><td>${chip(c.team)}${tname(c.team)}${c.fastest ? ' <small class="fl">FL</small>' : ''}${c.penalty ? ` <small class="pen">+${c.penalty}s</small>` : ''}</td>`
        + `<td class="num muted">${mv > 0 ? `<span class="up">▲${mv}</span>` : mv < 0 ? `<span class="down">▼${-mv}</span>` : ''}</td><td class="num">${time}</td><td class="num">${c.points ? '+' + c.points : ''}</td></tr>`;
    }).join('');
    const stRows = now.map((r, p) => {
      const d = was.get(r.team) - p;
      return `<tr><td class="num">${p + 1}</td><td>${chip(r.team)}${tname(r.team)}</td><td class="num muted">${d > 0 ? `<span class="up">▲${d}</span>` : d < 0 ? `<span class="down">▼${-d}</span>` : ''}</td><td class="num"><b>${r.points}</b></td></tr>`;
    }).join('');
    const last = which === 'race2' && k === s.cfg.calendar.length - 1;
    const nextLabel = which === 'race1' ? 'Race 2' : last ? 'The champion' : `Next weekend: ${app.trackName(s.cfg.calendar[k + 1])}`;
    body.innerHTML = `<div class="results">
      <div class="res-head"><span class="label">Race ${RACE_NO[which]} · ${esc(app.trackName(w.track))}</span>
        <h2>${win ? `${esc(tname(win.team))} wins` : 'Nobody completed the race distance'}</h2></div>
      <div class="res-cols">
        <div><h3 class="label">Result</h3><table class="tbl">${resRows}</table></div>
        <div><h3 class="label">Championship</h3><table class="tbl">${stRows}</table></div>
      </div>
      <div class="res-next"><button class="btn btn-primary btn-big rn-go">${esc(nextLabel)}</button><span class="muted small rn-count"></span><button class="link rn-stay">Stay here</button></div>
    </div>`;
    const go = () => { clearInterval(timer); app.after = null; app.save(); render(); app.refresh(); };
    body.querySelector('.rn-go').onclick = go;
    body.querySelector('.rn-stay').onclick = e => { clearInterval(timer); body.querySelector('.rn-count').textContent = ''; e.target.remove(); };
    let left = 20;
    const count = () => { body.querySelector('.rn-count').textContent = `Continuing in ${left} s`; if (left-- <= 0) go(); };
    count(); timer = setInterval(count, 1000);
  }

  render();
  return {
    update(ev) {
      if (ev.type === 'progress') { stepFrac = ev.done / ev.total; status(nextToWatch(se(), app)); return; }
      stepFrac = 0;
      if (ev.type === 'step') part?.step?.();
      render();
    },
    destroy: clear,
  };
}
