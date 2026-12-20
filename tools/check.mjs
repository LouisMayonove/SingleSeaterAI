// Self-check of the simulation engine (runs in Node, no dependencies):  node tools/check.mjs
// Run before publishing; the GitHub Pages workflow runs it too. Takes about half a minute.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const T = await load('tracks.js');
const {Race} = await load('race.js');
const {TestDriver} = await import('./testdriver.mjs');
const {raceConfig} = await load('config.js');
const B = await load('brain.js');
const {Rng} = await load('rng.js');
const {randomGenes, N_GENES} = await load('setup.js');

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
  if (!ok) failed++;
};

// 1. real circuits
const readJson = f => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
const osmData = readJson(path.join(ROOT, 'web', 'tracks', 'circuits.json')), tumData = readJson(path.join(ROOT, 'web', 'tracks', 'tum-widths.json'));
const data = T.withTum(osmData, tumData);
T.setCircuits(data);
const errs = data.circuits.map(c => Math.abs(T.getTrack(`real:${c.id}`).length - c.officialLength) / c.officialLength);
check('real circuits load, lap within 3% of the official length', data.circuits.length >= 10 && errs.every(e => e < 0.03),
  `${data.circuits.length} circuits, worst ${(100 * Math.max(...errs)).toFixed(1)}%`);
check('OpenStreetMap attribution present', /OpenStreetMap contributors/.test(data.attribution));
check('circuits.json is OpenStreetMap only; TUM widths in their own file, credited, with their licence',
  !JSON.stringify(osmData).includes('TUM') && (!tumData || (/TUMFTM\/racetrack-database/.test(data.attribution)
    && fs.existsSync(path.join(ROOT, 'web', 'tracks', 'LICENSE-TUM-widths.md')))));
{
  // what OSM / TUM say lies beside the track: one value per centreline point, plausible widths, walls outside the track
  const bad = data.circuits.filter(c => {
    if (!c.sides) return false;
    const tr = T.getTrack(`real:${c.id}`), n = c.pts.length, s = c.sides;
    const aligned = tr.n === n && [s.wallL, s.wallR, s.surfL, s.surfR, ...(c.tum ? [c.tum.widths] : [])].every(a => a.length === n);
    const widths = Array.from(tr.hw).every(h => h >= 3.25 && h <= 12);
    const walls = Array.from(tr.wallL).every((w, i) => w >= tr.hw[i] + 0.9) && Array.from(tr.wallR).every((w, i) => w >= tr.hw[i] + 0.9);
    return !(aligned && widths && walls);
  });
  const measured = data.circuits.filter(c => c.sides).length, tum = data.circuits.filter(c => c.tum).length;
  check('measured sides line up with the centreline, widths 6.5-24 m, walls beyond the edge', measured > 0 && !bad.length,
    `${measured} circuits with measured sides, ${tum} with TUM widths${bad.length ? ', bad: ' + bad.map(c => c.id).join(', ') : ''}`);
  // a smooth centreline: corners counted as in the Tracks tab (bends tighter than 150 m), 5-30 a lap; rounding the
  // stored points too coarsely shows up here as hundreds of corners
  const corners = data.circuits.map(c => {
    const tr = T.getTrack(`real:${c.id}`);
    let k = 0, inC = false;
    for (let i = 0; i < tr.n; i++) { const a = Math.abs(tr.curv[i]); if (a > 1 / 150 && !inC) k++; inC = a > 1 / 300 ? (inC || a > 1 / 150) : false; }
    return [c.id, k];
  });
  check('real circuits have smooth centrelines (5-30 corners a lap)', corners.every(([, k]) => k >= 5 && k <= 30),
    corners.map(([id, k]) => `${id} ${k}`).join(', '));
  // without the TUM file every circuit still loads and stays drivable-sized (OSM widths only)
  T.setCircuits(osmData);
  const plain = osmData.circuits.every(c => { const tr = T.getTrack(`real:${c.id}`); return Array.from(tr.hw).every(h => h >= 3 && h <= 12); });
  T.setCircuits(data);
  check('circuits load without tum-widths.json (OpenStreetMap widths only)', plain);
}

