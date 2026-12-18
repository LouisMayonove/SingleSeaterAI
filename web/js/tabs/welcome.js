// Welcome: the first screen of a first visit. What the app is and how training is organised, with the
// visitor's own run placed on the season (its phase, its round). Reopened from the wordmark or "About".

export function init(root, ctx) {
  const $ = sel => root.querySelector(sel);
  $('#wlGo').addEventListener('click', () => scrollTo(0, 0));     // the Train tab opens at its top
  return {
    show() {
      const t = ctx.trainer;
      if (!t) return;
      const ph = t.phase(), pre = t.cfg.preseason;
      for (const li of root.querySelectorAll('.wl-steps li[data-phase]')) li.classList.toggle('here', +li.dataset.phase === ph.phase);
      if (pre) $('#wlP2').textContent = `From round ${pre.damageFrom.toLocaleString()}, damage rises over ${pre.rampRounds} rounds: hitting a wall costs speed and can retire the car.`;
      $('#wlWhere').textContent = t.round ? `Your run: round ${t.round.toLocaleString()}` : '';
      $('#wlGo span').textContent = t.round ? `Back to training · round ${t.round.toLocaleString()}` : 'Go to training';
    },
  };
}
