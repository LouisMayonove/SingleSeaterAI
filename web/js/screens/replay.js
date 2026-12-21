// A past race, replayed in a full-screen dialog over whatever screen is shown (from the season bar or the
// champion's highlights). Closing it returns to that screen; nothing about the season changes.

import {Broadcast} from './broadcast.js';
import {getTrack} from '../tracks.js';
import {esc} from '../util.js';

export function openReplay(app, k, which = 'race1') {
  const se = app.season, w = se.weekends[k];
  if (!w?.[which]?.result) return;
  const dlg = document.createElement('dialog');
  dlg.className = 'replay';
  const both = w.race1?.seen && w.race2?.seen;
  dlg.innerHTML = `<div class="rp-top"><h2>${esc(app.trackName(w.track))}</h2>
    ${both ? `<div class="seg" role="group" aria-label="Race">${['race1', 'race2'].map((r, i) => `<button data-r="${r}" aria-pressed="${r === which}">Race ${i + 1}</button>`).join('')}</div>` : ''}
    <button class="btn rp-close">Close</button></div><div class="rp-body"></div>`;
  document.body.append(dlg);
  let bc = null;
  const show = r => {
    bc?.destroy();
    dlg.querySelectorAll('[data-r]').forEach(b => b.setAttribute('aria-pressed', b.dataset.r === r));
    bc = new Broadcast(dlg.querySelector('.rp-body'), se.raceSpec(k, r), getTrack(w.track), w[r].result,
      {title: `Race ${r === 'race1' ? 1 : 2}`, sub: `Replay · ${w.cfg.raceLaps} laps`});
  };
  dlg.addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b) show(b.dataset.r); });
  dlg.querySelector('.rp-close').onclick = () => dlg.close();
  dlg.addEventListener('close', () => { bc?.destroy(); dlg.remove(); });
  dlg.showModal();
  show(which);
}
