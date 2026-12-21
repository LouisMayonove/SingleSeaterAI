// Guide page: the glossary, a line per term with a link to its page.
import {link} from '../guide.js';

const TERMS = [
  ['Advantage', 'How much better a decision turned out than the critic expected. Training makes good-advantage decisions more likely.', 'learning'],
  ['Classified', 'A car that covered at least 90% of the winner\'s distance. Only classified cars score points.', 'weekend'],
  ['Compound', 'The tyre type: soft (most grip, wears fastest), medium, hard.', 'tyres'],
  ['Critic', 'A second network that predicts how much reward to expect from a situation. It judges the driver\'s decisions.', 'learning'],
  ['Dirty air', 'Turbulent air behind another car: less downforce, so less grip in corners, and hotter tyres.', 'air'],
  ['Downforce', 'The wings and floor pressing the car down. It grows with the square of the speed and gives grip in fast corners.', 'car'],
  ['Drag', 'Air resistance. It limits top speed; more wing means more drag.', 'car'],
  ['Episode', 'One practice run of a car in a training round: up to 40 s, or until it crashes out.', 'rounds'],
  ['Exploration', 'The randomness around a driver\'s decisions during practice, so it keeps trying variations.', 'learning'],
  ['Ghost', 'In the sandbox, the same driver in the unchanged car, which cannot be touched.', 'sandbox'],
  ['Input', 'One of the 105 numbers a driver is given about its car and surroundings.', 'sensing'],
  ['Network', 'The driver: 105 inputs, two layers of 32 neurons, two outputs (steering and pedal).', 'network'],
  ['Personality', 'A team\'s style, measured by putting every network in the same situations.', 'personality'],
  ['PPO', 'Proximal policy optimisation, the learning method: small, careful updates from the round\'s driving.', 'learning'],
  ['Practice race', 'From the last phase of the pre-season, practice against the other teams\' drivers, with contact.', 'practice-races'],
  ['Pre-season', 'The long training before the first weekend, in three phases.', 'preseason'],
  ['Profiling', 'The tests between the pre-season and the first weekend that describe each driver.', 'profiling'],
  ['Puncture', 'A tyre broken by a hit: 60% less grip on that axle until the car pits.', 'damage'],
  ['Reward', 'The score of each moment of driving: mostly metres of progress, minus the cost of hitting walls.', 'rewards'],
  ['Round', 'One training cycle: drive, learn, then a timed run.', 'rounds'],
  ['Setup', 'A team\'s car settings, drawn at random and kept: wing angles, brake bias, suspension balance, camber.', 'car'],
  ['Slip angle', 'The angle between where a tyre points and where it goes. A little slip gives the most grip.', 'tyres'],
  ['Slipstream', 'The low-drag air close behind another car: faster on the straights.', 'air'],
  ['Stewards', 'They judge collisions and add 5 or 10 s to the car at fault.', 'collisions'],
  ['Timed run', 'Each round\'s test: the driver alone, without randomness, from the start line, for up to two laps.', 'rounds'],
  ['Track record', 'A team\'s best lap on a circuit in the pre-season\'s timed runs.', 'rounds'],
  ['Wear', 'How used a tyre is. Grip falls slowly, then fast past 70%.', 'tyres'],
];

export const pages = {
  glossary(el) {
    el.innerHTML = `<dl class="gd-gloss">${TERMS.map(([t, d, p]) => `<div><dt>${t}</dt><dd>${d} ${link(p, 'More')}</dd></div>`).join('')}</dl>`;
  },
};
