// Plain-language reading of a training run: where it is, whether it is improving, what happened when,
// and a compact text summary to paste into an AI assistant for diagnostics. Pure functions of the
// trainer's saved history, so everything here survives a page reload.

import {TEAMS} from './config.js';
import {OBS_SIZE} from './brain.js';

const pct = v => Number.isFinite(v) ? (v * 100).toFixed(0) + '%' : '–';
const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN;

export const STAGE_INFO = {
  drive: {n: 1, name: 'Learn to drive', short: 'drive',
    what: 'Every car alone on track for 75 s, from two opposite points of the lap that change every generation (cars are ghosts, no tyre wear, walls only cost speed). Drivers learn to go fast and to brake for corners.',
    pass: c => `Moves on when the median team's best driver reaches ${pct(c.advancePace)} of the autopilot's pace, ${c.advancePatience} generations in a row.`},
  stint: {n: 2, name: 'Look after the tyres', short: 'stint',
    what: 'Longer 200 s runs, alone, with tyre wear and 25% damage. Drivers that slide too much lose grip as their tyres wear out.',
    pass: c => `Moves on at the same target: ${pct(c.advancePace)} of autopilot pace, ${c.advancePatience} generations in a row. Goes back to stage 1 if it stays below ${pct((c.fallBackShare ?? 0.5) * c.advancePace)} for ${c.fallBackGens ?? 20} generations.`},
  race: {n: 3, name: 'Race', short: 'race',
    what: 'Two 3-lap races per generation with 2 drivers of every team: overtaking, collisions, damage, penalties, pit stops. Every 4th generation is a 75 s time trial instead, so raw pace keeps improving.',
    pass: () => 'Final stage: training carries on for as long as you let it. Goal: beat the autopilot on every track (see track records).'},
};
// Runs that start from autopilot copies have two stages: Practice (the stint stage) and Race.
const PRACTICE = {
  stint: {n: 1, name: 'Practice', short: 'practice',
    what: 'Alone on track for 200 s with tyre wear and 25% damage, from two start points that move every generation. The drivers already copy the autopilot; here they learn to look after tyres and car, and to drive every track.',
    pass: c => `Moves on when the median team's best driver reaches ${pct(c.practicePace ?? 0.9)} of the autopilot's pace, ${c.advancePatience} generations in a row.`},
  race: {...STAGE_INFO.race, n: 2},
};
// What a stage is called and how it passes, for this run.
export function stageInfo(trainer, s) {
  return (trainer.cfg.start === 'imitation' && PRACTICE[s]) || STAGE_INFO[s];
}
const isRace = r => r.stage === 'race' && !r.trial;

// key number of a generation record for its stage (what "progress" means there)
export const keyMetric = r => r.paceTeamMedian !== undefined ? r.paceTeamMedian : r.finished;

// Compare the latest window of the current stage with the one before. Windows cover a whole track
// rotation where possible, because every generation runs on a different track.
export function trend(trainer) {
  const h = trainer.history.filter(r => r.stage === trainer.stage && !r.trial);
  const w = Math.max(5, Math.min(16, trainer.pool.length));
  if (h.length < 2 * w) return {label: 'Too early to tell', cls: 'neutral', text: `Needs ${2 * w} generations in this stage to compare (${h.length} so far).`, w};
  const now = mean(h.slice(-w).map(keyMetric)), before = mean(h.slice(-2 * w, -w).map(keyMetric));
  const d = now - before, what = trainer.stage === 'race' ? 'finishing share' : 'team median pace';
  const text = `Average ${what} over the last ${w} generations: ${pct(now)} (was ${pct(before)}).`;
  if (d > 0.02) return {label: 'Improving', cls: 'good', text, d, w};
  if (d < -0.02) return {label: 'Getting worse', cls: 'bad', text, d, w};
  return {label: 'Flat', cls: 'warn', text, d, w};
}

