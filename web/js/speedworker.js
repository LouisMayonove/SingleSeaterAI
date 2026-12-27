// Worker of speed.html: trains a small driver as the game would and reports the time per learning update.
import {GAME_RACE} from './config.js';
import {carFor, evenCar, inputsFor} from './parts.js';
import {getTrack} from './tracks.js';
import {N_ACT} from './brain.js';
import {PPO} from './rl/ppo.js';
import {teamsConfig} from './rl/teams.js';
import {DriveEnv} from './rl/env.js';
import {trainRound} from './rl/rollout.js';
import {Rng} from './rng.js';

const LEVELS = {small: [['basic', 'road'], [8], 1], medium: [['basic', 'road', 'balance'], [16], 2], full: [['basic', 'road', 'balance', 'far', 'condition'], [32, 32], 5]};
self.onmessage = ({data: {level, updates, seed}}) => {
  try {
    const [packs, hidden, car] = LEVELS[level], app = teamsConfig(), rng = new Rng(seed);
    const ppo = new PPO(0, N_ACT, {...app.ppo, hidden, vfHidden: [32, 32], inputs: inputsFor(packs)}, seed);
    const tracks = ['square', 'esses', 'club'].map(k => getTrack('game:' + k)), env = {...app.env, race: GAME_RACE, allInputs: true};
    const envs = Array.from({length: app.envs}, () => new DriveEnv(tracks, rng, env, null, carFor(evenCar(car)))), ms = [];
    for (let k = 0; k <= updates; k++) { const t = performance.now(); trainRound(ppo, envs, app.steps); if (k) ms.push(performance.now() - t); }   // the first one warms the code up
    let h = 2166136261; for (const b of new Uint8Array(ppo.pi.p.buffer)) h = Math.imul(h ^ b, 16777619) >>> 0;   // the same on two browsers only if their maths is
    self.postMessage({ms: ms.reduce((a, b) => a + b, 0) / ms.length, hash: h.toString(16)});
  } catch (e) { self.postMessage({error: String(e?.stack || e)}); }
};
