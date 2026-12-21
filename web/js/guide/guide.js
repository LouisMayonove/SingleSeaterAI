// The guide: everything the app can explain, in one panel over the screen, with its own contents and search.
// Opened from the header's Guide button, or from any element marked data-guide="page id" (a circuit name, a
// tyre temperature, a phase of the pre-season...): it opens on that page. Each page has its own address
// (#guide/tyres) so the browser's Back button goes back a page, and closing goes back to where the app was.
//
// Pages live in guide/pages/<section>.js, loaded when first opened: each exports `pages`, {id: render(el, ctx)}
// with ctx = {app, go(id)}; render may return {destroy}. The list below is the contents: titles, sections and
// words for the search, known before any page is loaded.
//
//   initGuide(app);   app.guide('tyres')

import {esc} from '../util.js';
import {circuitList, shortTrackName} from '../tracks.js';

const SECTIONS = [
  ['season', 'The season'], ['drivers', 'The drivers'], ['training', 'How training works'],
  ['physics', 'Physics'], ['circuits', 'Circuits'], ['glossary', 'Glossary'],
];
const P = (id, section, title, say, words = '') => ({id, section, title, say, words});
const STATIC = [
  P('season', 'season', 'How a season runs', 'From ten networks that know nothing to a champion', 'start length short full'),
  P('preseason', 'season', 'The pre-season', 'Learning to drive, with damage, then learning to race', 'phase round damage tyre wear practice races'),
  P('profiling', 'season', 'Profiling', 'The tests between the pre-season and the first weekend', 'straights corners consistency overtaking contact walls street'),
  P('weekend', 'season', 'A race weekend', 'Practice, qualifying, two races, points', 'qualifying grid points classification stewards penalty retirement'),
  P('sensing', 'drivers', 'What a car senses', 'The 105 numbers a driver is given ten times a second', 'inputs sensors track ahead edges corners rivals'),
  P('network', 'drivers', 'The network', 'How 105 inputs become a steering angle and a pedal', 'neurons layers weights brain steering pedal'),
  P('personality', 'drivers', 'Personality', 'Braking point, exits, commitment, walls, steering: measured, not written', 'traits braker throttle commits smooth'),
  P('learning', 'training', 'Learning by trial and error', 'Reinforcement learning without the maths', 'reinforcement ppo policy critic advantage'),
  P('rewards', 'training', 'Rewards', 'The only thing that tells a driver it did well', 'reward progress wall stuck contact'),
  P('rounds', 'training', 'A training round', 'Thirty-two cars, 256 decisions, one update', 'round practice episode rolling start corner start timed run record'),
  P('practice-races', 'training', 'Practice races', 'How drivers learn to race each other', 'phase 3 racing contact grass'),
  P('teams', 'training', 'Ten separate teams', 'Why every team finds its own way to be fast', 'setup genes wings seed'),
  P('car', 'physics', 'The car and its setup', 'Power, grip, downforce and drag; the wings to play with', 'aero downforce drag wing top speed cornering braking setup'),
  P('tyres', 'physics', 'Tyres', 'Grip with temperature, wear and compound', 'temperature wear compound soft medium hard grip slip'),
  P('air', 'physics', 'Slipstream and dirty air', 'What the car ahead does to the one behind', 'wake tow slipstream dirty air downforce drag'),
  P('damage', 'physics', 'Damage', 'Wing, floor, suspension, chassis and punctures', 'damage crash puncture wing floor suspension chassis retire'),
  P('collisions', 'physics', 'Contact and the stewards', 'Who gets the penalty when two cars touch', 'collision contact penalty stewards fault'),
  P('sandbox', 'physics', 'What if… (sandbox)', 'Change a car and watch its driver cope, next to its unchanged ghost', 'sandbox play experiment try'),
  P('circuits', 'circuits', 'All circuits', 'The ten circuits, side by side', 'tracks map length corners street'),
  P('glossary', 'glossary', 'Glossary', 'Every term, in a line, with where to read more', 'terms words definitions'),
];
const MODULE = {season: 'season', drivers: 'drivers', training: 'training', physics: 'physics', circuits: 'circuits', glossary: 'glossary'};

function allPages() {
  const circ = circuitList().map(c => P(`circuit/${c.key}`, 'circuits', shortTrackName(c.key), c.country ?? '', `${c.name} ${c.country ?? ''}`));
  const k = STATIC.findIndex(p => p.id === 'circuits');
  return [...STATIC.slice(0, k + 1), ...circ, ...STATIC.slice(k + 1)];
}
const pageOf = id => allPages().find(p => p.id === id) ?? allPages()[0];
const loaded = {};
const load = section => loaded[section] ??= import(`./pages/${MODULE[section]}.js`);

