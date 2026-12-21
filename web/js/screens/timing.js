// The timing tower, shared by the live track (pre-season runs, practice sessions) and the race broadcast, in
// the style of a real timing screen: short team codes, times in tabular figures coloured purple (fastest of the
// session), green (the car's own best) or yellow, status chips, rows that slide when places change. [>] widens
// it into a table with more columns; what the columns are depends on the session (live.js, broadcast.js).
//
//   const tm = new Timer(race);            after every race step: tm.step()     (sectors, top speed, wall hits)
//   const tw = new Tower(towerEl, {onPick, onHead});   tw.head(title, sub);   tw.render(cols, rows, focus)
//     cols: [{k, label, w (px or 'fr'), narrow (also in the narrow tower), cls, title}]
//     rows: [{i, color, out, cells: {k: html}}] in display order

import {team, COMPOUNDS} from '../config.js';

export const code = t => { const n = team(t).name.slice(0, 3).toUpperCase(); return n === 'APE' ? 'APX' : n; };
const ROW = 24;   // px per row

// ---------------------------------------------------------------- times
export const fmtT = s => {
  if (!Number.isFinite(s)) return '';
  const m = Math.floor(s / 60), r = s - 60 * m;
  return m ? `${m}:${r.toFixed(3).padStart(6, '0')}` : r.toFixed(3);
};
// a time coloured against the session's best and the car's own: purple, green, or plain (yellow for a sector)
export const timeCell = (v, sessionBest, ownBest, sector = false) => !Number.isFinite(v) ? '<span class="t-none">–</span>'
  : `<span class="${v <= sessionBest + 1e-9 ? 't-p' : v <= ownBest + 1e-9 ? 't-g' : sector ? 't-y' : ''}">${sector ? v.toFixed(1) : fmtT(v)}</span>`;
export const chip = (text, kind = '') => `<span class="chip-s ${kind}">${text}</span>`;
export function tyreCell(c, i) {
  const cmp = COMPOUNDS[c.compound[i]], wear = Math.round(100 * Math.max(c.wearF[i], c.wearR[i]));
  return `<span class="tyre-c" style="--tc:${cmp.color}">${cmp.letter}</span><span class="t-w">${wear}%</span>`;
}

// ---------------------------------------------------------------- what the tower needs beyond the race itself
// Sectors: thirds of the lap by distance, timed when a car's progress crosses them. lastS[i][j]: its latest time
// in sector j; bestS[i][j] its best; sessionS[j] the best of all. Also top speed (m/s), hits on the walls
// (impacts at least half a second apart), and the share of time with four wheels off the track.
export class Timer {
  constructor(race) {
    const n = race.n;
    this.race = race; this.L = race.track.length;
    this.lastS = Array.from({length: n}, () => [NaN, NaN, NaN]); this.bestS = Array.from({length: n}, () => [Infinity, Infinity, Infinity]);
    this.sessionS = [Infinity, Infinity, Infinity];
    this.b = new Float64Array(n).fill(NaN); this.t0 = new Float64Array(n).fill(NaN);
    this.top = new Float64Array(n); this.hits = new Int32Array(n); this.calm = new Int32Array(n); this.wall = new Float64Array(n);
    this.steps = new Int32Array(n); this.off = new Int32Array(n);
  }
  step() {
    const r = this.race, c = r.c, S = this.L / 3;
    for (let i = 0; i < r.n; i++) {
      if (!c.active[i] || c.dnf[i]) continue;
      this.top[i] = Math.max(this.top[i], Math.hypot(c.vx[i], c.vy[i]));
      this.steps[i]++; this.off[i] += c.offtrack[i];
      const rise = c.wallImpact[i] > this.wall[i] + 0.3; this.wall[i] = c.wallImpact[i];
      if (rise && !this.calm[i]) this.hits[i]++;
      this.calm[i] = rise ? 10 : Math.max(0, this.calm[i] - 1);
      const b = Math.floor(r.progress[i] / S);
      if (Number.isNaN(this.b[i])) { this.b[i] = b; continue; }
      if (b > this.b[i]) {
        if (b === this.b[i] + 1 && Number.isFinite(this.t0[i])) {
          const j = ((this.b[i] % 3) + 3) % 3, t = r.t - this.t0[i];
          if (j === 0) this.lastS[i] = [NaN, NaN, NaN];      // a new lap: its sectors fill in as it goes
          this.lastS[i][j] = t;
          if (t < this.bestS[i][j]) this.bestS[i][j] = t;
          if (t < this.sessionS[j]) this.sessionS[j] = t;
        }
        this.b[i] = b; this.t0[i] = r.t;
      } else if (b < this.b[i]) { this.b[i] = b; this.t0[i] = NaN; }   // went backwards: this sector does not count
    }
  }
  sectorCells(i) {
    return [0, 1, 2].map(j => timeCell(this.lastS[i][j], this.sessionS[j], this.bestS[i][j], true));
  }
  offShare(i) { return this.steps[i] ? this.off[i] / this.steps[i] : 0; }
}

