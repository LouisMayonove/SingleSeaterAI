// How fast this device trains, for the start screen's time estimates: a small training round, repeated until the
// browser has compiled it (under a second on a computer). Posts the best time in ms.
import {PPO} from './rl/ppo.js';
import {DriveEnv} from './rl/env.js';
import {trainRound} from './rl/rollout.js';
import {teamsConfig} from './rl/teams.js';
import {OBS_SIZE, N_ACT} from './brain.js';
import {getTrack} from './tracks.js';
import {Rng} from './rng.js';

const app = teamsConfig({seed: 1}), rng = new Rng(1), ppo = new PPO(OBS_SIZE, N_ACT, app.ppo, 1), track = getTrack('gen:1000');
const envs = Array.from({length: 8}, () => new DriveEnv([track], rng, app.env));
let best = Infinity;
for (let k = 0, t0 = performance.now(); k < 25 && (k < 6 || performance.now() - t0 < 1200); k++) {
  const t = performance.now(); trainRound(ppo, envs, 128); best = Math.min(best, performance.now() - t);
}
self.postMessage(best);