// Everything the status panel shows.
export function status(trainer) {
  const c = trainer.cfg, h = trainer.history, stage = trainer.stage, info = stageInfo(trainer, stage), ST = trainer.stages();
  const target = trainer.target(), nSt = ST.length;
  // in the race stage the panel reads the last race (time trials in between have their own tile)
  const last = stage === 'race' ? [...h].reverse().find(isRace) ?? h[h.length - 1] : h[h.length - 1];
  const since = h.filter(r => r.stage === stage).length;
  const steps = ST.map(s => {
    const next = ST[ST.indexOf(s) + 1], passed = next && h.find(r => r.advanced === next);
    const started = h.find(r => r.stage === s);
    return {stage: s, ...stageInfo(trainer, s), state: s === stage ? 'current' : ST.indexOf(s) < ST.indexOf(stage) ? 'done' : 'next',
      note: passed ? `passed at generation ${passed.gen}` : started ? `since generation ${started.gen}` : ''};
  });
  const tr = trend(trainer);
  let headline, meter = null;
  if (!last) headline = c.start === 'imitation'
    ? 'A new run: 200 drivers whose brains copy the autopilot (each team from its own copy), with random car setups. Press Start training: they can already drive, a little cautiously, and evolution makes them faster.'
    : 'A new run: 200 drivers with random brains and random car setups. Press Start training: the first generations will mostly crash or crawl, that is expected.';
  else if (stage !== 'race') {
    const need = c.advancePatience - trainer.goodStreak;
    headline = `Stage ${info.n} of ${nSt}, ${info.name.toLowerCase()} (${since} generation${since === 1 ? '' : 's'} so far). The median team's best driver covers ${pct(last.paceTeamMedian)} of the autopilot's distance; `
      + (last.paceTeamMedian >= target ? `that is above the ${pct(target)} target: ${need} more generation${need === 1 ? '' : 's'} like this and it moves on.`
        : `it needs ${pct(target)} for ${c.advancePatience} generations in a row to move on.`);
    if (stage === 'stint' && trainer.lowStreak) headline += ` Below ${pct((c.fallBackShare ?? 0.5) * c.advancePace)} for ${trainer.lowStreak} generation${trainer.lowStreak === 1 ? '' : 's'} in a row: at ${c.fallBackGens ?? 20} it goes back to stage 1.`;
    meter = {label: 'Team median pace vs target', value: last.paceTeamMedian, target, max: Math.max(1.1, last.paceTeamMedian + 0.05),
      streak: trainer.goodStreak, patience: c.advancePatience};
  } else if (!isRace(last)) {
    headline = `Stage ${nSt} of ${nSt}, racing: just started, the first races are next. Damage starts at ${pct(trainer.damage)} and rises as long as at least ${pct(c.finishUp)} of cars finish.`;
  } else {
    headline = `Stage ${nSt} of ${nSt}, racing (${since} generation${since === 1 ? '' : 's'} so far). Last generation ${pct(last.finished)} of cars finished and ${pct(last.dnf)} retired; damage is at ${pct(trainer.damage)}. `
      + (trainer.damage >= 1 && last.finished >= c.finishUp ? 'Full damage and most cars finishing: the drivers are racing properly.'
        : last.finished < c.finishDown ? `Fewer than ${pct(c.finishDown)} finishing, so damage is being lowered until they learn to survive.`
        : `Damage rises to 100% as long as at least ${pct(c.finishUp)} of cars finish.`);
    meter = {label: 'Cars finishing', value: last.finished, target: c.finishUp, max: 1, damage: trainer.damage};
  }
  const warnings = [];
  if (stage !== 'race' && since >= (c.stallGens || 100) && tr.cls !== 'good')
    warnings.push(`This stage has run ${since} generations without passing and is not clearly improving. Training can carry on, but if the pace chart stays flat, a new run may do better.`);
  if (last?.boosted) warnings.push(`${last.boosted} of ${c.teams} team${last.boosted === 1 ? ' has' : 's have'} not beaten ${last.boosted === 1 ? 'its' : 'their'} best for ${c.boostAfter}+ generations, so half of their children get mutations ${c.boostMax ?? 2}× larger to search further (the other half keep fine-tuning). This switches off as soon as a team improves.`);
  if (stage === 'race' && last && isRace(last) && last.dnf > 0.8) warnings.push('Most cars are retiring. Damage is lowered automatically; if this lasts, the drivers may have reached racing without being able to drive (runs saved before the fixes of December 2026 could do that).');
  return {stage, info, steps, headline, meter, trend: tr, warnings, since};
}

