// Guide pages: the season (how it runs, the pre-season, the profiling, a race weekend).
import {link} from '../guide.js';
import {WEEKEND_DEFAULTS} from '../../rl/weekend.js';
import {TESTS, LAPS, RACE_LAPS, GRIDS} from '../../screens/profiling.js';
import {esc} from '../../util.js';

const n = v => Number(v).toLocaleString();
const pre = app => app.season?.pre?.cfg?.preseason ?? null;
const box = html => `<div class="gd-box">${html}</div>`;

export const pages = {
  season(el, {app}) {
    const se = app.season;
    el.innerHTML = `
      <p>A season starts from nothing: ${app.season ? app.season.pre.teams.length : 'four to ten'} teams, each with a neural network whose numbers are random. None of them can
      drive. Nobody shows them how; they learn by trying and keeping what works (${link('learning', 'how that works')}).</p>
      <ol class="gd-steps">
        <li><b>${link('preseason', 'Pre-season')}</b>: the teams practise alone on every circuit until they can get round, then with damage, then
          against each other. This is the long part, and it runs by itself: the screen shows the latest drivers.</li>
        <li><b>${link('profiling', 'Profiling')}</b>: a few seconds of tests to find out what kind of driver each team has become.</li>
        <li><b>${link('weekend', 'Race weekends')}</b>, one per circuit of the calendar: practice, qualifying, two races.</li>
        <li><b>Champion</b>: the most points after the last race.</li>
      </ol>
      <p>The only choice is the season's length, at the start. <b>Short</b>: three circuits (Monza, Monaco, Spa) and a pre-season of
      about half an hour. <b>Full</b>: every circuit and a pre-season of hours. Everything is computed in this browser, on the
      computer's own processor cores; the season is saved as it goes, so the page can be closed and the season continued.</p>
      ${se ? box(`This season: number ${se.number}, ${se.cfg.calendar.length} weekends, ${se.stage === 'preseason' ? `pre-season round ${n(se.pre.round)}${se.cfg.preseasonRounds ? ` of ${n(se.cfg.preseasonRounds)}` : ''}` : se.stage === 'finished' ? 'finished' : `weekend ${se.weekends.length} of ${se.cfg.calendar.length}`}.`) : ''}
      <p>The computing runs ahead of what is watched: a race is computed in seconds, then shown at the speed of a broadcast. Pause
      stops the computing when the computer is needed for something else.</p>`;
  },

  preseason(el, {app}) {
    const p = pre(app) ?? {damageFrom: 0, rampRounds: 300, racesFrom: 3000};
    el.innerHTML = `
      <p>The pre-season is a series of training <b>rounds</b> (${link('rounds', 'what a round is')}). In each one, every team practises for
      about 23 minutes of simulated driving, learns from it, then drives a timed run alone: how far it gets is the
      learning curve in its team card. It goes through three phases${app.season ? ' (the numbers are this season\'s)' : ''}:</p>
      <dl class="gd-dl">
        <dt>Learning to drive, with damage</dt><dd>Alone on track. Damage rises from nothing to a race's over the first
          ${n(p.rampRounds)} rounds, so hitting walls starts to cost: drivers that meet damage only later keep a wall-bouncing style.
          The first laps come here.</dd>
        <dt>Tyre wear</dt><dd>Tyres wear from the start, ramped in with damage over ${n(p.rampRounds)} rounds; practice runs start on tyres already worn (more often a little than a lot), and wearing them costs a little, so the drivers learn to spare them. Each team's compound is drawn with its car setup, and wear stays on in every session of the season.</dd>
        <dt>Learning to race</dt><dd>From round ${n(p.racesFrom)}, a quarter of the practice is ${link('practice-races', 'practice races')} against the
          other teams' latest drivers, with contact, slipstream and dirty air. The viewer shows practice sessions from then on.</dd>
      </dl>
      <p>At the end, a few test races check the field is ready to race, then comes the ${link('profiling', 'profiling')}.</p>
      ${box('The viewer plays the latest drivers fast (10× by default) and moves to newer ones every ten rounds. Hold this run keeps the same cars on screen.')}`;
  },

  profiling(el) {
    el.innerHTML = `
      <p>After the pre-season, every team's driver is tested on all circuits, exactly as the pre-season left it. Nothing is
      learnt during the tests, and they do not count for the championship: they describe the drivers.</p>
      <ul class="gd-list">
        <li><b>${LAPS} laps alone</b> on each circuit, with damage on.</li>
        <li><b>${2 * GRIDS} test races</b> of ${RACE_LAPS} laps on each circuit, from random grids, each raced as drawn and reversed so nobody
          is always at the front.</li>
        <li><b>The situation tests</b> of the ${link('personality', 'personality')}, on every circuit.</li>
      </ul>
      <table class="tbl gd-tbl"><tr><th>Test</th><th>What it measures</th></tr>
        ${TESTS.map(T => `<tr><td>${esc(T.name)}</td><td>${esc(T.say)}</td></tr>`).join('')}</table>
      <p>A team gets a strong point where it is among the best three and clearly apart from the middle of the field (half a
      standard deviation), and a weak point among the worst three. The corners are sorted by the speed the car can carry through
      them: slow below 110 km/h, medium to 180, fast above.</p>`;
  },

  weekend(el) {
    const w = WEEKEND_DEFAULTS;
    el.innerHTML = `
      <ol class="gd-steps">
        <li><b>Practice</b>: ${w.practiceRounds} training rounds on the weekend's circuit, every car on track with the other teams'
          drivers, contact on. The drivers keep learning: this is where they learn the circuit.</li>
        <li><b>Qualifying</b>: each car alone, ${w.qualiLaps} timed laps from a standing start, the best counts. The fastest starts first.</li>
        <li><b>Race 1</b>: ${w.raceLaps} laps from the qualifying grid.</li>
        <li><b>Race 2</b>: ${w.raceLaps} laps, from race 1's result with the first ${w.reverseTop} places reversed, so the fastest have to overtake.</li>
      </ol>
      <dl class="gd-dl">
        <dt>Points</dt><dd>25, 18, 15, 12, 10, 8, 6, 4, 2, 1 for the first ten, in each race.</dd>
        <dt>Classification</dt><dd>A car must cover at least 90% of the winner's distance to be classified and score. A laps race ends 45 s after the winner finishes.</dd>
        <dt>Retirements</dt><dd>Race-ending ${link('damage', 'damage')}, or no progress for 18 s.</dd>
        <dt>Penalties</dt><dd>The ${link('collisions', 'stewards')} add 5 or 10 s to the car that caused a collision, and 5 s for gaining time or a place off the track.</dd>
      </dl>
      ${box('Races are computed in seconds and then shown like a broadcast, at 1, 2, 5 or 10 times real speed. A weekend can be watched again from the season bar.')}`;
  },
};
