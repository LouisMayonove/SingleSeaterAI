// Speed benchmark of a training round, and a fingerprint of its results, to check that a speed-up changes nothing.
// From a saved run (the app's season file), `rounds` rounds of the first `teams` teams, in this one process (one core).
// Prints per team and round where the time went (warm-up, driving, learning, timed run, ms) and one hash of
// every team's networks, optimiser state and timed-run results: equal hashes = bit-for-bit the same training.
//
//   node experiments/bench.mjs '{"rounds":2,"teams":3}'

import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {T, load, readRun} from './common.mjs';

const args = {rounds: 2, teams: 3, start: path.join(os.homedir(), 'Downloads', 'singleseater-s1-round5769.json.gz'), env: {}, ...JSON.parse(process.argv[2] || '{}')};

const {TeamTrainer, runTeamJob} = await load('rl/teams.js');
const s = readRun(args.start);
const tt = TeamTrainer.fromState(s.pre ?? s);
Object.assign(tt.cfg.env, args.env);
Object.assign(tt.cfg, args.cfg || {});

const hash = crypto.createHash('sha256'), tot = {warm: 0, drive: 0, learn: 0, eval: 0};
const feed = a => hash.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
const start = performance.now();
for (let r = 0; r < args.rounds; r++) {
  const jobs = tt.jobs().slice(0, args.teams);
  for (const j of jobs) {
    const res = runTeamJob(structuredClone(j), T.getTrack), m = res.train.ms ?? {}, st = res.ppo;   // ms: missing in code before bench.mjs
    const row = {warm: m.warm, drive: res.train.msDrive, learn: res.train.msLearn, eval: m.eval};
    for (const k in tot) tot[k] += row[k];
    console.log(`round ${tt.round} team ${j.team}: ${JSON.stringify(row)} laps ${JSON.stringify(res.eval.laps)} dist ${res.eval.dist}`);
    for (const a of [st.pi, st.vf, st.logStd, st.norm.mean, st.norm.var, st.optPi.m, st.optPi.v, st.optV.m, st.optV.v]) feed(a);
    hash.update(JSON.stringify(res.eval));
    tt.teams[j.team].ppo = (await load('rl/ppo.js')).PPO.fromState(st);   // carry the team on, as complete() does
  }
  tt.round++;
}
console.log(`total ms ${JSON.stringify(tot)}, wall ${Math.round(performance.now() - start)}`);
console.log(`hash ${hash.digest('hex').slice(0, 16)}`);