// worst damage of a car, as a short cell
export function damageCell(c, i) {
  const parts = [['wing', c.dmgWing[i]], ['floor', c.dmgFloor[i]], ['susp', c.dmgSusp[i]]], worst = parts.reduce((a, p) => p[1] > a[1] ? p : a);
  const punct = c.punctF[i] || c.punctR[i];
  return punct ? chip('PUNCT', 'warn') : worst[1] < 0.05 ? '<span class="t-none">–</span>' : `<span class="${worst[1] > 0.5 ? 't-bad' : ''}">${worst[0]} ${Math.round(100 * worst[1])}%</span>`;
}

// ---------------------------------------------------------------- the tower
export class Tower {
  constructor(el, {onPick = null, onHead = null, key = 'timing.wide'} = {}) {
    Object.assign(this, {el, onPick, onHead, key, rows: new Map(), shown: ''});
    this.wide = (() => { try { return localStorage.getItem(key) === '1'; } catch { return false; } })();
    el.classList.add('tw');
    el.innerHTML = `<div class="tower-head"><div><b class="tw-title"></b><span class="tw-sub"></span></div>
        <button class="tw-wide" aria-expanded="${this.wide}" title="More columns">${this.wide ? '‹' : '›'}</button></div>
      <div class="tw-scroll"><div class="tw-cols"></div><div class="tw-body"></div></div>`;
    el.classList.toggle('wide', this.wide);
    this.body = el.querySelector('.tw-body'); this.colsEl = el.querySelector('.tw-cols');
    el.querySelector('.tw-wide').onclick = e => {
      this.wide = !this.wide; try { localStorage.setItem(key, this.wide ? '1' : '0'); } catch { /* private mode */ }
      e.currentTarget.textContent = this.wide ? '‹' : '›'; e.currentTarget.setAttribute('aria-expanded', this.wide);
      el.classList.toggle('wide', this.wide); this.shown = '';
    };
    this.body.addEventListener('click', e => { const r = e.target.closest('[data-i]'); if (r) this.onPick?.(+r.dataset.i); });
    this.colsEl.addEventListener('click', e => { const h = e.target.closest('[data-k]'); if (h) this.onHead?.(h.dataset.k); });
  }
  head(title, sub = '') { this.el.querySelector('.tw-title').textContent = title; this.el.querySelector('.tw-sub').textContent = sub; }

  render(cols, rows, focus = -1) {
    const vis = cols.filter(c => this.wide || c.narrow), tpl = vis.map(c => typeof c.w === 'number' ? `${c.w}px` : c.w ?? 'auto').join(' ');
    const sig = vis.map(c => c.k + c.label).join('|');
    if (sig !== this.shown) {
      this.shown = sig;
      this.el.style.setProperty('--tw-cols', tpl);
      // rows are positioned absolutely (so they can slide): the body gets the width of its columns
      this.body.style.width = this.colsEl.style.width = `${vis.reduce((a, c) => a + (typeof c.w === 'number' ? c.w : 60), 0) + 6 * (vis.length - 1) + 20}px`;
      this.colsEl.innerHTML = vis.map(c => `<span class="${c.cls ?? ''}${c.click ? ' clk' : ''}"${c.click ? ` data-k="${c.k}"` : ''}${c.title ? ` title="${c.title}"` : ''}>${c.label}</span>`).join('');
      for (const li of this.rows.values()) li.remove();
      this.rows.clear();
    }
    const seen = new Set();
    rows.forEach((r, k) => {
      let li = this.rows.get(r.i);
      if (!li) {
        li = document.createElement('div'); li.className = 'tw-row'; li.dataset.i = r.i;
        li.innerHTML = vis.map(c => `<span class="${c.cls ?? ''}"></span>`).join('');
        li.style.transform = `translateY(${k * ROW}px)`;
        this.body.append(li); this.rows.set(r.i, li);
      }
      seen.add(r.i);
      li.style.transform = `translateY(${k * ROW}px)`;
      li.style.setProperty('--c', r.color);
      li.classList.toggle('on', r.i === focus); li.classList.toggle('out', !!r.out);
      vis.forEach((c, j) => { const html = r.cells[c.k] ?? '', span = li.children[j]; if (span._h !== html) { span._h = html; span.innerHTML = html; } });
    });
    for (const [i, li] of this.rows) if (!seen.has(i)) { li.remove(); this.rows.delete(i); }
    this.body.style.height = `${rows.length * ROW}px`;
  }
}
