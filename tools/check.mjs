// Self-check of the simulation engine (runs in Node, no dependencies):  node tools/check.mjs
// Run before publishing; the GitHub Pages workflow runs it too. Takes about half a minute.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);
const T = await load('tracks.js');
const {Race} = await load('race.js');
const {Autopilot} = await load('bots.js');
const {raceConfig} = await load('config.js');
const B = await load('brain.js');
const {Rng} = await load('rng.js');
const {Breeder, randomGenes, N_GENES} = await load('genetics.js');
const E = await load('evolution.js');

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
  if (!ok) failed++;
};

// 1. real circuits
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'tracks', 'circuits.json'), 'utf8'));
T.setCircuits(data);
const errs = data.circuits.map(c => Math.abs(T.getTrack(`real:${c.id}`).length - c.officialLength) / c.officialLength);
check('real circuits load, lap within 3% of the official length', data.circuits.length >= 10 && errs.every(e => e < 0.03),
  `${data.circuits.length} circuits, worst ${(100 * Math.max(...errs)).toFixed(1)}%`);
check('OpenStreetMap attribution present', /OpenStreetMap contributors/.test(data.attribution));

// 2. the autopilot laps every training track cleanly
const fails = [];
let t0 = performance.now();
for (const key of T.defaultPool()) {
  const tr = T.getTrack(key), race = new Race(tr, 1, 1, raceConfig({nLaps: 2, collisions: false}), {seed: 1});
  const ap = new Autopilot(tr, 1, {centre: true});
  while (!race.step(ap.act(race)));
  if (!race.finished[0]) fails.push(key);
}
check('autopilot laps all training tracks cleanly', !fails.length, fails.length ? 'failed: ' + fails.join(', ') : `${T.defaultPool().length} tracks, ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// 3. determinism: the same race twice gives the same result
const runRace = () => {
  const tr = T.getTrack('gen:1000'), rng = new Rng(9), genes = Array.from({length: 6}, () => randomGenes(rng));
  const race = new Race(tr, 6, 6, raceConfig({nLaps: 1}), {genes, seed: 4});
  const ap = new Autopilot(tr, 6, {seed: 4});
  while (!race.step(ap.act(race)));
  return [race.t, ...race.c.x, ...race.c.y, ...race.penalty];
};
const a = runRace(), b = runRace();
check('races are deterministic', a.every((v, i) => v === b[i]));

// 4. brain: the two network evaluations agree, observations are finite
{
  const tr = T.getTrack('real:monaco'), race = new Race(tr, 4, 4, raceConfig(), {seed: 2});
  const rng = new Rng(1), brains = Array.from({length: 4}, () => B.initParams(rng));
  for (let k = 0; k < 100; k++) race.step(B.act(brains, B.observe(race)));
  const obs = B.observe(race), out = B.act(brains, obs);
  const diff = Math.max(...brains.map((p, i) => {
    const o = B.activations(p, obs.subarray(i * B.OBS_SIZE, (i + 1) * B.OBS_SIZE)).at(-1);
    return Math.max(Math.abs(o[0] - out[2 * i]), Math.abs(o[1] - out[2 * i + 1]));
  }));
  check('brain: observations finite, network evaluations agree', obs.every(Number.isFinite) && diff < 1e-5, `${B.OBS_SIZE} inputs, ${B.N_PARAMS} parameters`);
}

// 5. genetics: children stay in range and record where every gene came from
{
  const rng = new Rng(3), br = new Breeder(B.LAYERS, rng);
  let ok = true;
  for (let k = 0; k < 200; k++) {
    const c = br.child(B.initParams(rng), randomGenes(rng), B.initParams(rng), randomGenes(rng));
    ok &&= c.genes.length === N_GENES && c.genes.every(g => g >= 0 && g <= 1) && c.brain.length === B.N_PARAMS && c.info.source.every(s => s <= 2);
  }
  check('genetics: 200 children valid', ok);
}

// 6. trainer: a tiny population goes through every stage; save/restore is exact
{
  t0 = performance.now();
  const tr = new E.Trainer(E.trainConfig({teams: 2, perTeam: 4, elite: 1, driveTime: 8, stintTime: 8, raceLaps: 1, racesPerGen: 1,
    trialChunk: 4, advancePace: 0, advancePatience: 1, seed: 1}), T.defaultPool());   // pace 0: every stage passes at once
  const stages = [];
  for (let g = 0; g < 4; g++) stages.push(tr.complete(tr.jobs().map(j => E.runJob(structuredClone(j), T.getTrack)), 0).stage);
  const copy = E.Trainer.fromState(structuredClone(tr.state()));
  const same = JSON.stringify(copy.jobs().map(j => [j.idx, j.grid])) === JSON.stringify(tr.jobs().map(j => [j.idx, j.grid]));
  check('trainer: drive -> stint -> race, lineage recorded, save/restore exact',
    stages.join() === 'drive,stint,race,race' && tr.lineage.length === 4 && same, `${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

// 7. stages never end on time alone; damage follows how many cars finish; F1 classification rule
{
  const tr = new E.Trainer(E.trainConfig({teams: 2, perTeam: 4, elite: 1, stallGens: 2}), ['gen:1000']);
  let stalled = 0;
  for (let g = 0; g < 4; g++) {
    const rec = {paceTeamMedian: 0.5};
    tr.stageGen++; tr.maybeAdvance(rec); if (rec.stalled) stalled++;
  }
  tr.stage = 'race'; tr.damage = 0.5;
  const steps = [0.9, 0.9, 0.1, 0.45].map(f => { const rec = {finished: f}; tr.adjustDamage(rec); return tr.damage; });
  check('no forced promotion; stall reported; damage adapts', tr.stage === 'race' && stalled === 2 && steps.join() === '0.55,0.6,0.5,0.5',
    `damage ${steps.join(' -> ')}`);

  const race = new Race(T.getTrack('gen:1000'), 4, 4, raceConfig({nLaps: 1}), {seed: 1});
  race.progress.set([1000, 950, 300, 899]); race.c.dnf.set([0, 1, 0, 0]);
  const cls = race.classification().sort((a, b) => a.position - b.position);
  const summary = cls.map(r => `${r.i}:${r.classified ? 'C' : '-'}${r.points}`).join(' ');
  check('classification: 90% of the leader\'s distance, retired cars can be classified', summary === '0:C25 3:-0 2:-0 1:C18', summary);
}

// 9. stage 1 has no damage (a wall hit only slows the car); stagnant teams get larger mutations
{
  const tr = T.getTrack('real:monza'), cfg = E.trainConfig();
  const flatOut = rc => {
    const race = new Race(tr, 1, 1, rc, {seed: 1});
    const out = Float32Array.from([0, 1]);                 // no steering, full throttle: into the first chicane's wall
    let maxSpeed = 0;
    while (!race.step(out)) maxSpeed = Math.max(maxSpeed, race.c.speed(0));
    return {dnf: race.c.dnf[0], maxSpeed: maxSpeed * 3.6, impact: race.c.wallImpact[0]};
  };
  const drive = flatOut(E.stageRaceConfig('drive', cfg)), full = flatOut(raceConfig({mode: 'time', timeLimit: 75, collisions: false}));
  const tt = new E.Trainer(E.trainConfig({teams: 2, perTeam: 4, elite: 1, boostAfter: 2}), ['gen:1000']);
  const scales = [];
  for (let g = 0; g < 6; g++) { tt.trackStagnation([g === 5 ? 1 : 0.5, 0.5], 'gen:1000', {}); scales.push(tt.boost(0)); }
  const br = new Breeder(B.LAYERS, new Rng(4)), p0 = B.initParams(new Rng(5)), g0 = randomGenes(new Rng(6));
  const spread = sc => { const ch = br.child(p0, g0, null, null, sc).brain; return Math.sqrt(ch.reduce((s, v, k) => s + (v - p0[k]) ** 2, 0) / ch.length); };
  check('stage 1: wall hits do not retire the car but cost pace; full damage retires it', !drive.dnf && full.dnf === 1 && drive.impact * cfg.wallPenalty > 0.1,
    `hit at up to ${drive.maxSpeed.toFixed(0)} km/h, wall impact ${drive.impact.toFixed(0)} m/s = -${(100 * drive.impact * cfg.wallPenalty).toFixed(0)}% pace`);
  const fb = new E.Trainer(E.trainConfig({teams: 2, perTeam: 4, elite: 1}), ['gen:1000']);
  fb.setStage('stint');
  let fell = null;
  for (let g = 0; g < 20 && !fell; g++) { const r = {paceTeamMedian: 0.1}; fb.stageGen++; fb.maybeAdvance(r); if (r.fellBack) fell = g + 1; }
  check('stage 2 falls back to stage 1 after 20 low generations', fell === 20 && fb.stage === 'drive', `after ${fell} generations`);
  check('stagnant team: mutation x2 (at most) after 2 gens without improving, x1 again on improving; boosted children never get the big mutation',
    scales.join() === '1,1,2,2,2,1' && spread(2) > 1.5 * spread(1) && Array.from({length: 40}, () => br.child(p0, g0, null, null, 2).info.sigma).every(s => s === 0.06),
    `scales ${scales.join(' ')}`);
  // champion sharing: team 0 holds a much better driver (tested before); teams far behind get a copy
  const cs = new E.Trainer(E.trainConfig({teams: 3, perTeam: 6, elite: 1, championEvery: 1}), ['gen:1000']);
  cs.gen = 1; cs.born.fill(0);
  const fit = new Float64Array(18).fill(0.2); fit[2] = 0.9; fit[12] = 0.8;          // team 2 is close enough
  const champId = cs.ids[2], champBrain = cs.brains[2], shared = cs.evolve(fit);
  const copied = shared?.to.join() === '1' && cs.brains[1 * 6 + 4] === champBrain && cs.parents[1 * 6 + 4][0] === champId && cs.parents[2 * 6 + 4][0] !== champId;
  check('champion sharing: an exact copy of the champion goes to teams far behind only', copied,
    `copied to team(s) ${shared?.to.join(',')}`);
}

// 10. trials start at rotating points of the lap; races on the real line
{
  const tr = T.getTrack('real:monza'), cfg = E.trainConfig(), rc = E.stageRaceConfig('drive', cfg);
  const half = new Race(tr, 1, 1, rc, {startFrac: 0.5});
  const placed = Math.abs(half.startAt - tr.length / 2) < 1 && half.progress[0] === -12;
  const refs = [0, 0.5].map(f => E.reference(tr, rc, f));
  const tt = new E.Trainer(E.trainConfig({teams: 2, perTeam: 4, elite: 1}), ['real:monza']);
  const starts = new Set(Array.from({length: 4}, (_, g) => tt.trialStarts(g)).flat());
  const g0jobs = tt.jobs(), trialJob = g0jobs[0];
  tt.stage = 'race';
  const raceJob = tt.jobs()[0], res = E.runJob(structuredClone({...trialJob, idx: trialJob.idx.slice(0, 2), brains: trialJob.brains.slice(0, 2), genes: trialJob.genes.slice(0, 2)}), T.getTrack);
  check('trials run from 2 opposite points per generation (all 8 within 4 gens), races on the start line',
    placed && starts.size === 8 && tt.trialStarts(1).join() === '0.125,0.625' && g0jobs.map(j => j.startFrac).join() === '0,0.5' && raceJob.startFrac === undefined && Number.isFinite(res.ref) && res.startAt === 0,
    `autopilot covers ${refs.map(r => (r / 1000).toFixed(2)).join(' / ')} km from 0 / 50% of Monza`);
}

// 11. corner inputs (old brains unchanged) and the imitation start
{
  const {Rng: R2} = await load('rng.js');
  const I = await load('imitate.js');
  const fresh = B.initParams(new R2(9));
  const oldSize = fresh.length - B.CORNER_WINDOWS.length * B.HIDDEN[0];
  const old = new Float32Array(oldSize); old.set(fresh.subarray(0, oldSize));   // a brain shaped like before
  const ex = B.expandBrain(old);
  // the expanded brain ignores the corner inputs: same output whatever they are
  const obs = Float32Array.from({length: B.OBS_SIZE}, (_, k) => Math.sin(k)), obs2 = Float32Array.from(obs);
  obs2.fill(2.5, B.OBS_SIZE_V1);
  const a1 = Float32Array.from(B.act([ex], obs)), a2 = Float32Array.from(B.act([ex], obs2));
  const same = ex.length === B.N_PARAMS && a1[0] === a2[0] && a1[1] === a2[1] && B.expandBrain(fresh) === fresh;
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'brains', 'imitation.json'), 'utf8'));
  const seeds = I.unpackBrains(file.brains);
  const tr = T.getTrack('real:monza'), paces = I.benchmark(seeds[0], [tr]);
  const tt = new E.Trainer(E.trainConfig({teams: 3, perTeam: 4, elite: 1}), ['real:monza'], seeds);
  const seeded = tt.cfg.start === 'imitation' && tt.brains[0].every((v, k) => v === seeds[0][k]) && tt.brains[4].every((v, k) => v === seeds[1][k]) && tt.brains[1].some((v, k) => v !== seeds[0][k]);
  check('old brains ignore the new corner inputs; imitation brains load, seed the teams and drive', same && file.nParams === B.N_PARAMS && seeds.length >= 10 && seeded && Math.min(...paces) > 0.8,
    `best copy on Monza from 4 starts: ${paces.map(p => (100 * p).toFixed(0) + '%').join(' ')}`);
}

