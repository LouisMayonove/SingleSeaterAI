// Guide pages: physics (the car and its setup, tyres, slipstream and dirty air, damage, contact; the sandbox is
// in sandbox.js). Every chart calls the simulation's own formulas and constants (physics.js, config.js, and the
// helpers in shared/carphysics.js), so it cannot drift from what the cars run on.
import {link} from '../guide.js';
import {esc} from '../../util.js';
import {CAR, COMPOUNDS, G, team} from '../../config.js';
import {tempGrip, wearGrip, wakeOf, damageFromHit, WAKE_DOWNFORCE, WAKE_DRAG, WAKE_HEAT, T_AMBIENT, T_BLANKET} from '../../physics.js';
import {aero, cornerG, brakeG, topSpeed, cornerSpeed} from '../../shared/carphysics.js';
import {createCarView} from '../../shared/carview.js';
import {chart, chartTips} from '../../screens/svgchart.js';
import {pages as sandbox} from './sandbox.js';

const range = (a, b, step) => Array.from({length: Math.round((b - a) / step) + 1}, (_, i) => +(a + i * step).toFixed(6));
const box = html => `<div class="gd-box">${html}</div>`;
const legend = items => `<p class="legend">${items.map(([c, t, dash]) => `<span><i style="background:${c}"${dash ? ' class="dash"' : ''}></i>${esc(t)}</span>`).join('')}</p>`;
const ticks = (vals, f) => vals.map(v => ({v, label: f(v)}));
const LOW = '#2f8cff', HIGH = '#ff8a1f', ME = '#f2f2f4';

