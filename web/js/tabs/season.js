// Season tab: the championship season (rl/season.js) as the user follows it. Three views, by URL:
//   #season           the hub: what to do next, this weekend's sessions, the calendar, the standings
//   #season/setup     New season: the race readiness check, the calendar, the weekend format, Start
//   #season/w3        a weekend's results: qualifying (against the pre-season driver), both races, lap chart
// Design: docs/ui.md. A race the user has not watched or skipped stays hidden
// everywhere (season.standings() counts only races seen; the form shows "?").
//
// ctx (from app.js): season, running(), runNext(), pause(), checkReadiness(), launch(preChanges, plan), openSettings(), openRuns(), savedCount(),
// nextSeason(), newRun(), save(), trackName, getTrack, circuitList, defaultPool, fmtDur.

import {team} from '../config.js';
import {esc} from '../util.js';
import {fmtLap} from '../rl/report.js';
import {SESSIONS, SESSION_NAMES} from '../rl/season.js';
import {PHASES} from '../rl/teams.js';
import {WEEKEND_PARAMS} from '../rl/params.js';

export const code = t => team(t).name.slice(0, 3).toUpperCase();
export const carCell = (t, long = false) => `<span class="code"><i style="background:${team(t).color}"></i>${code(t)}${long ? `<small>${esc(team(t).name)}</small>` : ''}</span>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const RACES = ['race1', 'race2'];
// the winner: first and classified (at least 90% of the race distance), or null when nobody got that far
export const winnerOf = res => { const c = res.cars.find(x => x.pos === 1); return c && c.classified ? c.team : null; };
const raceNo = which => which === 'race1' ? 1 : 2;
const sign = v => (v < 0 ? '−' : '+') + Math.abs(v).toFixed(1);

// The circuit outline as a small SVG (y up, as on the maps)
const thumbs = new Map();
export function thumb(ctx, key) {
  if (thumbs.has(key)) return thumbs.get(key);
  const tr = ctx.getTrack(key), step = Math.max(1, Math.floor(tr.n / 120));
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, d = '';
  for (let i = 0; i < tr.n; i += step) {
    const x = tr.px[i], y = -tr.py[i];
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    d += `${i ? 'L' : 'M'}${x.toFixed(0)},${y.toFixed(0)}`;
  }
  const pad = Math.max(x1 - x0, y1 - y0) * 0.06;
  const svg = `<svg viewBox="${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}" aria-hidden="true"><path d="${d}Z" fill="none" stroke="currentColor" stroke-width="${(Math.max(x1 - x0, y1 - y0) / 70).toFixed(1)}" stroke-linejoin="round"/></svg>`;
  thumbs.set(key, svg);
  return svg;
}

// The first race the season has computed that the user has not seen: {k, which} or null
export function unseenRace(se) {
  for (const w of se.weekends) for (const which of RACES) if (w[which]?.result && !w[which].seen) return {k: w.index, which};
  return null;
}
const shortName = (ctx, key) => ctx.shortTrackName(key);

export function init(root, ctx) {
  const $ = sel => root.querySelector(sel);
  const views = {hub: $('.ss-hub'), setup: $('.ss-setup'), weekend: $('.ss-weekend')};
  let view = 'hub', wk = 0, raceShown = 'race1', picked = null;

  // ------------------------------------------------------------------ hub
  function sessionsHtml(se, w, k) {
    const info = se.info(), here = info.weekend?.index === k;
    return SESSIONS.map(s => {
      let cls = '', sub = '';
      const idx = SESSIONS.indexOf(s), at = w ? SESSIONS.indexOf(w.session === 'done' ? 'done' : w.session) : -1;
      const done = w && (w.session === 'done' || idx < at);
      if (s === 'practice') sub = done ? `<b>${plural(w.practice?.rounds ?? 0, 'round')}</b>` : here && info.session === 'practice' && info.round ? `Round ${info.round} of ${info.rounds}` : plural((w?.cfg ?? se.cfg).practiceRounds, 'round');
      if (s === 'qualifying') sub = done && w.race1 ? `Pole <b>${code(w.race1.grid[0])}</b>` : `Best of ${plural((w?.cfg ?? se.cfg).qualiLaps, 'lap')}`;
      if (s.startsWith('race')) {
        const r = w?.[s];
        if (r?.result && r.seen) sub = winnerOf(r.result) != null ? `Winner <b>${code(winnerOf(r.result))}</b>` : 'No classified finisher';
        else if (r?.result) { cls = 'ready'; sub = 'Ready to watch'; }
        else sub = s === 'race2' ? `Top ${(w?.cfg ?? se.cfg).reverseTop} of race 1 reversed` : 'From the qualifying grid';
      }
      if (done && !cls) cls = 'done';
      else if (!cls && here && info.session === s) cls = 'now';
      return `<li class="${cls}">${SESSION_NAMES[s]}<small>${sub}</small></li>`;
    }).join('');
  }

  function renderHub() {
    const se = ctx.season, info = se.info(), running = ctx.running(), un = unseenRace(se);
    const k = info.weekend?.index ?? se.weekends.length - 1, w = se.weekends[k] ?? null;
    $('.ss-kicker').textContent = `Season ${se.number}` + (info.weekend ? ` · Weekend ${info.weekend.index + 1} of ${info.weekend.of}` : '');
    $('.ss-title').textContent = se.stage === 'preseason' ? 'Pre-season' : se.stage === 'finished' ? 'Season finished' : ctx.trackName(info.weekend.track);
    $('.ss-sub').textContent = se.stage === 'preseason'
      ? 'Training on every track. When the drivers can race each other, set up the season: the calendar and the race format.'
      : `${se.pre.teams.length} teams, one car each. Points for the top ten in both races of every weekend.`;

    // the one thing to do next
    let title, text, actions = '';
    const se_eta = se.eta(), left = se_eta?.total != null ? ` About ${ctx.fmtDur(se_eta.total)} to the end of the season.` : '';
    const auto = (se.ui.stopBefore || 'races') === 'nothing';
    const watch = un ? `<a class="btn${running ? '' : ' btn-primary'}" href="#race/${un.k + 1}/${raceNo(un.which)}">${running ? '' : '<span>'}Watch ${shortName(ctx, se.weekends[un.k].track)} race ${raceNo(un.which)}${running ? '' : '</span>'}</a>` : '';
    if (running) {
      title = info.weekend ? `${shortName(ctx, info.weekend.track)} · ${info.label.split(' · ')[1]}` : se.planned ? `Pre-season · round ${se.pre.round.toLocaleString()} of ${se.cfg.preseasonRounds.toLocaleString()}` : info.label;
      text = se.planned ? `The season is launched: the pre-season trains to round ${se.cfg.preseasonRounds.toLocaleString()}, then the readiness check, then ${plural(se.cfg.calendar.length, 'weekend')}.${left}`
        : info.session === 'practice' ? `Practice runs on its own${info.eta ? `, about ${ctx.fmtDur(info.eta)} left` : ''}.${auto ? left : ' The season stops before qualifying.'}`
        : info.stage === 'preseason' ? 'Training. Plan the season to set when the pre-season ends.' : auto ? `The season runs on its own; races stay hidden until you watch them.${left}` : 'Computing…';
      if (un && !se.planned) text += ' A race is ready to watch while it carries on.';
      actions = `${watch}<button class="btn" data-act="pause">Pause</button>${watch ? '' : '<a class="btn" href="#train">Watch training</a>'}`;
    } else if (se.planned) {
      title = `Season planned · pre-season to round ${se.cfg.preseasonRounds.toLocaleString()}`;
      text = `Round ${se.pre.round.toLocaleString()} now. Then the readiness check and ${plural(se.cfg.calendar.length, 'weekend')}.${left}`;
      actions = `<button class="btn btn-primary" data-act="next"><span>Continue</span></button><a class="btn" href="#season/setup">Change the plan</a>`;
    } else if (un) {
      const uw = se.weekends[un.k];
      title = `${shortName(ctx, uw.track)} · Race ${raceNo(un.which)} is ready`;
      text = `${plural(uw.cfg.raceLaps, 'lap')} from ${un.which === 'race1' ? 'the qualifying grid' : 'the reversed grid'}. The result stays hidden until you watch it or skip to it.`;
      actions = `<a class="btn btn-primary" href="#race/${un.k + 1}/${raceNo(un.which)}"><span>Watch race ${raceNo(un.which)}</span></a><button class="btn" data-act="skip" data-k="${un.k}" data-which="${un.which}">Skip to result</button>`;
    } else if (se.stage === 'preseason') {
      const rd = se.readiness;
      title = `Pre-season training · round ${se.pre.round.toLocaleString()}`;
      text = rd && rd.round === se.pre.round ? `Race readiness: ${Math.round(100 * rd.finishShare)}% of cars finished the test races${rd.warn ? ', too few for a season yet' : ''}.`
        : 'Plan how long the pre-season trains, the calendar and the race format, then launch it all with one button.';
      const saved = !se.pre.round && ctx.savedCount();
      if (saved) text += ` Or carry on with one of your ${saved} saved run${saved === 1 ? '' : 's'}.`;
      actions = `<a class="btn btn-primary" href="#season/setup"><span>Plan the season</span></a><a class="btn" href="#train">${se.pre.round ? 'Continue training' : 'Start training'}</a>${saved ? '<button class="btn" data-act="runs">Saved runs…</button>' : ''}`;
    } else if (se.stage === 'finished') {
      const champ = se.standings({seenOnly: false})[0];
      title = `Season ${se.number} champion: ${team(champ.team).name}`;
      text = `${champ.points} points, ${champ.wins} win${champ.wins === 1 ? '' : 's'}. Start a next season from these drivers (more pre-season first), or a new run from scratch.`;
      actions = `<button class="btn btn-primary" data-act="next-season"><span>Next season</span></button><button class="btn" data-act="new-run">New run…</button>`;
    } else {
      const s = info.session, wc = w && w.session !== 'done' ? w.cfg : se.cfg;
      title = s === 'practice' ? (info.round ? `Practice · round ${info.round} of ${info.rounds}` : 'Practice is next')
        : s === 'qualifying' ? 'Qualifying is next' : `Race ${s === 'race1' ? 1 : 2} is next`;
      const eta = se.eta();
      text = s === 'practice' ? `${info.rounds} training rounds on ${shortName(ctx, info.weekend.track)}, every car together, starting from the frozen drivers${eta ? `: about ${ctx.fmtDur(eta.practice)}` : ''}.`
        : s === 'qualifying' ? `Each car alone, best of ${plural(wc.qualiLaps, 'lap')}; it sets the grid. Takes a few seconds.`
        : `${plural(wc.raceLaps, 'lap')}. Computing takes a few seconds, then it replays here.`;
      actions = `<button class="btn btn-primary" data-act="next"><span>${esc(info.button)}</span></button>`;
    }
    $('.ss-next-title').textContent = title;
    $('.ss-next-text').textContent = text;
    $('.ss-next-actions').innerHTML = actions;
    const showWeekend = se.stage === 'season' || (se.stage === 'finished' && w);
    $('.ss-sessions').hidden = !showWeekend;
    if (showWeekend) $('.ss-sessions').innerHTML = sessionsHtml(se, w && (w.index === k) ? w : null, k);
    $('.ss-stop').hidden = se.stage !== 'season';
    $('.ss-stop select').value = se.ui.stopBefore || 'races';

    // calendar and standings, once a season has a calendar
    const cal = se.cfg.calendar ?? [];
    $('.ss-cal').hidden = !cal.length;
    $('.ss-standings').hidden = !cal.length || se.stage === 'preseason';
    if (cal.length) {
      $('.ss-calendar').innerHTML = cal.map((key, i) => {
        const cw = se.weekends[i], now = se.stage === 'season' && info.weekend?.index === i;
        let res = '';
        if (cw) res = RACES.map(r => cw[r]?.result ? (cw[r].seen ? (winnerOf(cw[r].result) != null ? `<i style="background:${team(winnerOf(cw[r].result)).color}"></i>${code(winnerOf(cw[r].result))}` : '<span class="muted">None</span>') : '<span class="hidden-res">?</span>') : '').filter(Boolean).join(' · ');
        if (now && !res) res = `<span class="now-res">${SESSION_NAMES[info.session]}</span>`;
        const cls = now ? 'now' : cw?.session === 'done' ? '' : 'later', inner = `<span class="label">Weekend ${i + 1}</span><b>${esc(shortName(ctx, key))}</b><span class="res">${res}</span>`;
        return `<li>${cw?.quali ? `<a class="wk ${cls}" href="#season/w${i + 1}">${thumb(ctx, key)}${inner}</a>` : `<div class="wk ${cls}">${thumb(ctx, key)}${inner}</div>`}</li>`;
      }).join('');
      const st = se.standings(), forms = formOf(se);
      const seen = se.weekends.reduce((n, x) => n + RACES.filter(r => x[r]?.seen).length, 0);
      $('.ss-after').textContent = seen ? `After ${seen} race${seen === 1 ? '' : 's'}` : 'No race yet';
      $('.ss-table').innerHTML = `<thead><tr><th class="num">P</th><th>Team</th><th class="num">Points</th><th class="num wcol">Wins</th><th class="num wcol">Poles</th><th class="num wcol">Podiums</th><th class="num">Form</th></tr></thead><tbody>` +
        st.map((r, i) => `<tr><td class="num">${i + 1}</td><td class="team">${carCell(r.team, true)}</td><td class="num pts">${r.points}</td><td class="num wcol">${r.wins}</td><td class="num wcol">${r.poles}</td><td class="num wcol">${r.podiums}</td>
          <td><div class="form">${forms[r.team].slice(-5).map(f => f === '?' ? '<span class="q" title="Not watched yet">?</span>' : `<span class="${f === 'R' ? 'dnf' : f === 1 ? 'win' : f <= 3 ? 'pod' : ''}">${f}</span>`).join('')}</div></td></tr>`).join('') + '</tbody>';
      $('.ss-st-foot').textContent = un ? 'Races you have not watched or skipped yet do not count here; they show as ? in the form.' : '';
      $('.ss-st-foot').hidden = !un;
    }

    // the pre-season, frozen or under way
    const base = se.base?.round ?? se.pre.round, rd = se.readiness;
    $('.ss-pre-rounds').textContent = base.toLocaleString();
    $('.ss-pre-ready').innerHTML = rd ? `${Math.round(100 * rd.finishShare)}<small>%</small>` : '–';
    $('.ss-pre-ready').className = 'num ss-pre-ready ' + (rd ? (rd.warn ? 'tx-warn' : 'tx-good') : '');
    $('.ss-pre-text').textContent = se.base ? `The drivers were frozen after round ${base.toLocaleString()}. Each weekend's practice starts from them.`
      : rd ? `Readiness measured at round ${rd.round.toLocaleString()}.` : 'Race readiness not checked yet: the check runs when the pre-season ends, or now with the button below.';
    // the check by hand, while the drivers still train (paused: it runs on the same threads)
    $('.ss-pre-act').hidden = !!se.base || se.stage !== 'preseason';
    $('.ss-pre-check').disabled = ctx.running();
    $('.ss-pre-check').textContent = ctx.running() ? 'Pause to check' : rd ? 'Check again' : 'Check now';
  }

  // finishing positions per team, race by race: a number, 'R' (retired) or '?' (not seen yet)
  function formOf(se) {
    const out = Object.fromEntries(se.pre.teams.map(t => [t.id, []]));
    for (const w of se.weekends) for (const which of RACES) {
      const r = w[which];
      if (!r?.result) continue;
      for (const c of r.result.cars) out[c.team].push(!r.seen ? '?' : c.status === 'retired' ? 'R' : c.pos);
    }
    return out;
  }

  // ------------------------------------------------------------------ setup: plan the season
  // Drafts until Launch: `pre` the pre-season (end round, phase starts, race share; rounds stored from 0 and
  // shown from 1 like everywhere else), `fmt` the weekend settings, `picked` the calendar.
  // practice: presets; laps: the limits of the weekend settings (params.js)
  const PRACTICE = [25, 50, 100, 150, 200, 300, 400];
  const STEP = Object.fromEntries(['qualiLaps', 'raceLaps'].map(k => { const P = WEEKEND_PARAMS.find(q => q.path === k); return [k, [P.min, P.max]]; }));
  let fmt = null, pre = null;
  const fmtRound = r => (r + 1).toLocaleString();
  const draftEta = () => ctx.season.eta({preseason: pre, fmt, calendar: picked});
  function renderSetup() {
    const se = ctx.season, open = se.stage === 'preseason', rd = se.readiness, running = ctx.running(), p = se.pre;
    $('.su-closed').hidden = open; $('.su-body').hidden = !open;
    if (!open) return;
    picked ??= se.cfg.calendar?.length ? se.cfg.calendar.slice() : se.ui.draftCalendar ?? ctx.circuitList().map(c => c.key);
    fmt ??= {practiceRounds: se.cfg.practiceRounds, practiceCars: se.cfg.practiceCars, practiceSpread: se.cfg.practiceSpread, qualiLaps: se.cfg.qualiLaps, raceLaps: se.cfg.raceLaps, reverseTop: se.cfg.reverseTop};
    const ps = p.cfg.preseason;
    pre ??= {end: se.cfg.preseasonRounds ?? Math.max(p.round, ps.racesFrom) + 1000, damageFrom: ps.damageFrom, racesFrom: ps.racesFrom, raceShare: ps.raceShare, gridShare: ps.gridShare};
    pre.end = Math.max(pre.end, p.round);

    // the pre-season: where it is, a bar of its phases to the planned end, and the drafted settings
    const ph = p.phase();
    $('.su-pre-now').innerHTML = `Now: <b>round ${p.round.toLocaleString()}</b>, phase ${ph.phase} (${PHASES[ph.phase - 1].name.toLowerCase()}).` + (se.planned ? ` Planned to end after round ${se.cfg.preseasonRounds.toLocaleString()}.` : '');
    const span = Math.max(pre.end, p.round, 1), seg = (a, b, cls, label) => b > a ? `<i class="${cls}" style="width:${(100 * (b - a) / span).toFixed(2)}%" title="${label}"><span>${label}</span></i>` : '';
    // the drafted start rounds, each phase no earlier than the one before it
    const starts = [0, pre.damageFrom, pre.racesFrom].reduce((a, r) => [...a, Math.min(Math.max(r, a.at(-1) ?? 0), span)], []);
    $('.su-phase-bar').innerHTML = PHASES.map((P, k) => seg(starts[k], starts[k + 1] ?? span, `p${P.n}`, P.short)).join('') +
      `<b class="now" style="left:${(100 * Math.min(p.round, span) / span).toFixed(2)}%"></b>`;
    const box = (cls, v) => { const el = $(cls); if (el !== document.activeElement) el.value = v; };
    // phase 3's mix: races (standing starts) and practice sessions (scattered), stored as raceShare and gridShare
    const pct1 = v => Math.round(1000 * v) / 10;
    box('.su-end', pre.end); box('.su-mr', pct1(pre.raceShare * pre.gridShare)); box('.su-mp', pct1(pre.raceShare * (1 - pre.gridShare)));
    $('.su-mt').textContent = `Time trial ${pct1(1 - pre.raceShare)}%`;
    for (const [cls, key, n] of [['.su-p2', 'damageFrom', 2], ['.su-p3', 'racesFrom', 3]]) {
      const started = p.round > ps[key];
      box(cls, pre[key] + 1); $(cls).disabled = started;
      $(cls + '-note').textContent = started ? `Under way since round ${fmtRound(ps[key])}` : pre[key] >= pre.end ? `After the end: no phase ${n} in this pre-season` : '';
    }
    $('.su-end').min = p.round;
    const raceRounds = Math.max(0, pre.end - Math.max(pre.racesFrom, 0)), warn = $('.su-pre-warn');
    warn.hidden = raceRounds >= 1000;
    warn.textContent = raceRounds ? `Only ${raceRounds.toLocaleString()} rounds of practice races in this plan. Drivers usually need 1,000 or more before they can finish races.`
      : 'No practice races in this plan: the drivers will not have learnt to race each other, and most races will end in crashes.';

    // readiness now
    $('.su-check').disabled = running;
    $('.su-check').textContent = running ? 'Pause to check' : rd ? 'Check again' : 'Check now';
    if (!rd) {
      $('.su-verdict').innerHTML = `<span class="label">Race readiness · not checked yet</span><p>Can the drivers race each other now? Ten cars, ${se.cfg.readyLaps} laps from a grid on ${se.cfg.readyTracks.length} circuits.</p>`;
      $('.su-by').innerHTML = '';
    } else {
      const n = p.teams.length;
      $('.su-verdict').innerHTML = `<span class="label">Race readiness at round ${rd.round.toLocaleString()} · cars that finished</span>
        <span class="num ${rd.warn ? 'tx-warn' : 'tx-good'}">${Math.round(100 * rd.finishShare)}<small>%</small></span>` +
        (rd.warn ? `<div class="alert"><b>Most cars crash out of races.</b> Racing is learnt in the pre-season's practice races (phase 3), not in a weekend's practice: plan more of them.</div>`
          : `<p>Most cars get to the flag. Contact: ${(+rd.contactPerCar || 0).toFixed(1)} m/s of impact per car per race, ${(+rd.atFaultPerCar || 0).toFixed(1)} of it the car's own fault.</p>`);
      $('.su-by').innerHTML = rd.byTrack.map(b => `<div><span>${esc(shortName(ctx, b.track))}</span><meter min="0" max="1" low="0.4" high="${se.cfg.readyWarn}" optimum="1" value="${b.finished / n}"></meter><span class="num">${Math.round(100 * b.finished / n)}%</span></div>`).join('');
    }
    // calendar
    $('.su-count').textContent = plural(picked.length, 'weekend');
    $('.su-pick').innerHTML = ctx.defaultPool().map(key => {
      const i = picked.indexOf(key), tr = ctx.getTrack(key);
      return `<button data-key="${key}" aria-pressed="${i >= 0}"><span class="order">${i + 1}</span>${thumb(ctx, key)}<b>${esc(shortName(ctx, key))}</b><small>${(tr.length / 1000).toFixed(2)} km · ${key.startsWith('real:') ? 'real' : 'generated'}</small></button>`;
    }).join('');
    // format
    $('.su-practice').textContent = plural(fmt.practiceRounds, 'round');
    $('.su-quali').textContent = plural(fmt.qualiLaps, 'lap');
    $('.su-race').textContent = plural(fmt.raceLaps, 'lap');
    $('.su-reverse').value = fmt.reverseTop;
    $('.su-cars').value = fmt.practiceCars >= 10 ? 10 : 5;
    $('.su-spread').value = fmt.practiceSpread >= 1000 ? 'any' : '150';
    // the time it all takes, and the one button
    const eta = draftEta();
    $('.su-eta').textContent = eta ? `About ${ctx.fmtDur(eta.total)} in all at this computer's pace: pre-season ${ctx.fmtDur(Math.max(1, eta.preseason))}, ${plural(picked.length, 'weekend')} ${ctx.fmtDur(eta.weekends)}.`
      : 'The time it takes shows once training has run a few rounds.';
    $('.su-start span').textContent = se.planned ? 'Update the plan' : 'Launch the season';
    $('.su-start').disabled = !picked.length;
    $('.su-start').title = !picked.length ? 'Choose at least one circuit' : '';
  }
  // what Launch will change in the pre-season's training settings
  function preChanges() {
    const ps = ctx.season.pre.cfg.preseason, round = ctx.season.pre.round, out = {};
    if (pre.damageFrom !== ps.damageFrom && round <= ps.damageFrom) out['preseason.damageFrom'] = pre.damageFrom;
    if (pre.racesFrom !== ps.racesFrom && round <= ps.racesFrom) out['preseason.racesFrom'] = pre.racesFrom;
    if (Math.abs(pre.raceShare - ps.raceShare) > 1e-9) out['preseason.raceShare'] = pre.raceShare;
    if (Math.abs(pre.gridShare - ps.gridShare) > 1e-9) out['preseason.gridShare'] = pre.gridShare;
    return out;
  }
  function saveDraft() { ctx.season.ui.draftCalendar = picked.slice(); }

  // ------------------------------------------------------------------ a weekend's results
  function renderWeekend() {
    const se = ctx.season, w = se.weekends[wk];
    if (!w) { location.hash = '#season'; return; }
    $('.sw-kicker').textContent = `Weekend ${wk + 1} of ${se.cfg.calendar.length}`;
    $('.sw-title').textContent = ctx.trackName(w.track);
    $('.sw-sub').textContent = `Practice ${plural(w.practice?.rounds ?? w.cfg.practiceRounds, 'round')} · qualifying best of ${plural(w.cfg.qualiLaps, 'lap')} · two races of ${plural(w.cfg.raceLaps, 'lap')}`;
    $('.sw-prev').hidden = wk === 0; $('.sw-next').hidden = !se.weekends[wk + 1]?.quali;
    $('.sw-prev').href = `#season/w${wk}`; $('.sw-next').href = `#season/w${wk + 2}`;
    // practice gain: qualifying against the same driver before practice
    const q = (w.quali ?? []).slice().sort((a, b) => (a.best ?? Infinity) - (b.best ?? Infinity) || b.dist - a.dist);
    const both = q.filter(r => r.best != null && r.base != null), gain = both.length ? both.reduce((s, r) => s + r.best - r.base, 0) / both.length : null;
    $('.sw-gain').hidden = gain === null;
    if (gain !== null) {
      const better = both.filter(r => r.best < r.base).length;
      $('.sw-gain-v').textContent = `${sign(gain)} s`; $('.sw-gain-v').className = 'num sw-gain-v ' + (gain < 0 ? 'tx-good' : 'tx-warn');
      $('.sw-gain-t').textContent = `Qualifying laps were ${Math.abs(gain).toFixed(1)} s ${gain < 0 ? 'quicker' : 'slower'} on average than the same drivers before practice. ${better} of ${both.length} teams improved.`;
    }
    const pole = q[0]?.best;
    $('.sw-quali').innerHTML = q.length ? `<thead><tr><th class="num">P</th><th>Car</th><th class="num">Best lap</th><th class="num">Gap</th><th class="num">Vs pre-season</th></tr></thead><tbody>` +
      q.map((r, i) => `<tr><td class="num">${i + 1}</td><td class="team">${carCell(r.team)}</td><td class="num"${i === 0 && r.best != null ? ' style="color:var(--purple)"' : ''}>${r.best != null ? fmtLap(r.best) : `<span class="muted">No lap · ${(r.dist / 1000).toFixed(2)} km</span>`}</td>
        <td class="num">${i && r.best != null ? '+' + (r.best - pole).toFixed(2) : ''}</td><td class="num ${r.best != null && r.base != null ? (r.best < r.base ? 'tx-good' : 'tx-warn') : 'muted'}">${r.best != null && r.base != null ? sign(r.best - r.base) + ' s' : r.base == null ? 'no lap before' : '–'}</td></tr>`).join('') + '</tbody>'
      : '<tbody><tr class="empty-row"><td>Qualifying has not run yet.</td></tr></tbody>';
    renderRace(w);
  }

  function renderRace(w) {
    for (const b of root.querySelectorAll('[data-race]')) b.setAttribute('aria-pressed', b.dataset.race === raceShown);
    const r = w[raceShown], n = raceNo(raceShown);
    $('.sw-lc-race').textContent = `Race ${n}`;
    const hide = !r?.result || !r.seen;
    $('.sw-lc').hidden = hide;
    $('.sw-replay').hidden = !r?.result || !r.seen;
    $('.sw-replay').href = `#race/${wk + 1}/${n}`;
    if (!r?.result) { $('.sw-race').innerHTML = `<tbody><tr class="empty-row"><td>Race ${n} has not run yet.</td></tr></tbody>`; return; }
    if (!r.seen) {
      $('.sw-race').innerHTML = `<tbody><tr class="empty-row"><td>The result stays hidden until you watch race ${n} or skip to it.
        <div class="sw-hidden-act"><a class="btn btn-primary" href="#race/${wk + 1}/${n}"><span>Watch race ${n}</span></a><button class="btn" data-act="skip" data-k="${wk}" data-which="${raceShown}">Skip to result</button></div></td></tr></tbody>`;
      return;
    }
    $('.sw-race').innerHTML = resultTable(r.result);
    lapChart($('.sw-lapchart'), r.result);
  }

  return {
    show(args = []) {
      const a = args[0] ?? '';
      view = a === 'setup' ? 'setup' : /^w\d+$/.test(a) ? 'weekend' : 'hub';
      if (view === 'weekend') { wk = +a.slice(1) - 1; raceShown = 'race1'; }
      for (const [k, el] of Object.entries(views)) el.hidden = k !== view;
      this.refresh();
    },
    refresh() {
      if (root.hidden) return;
      if (view === 'hub') renderHub(); else if (view === 'setup') renderSetup(); else renderWeekend();
    },
    // events wired once
    wire() {
      root.addEventListener('click', async e => {
        const b = e.target.closest('[data-act], [data-key], [data-race], [data-preset], [data-step], [data-add]');
        if (!b || b.disabled) return;
        const se = ctx.season;
        if (b.dataset.key) {
          const key = b.dataset.key;
          picked = picked.includes(key) ? picked.filter(x => x !== key) : [...picked, key];
          root.querySelectorAll('[data-preset]').forEach(x => x.setAttribute('aria-pressed', 'false'));
          saveDraft(); renderSetup(); return;
        }
        if (b.dataset.preset) {
          const p = b.dataset.preset, real = ctx.circuitList().map(c => c.key);
          picked = p === 'real' ? real : p === 'clear' ? [] : ctx.defaultPool().map(k => [Math.random(), k]).sort((x, y) => x[0] - y[0]).slice(0, 10).map(x => x[1]);
          root.querySelectorAll('[data-preset]').forEach(x => x.setAttribute('aria-pressed', x === b));
          saveDraft(); renderSetup(); return;
        }
        if (b.dataset.add) { pre.end = se.pre.round + +b.dataset.add; renderSetup(); return; }
        if (b.dataset.step) {
          const [k, d] = b.dataset.step.split(':'), dir = +d;
          if (k === 'practiceRounds') { const i = PRACTICE.indexOf(fmt.practiceRounds); fmt.practiceRounds = PRACTICE[Math.max(0, Math.min(PRACTICE.length - 1, (i < 0 ? 4 : i) + dir))]; }
          else fmt[k] = Math.max(STEP[k][0], Math.min(STEP[k][1], fmt[k] + dir));
          renderSetup(); return;
        }
        if (b.dataset.race) { raceShown = b.dataset.race; renderRace(se.weekends[wk]); return; }
        const act = b.dataset.act;
        if (act === 'next') ctx.runNext();
        else if (act === 'pause') ctx.pause();
        else if (act === 'skip') { se.markSeen(+b.dataset.k, b.dataset.which); await ctx.save(); location.hash = `#season/w${+b.dataset.k + 1}`; if (view === 'weekend') { raceShown = b.dataset.which; renderWeekend(); } }
        else if (act === 'next-season') { await ctx.nextSeason(); this.refresh(); }
        else if (act === 'new-run') ctx.newRun();
        else if (act === 'check') { b.disabled = true; b.textContent = 'Checking…'; try { await ctx.checkReadiness(); } finally { this.refresh(); } }
        else if (act === 'start') {
          const eta = draftEta(), now = pre.end <= se.pre.round, n = picked.length;
          $('.su-confirm-list').innerHTML = [
            now ? 'The pre-season ends now.' : `The pre-season trains on to round ${pre.end.toLocaleString()}${eta ? `, about ${ctx.fmtDur(Math.max(1, eta.preseason))}` : ''}.`,
            'Then the race readiness check runs, and the drivers are frozen as they are: each weekend\'s practice starts again from them.',
            `Then ${n === 1 ? 'the weekend runs' : `${n} weekends run one after the other`}${eta ? `, about ${ctx.fmtDur(eta.weekends)}` : ''}. Races are computed as it goes and stay hidden until you watch or skip them.`,
            'You can pause at any time, and change the plan until the pre-season ends. Export the run first (Run menu, Live tab) to keep a copy you can train on.',
          ].map(t => `<li>${esc(t)}</li>`).join('');
          $('.su-confirm').showModal(); return;
        }
        else if (act === 'settings') { ctx.openSettings(); return; }
        else if (act === 'runs') { ctx.openRuns(); return; }
        this.refresh?.();
      });
      $('.ss-stop select').onchange = async e => { ctx.season.ui.stopBefore = e.target.value; await ctx.save(); };
      $('.su-reverse').onchange = e => { fmt.reverseTop = +e.target.value; };
      // pre-season boxes: rounds shown from 1, stored from 0; the end round is a count of rounds
      const num = (cls, f) => { $(cls).onchange = e => { const v = Math.round(+e.target.value); if (Number.isFinite(v)) f(v); renderSetup(); }; };
      num('.su-end', v => { pre.end = Math.max(ctx.season.pre.round, v); });
      num('.su-p2', v => { pre.damageFrom = Math.max(0, v - 1); });
      num('.su-p3', v => { pre.racesFrom = Math.max(0, v - 1); });
      const mix = (cls, other) => { $(cls).onchange = e => {
        const v = Math.max(0, Math.min(100, +e.target.value || 0)) / 100, o = Math.min(1 - v, other());
        const [n, m] = cls === '.su-mr' ? [v, o] : [o, v];
        pre.raceShare = n + m; if (n + m > 0) pre.gridShare = n / (n + m);
        renderSetup();
      }; };
      mix('.su-mr', () => pre.raceShare * (1 - pre.gridShare));
      mix('.su-mp', () => pre.raceShare * pre.gridShare);
      $('.su-cars').onchange = e => { fmt.practiceCars = +e.target.value; renderSetup(); };
      $('.su-spread').onchange = e => { fmt.practiceSpread = e.target.value === 'any' ? 1e9 : 150; };
      $('.su-confirm').addEventListener('close', async () => {
        if ($('.su-confirm').returnValue !== 'ok') return;
        await ctx.launch(preChanges(), {calendar: picked.slice(), preseasonRounds: pre.end, ...fmt});
        picked = null; fmt = null; pre = null;
        location.hash = '#season';
      });
    },
  };
}