// The numbers shown under the status panel, each with what it means.
export function tiles(trainer) {
  const h = trainer.history, c = trainer.cfg, race = trainer.stage === 'race';
  const last = race ? [...h].reverse().find(isRace) ?? h[h.length - 1] : h[h.length - 1];
  const t = [{k: 'Generation', v: trainer.gen, d: `Each generation every driver is tested; the best ${c.elite} of each team survive and the other ${c.perTeam - c.elite} are replaced by their children.`}];
  if (!last) return t;
  if (last.paceTeamMedian !== undefined) t.push(
    {k: 'Team median pace', v: pct(last.paceTeamMedian), d: `Take each team's best driver, then the middle one of those 10: how far it got compared with the hand-written autopilot (100%), minus the wall penalty. Target ${pct(trainer.target())}.`, key: true},
    {k: 'Best driver pace', v: pct(last.paceBest), d: 'The single best driver this generation. Above 100% means faster than the autopilot.'},
    ...(last.wallImpact !== undefined ? [{k: 'Wall impact per car', v: `${last.wallImpact.toFixed(0)} m/s`, d: `How hard cars hit the walls in total, on average. Each m/s costs ${((c.wallPenalty ?? 0.002) * 100).toFixed(1)} points of pace, so the walls can't be used as brakes. Clean driving: under 10.`}] : []),
    {k: 'Stopped early', v: pct(last.crashed + (last.stuck ?? 0)), d: `Share of all cars that did not last the whole trial: stopped for making no progress${last.stage === 'drive' ? '' : ' or crashed out'}. Should fall as they learn.`});
  else t.push(
    {k: 'Cars finishing', v: pct(last.finished), d: `Share of cars that completed the race distance. At ${pct(c.finishUp)} or more, damage goes up.`, key: true},
    {k: 'Retired', v: pct(last.dnf), d: 'Crashed out, too damaged to continue, or stuck.'},
    {k: 'Penalties per race', v: last.penalties.toFixed(1), d: 'Time penalties for causing collisions, all cars of a race together. Lower means cleaner racing.'},
    {k: 'Damage now', v: pct(trainer.damage), d: 'How much collisions hurt in the next races (100% = full). It follows how many cars finish.'});
  const trial = race ? [...h].reverse().find(r => r.trial) : null;
  if (trial) t.push({k: 'Last pace trial', v: pct(trial.paceBest), d: `Generation ${trial.gen}, ${trial.track}: the best driver's pace in the time trial that runs every ${c.raceTrialEvery} generations (team median ${pct(trial.paceTeamMedian)}).`});
  const recs = Object.entries(trainer.paceRecords || {}).sort((a, b) => b[1] - a[1]);
  if (recs.length) {
    const beaten = recs.filter(([, v]) => v >= 1).length;
    t.push({k: 'Autopilot beaten on', v: `${beaten} of ${recs.length} tracks`, d: `Track records, the best single-driver pace ever (100% = the autopilot, which uses 78% of the car's grip, so it can be beaten): ${recs.map(([k, v]) => `${k.replace(/^real:/, '').replace(/^gen:/, 'gen ')} ${pct(v)}`).join(', ')}.`});
  }
  t.push({k: 'Generation time', v: last.seconds < 60 ? `${last.seconds.toFixed(1)} s` : `${(last.seconds / 60).toFixed(1)} min`, d: 'How long the last generation took on this computer. More threads make it faster.'});
  return t;
}

