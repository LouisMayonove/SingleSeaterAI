// Welcome: the first screen of a first visit. What the app is and how training is organised, with the
// visitor's own run placed on the season (its phase, its round). Reopened from the wordmark or "About".
//
// The hero picture is the app's own track renderer showing the visitor's run: a new run's ten cars on
// the grid of the first track, close up; once rounds have run, where each team's timed run ended on
// the latest round's track.
import {TrackView} from '../render.js';
import {team} from '../config.js';
import {esc} from '../util.js';

const color = t => team(t).color, name = t => team(t).name;

export function init(root, ctx) {
  const $ = sel => root.querySelector(sel);
  $('#wlGo').addEventListener('click', () => scrollTo(0, 0));     // the Live tab opens at its top
  $('#wlStart').addEventListener('click', () => { scrollTo(0, 0); ctx.startSeason(); });
  $('.wl-runlist').addEventListener('click', e => {
    const b = e.target.closest('[data-id]');
    if (b) { b.disabled = true; scrollTo(0, 0); ctx.continueRun(b.dataset.id, b.dataset.name); }
  });
  let view = null;

  // The visitor's saved seasons, latest first, each with Continue (the one open now: back to the live view)
  async function runs() {
    let list = [];
    try { list = await ctx.listRuns(); } catch {}
    $('#wlRuns').hidden = !list.length;
    $('#wlStart span').textContent = list.length ? 'Start a new season' : 'Start a season';
    const open = ctx.openId(), busy = ctx.running();
    $('.wl-runlist').innerHTML = list.slice(0, 8).map(m => `<li>
      <div class="rn-name"><b>${esc(m.name)}</b>${m.id === open ? '<span class="rn-open">Open now</span>' : ''}</div>
      <small>${esc(ctx.runProgress(m))}${m.teams ? ` · ${m.teams} teams` : ''} · saved ${esc(ctx.fmtWhen(m.updated))}</small>
      <div class="rn-acts">${m.id === open && busy ? '<a class="btn btn-sm" href="#train">Watch</a>'
        : `<button type="button" class="btn btn-sm" data-id="${esc(m.id)}" data-name="${esc(m.name)}"${busy ? ' disabled title="Pause the season under way first"' : ''}>${m.stage === 'finished' ? 'Open' : 'Continue'}</button>`}</div>
    </li>`).join('') + (list.length > 8 ? `<li><small>And ${list.length - 8} more: Live › Runs › Saved runs</small></li>` : '');
  }

  function picture(t) {
    view ??= new TrackView($('#wlCanvas'));
    const last = t.history.at(-1), key = last ? last.track : t.trackFor(0), tr = ctx.getTrack(key);
    view.setTrack(tr);
    const car = (team, s, d, label) => { const p = tr.pointAt(s, d); return {x: p.x, y: p.y, yaw: p.heading, color: color(team), label}; };
    let cars, caption;
    if (!last) {
      // two columns behind the start line, 8 m apart, as on a race grid
      cars = t.teams.map((tm, k) => car(tm.id, -6 - 8 * k, k % 2 ? -2.6 : 2.6, k < 3 ? name(tm.id) : ''));
      view.mode = 'follow'; view.cam = null;
      view.zoom = Math.max(3, Math.min(4.5, $('#wlCanvas').clientWidth / 160));     // close enough to draw cars, not dots
      view.draw(cars, {focus: Math.min(4, cars.length - 1)});
      caption = `<b>${esc(ctx.trackName(key))}</b>Your ten untrained drivers on the grid of their first timed run`;
    } else {
      const order = t.teams.map((tm, k) => k).sort((a, b) => (last.teams[b]?.dist ?? 0) - (last.teams[a]?.dist ?? 0));
      const top = new Set(order.slice(0, 3));
      cars = t.teams.map((tm, k) => { const r = last.teams[k], d = Math.max(0, r?.dist ?? 0);
        return {...car(tm.id, d % tr.length, 0, top.has(k) ? name(tm.id) : ''), out: !!r?.dnf}; });
      view.mode = 'fit'; view.view = null;
      view.draw(cars, {});
      caption = `<b>${esc(ctx.trackName(key))}</b>Round ${(last.round + 1).toLocaleString()}: where each team's timed run ended`;
    }
    $('#wlCaption').innerHTML = caption;
  }

  return {
    show() {
      const t = ctx.trainer;
      if (!t) return;
      const ph = t.phase(), pre = t.cfg.preseason;
      for (const li of root.querySelectorAll('.wl-season li[data-phase]')) {
        const here = +li.dataset.phase === ph.phase;
        li.classList.toggle('here', here);
        li.querySelector('.you')?.remove();
        if (here) li.querySelector('b').insertAdjacentHTML('afterend', `<span class="you">Your run${t.round ? ` · after round ${t.round.toLocaleString()}` : ''}</span>`);
      }
      if (pre) $('#wlP2').textContent = `From round ${(pre.damageFrom + 1).toLocaleString()}, damage rises over ${pre.rampRounds} rounds: hitting a wall costs speed and can retire the car`;
      if (pre?.racesFrom != null) $('#wlP3').textContent = `From round ${(pre.racesFrom + 1).toLocaleString()}, ${Math.round(100 * pre.raceShare)}% of each team's practice cars race ${pre.cars - 1} of the other teams' drivers: contact, dirty air and damage`;
      const busy = ctx.running();
      $('#wlStart').hidden = busy; $('#wlGo').hidden = !busy;
      runs();
      requestAnimationFrame(() => picture(t));        // after the tab is visible, so the canvas has its size
    },
  };
}
