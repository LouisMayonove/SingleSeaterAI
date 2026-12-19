// Training settings: a dialog over the Train tab (Run menu > Training settings). Every setting the run
// can change (web/js/rl/params.js), grouped, each with its one-line explanation, a mark when it differs
// from the default, and the run's own record of changes. Edits apply together from the next round
// (TeamTrainer.setParams); the number of teams is only set in New run.
import {PARAM_GROUPS, TRAINING_PARAMS, getParam, checkParam} from '../rl/params.js';
import {teamsConfig} from '../rl/teams.js';
import {esc} from '../util.js';

export const DEFAULTS = teamsConfig();
export const byPath = Object.fromEntries(TRAINING_PARAMS.map(P => [P.path, P]));

// A value as people read it: shares as %, rounds counted from 1, small numbers without trailing noise.
export function fmtParam(P, v) {
  if (P.kind === 'bool') return v ? 'On' : 'Off';
  if (P.kind === 'share') return `${Math.round(100 * v)}%`;
  if (P.path.endsWith('From')) return (v + 1).toLocaleString();      // a round: shown counting from 1
  return String(Number(v.toPrecision(3))) + (P.unit ? ` ${P.unit}` : '');
}
// a round setting's box shows rounds counting from 1, as everywhere else; the run stores them from 0
const shown = (P, v) => P.kind === 'share' ? Math.round(100 * v) : P.path.endsWith('From') ? v + 1 : v;
const stored = (P, x) => P.kind === 'share' ? x / 100 : P.path.endsWith('From') ? x - 1 : x;
const same = (a, b) => typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a)) : a === b;

// the settings of a run that differ from the defaults, {path: value} (for carrying them into a new run)
export function changedParams(cfg) {
  const out = {};
  for (const P of TRAINING_PARAMS) if (!P.fixed && !same(getParam(cfg, P.path), getParam(DEFAULTS, P.path))) out[P.path] = getParam(cfg, P.path);
  return out;
}

// the settings changed by hand during a run (its record of changes), at their current values: what New run
// can carry over. A run started before today's defaults also differs from them, but those are not changes.
export function userChanged(t) {
  const out = {};
  for (const ch of t.changes ?? []) if (byPath[ch.path] && !byPath[ch.path].fixed) out[ch.path] = getParam(t.cfg, ch.path);
  return out;
}