// Milestones from the history (newest first). With every = true, one line per generation as well.
export function timeline(trainer, trackName, every = false) {
  const out = [], c = trainer.cfg;
  let best = -Infinity, bestFin = -Infinity, lastDir = 0, boosted = 0;
  for (const r of trainer.history) {
    if (every) out.push({gen: r.gen, cls: 'gen', text: genLine(r, trackName)});
    if (r.gen === 0) out.push({gen: 0, cls: 'stage', text: c.start === 'imitation'
      ? 'Run started: each team\'s brains copy the autopilot (trained by imitation); car setups and strategies are random.'
      : 'Run started: every brain, car setup and strategy is random.'});
    const m = r.paceTeamMedian, tgt = c.start === 'imitation' && r.stage === 'stint' ? (c.practicePace ?? 0.9) : c.advancePace;
    if (m !== undefined && !r.trial) {
      if (m >= best + 0.05 || (best === -Infinity && r.gen > 0)) { best = m; out.push({gen: r.gen, cls: 'record', text: `New best team median pace: ${pct(m)} of autopilot pace (target ${pct(tgt)}).`}); }
    } else if (isRace(r) && r.finished >= bestFin + 0.1) {
      bestFin = r.finished; out.push({gen: r.gen, cls: 'record', text: `New best: ${pct(r.finished)} of cars finished a race generation.`});
    }
    if (r.fellBack) out.push({gen: r.gen, cls: 'warn', text: `Back to stage 1: the drivers could not cope with stage 2 (team median under ${pct((c.fallBackShare ?? 0.5) * c.advancePace)} for ${c.fallBackGens ?? 20} generations).`});
    if (r.champion) out.push({gen: r.gen, cls: 'share', text: `Champion shared: ${TEAMS[r.champion.team]?.name ?? 'team ' + r.champion.team}'s best driver copied into ${r.champion.to.length} team${r.champion.to.length === 1 ? '' : 's'} far behind (${r.champion.to.map(t => TEAMS[t]?.name ?? t).join(', ')}). They keep it only if it beats their own drivers.`});
    if (r.advanced) { const si = stageInfo(trainer, r.advanced); out.push({gen: r.gen, cls: 'stage', text: `Passed! Moving on to stage ${si.n}: ${si.name.toLowerCase()}.`}); }
    if (r.record && r.record.prev !== null && (r.record.pace >= r.record.prev + 0.03 || (r.record.prev < 1 && r.record.pace >= 1)))
      out.push({gen: r.gen, cls: 'record', text: `Track record on ${trackName(r.track)}: ${pct(r.record.pace)} of autopilot pace (was ${pct(r.record.prev)})${r.record.prev < 1 && r.record.pace >= 1 ? ', faster than the autopilot' : ''}.`});
    if (r.stalled) out.push({gen: r.gen, cls: 'warn', text: `Still ${r.stage === 'drive' ? 'learning to drive' : c.start === 'imitation' ? 'in practice' : 'learning to manage tyres'} after ${r.stalled} generations (team median ${pct(r.paceTeamMedian)}, target ${pct(tgt)}).`});
    if ((r.boosted ?? 0) > boosted) out.push({gen: r.gen, cls: 'warn', text: `${r.boosted} team${r.boosted === 1 ? '' : 's'} stuck for ${c.boostAfter}+ generations: larger mutations to search further.`});
    else if (boosted > 0 && r.boosted === 0) out.push({gen: r.gen, cls: 'record', text: 'Every team improving again: normal mutation size.'});
    if (r.boosted !== undefined) boosted = r.boosted;
    // damage: report when it turns around, reaches full or hits its floor, not every step
    if (r.damageNext !== undefined) {
      const dir = Math.sign(r.damageNext - r.damage), edge = r.damageNext >= 1 || r.damageNext <= c.damageMin;
      if (dir !== lastDir || edge) out.push({gen: r.gen, cls: dir > 0 ? 'record' : 'warn',
        text: dir > 0 ? (r.damageNext >= 1 ? `Damage reached 100%: ${pct(r.finished)} of cars finishing.` : `${pct(r.finished)} of cars finished: damage rising (now ${pct(r.damageNext)}).`)
          : `Only ${pct(r.finished)} of cars finished: damage lowered to ${pct(r.damageNext)} so the drivers can learn to race.`});
      lastDir = dir;
    }
  }
  return out.reverse();
}

