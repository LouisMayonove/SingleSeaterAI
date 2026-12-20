// Stand-in for the pre-season, weekend and champion screens while they are built (docs/redesign.md): where
// the season is and the progress of the step under way, so a running season can be followed.

export function mount(root, app) {
  root.innerHTML = `<section class="working"><h2 class="w-label"></h2><div class="meter"><i></i></div><p class="muted w-eta"></p><p class="w-err" hidden></p></section>`;
  const $ = s => root.querySelector(s);
  const paint = () => {
    const info = app.season.info();
    $('.w-label').textContent = info.label;
    $('.w-eta').textContent = info.eta != null ? `${info.stage === 'preseason' ? 'First race weekend' : 'Practice ends'} in about ${Math.max(1, Math.round(info.eta / 60))} min` : app.running ? 'Measuring the pace…' : '';
  };
  paint();
  return {
    update(ev) {
      if (ev.type === 'progress') $('.meter i').style.width = `${100 * ev.done / ev.total}%`;
      else if (ev.type === 'error') { $('.w-err').hidden = false; $('.w-err').textContent = 'Stopped by an error: ' + ev.message; }
      else paint();
    },
  };
}
