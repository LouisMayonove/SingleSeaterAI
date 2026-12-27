// How the game trains a driver: the settings validated in docs/engine-plan.md. Used on top of the app's (teamsConfig).

import {lessons} from './rl/rollout.js';

export const GAME_PPO = Object.freeze({gamma: 0.99, muBound: 0.2});         // on drag strips alone: gamma 0.98
export const GAME_ENV = Object.freeze({rescueCost: 10, allInputs: true});   // with race: GAME_RACE
export const FAST_BENDS_ENV = Object.freeze({...GAME_ENV, rescueCost: 30}); // on bend, kinks and oval: a rescue is worth it to a driver there at 10; 30 elsewhere makes drivers slow
// the full car on real circuits: 400 updates without damage, then this with damage 1 (else it learns to lean on the walls)
export const WALLS_ENV = Object.freeze({...GAME_ENV, wallCost: 1, damage: 1});
// practice in races against copies of the driver and older ones (PackEnv), once it can lap: half the practice cars
export const RACE_PRACTICE = Object.freeze({envShare: 0.5, cars: 4, contactCost: 1, contactFaultOnly: true, stopCost: 10});

// Changes a trained driver after a purchase. inputs: every input it owns now; hidden: its network's layers; envs: its
// practice cars (DriveEnv), already with the new car. A larger network is taught to copy the old one (some seconds of
// work: call it in a worker); new sensors come with more exploration; a car part only needs the input scaling to follow.
export function buy(ppo, envs, {inputs = ppo.inputs, hidden = ppo.cfg.hidden} = {}) {
  const sensors = inputs.some(l => !ppo.inputs.includes(l)), size = hidden.join() !== ppo.cfg.hidden.join();
  ppo.upgrade({inputs, relearnScale: 50000, ...(sensors ? {explore: -0.9} : {})});
  if (size) ppo.copyInto(hidden, lessons(ppo, envs));
  return ppo;
}