export function genLine(r, trackName) {
  return r.paceBest !== undefined
    ? `${r.trial ? 'race stage, pace trial' : r.stage} · ${trackName(r.track)}${startText(r)} · team median ${pct(r.paceTeamMedian)}, best ${pct(r.paceBest)}, crashed ${pct(r.crashed)}, stopped ${pct(r.stuck)}${r.wallImpact !== undefined ? `, wall impact ${r.wallImpact.toFixed(0)} m/s` : ''}${r.boosted ? `, boosted teams ${r.boosted}` : ''}${r.champion ? `, champion copied to ${r.champion.to.length} teams` : ''}${r.record ? `, track record ${pct(r.record.pace)}` : ''} · ${r.seconds}s`
    : `race · ${trackName(r.track)} · finished ${pct(r.finished)}, retired ${pct(r.dnf)}, penalties/race ${r.penalties.toFixed(1)}, damage ${pct(r.damage)}, best score ${r.best.toFixed(1)} · ${r.seconds}s`;
}

function startText(r) {
  const s = r.starts ?? (r.startAt ? [r.startAt] : []);
  return s.length && s.some(v => v > 0) ? ` from ${s.map(v => (v / 1000).toFixed(1)).join(' & ')} km` : '';
}

// Compact plain-text summary for an AI assistant: settings, stage history, sampled metrics, the last
// generations in full and the milestones. Bounded size (about 2-3k tokens) however long the run is.
export function diagnostics(trainer, trackName) {
  const c = trainer.cfg, h = trainer.history, L = [];
  const f2 = v => Number.isFinite(v) ? v.toFixed(2) : '-';
  L.push(`SingleSeater AI training diagnostics (neuroevolution of F1-style car drivers; app at github.com/LouisMayonove/SingleSeaterAI)`);
  L.push(`now: generation ${trainer.gen}, stage ${trainer.stage}${trainer.stage === 'race' ? `, damage ${f2(trainer.damage)}` : `, pass streak ${trainer.goodStreak}/${c.advancePatience} at target ${trainer.target()}`}`);
  L.push(`setup: ${c.teams} teams x ${c.perTeam} drivers (island model), elite ${c.elite}, tournament ${c.tournament}, crossover ${c.crossover}, migration every ${c.migrationEvery} gens p=${c.migrationProb}`);
  L.push(c.start === 'imitation'
    ? `stages (run started from autopilot copies, no drive stage): stint = practice (${c.stintTime}s solo, wear, damage ${c.stintDamage ?? 0.25}), pass = team-median pace >= ${c.practicePace ?? 0.9} for ${c.advancePatience} gens -> race (${c.racesPerGen}x${c.raceLaps}-lap races, 2 per team per grid); pace = distance / autopilot distance (autopilot uses 78% grip, beatable)`
    : `stages: drive (${c.driveTime}s solo trial, no wear) -> stint (${c.stintTime}s solo, wear) -> race (${c.racesPerGen}x${c.raceLaps}-lap races, 2 per team per grid); pass = team-median pace >= ${c.advancePace} for ${c.advancePatience} gens; pace = distance / autopilot distance (autopilot uses 78% grip, beatable)`);
  L.push(`race stage: every ${c.raceTrialEvery}th generation is a ${c.driveTime}s time trial instead (marked trial), so raw pace stays under selection`);
  L.push(`trials: each generation every driver runs from ${c.startsPerGen || 1} of ${c.startPoints || 8} start points round the lap (evenly spaced, rotating every generation), pace = mean over them; races: real start line; pace compares with the autopilot from the same point`);
  L.push(`trial pace = distance / autopilot distance - ${c.wallPenalty ?? 0.002} per m/s of wall impact (above 2.5 m/s); stint falls back to drive if team median < ${(c.fallBackShare ?? 0.5) * c.advancePace} for ${c.fallBackGens ?? 20} gens; now lowStreak ${trainer.lowStreak ?? 0}`);
  L.push(`damage: drive 0 (walls only slow the car), stint ${c.stintDamage ?? 0.25}, race adaptive; mutation boost x${c.boostMax} on half the children (no large mutation) after ${c.boostAfter} gens without a team improving on that track and start set; weight sigma ${c.genetics?.weightSigma}; migrants lightly mutated`);
  L.push(`champion sharing: every ${c.championEvery} gens, teams whose best < ${c.championShare} x the champion's fitness (best driver tested 2+ gens) get an exact copy of it`);
  L.push(`race score = 4*distance share + 2 if finished + (0.5*cars beaten + F1 points if classified at 90% of leader) - 1.5*penalties; damage starts ${c.damageStart}, +${c.damageStep} if finished>=${c.finishUp}, -${c.damageBackoff} if finished<${c.finishDown}`);
  L.push(`start: ${c.start === 'imitation' ? 'brains pre-trained to imitate the autopilot (one per team, teammates mutated copies)' : 'random brains'}; brain inputs ${OBS_SIZE} incl. tightest-corner-ahead in 4 windows to 275 m`);
  L.push(`tracks: ${c.poolChoice || 'all'} (${trainer.pool.length} in rotation, one per generation)`);
  const spans = [];
  for (const r of h) { const s = spans[spans.length - 1]; if (s && s.stage === r.stage) s.to = r.gen; else spans.push({stage: r.stage, from: r.gen, to: r.gen}); }
  L.push(`stage history: ${spans.map(s => `${s.stage} ${s.from}-${s.to}`).join(', ') || 'none yet'}`);
  for (const s of spans) {
    const rows = h.filter(r => r.gen >= s.from && r.gen <= s.to);
    const step = Math.max(1, Math.ceil(rows.length / 20));
    L.push('');
    if (s.stage !== 'race') {
      L.push(`${s.stage}: every ${step} gen(s), mean over each block; cols gen,medianPace,bestPace,crashed,stoppedNoProgress,meanFitness,boostedTeams,wallImpactPerCar,championCopies`);
      for (let k = 0; k < rows.length; k += step) {
        const b = rows.slice(k, k + step);
        L.push([b[0].gen, f2(mean(b.map(r => r.paceTeamMedian))), f2(mean(b.map(r => r.paceBest))), f2(mean(b.map(r => r.crashed))),
          f2(mean(b.map(r => r.stuck ?? NaN))), f2(mean(b.map(r => r.median))), f2(mean(b.map(r => r.boosted ?? 0))), f2(mean(b.map(r => r.wallImpact ?? NaN))), b.reduce((s, r) => s + (r.champion?.to.length ?? 0), 0)].join(','));
      }
    } else {
      L.push(`race: every ${step} gen(s), mean over each block (races only; trialPace = team-median pace of the time trials in the block); cols gen,finished,retired,penaltiesPerRace,stopsPerCar,damage,bestScore,medianScore,trialPace`);
      for (let k = 0; k < rows.length; k += step) {
        const b = rows.slice(k, k + step), races = b.filter(isRace), trials = b.filter(r => r.trial);
        L.push([b[0].gen, ...['finished', 'dnf', 'penalties', 'stops', 'damage', 'best', 'median'].map(key => f2(mean(races.map(r => r[key])))),
          f2(mean(trials.map(r => r.paceTeamMedian)))].join(','));
      }
    }
  }
  const recs = Object.entries(trainer.paceRecords || {}).sort((a, b) => b[1] - a[1]);
  if (recs.length) L.push('', `track records (best single-driver pace ever, 1 = autopilot): ${recs.map(([k, v]) => `${k} ${f2(v)}`).join(', ')}`);
  L.push('', 'last 8 generations:');
  for (const r of h.slice(-8)) L.push(`${r.gen} ${genLine(r, trackName)}`);
  const last = h[h.length - 1];
  if (last?.setup) L.push('', `setup genes now (population mean, 0-1 scale): ${Object.entries(last.setup).map(([k, v]) => `${k} ${f2(v.mean ?? v)}`).join(', ')}`);
  const ms = timeline(trainer, trackName).filter(e => e.cls !== 'gen' && e.cls !== 'share').reverse();
  const keep = ms.length > 25 ? [...ms.slice(0, 10), {gen: '...', text: `(${ms.length - 20} more)`}, ...ms.slice(-10)] : ms;
  L.push('', 'milestones:', ...keep.map(e => `${e.gen}: ${e.text}`));
  return L.join('\n');
}