// A race's classification: position, car, grid (and places gained), time or gap, points, notes
export function resultTable(res) {
  const notes = c => [c.status === 'retired' ? `<span class="chip out">DNF · ${c.reason === 'stuck' ? 'stuck' : 'damage'}, lap ${c.dnfLap}</span>` : '',
    !c.classified && c.status !== 'retired' ? '<span class="chip out">NC</span>' : '', c.penalty ? `<span class="chip pen">+${c.penalty} s</span>` : '', c.fastest ? '<span class="chip fl">Fastest lap</span>' : ''].join(' ');
  return `<thead><tr><th class="num">P</th><th>Car</th><th class="num">Grid</th><th class="num">Time / gap</th><th class="num">Points</th><th class="wcol">Notes</th></tr></thead><tbody>` + res.cars.map(c => {
    const out = c.status === 'retired', ch = c.grid - c.pos;
    const mv = out || !ch ? '' : ch > 0 ? `<span class="up">▲${ch}</span>` : `<span class="down">▼${-ch}</span>`;
    const time = out ? '–' : c.time == null ? `${c.laps} lap${c.laps === 1 ? '' : 's'}` : c.gap == null ? fmtLap(c.time) : `+${c.gap.toFixed(1)} s`;
    return `<tr class="${out ? 'out' : ''}"><td class="num">${out ? 'DNF' : c.pos}</td><td class="team">${carCell(c.team)}</td><td class="num">${c.grid} ${mv}</td><td class="num">${time}</td><td class="num">${c.points}</td><td class="wcol">${notes(c)}</td></tr>`;
  }).join('') + '</tbody>';
}

