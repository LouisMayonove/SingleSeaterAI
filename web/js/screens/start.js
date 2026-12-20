// Start (docs/redesign.md, screen 1): what the app is, a choice of season length and one button. A returning
// visitor sees their saved season first, with Continue; New season replaces it (after a confirmation).
// Start from a file: a run exported by the lab (trained drivers), planned with the chosen length.

const fmtDuration = min => min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 >= 5 ? ` ${String(Math.round(min % 60 / 5) * 5).padStart(2, '0')}` : ''}`;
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
  const saved = app.saved;
  root.innerHTML = `
    <section class="start">
      <h1 class="start-title">Ten AI teams start knowing nothing<br>and teach themselves to race.</h1>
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
        ${Object.entries(app.lengths).map(([k, l], i) => `
        <label class="length"><input type="radio" name="len" value="${k}"${i === 0 ? ' checked' : ''}>
          <span><b>${l.name}</b><span class="muted">${app.calendarOf(k).length} circuits · about ${fmtDuration(app.roughMinutes(k))} on this computer</span>
          <span class="muted">First race after about ${fmtDuration(app.roughPreseasonMinutes(k))}</span></span></label>`).join('')}
      </fieldset>
      <button class="btn ${saved ? '' : 'btn-primary '}btn-big" data-act="new">${saved ? 'New season' : 'Start the season'}</button>
      <p class="muted small">Have a season file with trained drivers? <button class="link" data-act="import">Start from a file</button><input type="file" accept=".json,.gz,application/json,application/gzip" hidden></p>
      <p class="muted small">Everything runs in this browser and is saved after every step: close the page and come back later.</p>
    </section>
    <dialog class="confirm"><p>A new season replaces your saved one (${saved ? whereSaved(saved).toLowerCase() : ''}).</p>
      <form method="dialog"><button class="btn" value="cancel">Keep it</button><button class="btn btn-danger" value="ok">Replace</button></form></dialog>`;

  const len = () => root.querySelector('input[name=len]:checked').value;
  const dlg = root.querySelector('dialog');
  const file = root.querySelector('input[type=file]');
  let pending = null;   // what Replace confirms: a new season, or the chosen file
  const go = () => (pending ? app.importFile(pending, len()) : app.startNew(len()))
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