// dlg: the <dialog>; opts.trainer() the run; opts.running() whether a round is under way;
// opts.applied(changes) after the run took the changes (save it, log them).
export function initSettings(dlg, opts) {
  const body = dlg.querySelector('.st-body'), note = dlg.querySelector('.st-note'), old = dlg.querySelector('.st-old'), applyBtn = dlg.querySelector('.st-apply');
  let draft = {};          // path → value the user set, not applied yet

  const control = P => {
    const id = 'st-' + P.path.replace(/\./g, '-');
    if (P.kind === 'bool') return `<label class="st-switch"><input type="checkbox" id="${id}" data-path="${P.path}"><span></span></label>`;
    const [lo, hi, step] = P.kind === 'share' ? [P.min * 100, P.max * 100, P.step * 100] : P.path.endsWith('From') ? [P.min + 1, P.max + 1, P.step] : [P.min, P.max, P.step];
    const range = P.log ? `min="${Math.log10(P.min)}" max="${Math.log10(P.max)}" step="0.01"` : `min="${lo}" max="${hi}" step="${step}"`;
    const wide = P.path.endsWith('From') || P.max > 5000;         // rounds: a box only, a slider up to 100,000 is no use
    return `${wide ? '' : `<input type="range" ${range} data-path="${P.path}" data-r aria-label="${esc(P.label)}" tabindex="-1">`}
      <span class="st-num"><input type="number" id="${id}" data-path="${P.path}" min="${lo}" max="${hi}" step="${P.log ? 'any' : step}" inputmode="decimal">${P.kind === 'share' ? '<small>%</small>' : P.unit ? `<small>${esc(P.unit)}</small>` : ''}</span>`;
  };

  body.innerHTML = PARAM_GROUPS.map(g => `<section class="st-group" aria-labelledby="stg-${g.id}">
      <div class="st-ghead"><h3 id="stg-${g.id}">${esc(g.name)}</h3><p>${esc(g.say)}</p></div>
      ${TRAINING_PARAMS.filter(P => P.group === g.id).map(P => `<div class="st-row" data-row="${P.path}">
        <div class="st-what"><label for="st-${P.path.replace(/\./g, '-')}">${esc(P.label)}</label><p>${esc(P.say)}</p></div>
        <div class="st-ctl">${P.fixed ? '<span class="st-fixed num"></span>' : control(P)}</div>
        <div class="st-def">${P.fixed ? '<span>Set in New run</span>' : `<button type="button" class="st-reset" data-path="${P.path}"></button>`}</div>
      </div>`).join('')}
    </section>`).join('') + '<section class="st-group st-log" aria-labelledby="stg-log"><div class="st-ghead"><h3 id="stg-log">Changed during this run</h3></div><ol class="st-changes"></ol></section>';

  // Phase 3's training mix (docs/ux.md): races (standing starts on the grid), practice sessions (every car already
  // out on track) and time trials (alone), as three shares. The run stores them as raceShare (the practice cars
  // with rivals) and gridShare (of those, the standing starts); this row edits both, and their own rows are hidden.
  const p3 = body.querySelector('[data-row="preseason.raceShare"]');
  p3.insertAdjacentHTML('beforebegin', `<div class="st-row st-mix" data-row="mix">
      <div class="st-what"><label for="st-mix-race">Training mix</label><p>How each team's practice cars spend phase 3: races from a standing start on the grid, practice sessions with every car already out on track as in a real weekend, and time trials alone.</p></div>
      <div class="st-ctl st-mixctl">
        <label class="st-num"><span>Races</span><input type="number" id="st-mix-race" data-mix="race" min="0" max="100" step="any" inputmode="decimal"><small>%</small></label>
        <label class="st-num"><span>Practice</span><input type="number" data-mix="prac" min="0" max="100" step="any" inputmode="decimal"><small>%</small></label>
        <span class="st-num"><span>Time trial</span><b class="num st-tt"></b></span>
        <i class="st-mixbar" aria-hidden="true"><b class="r"></b><b class="p"></b></i>
      </div>
      <div class="st-def"></div>
    </div>`);
  for (const path of ['preseason.raceShare', 'preseason.gridShare']) body.querySelector(`[data-row="${path}"]`).hidden = true;
  const mixRow = body.querySelector('[data-row="mix"]'), pct1 = v => Math.round(1000 * v) / 10;
  function paintMix() {
    const r = value(byPath['preseason.raceShare']), g = value(byPath['preseason.gridShare']), n = r * g, m = r * (1 - g);
    for (const [k, v] of [['race', n], ['prac', m]]) { const el = mixRow.querySelector(`[data-mix="${k}"]`); if (el !== document.activeElement) el.value = pct1(v); }
    mixRow.querySelector('.st-tt').textContent = `${pct1(1 - r)}%`;
    mixRow.querySelector('.st-mixbar .r').style.width = `${100 * n}%`; mixRow.querySelector('.st-mixbar .p').style.width = `${100 * m}%`;
    const def = ['preseason.raceShare', 'preseason.gridShare'].some(p => !same(value(byPath[p]), getParam(DEFAULTS, p)));
    mixRow.classList.toggle('changed', def);
    mixRow.classList.toggle('edited', ['preseason.raceShare', 'preseason.gridShare'].some(p => p in draft && !same(draft[p], getParam(opts.trainer().cfg, p))));
  }
  mixRow.addEventListener('input', e => {
    if (!e.target.dataset.mix) return;
    const get = k => Math.max(0, Math.min(100, +mixRow.querySelector(`[data-mix="${k}"]`).value || 0)) / 100;
    let n = get('race'), m = get('prac');
    if (n + m > 1) { if (e.target.dataset.mix === 'race') m = 1 - n; else n = 1 - m; }
    draft['preseason.raceShare'] = n + m;
    if (n + m > 0) draft['preseason.gridShare'] = n / (n + m);
    paint();
  });
  const value = P => P.path in draft ? draft[P.path] : getParam(opts.trainer().cfg, P.path);
  function paint() {
    const t = opts.trainer();
    let pending = 0;
    for (const P of TRAINING_PARAMS) {
      const row = body.querySelector(`[data-row="${P.path}"]`), v = value(P), def = getParam(DEFAULTS, P.path);
      if (P.fixed) { row.querySelector('.st-fixed').textContent = fmtParam(P, getParam(t.cfg, P.path)); continue; }
      const edited = P.path in draft && !same(draft[P.path], getParam(t.cfg, P.path));
      pending += edited;
      row.classList.toggle('edited', edited);
      row.classList.toggle('changed', !same(v, def));
      for (const el of row.querySelectorAll('input')) {
        if (el === document.activeElement && el.type === 'number') continue;          // don't rewrite what is being typed
        if (el.type === 'checkbox') el.checked = !!v;
        else if (el.dataset.r != null && P.log) el.value = Math.log10(v);
        else el.value = shown(P, v);
      }
      const r = row.querySelector('.st-reset');
      r.hidden = same(v, def);
      r.textContent = `Default ${fmtParam(P, def)}`;
      r.title = `Back to the default, ${fmtParam(P, def)}`;
    }
    // settings that differ from today's defaults without having been changed: the run predates them
    const mine = new Set((t.changes ?? []).map(c => c.path));
    const olds = TRAINING_PARAMS.filter(P => !P.fixed && !mine.has(P.path) && !same(getParam(t.cfg, P.path), getParam(DEFAULTS, P.path)));
    old.hidden = !olds.length;
    old.textContent = `This run was started with older defaults for ${olds.length} setting${olds.length > 1 ? 's' : ''} (${olds.map(P => P.label.toLowerCase()).join(', ')}). All to defaults, then Apply, brings this run up to date; a new run starts with today's.`;
    paintMix();
    const next = t.round + (opts.running() ? 2 : 1);
    note.textContent = pending ? `${pending} change${pending > 1 ? 's' : ''} to apply. ${opts.running() ? `A round is under way: they apply from round ${next.toLocaleString()}.` : `They apply from round ${next.toLocaleString()}.`}`
      : `Changes apply from round ${next.toLocaleString()} and are saved with the run.`;
    applyBtn.disabled = !pending;
    applyBtn.textContent = pending ? `Apply ${pending} change${pending > 1 ? 's' : ''}` : 'Apply';
    const ch = t.changes ?? [];
    body.querySelector('.st-changes').innerHTML = ch.length ? [...ch].reverse().map(c => { const P = byPath[c.path];
      return `<li><span class="num">Round ${(c.round + 1).toLocaleString()}</span><b>${esc(P?.label ?? c.path)}</b><span class="num">${P ? `${esc(fmtParam(P, c.from))} → ${esc(fmtParam(P, c.to))}` : `${c.from} → ${c.to}`}</span></li>`; }).join('')
      : '<li class="muted">Nothing yet: this run uses the settings it started with.</li>';
  }

  const take = (el, commit) => {
    const P = byPath[el.dataset.path];
    let v;
    if (el.type === 'checkbox') v = el.checked;
    else if (el.dataset.r != null && P.log) v = Number((10 ** +el.value).toPrecision(2));
    else { if (el.value === '') return; v = stored(P, +el.value); }
    try { v = checkParam(P, v); } catch { return; }
    draft[P.path] = v;
    if (commit && el === document.activeElement && el.type === 'number') el.value = shown(P, v);      // a value past the limits, kept within them
    paint();          // leaves the box being typed in alone
  };
  body.addEventListener('input', e => { if (e.target.dataset.path) take(e.target, false); });
  body.addEventListener('change', e => { if (e.target.dataset.path) take(e.target, true); });
  body.addEventListener('click', e => {
    const b = e.target.closest('.st-reset');
    if (b) { draft[b.dataset.path] = getParam(DEFAULTS, b.dataset.path); paint(); }
  });
  dlg.querySelector('.st-defaults').onclick = () => {
    for (const P of TRAINING_PARAMS) if (!P.fixed) draft[P.path] = getParam(DEFAULTS, P.path);
    paint();
  };
  applyBtn.onclick = () => {
    const t = opts.trainer(), want = {};
    for (const [p, v] of Object.entries(draft)) if (!same(v, getParam(t.cfg, p))) want[p] = v;
    const made = t.setParams(want, {running: opts.running()});      // recorded with the round it really applies from
    draft = {};
    paint();
    if (made.length) opts.applied(made);
  };
  dlg.addEventListener('close', () => { draft = {}; });

  return {
    open() { draft = {}; paint(); dlg.showModal(); body.scrollTop = 0; },
    refresh() { if (dlg.open) paint(); },          // after a round: the round a change applies from moves on
  };
}
