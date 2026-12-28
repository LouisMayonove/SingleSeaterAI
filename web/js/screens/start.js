// Start (docs/redesign.md, screen 1): what the app is, a choice of season length (short, full, or custom with a few
// sliders; plan.js) with the time each takes on this device, and one button. A returning
// visitor sees their saved season first, with Continue; New season replaces it (after a confirmation).
// Start from a file: a run exported by the lab (trained drivers), planned with the chosen length.

import {CUSTOM} from '../plan.js';

const KEEP = 'singleseater-custom-season';   // the custom settings last chosen, kept by the browser
const kept = () => { try { return JSON.parse(localStorage.getItem(KEEP)) ?? {}; } catch { return {}; } };
const rounded = min => Math.max(1, Math.round(min < 20 ? min : min / 5) * (min < 20 ? 1 : 5));
const fmtDuration = m => { const min = rounded(m); return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 >= 5 ? ` ${String(Math.round(min % 60 / 5) * 5).padStart(2, '0')}` : ''}`; };
const ago = t => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(undefined, {day: 'numeric', month: 'short'});
};
function whereSaved(m) {
  if (m.stage === 'finished') return 'Season finished';
  if (m.stage === 'season') return `Race weekend ${Math.min(m.weekends + 1, m.of)} of ${m.of}`;
  return `Pre-season, round ${m.round.toLocaleString()}`;
}

export function mount(root, app) {
  const saved = app.saved, names = {...Object.fromEntries(Object.entries(app.plans).map(([k, p]) => [k, p.name])), custom: 'Custom season'};
  let custom = app.customPlan(kept()), speed = 1;
  const planOf = k => k === 'custom' ? custom : app.plans[k];
  root.innerHTML = `
    <section class="start">
      <h1 class="start-title">AI teams start knowing nothing and teach themselves to race.</h1>
      <ol class="start-path">
        <li><b>Pre-season</b><span>Random networks crash at the first corner, then learn to lap.</span></li>
        <li><b>Race weekends</b><span>Practice on the circuit, qualify, then two races for points.</span></li>
        <li><b>Champion</b><span>One team takes the title. Nothing is scripted.</span></li>
      </ol>
      ${saved ? `
      <div class="saved">
        <div><span class="label">Your season</span><strong>${whereSaved(saved)}</strong><span class="muted">Saved ${ago(saved.updated)}</span></div>
        <button class="btn btn-primary" data-act="continue">Continue</button>
      </div>
      <p class="start-or">or start again</p>` : ''}
      <fieldset class="lengths">
        <legend class="label">Season length</legend>
        ${Object.entries(names).map(([k, name], i) => `
        <label class="length"><input type="radio" name="len" value="${k}"${i === 0 ? ' checked' : ''}>
          <span><b>${name}</b><span class="muted" data-what="${k}"></span><span class="muted" data-time="${k}"></span><span class="length-say">${planOf(k).say}</span></span></label>`).join('')}
        <div class="custom" hidden>
          ${CUSTOM.map(c => `
          <label class="cs-row"><span class="cs-name"><b>${c.label}</b><output data-out="${c.id}"></output></span>
            <input type="range" name="${c.id}" min="${c.min}" max="${c.id === 'weekends' ? Math.min(c.max, app.circuitsOf(app.plans.full).length) : c.max}" step="${c.step}" value="${custom.values[c.id]}">
            <span class="muted small" data-say="${c.id}">${c.say}</span></label>`).join('')}
          <p class="cs-time" aria-live="polite"></p>
        </div>
      </fieldset>
      <button class="btn ${saved ? '' : 'btn-primary '}btn-big" data-act="new">${saved ? 'New season' : 'Start the season'}</button>
      <p class="muted small">Have a season file with trained drivers? <button class="link" data-act="import">Start from a file</button><input type="file" accept=".json,.gz,application/json,application/gzip" hidden></p>
      <p class="muted small">Everything runs in this browser and is saved after every step: close the page and come back later.</p>
    </section>
    <dialog class="confirm"><p>A new season replaces your saved one (${saved ? whereSaved(saved).toLowerCase() : ''}).</p>
      <form method="dialog"><button class="btn" value="cancel">Keep it</button><button class="btn btn-danger" value="ok">Replace</button></form></dialog>`;

  const $ = q => root.querySelector(q), len = () => $('input[name=len]:checked').value;
  const paint = () => {
    for (const k in names) {
      const p = planOf(k), t = app.estimate(p, speed), n = app.circuitsOf(p).length;
      $(`[data-what=${k}]`).textContent = `${p.teams} teams · ${n} circuit${n === 1 ? '' : 's'} · about ${fmtDuration(t.total)}`;
      $(`[data-time=${k}]`).textContent = `First race after about ${fmtDuration(t.first)}`;
    }
    $('.custom').hidden = len() !== 'custom';
    for (const c of CUSTOM) {
      const v = custom.values[c.id], text = `${v.toLocaleString()}${c.unit ? ` ${c.unit}` : ''}`;
      $(`[data-out=${c.id}]`).textContent = text;
      $(`.custom input[name=${c.id}]`).setAttribute('aria-valuetext', text);
    }
    $('[data-say=weekends]').textContent = `${app.circuitsOf(custom).map(k => app.trackName(k)).join(', ')}. Two races on each.`;
    const t = app.estimate(custom, speed), short = app.plans.short;
    $('.cs-time').innerHTML = `<b>About ${fmtDuration(t.total)}</b> on this device, the first race after about ${fmtDuration(t.first)}.${custom.drive + custom.race < short.drive + short.race ? ' With this little training, expect most cars to crash.' : ''}`;
  };
  root.addEventListener('input', e => {
    if (e.target.name !== 'len') {
      if (!e.target.closest('.custom')) return;
      custom = app.customPlan({...custom.values, [e.target.name]: +e.target.value});
      try { localStorage.setItem(KEEP, JSON.stringify(custom.values)); } catch { /* not kept: private window */ }
    }
    paint();
  });
  paint();
  app.measureSpeed().then(v => { speed = v; if (root.contains($('.custom'))) paint(); });
  const dlg = root.querySelector('dialog');
  const file = root.querySelector('input[type=file]');
  let pending = null;   // what Replace confirms: a new season, or the chosen file
  const go = () => (pending ? app.importFile(pending, planOf(len())) : app.startNew(planOf(len())))
    .catch(err => alert('Could not start the season: ' + err.message));
  dlg.addEventListener('close', () => { if (dlg.returnValue === 'ok') go(); });
  file.addEventListener('change', () => {
    pending = file.files[0] ?? null; file.value = '';
    if (pending) { if (saved) dlg.showModal(); else go(); }
  });
  root.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'continue') { e.target.disabled = true; app.continueSaved().catch(err => { e.target.disabled = false; alert('Could not open the season: ' + err.message); }); }
    if (act === 'new') { pending = null; if (saved) dlg.showModal(); else go(); }
    if (act === 'import') file.click();
  });
  return {};
}