// 2. a hand-written test driver laps every training track cleanly (the physics and tracks are drivable)
const fails = [];
let t0 = performance.now();
for (const key of T.defaultPool()) {
  const tr = T.getTrack(key), race = new Race(tr, 1, 1, raceConfig({nLaps: 2, collisions: false}), {seed: 1});
  const ap = new TestDriver(tr, 1, {centre: true});
  while (!race.step(ap.act(race)));
  if (!race.finished[0]) fails.push(key);
}
check('test driver laps all training tracks cleanly', !fails.length, fails.length ? 'failed: ' + fails.join(', ') : `${T.defaultPool().length} tracks, ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// 3. determinism: the same race twice gives the same result
const runRace = () => {
  const tr = T.getTrack('gen:1000'), rng = new Rng(9), genes = Array.from({length: 6}, () => randomGenes(rng));
  const race = new Race(tr, 6, 6, raceConfig({nLaps: 1}), {genes, seed: 4});
  const ap = new TestDriver(tr, 6, {seed: 4});
  while (!race.step(ap.act(race)));
  return [race.t, ...race.c.x, ...race.c.y, ...race.penalty];
};
const a = runRace(), b = runRace();
check('races are deterministic', a.every((v, i) => v === b[i]));

// 4. observations are finite
{
  const tr = T.getTrack('real:monaco'), race = new Race(tr, 4, 4, raceConfig(), {seed: 2});
  const ap = new TestDriver(tr, 4, {seed: 2});
  for (let k = 0; k < 300; k++) race.step(ap.act(race));
  const obs = B.observe(race);
  check('observations finite', obs.every(Number.isFinite), `${B.OBS_SIZE} inputs per driver`);
}

// 7. F1 classification rule
{
  const race = new Race(T.getTrack('gen:1000'), 4, 4, raceConfig({nLaps: 1}), {seed: 1});
  const D = race.total; race.progress.set([D, 0.95 * D, 0.3 * D, 0.899 * D]); race.c.dnf.set([0, 1, 0, 0]);
  const cls = race.classification().sort((a, b) => a.position - b.position);
  const summary = cls.map(r => `${r.i}:${r.classified ? 'C' : '-'}${r.points}`).join(' ');
  race.progress.set([0.5 * D, 0.48 * D, 0.3 * D, 0.2 * D]); race.c.dnf.fill(1);
  const none = race.classification().every(r => !r.classified && r.points === 0);
  check('classification: 90% of the race distance, retired cars can be classified, no points when nobody gets near the end', summary === '0:C25 3:-0 2:-0 1:C18' && none, summary);
}

// 13. PPO: network gradients match finite differences; GAE on a known case
{
  const {MLP, gae} = await load('rl/ppo.js'), {Rng: R3} = await load('rng.js');
  const net = new MLP([5, 7, 3], new R3(2), 0.5), x = [0.3, -1.2, 0.5, 2.0, -0.4], w = [0.7, -1.1, 0.4];
  const loss = () => { const y = net.forward(x); return y[0] * w[0] + y[1] * w[1] + y[2] * w[2]; };
  const g = new Float64Array(net.n); net.forward(x); net.backward(w, g);
  let worst = 0;
  for (let i = 0; i < net.n; i++) {
    const keep = net.p[i]; net.p[i] = keep + 1e-6; const up = loss(); net.p[i] = keep - 1e-6; const dn = loss(); net.p[i] = keep;
    worst = Math.max(worst, Math.abs((up - dn) / 2e-6 - g[i]));
  }
  // 3 steps, 1 env, gamma 0.5, lambda 1, values 0, episode ends after step 2: returns are 1+0.5*1, 1, then 1 + 0.5*lastV
  const {RET} = gae(Float64Array.from([1, 1, 1]), Uint8Array.from([0, 1, 0]), new Float64Array(3), [2], 3, 1, 0.5, 1);
  check('PPO: backprop matches finite differences; GAE returns', worst < 1e-6 && RET.join() === '1.5,1,2', `max gradient error ${worst.toExponential(1)}`);

  // The batched passes the update uses give exactly the per-row results: 7 rows (a block of 4 and 3
  // left over), an input that is zero in every row and one that is zero in some.
  const big = new MLP([6, 8, 8, 3], new R3(4), 0.5), S = 6, rows = Int32Array.from([5, 0, 3, 7, 1, 6, 2]), rr = new R3(9);
  const X = Float32Array.from({length: 8 * S}, (_, i) => i % S === 2 ? 0 : i % S === 4 && i % 3 ? 0 : rr.normal(0, 1));
  const dOut = Float64Array.from({length: rows.length * 3}, () => rr.normal(0, 1));
  const gRow = new Float64Array(big.n), gBat = new Float64Array(big.n);
  const outRow = [...rows].flatMap((r, q) => { const y = Array.from(big.forward(X, r * S)); big.backward(dOut.subarray(q * 3, q * 3 + 3), gRow); return y; });
  const outBat = Array.from(big.forwardBatch(X, rows, S).subarray(0, rows.length * 3)); big.backwardBatch(dOut, gBat, rows.length);
  const exact = outRow.every((v, i) => v === outBat[i]) && gRow.every((v, i) => v === gBat[i]);
  check('PPO: batched passes give exactly the per-row outputs and gradients', exact, exact ? 'bit for bit' : 'differ');
}

// 14. the team trainer: a tiny run trains, times, records laps, and saves/restores exactly
{
  const {TeamTrainer, teamsConfig, runTeamJob} = await load('rl/teams.js');
  const R = await load('rl/report.js');
  const cfg = teamsConfig({teams: 3, envs: 4, steps: 32, seed: 5, evalCap: 20});
  const tt = new TeamTrainer(cfg, ['gen:1000', 'real:monza']);
  const setupsDiffer = tt.teams[0].genes[0] !== tt.teams[1].genes[0];
  for (let r = 0; r < 2; r++) tt.complete(tt.jobs().map(j => runTeamJob(structuredClone(j), T.getTrack)), 1);
  // a fake lap to exercise records and milestones
  tt.history[1].teams[2] = {...tt.history[1].teams[2], laps: [95.5]};
  const st = tt.state(), back = TeamTrainer.fromState(structuredClone(st));
  const ser = x => JSON.stringify(x, (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v), json = ser(st);
  const same = ser(back.state()) === json && back.teams[0].ppo.optPi.t > 0;
  const bytes = st.teams.reduce((s, t) => s + [t.ppo.pi, t.ppo.vf, t.ppo.optPi.m, t.ppo.optPi.v, t.ppo.optV.m, t.ppo.optV.v].reduce((q, a) => q + a.byteLength, 0), 0);
  const learned = tt.teams.every(t => t.ppo.updates > 0 && t.decisions === 2 * 4 * 32);
  const rec = R.records(tt).rec, text = R.diagnostics(tt, k => k, k => T.getTrack(k).length);
  let oldRejected = false; try { TeamTrainer.fromState({gen: 3}); } catch { oldRejected = true; }
  const fewer = structuredClone(st); fewer.teams[0].ppo.obsSize = 69;      // a run made with fewer inputs
  try { TeamTrainer.fromState(fewer); oldRejected = false; } catch {}
  check('team trainer: independent teams learn, timed runs recorded, records, save/restore exact, old runs refused',
    setupsDiffer && learned && same && rec['real:monza']?.lap === 95.5 && /PPO teams run, round 2/.test(text) && oldRejected,
    `${(bytes / 1024 / 3).toFixed(0)} KB of numbers per team`);
}

// 15. the pre-season: phase 1 without damage, then damage and the wall cost ramp up together, and the
// round's jobs and timed runs carry them; runs saved before it existed get its default settings
{
  const {TeamTrainer, teamsConfig, phaseAt, runTeamJob} = await load('rl/teams.js');
  const cfg = teamsConfig({teams: 2, envs: 4, steps: 32, seed: 6, evalCap: 20, preseason: {damageFrom: 1, rampRounds: 2, damage: 1, wallCost: 1}});
  const p = [0, 1, 2, 3, 9].map(r => phaseAt(cfg, r));
  const ramps = p[0].phase === 1 && p[0].damage === 0 && p[0].wallCost === 0.3 && p[1].phase === 2 && p[1].damage === 0
    && p[2].damage === 0.5 && Math.abs(p[2].wallCost - 0.65) < 1e-9 && p[3].damage === 1 && p[3].wallCost === 1 && p[4].damage === 1;
  const tt = new TeamTrainer(cfg, ['real:monza']);
  for (let r = 0; r < 3; r++) tt.complete(tt.jobs().map(j => runTeamJob(structuredClone(j), T.getTrack)), 1);
  const j = tt.jobs()[0], carried = j.cfg.env.damage === 1 && j.cfg.env.wallCost === 1 && j.cfg.evalDamage === 1;
  const recorded = tt.history.map(h => `${h.phase}:${h.damage}`).join(' ') === '1:0 2:0 2:0.5' && tt.history.every(h => h.teams.every(r => typeof r.dnf === 'boolean'));
  const old = tt.state(); delete old.cfg.preseason;
  const back = TeamTrainer.fromState(old), defaults = back.cfg.preseason?.damageFrom === teamsConfig().preseason.damageFrom;
  check('pre-season: damage and wall cost ramp up in phase 2, reach the jobs and timed runs, old runs get the default',
    ramps && carried && recorded && defaults, `phase 2 from round ${teamsConfig().preseason.damageFrom}`);
}

// 16. phase 3 in the app: practice races against the other teams' drivers, race statistics in the history;
// training settings changed during a run reach the next round's jobs and are recorded; fixed ones refused
{
  const {TeamTrainer, teamsConfig, phaseAt, runTeamJob} = await load('rl/teams.js');
  const P = await load('rl/params.js');
  const cfg = teamsConfig({teams: 3, envs: 4, steps: 64, seed: 7, evalCap: 20, env: {...teamsConfig().env, episodeTime: 4},
    preseason: {...teamsConfig().preseason, damageFrom: 0, rampRounds: 1, racesFrom: 1, raceShare: 0.5, cars: 3}});
  const tt = new TeamTrainer(cfg, ['real:monza', 'gen:1001']);
  const run = () => tt.complete(tt.jobs().map(j => runTeamJob(structuredClone(j), T.getTrack)), 1);
  run();
  const j1 = tt.jobs(), phases = [phaseAt(cfg, 0).phase, phaseAt(cfg, 1).phase].join(' ');
  const rivalsOk = j1.every(j => j.rivals.length === 2 && !j.rivals.some(d => d.team === j.team) && j.cfg.pack.envShare === 0.5 && j.cfg.env.grassShare === 0.4);
  run();
  const h = tt.history, raceRows = h[1].teams.every(r => r.race?.episodes > 0 && Number.isFinite(r.race.out) && Number.isFinite(r.race.contact));
  const noRaceBefore = h[0].teams.every(r => !r.race) && !h[0].races && h[1].races === 0.5 && tt.teams.every(t => t.raced);
  // settings: a change reaches the next jobs, is recorded, clamped; fixed refused; unknown refused
  const made = tt.setParams({'ppo.lr': 2e-4, 'env.idleCost': 9, 'preseason.contactFaultOnly': false});
  const j2 = tt.jobs(), lrOk = j2.every(j => j.ppo.cfg.lr === 2e-4 && j.ppo.cfg.hidden.join() === '32,32') && j2[0].cfg.env.idleCost === 0.5 && j2[0].cfg.pack.contactFaultOnly === false;
  let fixedRefused = false, unknownRefused = false;
  try { tt.setParams({teams: 4}); } catch { fixedRefused = true; }
  try { tt.setParams({'ppo.nope': 1}); } catch { unknownRefused = true; }
  const during = tt.setParams({'ppo.epochs': 4}, {running: true}), roundOk = made[0].round === tt.round && during[0].round === tt.round + 1;
  const back = TeamTrainer.fromState(structuredClone(tt.state()));
  const kept = back.changes.length === 4 && roundOk && back.cfg.ppo.lr === 2e-4 && back.teams.every(t => t.raced);
  const fresh = P.applyParams(teamsConfig(), {teams: 4, 'preseason.raceShare': 2});
  const {timeEstimate} = await load('rl/teams.js');
  const est = {cfg: teamsConfig(), round: 100, history: Array.from({length: 40}, () => ({seconds: 2}))}, e = timeEstimate(est);
  const etaOk = e.perRound === 2 && e.phase2 === Math.max(0, teamsConfig().preseason.damageFrom - 100) * 2 && Math.abs(e.phase3 - 2900 * 2) < 1e-9 && Math.abs(e.toRound(3100) - (2900 * 2 + 100 * 2 * 1.6)) < 1e-6
    && timeEstimate({...est, round: 3200}).phase3 === 0 && timeEstimate({...est, history: []}) === null;
  const old = structuredClone(tt.state()); delete old.cfg.env.cornerShare; delete old.cfg.ppo.targetKL; delete old.cfg.preseason;
  const filled = TeamTrainer.fromState(old), allSet = P.TRAINING_PARAMS.every(q => P.getParam(filled.cfg, q.path) !== undefined);
  check('phase 3: teams race each other in practice, race statistics recorded; settings change mid-run, checked and kept',
    phases === '2 3' && rivalsOk && raceRows && noRaceBefore && made.length === 3 && lrOk && fixedRefused && unknownRefused && kept
      && fresh.teams === 4 && fresh.preseason.raceShare === 1 && allSet && etaOk,
    `${P.TRAINING_PARAMS.length} settings; race row ${JSON.stringify(h[1].teams[0].race)}`);
}

// 17. the season: readiness, end of the pre-season, a weekend's practice, qualifying and two races (race 2 from
// race 1's result with the top places reversed), standings that count only races seen, saving mid-weekend,
// old runs loading as a season; a race replayed step by step in a page gives exactly the worker's result
{
  const {TeamTrainer, teamsConfig, runTeamJob} = await load('rl/teams.js');
  const W = await load('rl/weekend.js'), {Season} = await load('rl/season.js');
  const run = j => j.kind === 'race' ? {kind: 'race', ...W.runRace(j.spec, T.getTrack)} : j.kind === 'qualify' ? {kind: 'qualify', ...W.qualify(j, T.getTrack)} : runTeamJob(j, T.getTrack);
  const trip = o => JSON.parse(JSON.stringify(o, (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v));
  const tt = new TeamTrainer(teamsConfig({teams: 4, envs: 4, steps: 32, seed: 3, evalCap: 20, env: {...teamsConfig().env, episodeTime: 4}}), ['real:monza', 'gen:1001']);
  tt.complete(tt.jobs().map(j => run(trip(j))), 1);
  let se = Season.fromState(trip(tt.state()));
  const oldOk = se.stage === 'preseason' && se.pre.round === 1;
  se.cfg.readyTracks = ['gen:1001']; se.cfg.readyLaps = 1;
  const ready = se.readinessResult(se.readinessJobs().map(j => run(trip(j))));
  se.endPreseason(['gen:1001'], {practiceRounds: 1, qualiLaps: 1, raceLaps: 1, reverseTop: 2});
  let refused = false; try { se.endPreseason(['gen:1001']); } catch { refused = true; }
  const labels = [];
  for (let k = 0; se.stage === 'season' && k < 10; k++) {
    labels.push(se.info().session);
    const nx = se.next(); se.complete(nx.jobs.map(j => run(trip(j))), 1);
    if (k === 1) se = Season.fromState(trip(se.state()));       // saved and loaded after qualifying
  }
  const w = se.weekends[0], r1 = w.race1.result, r2 = w.race2.result;
  const flowOk = labels.join(' ') === 'practice qualifying race1 race2' && se.stage === 'finished' && w.quali.length === 4 && w.quali.every(q => 'base' in q)
    && r1.cars.length === 4 && w.race2.grid.join() === [r1.order[1], r1.order[0], ...r1.order.slice(2)].join();
  const hidden = se.standings().every(s => s.points === 0);
  se.markSeen(0, 'race1');
  const pts = se.standings().reduce((a, s) => a + s.points, 0), want = r1.cars.reduce((a, c) => a + c.points, 0);
  const wins = se.standings().reduce((a, s) => a + s.wins, 0), wantWins = r1.cars.filter(c => c.pos === 1 && c.classified).length;
  // replay: the page steps the same race from its saved spec
  const spec = trip(se.raceSpec(0, 'race1')), rr = new W.RaceRunner(spec, T.getTrack(spec.track));
  while (!rr.step());
  const replayOk = JSON.stringify(rr.result()) === JSON.stringify(r1);
  check('season: readiness, practice, qualifying, two races, reversed grid, hidden results, save mid-weekend; replay = worker result',
    oldOk && refused && Number.isFinite(ready.finishShare) && flowOk && hidden && pts === want && wins === wantWins && replayOk,
    `readiness ${ready.finishShare}; race 1 order ${r1.order.join(',')}, race 2 grid ${w.race2.grid.join(',')}; ${r1.events.length} events`);
}

// 18. a season planned ahead runs from one button: the pre-season trains to its planned end, the readiness
// test races run, and the season starts and runs to the end on its own
{
  const {TeamTrainer, teamsConfig, runTeamJob} = await load('rl/teams.js');
  const W = await load('rl/weekend.js'), {Season} = await load('rl/season.js');
  const run = j => j.kind === 'race' ? {kind: 'race', ...W.runRace(j.spec, T.getTrack)} : j.kind === 'qualify' ? {kind: 'qualify', ...W.qualify(j, T.getTrack)} : runTeamJob(j, T.getTrack);
  const trip = o => JSON.parse(JSON.stringify(o, (k, v) => ArrayBuffer.isView(v) ? Array.from(v) : v));
  const tt = new TeamTrainer(teamsConfig({teams: 3, envs: 4, steps: 32, seed: 5, evalCap: 20, env: {...teamsConfig().env, episodeTime: 4}}), ['gen:1001']);
  let se = new Season(tt);
  se.plan({calendar: ['gen:1001', 'gen:1002'], preseasonRounds: 2, practiceRounds: 1, qualiLaps: 1, raceLaps: 1, readyTracks: ['gen:1001'], readyLaps: 1});
  const kinds = [];
  for (let k = 0; k < 30 && se.stage !== 'finished'; k++) {
    const nx = se.next(); kinds.push(nx.kind); se.complete(nx.jobs.map(j => run(trip(j))), 1);
    if (k === 0) { const eta = se.eta(); kinds.push(eta && eta.total > 0 ? 'eta' : 'noeta'); se = Season.fromState(trip(se.state())); }
  }
  const want = 'round eta round readiness practice qualifying race race practice qualifying race race';
  check('season planned ahead: pre-season to its planned end, readiness, then every weekend, from one button',
    kinds.join(' ') === want && se.readiness && se.base.round === 2 && se.stage === 'finished', kinds.join(' '));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