// Lap chart: each car's position from the grid (lap 0) to the flag, from the race's lapSeries
export function lapChart(svg, res) {
  const n = res.cars.length, L = res.laps, W = Math.max(300, svg.clientWidth || 600), H = svg.clientHeight || 280;
  const Lx = 30, R = W - 46, T = 10, B = H - 24, X = l => Lx + l / L * (R - Lx), Y = p => T + (p - 1) / Math.max(1, n - 1) * (B - T);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  let s = '';
  for (let p = 1; p <= n; p++) s += `<line x1="${Lx}" x2="${R}" y1="${Y(p)}" y2="${Y(p)}" class="grid"/><text x="${Lx - 8}" y="${Y(p) + 4}" text-anchor="end">${p}</text>`;
  for (let l = 0; l <= L; l++) s += `<text x="${X(l)}" y="${H - 6}" text-anchor="middle">${l ? 'Lap ' + l : 'Grid'}</text>`;
  for (const c of res.cars) {
    const pts = [[0, c.grid], ...(res.lapSeries[c.team] ?? []).map(x => [x[0], x[2]])];
    const d = pts.map(([l, p], i) => `${i ? 'L' : 'M'}${X(l).toFixed(1)},${Y(p).toFixed(1)}`).join('');
    const [ll, lp] = pts.at(-1), out = c.status === 'retired';
    s += `<g class="lc"><path d="${d}" fill="none" stroke="${team(c.team).color}" stroke-width="2.5" stroke-linejoin="round"/>` +
      (out ? `<text x="${X(ll) + 6}" y="${Y(lp) + 4}" style="fill:${team(c.team).color}">✕ ${code(c.team)}</text>` : `<text x="${R + 6}" y="${Y(c.pos) + 4}" class="end">${code(c.team)}</text>`) + '</g>';
  }
  svg.innerHTML = s;
  svg.setAttribute('aria-label', `Lap chart: position of every car at the end of each lap. ${winnerOf(res) != null ? code(winnerOf(res)) + ' won.' : 'No car was classified.'}`);
  const groups = [...svg.querySelectorAll('.lc')];
  groups.forEach(g => { g.onpointerenter = () => groups.forEach(x => x.style.opacity = x === g ? 1 : 0.2); });
  svg.onpointerleave = () => groups.forEach(x => x.style.opacity = 1);
}
