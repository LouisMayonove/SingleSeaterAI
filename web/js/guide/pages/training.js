// Guide pages: how training works (trial and error, rewards, a round, practice races, separate teams).
// Numbers come from the season's own settings when there is one (else the app's defaults), so the text
// follows the settings.
import {link} from '../guide.js';
import {teamsConfig} from '../../rl/teams.js';

const cfgOf = app => app.season?.pre?.cfg ?? teamsConfig({});
const n = v => Number(v).toLocaleString();
const box = html => `<div class="gd-box">${html}</div>`;

export const pages = {
  learning(el) {
    el.innerHTML = `
      <p>The drivers learn by <b>reinforcement learning</b>: they drive, a score called the ${link('rewards', 'reward')} says how
      well each moment went, and the network is nudged towards what scored better. Nobody drives for them and nothing
      shows them a racing line; whatever style they end up with, they found themselves.</p>
      <ol class="gd-steps">
        <li><b>Try.</b> The network's answer is the middle of a range; the steering and pedal actually used are drawn at
          random around it. So the driver keeps trying small variations, and learns to narrow the range where it is sure.</li>
        <li><b>Judge.</b> A second network, the <b>critic</b>, learns to predict how much reward to expect from any situation over
          the next five seconds or so. After driving, every decision is compared with that prediction: did things go better
          or worse than expected?</li>
        <li><b>Nudge.</b> Decisions that went better than expected are made a little more likely, the others less. Each nudge is
          kept small (the method is called PPO, proximal policy optimisation: "proximal" because the driver may not change
          much at once), so one lucky lap cannot undo what it learnt before.</li>
      </ol>
      <p>One ${link('rounds', 'round')} is one try-judge-nudge cycle. Thousands of them make a driver: the first ones barely roll
      forward, after a few hundred they follow the track, laps come later, racing last.</p>
      ${box('Everything runs in plain JavaScript in this page, on the computer\'s processor cores: no server, no library, no graphics card.')}`;
  },

  rewards(el, {app}) {
    const e = cfgOf(app).env, p = cfgOf(app).preseason ?? {};
    el.innerHTML = `
      <p>The reward is the only thing that tells a driver it did well. It is deliberately simple: no target speed, no ideal
      line, no reference driver.</p>
      <table class="tbl gd-tbl">
        <tr><td>Progress along the track</td><td class="num">+${e.progressScale} per metre</td></tr>
        <tr><td>Hitting a wall above 2.5 m/s</td><td class="num">−${e.wallCost} per m/s (−${p.wallCost ?? e.wallCost} once damage is on)</td></tr>
        <tr><td>Each decision spent below ${e.idleSpeed} m/s (${Math.round(e.idleSpeed * 3.6)} km/h)</td><td class="num">−${e.idleCost}</td></tr>
        <tr><td>Changing the steering request</td><td class="num">−${e.steerChangeCost} per unit</td></tr>
        <tr><td>Getting stuck or crashing out</td><td class="num">−${e.stuckCost}</td></tr>
        <tr><td>In ${link('practice-races', 'practice races')}: contact it caused</td><td class="num">−${p.contactCost ?? 1} per m/s</td></tr>
      </table>
      <p>Going fast is never rewarded directly: a faster driver simply covers more metres in the same time. Lap time falls out of that.</p>
      <h3>Try it</h3>
      <div class="gd-calc">
        <label>Metres driven <input type="range" min="0" max="400" value="200" data-k="m"><output></output></label>
        <label>Wall hit at (km/h) <input type="range" min="0" max="120" value="0" data-k="wall"><output></output></label>
        <label>Seconds crawling <input type="range" min="0" max="20" value="0" data-k="slow"><output></output></label>
        <label><input type="checkbox" data-k="stuck"> Ends stuck or crashed</label>
        <p class="gd-calc-out"></p>
      </div>`;
    const calc = el.querySelector('.gd-calc'), wc = p.wallCost ?? e.wallCost;
    const upd = () => {
      const v = k => calc.querySelector(`[data-k=${k}]`), m = +v('m').value, w = +v('wall').value, s = +v('slow').value, st = v('stuck').checked;
      calc.querySelectorAll('label output').forEach((o, i) => { o.textContent = [m + ' m', w + ' km/h', s + ' s'][i]; });
      const parts = [['progress', e.progressScale * m], ['wall', -wc * Math.max(0, w / 3.6 - 2.5)], ['crawling', -e.idleCost * s * 10], ['stuck', st ? -e.stuckCost : 0]];
      const tot = parts.reduce((a, [, x]) => a + x, 0);
      calc.querySelector('.gd-calc-out').innerHTML = `Reward <b>${tot.toFixed(1)}</b> = ${parts.filter(([, x]) => x).map(([k, x]) => `${x > 0 ? '+' : '−'}${Math.abs(x).toFixed(1)} ${k}`).join(' ') || '0'}`;
    };
    calc.addEventListener('input', upd); upd();
  },

  rounds(el, {app}) {
    const c = cfgOf(app), e = c.env;
    const envs = c.envs ?? 32, steps = c.steps ?? 256;
    el.innerHTML = `
      <p>In one round, each team's driver drives ${envs} cars at once, each alone on a random circuit, for ${steps} decisions each
      (${n(envs * steps)} decisions, about ${Math.round(envs * steps * e.repeat / 20 / 60)} minutes of driving). Then it learns from them, then it is timed.</p>
      <dl class="gd-dl">
        <dt>Where the cars start</dt><dd>A quarter on the real start line from standstill. Of the others, ${Math.round(e.rollingShare * 100)}% already
          moving (up to the fastest the car could carry there), anywhere across the track; ${Math.round(e.cornerShare * 100)}% just before one of the
          tightest corners, which a car would otherwise rarely reach. This puts drivers in situations they would only reach
          after learning to drive there.</dd>
        <dt>Episodes</dt><dd>A car is cut off after ${e.episodeTime} s, or when it crashes out, and starts again somewhere else.</dd>
        <dt>Learning</dt><dd>Three passes over the round's driving, in small batches, each change kept small (${link('learning', 'PPO')}).</dd>
        <dt>Timed run</dt><dd>Then the driver drives alone, without any randomness, from the start line of the next circuit in the
          rotation, for up to two laps. How far it gets is its learning curve; its best lap on each circuit is its record there.</dd>
      </dl>
      ${box('Each team trains on its own processor core: with more cores, more teams train at once and rounds go faster.')}`;
  },

  'practice-races'(el, {app}) {
    const p = cfgOf(app).preseason ?? {};
    el.innerHTML = `
      <p>Driving alone teaches a car to go round; it does not teach it that other cars exist. From round ${n(p.racesFrom ?? 3000)} of the
      ${link('preseason', 'pre-season')}, ${Math.round((p.raceShare ?? 0.25) * 100)}% of each team's practice cars race ${p.cars ?? 5} cars at a time
      against the other teams' latest drivers, with contact, ${link('air', 'slipstream and dirty air')} and ${link('damage', 'damage')}.</p>
      <ul class="gd-list">
        <li>Half start on a grid from standstill, the others scattered and moving within ${p.spread ?? 150} m of each other.</li>
        <li>Contact the car caused costs ${p.contactCost ?? 1} per m/s; contact it suffered costs nothing, so it is not taught to be afraid of others.</li>
        <li>${Math.round((p.grassShare ?? 0.4) * 100)}% of starts away from the line begin on the run-off beside a corner, to learn to rejoin.</li>
      </ul>
      <p>The rest of the practice stays alone: racing all the time made drivers slower on their own. Weekend practice is the same
      idea on one circuit, with every car on track.</p>`;
  },

  teams(el) {
    el.innerHTML = `
      <p>Ten teams, each with its own network, its own critic, its own random seeds and its own random car setup (wing angles,
      brake bias, suspension balance, camber). They never share what they learn: every team has to find its own way to be fast.</p>
      <p>That is why they differ. The same method, from different random starts on different cars, lands on different styles: late
      brakers and early brakers, drivers that use every centimetre and drivers that keep off the walls (${link('personality', 'personality')}).
      Luck matters early: a team that stumbles on a good habit in the first hundred rounds keeps it.</p>
      <p>The setup is also an input: each driver knows its own wing angles, and learns to drive the car it has. Swap two teams'
      cars and both would be slower (try it in the ${link('sandbox', 'sandbox')}).</p>`;
  },
};
