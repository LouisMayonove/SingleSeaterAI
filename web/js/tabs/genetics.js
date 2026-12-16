// Genetics tab: the genes, how the population's setups spread and evolve, how a child is made,
// and the family tree of a team's best driver.
import {GENES, IDX, Breeder, decode} from '../genetics.js';
import {LAYERS} from '../brain.js';
import {TEAMS, COMPOUNDS} from '../config.js';
import {Rng} from '../rng.js';
import {LineChart} from '../chart.js';
import {SLOTS} from './colors.js';

const NS = 'http://www.w3.org/2000/svg';
const pct = v => (100 * v).toFixed(0) + '%';
export function geneValue(name, x) {
  const g = GENES[IDX[name]], v = decode(g, x);
  if (name === 'brake_bias') return pct(v) + ' front';
  if (name === 'mech_balance') return `rear grip ×${(1 + 0.16 * x).toFixed(2)}`;
  if (name === 'stops') return x >= 0.6 ? '2 stops' : '1 stop';
  if (name === 'pit1' || name === 'pit2') return `at ${pct(v)} of the race`;
  if (name.startsWith('tyre')) return COMPOUNDS[Math.min(2, Math.floor(Math.min(x, 0.999) * 3))].name;
  return pct(v);
}
const label = (t, team, id) => `${TEAMS[team % TEAMS.length].name.slice(0, 3).toUpperCase()}-${id}`;