let state = null;   // the open guide: {el, page, view}

export function initGuide(app) {
  app.guide = id => open(app, id);
  // any element marked data-guide opens its page (the header button opens the contents' first page)
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-guide]');
    if (!a || a.closest('.guide') && !a.closest('.gd-page, .gd-nav')) return;
    e.preventDefault(); e.stopPropagation();
    open(app, a.dataset.guide || 'season');
  }, true);
  addEventListener('popstate', () => {
    const id = guideHash();
    if (id) open(app, id, false); else if (state) close();
  });
  addEventListener('keydown', e => { if (e.key === 'Escape' && state && !document.querySelector('dialog[open]')) closeGuide(); });
  if (guideHash()) open(app, guideHash(), false);
}
const guideHash = () => location.hash.startsWith('#guide/') ? decodeURIComponent(location.hash.slice(7)) : null;

// closing goes back past every guide page opened from the app (their history entries count themselves: gd);
// a guide opened from its address alone just drops the address
export function closeGuide() {
  if (!state) return;
  const k = history.state?.gd ?? 0;
  if (k > 0) history.go(-k);
  else { history.replaceState(null, '', location.pathname + location.search); close(); }
}
function close() {
  state?.view?.destroy?.();
  state?.el.remove();
  state = null;
  document.body.classList.remove('guide-open');
}

function open(app, id, push = true) {
  const page = pageOf(id);
  if (!state) build(app);
  if (push && guideHash() !== page.id) history.pushState({gd: (history.state?.gd ?? 0) + 1}, '', `#guide/${encodeURIComponent(page.id)}`);
  show(app, page);
}

function build(app) {
  const el = document.createElement('div');
  el.className = 'guide';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Guide');
  el.innerHTML = `<header class="gd-head"><b class="gd-title">Guide</b>
      <input class="gd-search" type="search" placeholder="Search the guide" aria-label="Search the guide">
      <button class="btn btn-sm gd-toc" aria-expanded="false">Contents</button>
      <button class="tc-close gd-close" aria-label="Close the guide">✕</button></header>
    <div class="gd-body"><nav class="gd-nav"></nav><article class="gd-page"></article></div>`;
  document.body.append(el);
  document.body.classList.add('guide-open');
  state = {el, page: null, view: null};
  const nav = el.querySelector('.gd-nav'), search = el.querySelector('.gd-search');
  const paintNav = (q = '') => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = p => words.every(w => `${p.title} ${p.say} ${p.words}`.toLowerCase().includes(w));
    const list = allPages().filter(hit);
    nav.innerHTML = SECTIONS.map(([s, name]) => {
      const ps = list.filter(p => p.section === s);
      return ps.length ? `<h3 class="label">${name}</h3><ul>${ps.map(p => `<li><a href="#guide/${encodeURIComponent(p.id)}" data-guide="${esc(p.id)}" class="${p.id === state.page?.id ? 'on' : ''}"${q ? ` title="${esc(p.say)}"` : ''}>${esc(p.title)}</a></li>`).join('')}</ul>` : '';
    }).join('') || '<p class="muted small">Nothing found.</p>';
  };
  state.paintNav = paintNav;
  search.addEventListener('input', () => paintNav(search.value));
  el.querySelector('.gd-close').onclick = closeGuide;
  el.querySelector('.gd-toc').onclick = e => { const on = el.classList.toggle('toc-open'); e.currentTarget.setAttribute('aria-expanded', on); };
  paintNav();
}

async function show(app, page) {
  const {el} = state;
  state.view?.destroy?.(); state.view = null;
  state.page = page;
  el.classList.remove('toc-open');
  state.paintNav(el.querySelector('.gd-search').value);
  const art = el.querySelector('.gd-page');
  art.scrollTop = 0;
  art.innerHTML = `<p class="gd-crumb label">${esc(SECTIONS.find(s => s[0] === page.section)[1])}</p><h1>${esc(page.title)}</h1><p class="gd-say">${esc(page.say)}</p><div class="gd-content"><p class="muted">Loading…</p></div>`;
  try {
    const mod = await load(page.section);
    if (state?.page !== page) return;
    const content = art.querySelector('.gd-content'), key = page.id.startsWith('circuit/') ? 'circuit' : page.id;
    content.innerHTML = '';
    state.view = mod.pages[key](content, {app, go: id => open(app, id), id: page.id}) ?? null;
  } catch (err) {
    console.error(err);
    art.querySelector('.gd-content').innerHTML = `<p class="muted">This page could not be shown: ${esc(err.message)}</p>`;
  }
}

// a link to another page, for the pages' own text
export const link = (id, text) => `<a href="#guide/${encodeURIComponent(id)}" data-guide="${esc(id)}">${text}</a>`;