// 12. runs from autopilot copies: Practice -> Race; race-stage time trials; track records
{
  const I = await load('imitate.js'), PR = await load('progress.js');
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'brains', 'imitation.json'), 'utf8'));
  const tt = new E.Trainer(E.trainConfig({teams: 2, perTeam: 4, elite: 1}), ['real:monza'], I.unpackBrains(file.brains));
  const startsIn = tt.stage, two = tt.stages().join('>');
  const step = v => { const r = {paceTeamMedian: v}; tt.stageGen++; tt.maybeAdvance(r); return r; };
  for (let g = 0; g < 25; g++) step(0.1);                                   // no fall-back: there is no drive stage
  const stayed = tt.stage === 'stint';
  [0.88, 0.91, 0.91, 0.91].forEach(step);                                    // 88% is not enough, 90% three times is
  const passed = tt.stage === 'race';
  const kinds = Array.from({length: 8}, (_, k) => { tt.stageGen = k; return tt.genKind(); }).join();
  tt.stageGen = 3; tt.damage = 0.5;
  const jobs = tt.jobs(), rec = tt.complete(jobs.map(j => E.runJob(j, T.getTrack)));
  const ok = startsIn === 'stint' && two === 'stint>race' && stayed && passed && kinds === 'race,race,race,drive,race,race,race,drive'
    && jobs.every(j => j.kind === 'trial') && rec.trial === 'drive' && tt.damage === 0.5 && tt.paceRecords['real:monza'] === +rec.paceBest.toFixed(3);
  const st = PR.status(tt), tl = PR.tiles(tt), dg = PR.diagnostics(tt, k => k);
  check('autopilot-copy runs: Practice (90%) then Race; every 4th race generation is a time trial; track records kept',
    ok && st.steps.length === 2 && tl.some(t => t.k === 'Autopilot beaten on') && dg.includes('track records'),
    `${two}, kinds ${kinds}, Monza record ${(100 * tt.paceRecords['real:monza']).toFixed(0)}%`);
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
}