export const pages = {
  car(el, {app}) {
    const teams = app.season ? (app.season.practice ?? app.season.pre).teams : [];
    el.innerHTML = `
      <p>A ${CAR.mass} kg car with ${Math.round(CAR.power / 1000)} kW (${Math.round(CAR.power / 745.7)} hp). Its tyres grip with a friction of
      ${CAR.mu}: without wings it could corner at about ${CAR.mu.toFixed(1)} g. The wings press it down harder the faster it goes
      (downforce grows with the square of the speed), so in fast corners it grips far more than its weight alone allows, at the
      price of drag on the straights.</p>
      <p>Each team has its own <b>setup</b>, drawn at random at the start of the season and kept: front and rear wing angles, brake
      bias, suspension balance, camber. The driver knows its setup (it is one of its ${link('sensing', 'inputs')}) and learns to drive that car.</p>
      <div class="gd-lab">
        <figure class="gd-car"></figure>
        <div class="gd-lab-ctrl">
          <label>Front wing <input type="range" min="0" max="1" step="0.01" value="0.5" data-k="fw"><output></output></label>
          <label>Rear wing <input type="range" min="0" max="1" step="0.01" value="0.5" data-k="rw"><output></output></label>
          <label>Speed <input type="range" min="60" max="340" step="5" value="250" data-k="kmh"><output></output></label>
          ${teams.length ? `<div class="gd-teams"><span class="label">A team's wings</span>${teams.map(t => `<button data-team="${t.id}" style="--c:${team(t.id).color}">${esc(team(t.id).name)}</button>`).join('')}</div>` : ''}
          <div class="gd-read"></div>
        </div>
      </div>
      <h3>Cornering speed by corner radius</h3><div class="gd-chart gd-corner"></div>
      ${legend([[LOW, 'Low wings'], [HIGH, 'High wings'], [ME, 'This setup']])}
      <p>Low wings win on circuits of long straights (Monza, Spa); high wings where corners dominate (Monaco, Zandvoort). With the
      setups fixed for the season, every team is better suited to some circuits than others: the ${link('profiling', 'profiling')} shows which.</p>`;
    const fig = el.querySelector('.gd-car'), car = createCarView(fig), st = {fw: 0.5, rw: 0.5, kmh: 250, color: null};
    const inputs = [...el.querySelectorAll('.gd-lab-ctrl input')];
    const M = CAR.mass + 15;
    function upd() {
      for (const i of inputs) { st[i.dataset.k] = +i.value; i.nextElementSibling.textContent = i.dataset.k === 'kmh' ? `${i.value} km/h` : `${Math.round(i.value * 100)}%`; }
      const a = aero(st.fw, st.rw), Q = 0.5 * 1.225 * (st.kmh / 3.6) ** 2;
      const front = Q * a.clf / 1000, rear = Q * a.clr / 1000, drag = Q * a.cda / 1000;
      fig.style.setProperty('--team', st.color ?? '#e8202a');
      car.update({fw: st.fw, rw: st.rw, kmh: st.kmh, front, rear, drag, color: st.color});
      el.querySelector('.gd-read').innerHTML = [
        ['Top speed', `${topSpeed(a).toFixed(0)} km/h`], ['Cornering', `${cornerG(a, st.kmh).toFixed(1)} g at ${st.kmh} km/h`],
        ['Braking', `${brakeG(a, st.kmh).toFixed(1)} g from ${st.kmh} km/h`], ['Downforce', `${(front + rear).toFixed(1)} kN, ${((front + rear) * 1000 / (M * G)).toFixed(1)}× its weight`],
        ['Drag', `${drag.toFixed(1)} kN`], ['Front share', `${(100 * a.clf / a.cla).toFixed(0)}% of the downforce`],
      ].map(([k, v]) => `<div><span class="label">${k}</span><b>${v}</b></div>`).join('');
      const R = range(10, 400, 5), line = (fw, rw) => R.map(r => [r, cornerSpeed(aero(fw, rw), r)]);
      el.querySelector('.gd-corner').innerHTML = chart([{pts: line(0, 0), color: LOW, width: 1.5}, {pts: line(1, 1), color: HIGH, width: 1.5}, {pts: line(st.fw, st.rw), color: ME}],
        {yMax: 360, xMax: 400, H: 170, xLabel: 'corner radius, m', yTicks: ticks([100, 200, 300], v => `${v}`), tipXs: R.filter(r => r % 25 === 0 || r === 10),
          tip: r => `<b>${r} m radius</b><br>Low wings ${cornerSpeed(aero(0, 0), r).toFixed(0)} km/h<br>High wings ${cornerSpeed(aero(1, 1), r).toFixed(0)} km/h<br>This setup ${cornerSpeed(aero(st.fw, st.rw), r).toFixed(0)} km/h`});
    }
    el.addEventListener('input', upd);
    el.querySelector('.gd-teams')?.addEventListener('click', e => {
      const b = e.target.closest('[data-team]'); if (!b) return;
      const t = teams.find(x => x.id === +b.dataset.team);
      inputs[0].value = t.genes[0]; inputs[1].value = t.genes[1]; st.color = team(t.id).color; upd();
    });
    chartTips(el); upd(); car.start();
    return {destroy() { car.stop(); }};
  },

  tyres(el) {
    const T = range(30, 160, 2), W = range(0, 1, 0.02), S = range(0, 15, 0.25);
    const cols = COMPOUNDS.map(c => c.color === '#f0f0f0' ? '#cfd3da' : c.color);
    el.innerHTML = `
      <p>Grip is what everything else depends on: how fast a car corners, brakes and puts its power down. Each axle's grip is the
      compound's, times what temperature and wear leave of it (and less with a puncture or suspension damage).</p>
      <h3>Temperature</h3>
      <p>Tyres work best in a window: below it they are cold and slide, above it they overheat. They warm up from sliding (hard
      cornering, braking and accelerating) and cool towards ${T_AMBIENT} °C, faster at speed. They start a race at ${T_BLANKET} °C (blankets). Running in ${link('air', 'dirty air')} heats them faster.
      In the team card, blue tyres are cold, green at their best, red too hot.</p>
      <div class="gd-chart">${chart(COMPOUNDS.map((c, k) => ({pts: T.map(t => [t - 30, 100 * c.grip * tempGrip(t, c)]), color: cols[k]})),
        {yMin: 75, yMax: 101, xMax: 130, H: 160, xLabel: 'tyre temperature, °C (30 to 160)', yTicks: ticks([80, 90, 100], v => `${v}%`),
          tipXs: T.filter(t => t % 10 === 0).map(t => t - 30), tip: x => `<b>${x + 30} °C</b><br>${COMPOUNDS.map(c => `${c.name}: ${(100 * c.grip * tempGrip(x + 30, c)).toFixed(1)}% grip`).join('<br>')}`})}</div>
      ${legend(COMPOUNDS.map((c, k) => [cols[k], `${c.name}, best at ${c.tOpt} °C`]))}
      <h3>Wear</h3>
      <p>Grip falls slowly with wear, then fast past 70% (the cliff). Softs wear ${COMPOUNDS[0].wearRate}× as fast as mediums, hards
      ${COMPOUNDS[2].wearRate}×. Wear comes from the same sliding that heats them: a driver that slides more wears its tyres faster.</p>
      <div class="gd-chart">${chart([{pts: W.map(w => [w * 100, 100 * wearGrip(w)]), color: '#c084fc'}],
        {yMin: 75, yMax: 101, xMax: 100, H: 140, xLabel: 'wear, %', yTicks: ticks([80, 90, 100], v => `${v}%`),
          tipXs: W.filter((_, i) => i % 5 === 0).map(w => w * 100), tip: x => `<b>${x.toFixed(0)}% worn</b><br>${(100 * wearGrip(x / 100)).toFixed(1)}% of the grip left`})}</div>
      <h3>Slip</h3>
      <p>A tyre grips most when it slides a little: a few degrees between where it points and where it goes. Past the peak, grip
      falls and the car slides. The rear tyres are stiffer: they peak sooner and higher.</p>
      <div class="gd-chart">${chart([{pts: S.map(d => [d, 100 * Math.sin(CAR.mfC * Math.atan(CAR.mfB * d * Math.PI / 180))]), color: LOW}, {pts: S.map(d => [d, 100 * Math.sin(CAR.mfC * Math.atan(CAR.mfBRear * d * Math.PI / 180))]), color: HIGH}],
        {yMax: 105, xMax: 15, H: 140, xLabel: 'slip angle, degrees', yTicks: ticks([50, 100], v => `${v}%`),
          tipXs: S.filter((_, i) => i % 4 === 0), tip: d => `<b>${d}°</b><br>Front ${(100 * Math.sin(CAR.mfC * Math.atan(CAR.mfB * d * Math.PI / 180))).toFixed(0)}%<br>Rear ${(100 * Math.sin(CAR.mfC * Math.atan(CAR.mfBRear * d * Math.PI / 180))).toFixed(0)}%`})}</div>
      ${legend([[LOW, 'Front'], [HIGH, 'Rear']])}
      ${box(`Compounds: ${COMPOUNDS.map(c => `<b>${c.name}</b> ${Math.round(c.grip * 1000) / 10}% grip, wears ${c.wearRate}×`).join(' · ')}.`)}`;
    chartTips(el);
  },

  air(el) {
    const D = range(0, 160, 2);
    el.innerHTML = `
      <p>A car leaves a wake behind it. Close behind, the following car meets less air: <b>slipstream</b>, up to ${Math.round(WAKE_DRAG * 100)}% less
      drag, so it is faster on the straights. But the air it meets is turbulent: <b>dirty air</b>, up to ${Math.round(WAKE_DOWNFORCE * 100)}% less
      downforce, so less grip in corners, and tyres that heat up to ${Math.round(WAKE_HEAT * 100)}% faster. Both fade with the gap, and the
      slipstream fades faster: tow on the straight, then lose time in the corner.</p>
      <div class="gd-chart">${chart([{pts: D.map(g => [g, 100 * WAKE_DRAG * wakeOf(g).slip]), color: LOW}, {pts: D.map(g => [g, 100 * WAKE_DOWNFORCE * wakeOf(g).down]), color: HIGH}],
        {yMax: 42, xMax: 160, H: 160, xLabel: 'gap to the car ahead, m', yTicks: ticks([10, 20, 30, 40], v => `${v}%`),
          tipXs: D.filter(g => g % 10 === 0), tip: g => `<b>${g} m behind</b><br>Drag cut ${(100 * WAKE_DRAG * wakeOf(g).slip).toFixed(0)}%<br>Downforce lost ${(100 * WAKE_DOWNFORCE * wakeOf(g).down).toFixed(0)}%`})}</div>
      ${legend([[LOW, 'Less drag (slipstream)'], [HIGH, 'Less downforce (dirty air)']])}
      <p>The wake is narrow: a couple of metres to the side and it is almost gone. Several cars ahead add up. The drivers
      sense both (${link('sensing', 'inputs')}), and the team card's driver view draws them as ribbons between the cars.</p>`;
    chartTips(el);
  },

  damage(el) {
    const V = range(0, 30, 0.5), parts = [['wing', 'Front wing', '#2f8cff'], ['floor', 'Floor', '#a3e635'], ['susp', 'Suspension', '#ff8a1f'], ['chassis', 'Chassis', '#ff5ab4']];
    el.innerHTML = `
      <p>Hitting a wall or another car faster than 2.5 m/s (9 km/h) damages the car, more the harder the hit and depending on
      where it lands. Damage stays for the whole race or practice run.</p>
      <div class="gd-chart">${chart(parts.map(([k, , c]) => ({pts: V.map(v => [v * 3.6, 100 * Math.min(1, damageFromHit(v)[k])]), color: c})),
        {yMax: 100, xMax: 108, H: 160, xLabel: 'impact speed, km/h', yTicks: ticks([50, 100], v => `${v}%`),
          tipXs: V.filter((_, i) => i % 4 === 0).map(v => v * 3.6), tip: x => `<b>A hit at ${x.toFixed(0)} km/h</b><br>${parts.map(([k, n]) => `${n}: ${Math.round(100 * Math.min(1, damageFromHit(x / 3.6)[k]))}%`).join('<br>')}<br>Puncture chance ${Math.round(100 * damageFromHit(x / 3.6).punctureChance)}% a wheel`})}</div>
      ${legend(parts.map(([, n, c]) => [c, n]))}
      <table class="tbl gd-tbl"><tr><th>Part</th><th>Hit by</th><th>What it costs</th></tr>
        <tr><td>Front wing</td><td>The nose, or a front wheel above 22 km/h</td><td>Up to 60% of the front downforce and 10% more drag</td></tr>
        <tr><td>Floor</td><td>The body</td><td>Up to 45% of all downforce</td></tr>
        <tr><td>Suspension</td><td>A wheel, above 22 km/h</td><td>Up to 30% of the grip; at 100% the car retires</td></tr>
        <tr><td>Chassis</td><td>Any hard hit</td><td>Nothing until 100%: then the car retires</td></tr>
        <tr><td>Puncture</td><td>A wheel</td><td>60% of that axle's grip</td></tr></table>
      <p>In a race a car with a broken wing or a puncture pits for repairs. Damage is on from the first round of the
      ${link('preseason', 'pre-season')}, ramped in, so the drivers learn early that walls cost.</p>`;
    chartTips(el);
  },

  collisions(el) {
    el.innerHTML = `
      <p>Cars are solid: they bump, spin each other and break parts (${link('damage', 'damage')}). When two cars touch faster than 3 m/s,
      the stewards look at the contact: the car that drove into the other gets <b>5 s</b> added to its race time, or <b>10 s</b> if
      the other car was seriously damaged. If neither is clearly to blame, it is a racing incident.</p>
      <p>Leaving the track with all four wheels is judged too: <b>5 s</b> for gaining half a second or more, for a fourth smaller gain, or
      for passing a car out there without letting it by again. A car that was pushed off is not judged.</p>
      <p>In ${link('practice-races', 'practice races')} the same judgement decides who pays for contact in the reward: only the car that caused it.
      So drivers learn not to hit others, without learning to fear them.</p>
      <p>The ${link('profiling', 'profiling')}'s Contact test counts how hard and how often a team hits others when at fault, against the field.</p>`;
  },
  ...sandbox,
};
