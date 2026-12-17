// Does tight run-off confuse a trained driver? Drives a checkpoint (no training, no noise) on the
// generated tracks rebuilt with the same centreline but less run-off (as generated, then 3, 1.5, 0.5
// and 0 m from the track edge to the wall), at their own width (as generated, 7.5-15 m), at 14 m all
// round and narrowed to 8 m all round like Monaco.
//
//   node experiments/runoff-test.mjs [checkpoint name, default reverse-long]
// Log: experiments/logs/runoff-test.log

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), WEB = path.resolve(HERE, '..', 'web', 'js');
const load = m => import('file://' + path.join(WEB, m).replace(/\\/g, '/'));
const {Track} = await load('track.js'), {PPO} = await load('rl/ppo.js'), {evaluate} = await load('rl/rollout.js'), {N_GENES} = await load('setup.js');

const ckpt = process.argv[2] || 'reverse-long';
const ppo = PPO.fromState(JSON.parse(fs.readFileSync(path.join(HERE, 'checkpoints', ckpt + '.json'), 'utf8')));
const genes = new Float32Array(N_GENES).fill(0.5);
const logFile = path.join(HERE, 'logs', 'runoff-test.log');
fs.rmSync(logFile, {force: true});
const log = s => { console.log(s); fs.appendFileSync(logFile, s + '\n'); };

const RUNOFFS = [null, 3, 1.5, 0.5, 0];            // null = as generated (3-19 m, varying)
const WIDTHS = [null, 7, 4];                       // half-widths: as generated, 14 m and 8 m (Monaco)
const seeds = Array.from({length: 10}, (_, i) => 1000 + i);

// same centreline and run-off surfaces, new width (null: as generated) and walls
function variant(base, hw, runoff) {
  const pts = Array.from({length: base.n}, (_, i) => [base.px[i], base.py[i]]), w = i => hw ?? base.hw[i];
  const wall = side => Array.from({length: base.n}, (_, i) => runoff === null ? (side ? base.wallL[i] : base.wallR[i]) - base.hw[i] + w(i) : w(i) + runoff);
  return new Track(pts, wall(1), wall(0), {...base.meta, widths: Array.from({length: base.n}, (_, i) => w(i)), surfL: base.surfL, surfR: base.surfR});
}
const wName = hw => hw === null ? 'as generated' : `${2 * hw} m`;

log(`# ${new Date().toISOString()} runoff-test with checkpoint ${ckpt}: 1 lap from the start line, no noise`);
log(`# cell = lap time, or "stop X.XX km" (where it stopped); w = wall impact (m/s above 2.5)`);
const summary = {};
for (const hw of WIDTHS) {
  log(`\n## track width ${wName(hw)}`);
  log('track    ' + RUNOFFS.map(r => (r === null ? 'run-off as generated' : `run-off ${r} m`).padEnd(22)).join(''));
  for (const seed of seeds) {
    const base = Track.generate(seed), cells = [];
    for (const ro of RUNOFFS) {
      const tr = variant(base, hw, ro); tr.key = `gen:${seed}`;
      const r = evaluate(ppo, tr, genes, {laps: 1, timeCap: 200, stuckTimeout: 6, repeat: 2});
      const ok = r.laps.length > 0, k = `${hw}|${ro}`;
      (summary[k] ??= {laps: 0, n: 0, share: 0}).n++;
      summary[k].laps += ok; summary[k].share += ok ? 1 : r.dist / tr.length;
      cells.push(`${ok ? r.laps[0].toFixed(1) + ' s' : 'stop ' + (r.dist / 1000).toFixed(2) + ' km'} w${r.wall.toFixed(0)}`.padEnd(22));
    }
    log(`gen:${seed} ` + cells.join(''));
  }
}
log('\n## summary: tracks lapped of 10 (mean share of the lap covered)');
for (const hw of WIDTHS) log(`width ${wName(hw)}: ` + RUNOFFS.map(ro => { const s = summary[`${hw}|${ro}`]; return `${ro === null ? 'as generated' : ro + ' m'} ${s.laps}/10 (${(100 * s.share / s.n).toFixed(0)}%)`; }).join('  |  '));
log('# done');