// 8. the plain-language progress readout: status, timeline and a bounded diagnostics summary
{
  const P = await load('progress.js');
  const tr = new E.Trainer(E.trainConfig({teams: 2, perTeam: 4, elite: 1}), T.defaultPool());
  const fresh = P.status(tr);
  // a long fake history: 200 drive generations, 120 stint, 80 race
  const rec = (gen, stage, k) => stage === 'race'
    ? {gen, stage, track: 'gen:1000', best: 20, median: 5, seconds: 9, finished: 0.2 + 0.005 * k, dnf: 0.7, penalties: 6, stops: 1, damage: 0.5, setup: {wing_front: {mean: 0.5}}}
    : {gen, stage, track: 'real:monza', best: 0.8, median: 0.5, seconds: 2, paceBest: 0.5 + k / 400, paceTeamMedian: 0.3 + k / 500, crashed: 0.4, setup: {wing_front: {mean: 0.5}}};
  for (let g = 0; g < 400; g++) {
    const stage = g < 200 ? 'drive' : g < 320 ? 'stint' : 'race', r = rec(g, stage, g < 200 ? g : g < 320 ? g - 200 : g - 320);
    if (g === 199) r.advanced = 'stint'; if (g === 319) r.advanced = 'race'; if (g === 99) r.stalled = 100;
    tr.history.push(r);
  }
  tr.gen = 400; tr.stage = 'race'; tr.damage = 0.5;
  const st = P.status(tr), tl = P.timeline(tr, k => k), text = P.diagnostics(tr, k => k);
  const tokens = Math.round(text.length / 4);
  check('progress readout: status, stepper, timeline, bounded diagnostics',
    /new run/i.test(fresh.headline) && st.steps.map(s => s.state).join() === 'done,done,current' && /passed at generation 199/.test(st.steps[0].note)
      && tl.some(e => /stage 3/.test(e.text)) && tl.some(e => /Still learning/.test(e.text)) && tokens < 3500 && /stage history: drive 0-199, stint 200-319, race 320-399/.test(text),
    `${st.trend.label}; diagnostics ${text.split('\n').length} lines, ~${tokens} tokens for 400 generations`);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