export function init(root, ctx) {
  const teamSel = root.querySelector('.team-pick'), geneSel = root.querySelector('.gene-pick');
  TEAMS.forEach((t, k) => teamSel.add(new Option(t.name, k)));
  GENES.forEach((g, k) => geneSel.add(new Option(g.label, k)));
  const scatter = root.querySelector('.scatter'), tip = root.querySelector('.scatter-tip');
  const evo = new LineChart(root.querySelector('.evolution'), {title: 'How the gene evolved',
    series: [{key: 'best', name: 'Top team’s best', color: SLOTS[1]}, {key: 'mean', name: 'Population mean', color: SLOTS[0]}],
    area: {lo: 'p10', hi: 'p90', name: 'Middle 80% of drivers', color: SLOTS[0]}, fmt: v => v.toFixed(2), yMin: 0, yMax: 1,
    empty: 'Appears after the first generation', height: 200});
  let childSeed = 1, visible = false;

  const team = () => +teamSel.value;
  const P = () => ctx.trainer.cfg.perTeam;

  function geneTable() {
    const t = ctx.trainer, best = t.teamBests()[team()];
    root.querySelector('.gene-table').innerHTML = `<tr><th>Gene</th><th>Chromosome</th><th>What it does</th><th>${TEAMS[team()].name}’s best driver</th><th>Population (10th–90th percentile)</th></tr>`
      + GENES.map((g, k) => {
        const vals = t.genes.map(x => x[k]).sort((a, b) => a - b), n = vals.length;
        return `<tr><td>${g.label}</td><td class="muted">${g.chromosome}</td><td class="muted">${g.effect}</td>
          <td>${geneValue(g.name, t.genes[best][k])}</td><td>${geneValue(g.name, vals[Math.floor(0.1 * n)])} – ${geneValue(g.name, vals[Math.floor(0.9 * n)])}</td></tr>`;
      }).join('') + `<tr><td>Brain</td><td class="muted">brain</td><td class="muted">${LAYERS.join(' → ')} neurons: every weight of the driver’s network.</td><td colspan="2" class="muted">Inherited a whole neuron at a time from one parent, then every weight is nudged slightly.</td></tr>`;
  }

  function drawScatter() {
    const t = ctx.trainer, W = scatter.clientWidth, H = 300, m = {l: 44, r: 12, t: 10, b: 34}, tm = team(), best = t.teamBests()[tm];
    scatter.setAttribute('width', W); scatter.setAttribute('height', H);
    const X = v => m.l + v * (W - m.l - m.r), Y = v => H - m.b - v * (H - m.t - m.b);
    let s = '';
    for (const v of [0, 0.25, 0.5, 0.75, 1]) {
      s += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${m.l - 6}" y="${Y(v)}" text-anchor="end" dominant-baseline="middle">${pct(v)}</text>`;
      s += `<text class="axis" x="${X(v)}" y="${H - m.b + 14}" text-anchor="middle">${pct(v)}</text>`;
    }
    s += `<text class="axis" x="${(m.l + W - m.r) / 2}" y="${H - 4}" text-anchor="middle">Front wing angle</text>`;
    s += `<text class="axis" transform="translate(11 ${(m.t + H - m.b) / 2}) rotate(-90)" text-anchor="middle">Rear wing angle</text>`;
    const order = t.genes.map((_, i) => i).sort((a, b) => (t.team(a) === tm) - (t.team(b) === tm));
    for (const i of order) {
      const g = t.genes[i], mine = t.team(i) === tm;
      s += `<circle data-i="${i}" cx="${X(g[IDX.front_wing])}" cy="${Y(g[IDX.rear_wing])}" r="${mine ? 5 : 4}" fill="${mine ? SLOTS[0] : '#5b5e63'}" stroke="#191919" stroke-width="2"/>`;
    }
    const g = t.genes[best];
    s += `<circle cx="${X(g[IDX.front_wing])}" cy="${Y(g[IDX.rear_wing])}" r="10" fill="none" stroke="${SLOTS[1]}" stroke-width="2"/>`;
    scatter.innerHTML = s;
  }
  scatter.addEventListener('mousemove', e => {
    const c = e.target.closest('circle[data-i]');
    if (!c) { tip.style.display = 'none'; return; }
    const t = ctx.trainer, i = +c.dataset.i, g = t.genes[i];
    tip.innerHTML = `<b>${label(0, t.team(i), t.ids[i])}</b><span class="muted">${TEAMS[t.team(i)].name}, born generation ${t.born[i]}</span>`
      + ['front_wing', 'rear_wing', 'brake_bias', 'mech_balance'].map(n => `<div>${GENES[IDX[n]].label}<span>${geneValue(n, g[IDX[n]])}</span></div>`).join('');
    tip.style.display = 'block'; tip.style.left = (+c.getAttribute('cx') + 14) + 'px'; tip.style.top = (+c.getAttribute('cy') - 10) + 'px';
  });
  scatter.addEventListener('mouseleave', () => { tip.style.display = 'none'; });

  function evolution() {
    const k = +geneSel.value, g = GENES[k];
    evo.setTitle(`How the ${g.label.toLowerCase()} gene evolved`);
    evo.update(ctx.trainer.history.map(r => {
      const s = r.setup?.[g.name];
      if (!s) return {x: r.gen};
      const top = r.teamBest.indexOf(Math.max(...r.teamBest));
      return {x: r.gen, mean: s.mean, p10: s.p10, p90: s.p90, best: s.teamBest[top], note: `top team: ${TEAMS[top].name}`};
    }));
  }

  function child() {
    const t = ctx.trainer, a = team() * P(), b = a + 1;
    const br = new Breeder(LAYERS, new Rng(childSeed), t.cfg.genetics);
    const c = br.child(t.brains[a], t.genes[a], t.brains[b], t.genes[b]);
    const src = ['A', 'B', 'blend'];
    root.querySelector('.child-head').innerHTML = `Parents: <b>${label(0, team(), t.ids[a])}</b> (A) and <b>${label(0, team(), t.ids[b])}</b> (B), ${TEAMS[team()].name}’s two best drivers. `
      + `The child’s brain takes each of its ${LAYERS.slice(1).reduce((x, y) => x + y, 0)} neurons from one parent, then every weight gets noise of σ = ${c.info.sigma}.`;
    root.querySelector('.child-table').innerHTML = '<tr><th>Gene</th><th>Parent A</th><th>Parent B</th><th>Child</th><th>Inherited from</th></tr>'
      + GENES.map((g, k) => `<tr><td>${g.label}</td><td class="${c.info.source[k] === 0 ? 'hl' : ''}">${geneValue(g.name, t.genes[a][k])}</td>
        <td class="${c.info.source[k] === 1 ? 'hl' : ''}">${geneValue(g.name, t.genes[b][k])}</td><td>${geneValue(g.name, c.genes[k])}</td>
        <td>${src[c.info.source[k]]}${c.info.mutated[k] === 2 ? ', <b>new random value</b>' : c.info.mutated[k] ? ', mutated' : ''}</td></tr>`).join('');
  }
  root.querySelector('.child-again').onclick = () => { childSeed++; child(); };

  function tree() {
    const t = ctx.trainer, rec = new Map();
    for (const g of t.lineage) for (const d of g.drivers) rec.set(d[0], d);
    const rootSlot = t.teamBests()[team()];
    const me = [t.ids[rootSlot], t.team(rootSlot), t.parents[rootSlot][0], t.parents[rootSlot][1], t.born[rootSlot], NaN, ...t.genes[rootSlot]];
    const depth = 4, nodes = [];
    const walk = (d, level, slot, kind = '') => {
      nodes.push({d, level, slot, kind});
      if (level + 1 >= depth || !d) return;
      if (d[2] < 0) { walk(null, level + 1, slot * 2, 'random'); return; }          // generation 0: no parents
      walk(rec.get(d[2]) || [d[2], -1, -1, -1, -1, NaN], level + 1, slot * 2);
      if (d[3] >= 0) walk(rec.get(d[3]) || [d[3], -1, -1, -1, -1, NaN], level + 1, slot * 2 + 1);
      else walk(null, level + 1, slot * 2 + 1, 'clone');
    };
    walk(me, 0, 0);
    const svg = root.querySelector('.tree'), W = svg.clientWidth, colW = W / depth, H = 8 * 46 + 10;
    svg.setAttribute('height', H);
    let s = '';
    const pos = ({level, slot}) => [level * colW + 6, (slot + 0.5) * H / 2 ** level];
    for (const n of nodes) if (n.level) {
      const [x, y] = pos(n), [px, py] = pos({level: n.level - 1, slot: n.slot >> 1});
      s += `<path d="M${px + colW - 18},${py} C${px + colW - 4},${py} ${x - 10},${y} ${x},${y}" class="tree-link"/>`;
    }
    for (const n of nodes) {
      const [x, y] = pos(n), w = colW - 24;
      if (!n.d) {
        s += `<text class="axis" x="${x + 4}" y="${y}" dominant-baseline="middle">${n.kind === 'random' ? (ctx.trainer.cfg.start === 'imitation' ? 'generation 0: random genes, brain copying the autopilot' : 'random genes and brain (generation 0)') : 'single parent: a mutated copy'}</text>`;
        continue;
      }
      const d = n.d, known = d[1] >= 0, tm = known ? TEAMS[d[1] % TEAMS.length] : null;
      const genes = d.slice(6);
      s += `<g><rect x="${x}" y="${y - 19}" width="${w}" height="38" rx="5" class="tree-node${n.level === 0 ? ' root' : ''}"/>`
        + (known ? `<rect x="${x}" y="${y - 19}" width="4" height="38" rx="2" fill="${tm.color}"/>` : '')
        + `<text x="${x + 10}" y="${y - 5}" class="tree-name">${known ? label(0, d[1], d[0]) : '#' + d[0]}${n.level === 0 ? ' (best now)' : ''}</text>`
        + `<text x="${x + 10}" y="${y + 10}" class="axis">${known ? `born gen ${d[4]} · wings ${pct(genes[IDX.front_wing])}/${pct(genes[IDX.rear_wing])}` : 'not recorded'}</text></g>`;
    }
    svg.innerHTML = s;
  }

  function refresh() {
    if (!visible) return;
    geneTable(); drawScatter(); evolution(); child(); tree();
    root.querySelector('.gen-note').textContent = ctx.trainer.gen
      ? `Population after generation ${ctx.trainer.gen - 1} (${ctx.trainer.stage} stage).`
      : 'Generation 0: every car setup and race strategy is completely random. Training will select and breed the ones that work.';
  }
  teamSel.onchange = refresh; geneSel.onchange = evolution;
  new ResizeObserver(() => { if (visible) { drawScatter(); tree(); } }).observe(scatter);
  return {show() { visible = true; refresh(); }, hide() { visible = false; }, refresh};
}
