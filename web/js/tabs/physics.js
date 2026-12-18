// Physics tab: the forces the car runs on, from the simulation's own constants and formulas.
//
// The setup lab at the top is the interactive part: front wing, rear wing and speed sliders (or a team's
// own setup from the run) drive a side view of the car with its downforce and drag drawn to scale, five
// live figures, and the four aero charts below, which draw the chosen setup against low and high wings.
// Every chart says whether training uses that part of the physics yet.
//
// The tyre-temperature, wear, dirty-air and damage curves call the formulas the simulation itself uses
// (physics.js). Only the two wake strengths below are repeated from its step (downforce x (1 - 0.40 wake),
// drag x (1 - 0.35 slip)).
import {G, RHO, CAR, COMPOUNDS} from '../config.js';
import {WEAR_K, HEAT_K, COOL_K, T_AMBIENT, T_BLANKET, wearGrip, tempGrip, wakeOf, damageFromHit} from '../physics.js';

const WAKE_DOWN = 0.40, WAKE_DRAG = 0.35;          // physics.js step: the most downforce dirty air takes, the most drag a slipstream saves
import {TEAMS} from '../config.js';
import {LineChart} from '../chart.js';
import {SLOTS, WINGS} from './colors.js';

const range = (a, b, step) => Array.from({length: Math.round((b - a) / step) + 1}, (_, i) => +(a + i * step).toFixed(6));
const SETUP_COLOR = '#f2f2f4';                        // the chosen setup: the one bright line on each aero chart
const sp = CAR, M = sp.mass + 15, RG = 1 + sp.rearGripRange / 2, L = sp.wheelbase;

// ---------------------------------------------------------------- the car's aero for one setup (wings 0..1)
const aero = (fw, rw) => {
  const clf = sp.clfBase + sp.clfRange * fw, clr = sp.clrBase + sp.clrRange * rw;
  return {clf, clr, cla: clf + clr, cda: sp.cdaBase + sp.cdaFront * fw + sp.cdaRear * rw};
};
const q = kmh => 0.5 * RHO * (kmh / 3.6) ** 2;
const cornerG = (a, kmh) => sp.mu * (M * G + q(kmh) * a.cla) * (1 + RG) / 2 / M / G;
const brakeG = (a, kmh) => (Math.min(sp.maxBrakeForce, sp.mu * (M * G + q(kmh) * a.cla)) + q(kmh) * a.cda) / M / G;
const accelG = (a, kmh) => {
  const v = Math.max(kmh / 3.6, 1);
  const drive = Math.min(sp.power / v, sp.maxDriveForce, sp.mu * RG * (M * G * sp.a / L + q(kmh) * a.clr));
  return (drive - q(kmh) * a.cda - sp.rollingResist * M * G) / M / G;
};
// top speed: where drag and rolling resistance use all the engine's power
function topSpeed(a) {
  let lo = 20, hi = 600;
  for (let k = 0; k < 50; k++) { const mid = (lo + hi) / 2; if (accelG(a, mid) > 0) lo = mid; else hi = mid; }
  return lo;
}
// steady-state corner speed for a radius, never above the car's top speed (flat out)
function cornerSpeed(a, R) {
  const denom = 1 / R - sp.mu * 0.5 * RHO * a.cla / M, top = topSpeed(a);
  return denom > 1e-6 ? Math.min(Math.sqrt(sp.mu * G / denom) * 3.6, top) : top;
}

// ---------------------------------------------------------------- the curves that do not depend on the setup
function fixedCurves() {
  const tyre = range(-15, 15, 0.25).map(deg => {          // the simulation's tyre curves (magic formula), as % of nominal grip
    const a = deg * Math.PI / 180;
    return {x: deg, front: 100 * Math.sin(sp.mfC * Math.atan(sp.mfB * a)), rear: 100 * RG * Math.sin(sp.mfC * Math.atan(sp.mfBRear * a))};
  });
  const temp = range(30, 160, 2).map(T => {
    const r = {x: T};
    COMPOUNDS.forEach((c, k) => { r['c' + k] = 100 * c.grip * tempGrip(T, c); });
    return r;
  });
  const wear = range(0, 1, 0.02).map(w => ({x: w * 100, grip: 100 * wearGrip(w)}));
  const wake = range(0, 160, 2).map(g => { const w = wakeOf(g); return {x: g, down: 100 * WAKE_DOWN * w.down, drag: 100 * WAKE_DRAG * w.slip}; });
  const damage = range(0, 30, 0.5).map(sev => { const d = damageFromHit(sev), pc = v => 100 * Math.min(v, 1);
    return {x: sev * 3.6, chassis: pc(d.chassis), wing: pc(d.wing), floor: pc(d.floor), susp: pc(d.susp)}; });
  // puncture chance per wheel hit: where it starts and where it reaches its most
  const chance = range(0, 30, 0.05).map(sev => ({sev, p: damageFromHit(sev).punctureChance}));
  const pMax = Math.max(...chance.map(c => c.p)), from = chance.find(c => c.p > 0)?.sev ?? 0, full = chance.find(c => c.p >= pMax - 1e-9)?.sev ?? 0;
  const puncture = {max: Math.round(100 * pMax), from: Math.round(from * 3.6), full: Math.round(full * 3.6)};
  return {tyre, temp, wear, wake, damage, puncture};
}

// ---------------------------------------------------------------- the side view of the car
// Car facing left; 1 kN of force = ARROW px. Wing plates tilt with their angle.
const ARROW = 4.4;
function carSvg() {
  return `<svg viewBox="0 0 640 270" role="img" aria-label="Side view of the car with its downforce and drag drawn to scale">
    <line x1="0" y1="232" x2="640" y2="232" class="ground"/>
    <path class="body" d="M58 205 L120 197 L205 186 L262 170 L292 140 L318 138 L330 112 L372 108 L392 140 L470 152 L520 170 L528 200 L470 206 L200 206 Z"/>
    <path class="body dark" d="M292 140 L318 138 L322 150 L296 154 Z"/>
    <g id="phFw" class="wing"><rect x="-40" y="-3.5" width="80" height="7" rx="2"/></g>
    <line x1="512" y1="168" x2="532" y2="92" class="pylon"/>
    <g id="phRw" class="wing"><rect x="-40" y="-4.5" width="80" height="9" rx="2"/></g>
    <circle cx="168" cy="196" r="36" class="tyre"/><circle cx="168" cy="196" r="13" class="hub"/>
    <circle cx="450" cy="196" r="38" class="tyre"/><circle cx="450" cy="196" r="14" class="hub"/>
    <g class="force down"><line id="phFl" x1="168" x2="168"/><path id="phFh"/><text id="phFt" x="168" text-anchor="middle"></text></g>
    <g class="force down"><line id="phRl" x1="450" x2="450"/><path id="phRh"/><text id="phRt" x="450" text-anchor="middle"></text></g>
    <g class="force drag"><line id="phDl" y1="128" y2="128"/><path id="phDh"/><text id="phDt" y="116"></text></g>
  </svg>`;
}

export function init(root, ctx) {
  const $ = s => root.querySelector(s);
  const fixed = fixedCurves();
  const setup = {fw: 0.5, rw: 0.5, kmh: 250, team: null};
  const preseason = () => ctx?.trainer?.cfg?.preseason;

  // ---------------- the lab
  $('.lab-car').innerHTML = carSvg();
  const fwIn = $('#phFwIn'), rwIn = $('#phRwIn'), spIn = $('#phSpIn');
  const setVal = (id, t) => { $(id).textContent = t; };

  function drawCar() {
    const a = aero(setup.fw, setup.rw), Q = q(setup.kmh);
    const front = Q * a.clf / 1000, rear = Q * a.clr / 1000, drag = Q * a.cda / 1000;       // kN
    // wing plates, from flat to steep (3 to 21 deg): an upside-down wing, so the trailing edge (towards
    // the back of the car, on the right) rises as the angle grows
    $('#phFw').setAttribute('transform', `translate(92 216) rotate(${-(3 + 18 * setup.fw)})`);
    $('#phRw').setAttribute('transform', `translate(532 90) rotate(${-(3 + 18 * setup.rw)})`);
    const arrow = (l, h, t, x, top, len, val) => {
      const y0 = top - len;
      $(l).setAttribute('y1', y0); $(l).setAttribute('y2', top - 7);
      $(h).setAttribute('d', `M${x - 7} ${top - 9} L${x} ${top} L${x + 7} ${top - 9} Z`);
      $(t).setAttribute('y', y0 - 8); $(t).textContent = `${val.toFixed(1)} kN`;
    };
    arrow('#phFl', '#phFh', '#phFt', 168, 156, Math.max(10, front * ARROW), front);
    arrow('#phRl', '#phRh', '#phRt', 450, 100, Math.max(10, rear * ARROW), rear);
    const dx = Math.max(10, drag * ARROW), x0 = 548;
    $('#phDl').setAttribute('x1', x0); $('#phDl').setAttribute('x2', x0 + dx - 7);
    $('#phDh').setAttribute('d', `M${x0 + dx - 9} 121 L${x0 + dx} 128 L${x0 + dx - 9} 135 Z`);
    $('#phDt').setAttribute('x', x0); $('#phDt').textContent = `Drag ${drag.toFixed(1)} kN`;
    const top = topSpeed(a);
    $('.lab-read').innerHTML = [
      ['Top speed', top.toFixed(0), 'km/h', 'where drag uses all the power'],
      ['Cornering', cornerG(a, setup.kmh).toFixed(1), 'g', `at ${setup.kmh} km/h`],
      ['Braking', brakeG(a, setup.kmh).toFixed(1), 'g', `from ${setup.kmh} km/h`],
      ['Front share', (100 * a.clf / a.cla).toFixed(0), '%', 'of the downforce'],
      ['Downforce', (front + rear).toFixed(1), 'kN', `${((front + rear) * 1000 / (M * G)).toFixed(1)}× the car's weight`],
    ].map(([k, v, u, d]) => `<div><span class="label">${k}</span><span class="num">${v}<small>${u}</small></span><span class="sub">${d}</span></div>`).join('');
  }

  // ---------------- the charts
  const host = $('.groups'), charts = {};
  const TAG = {yes: ['In training', 'ok'], no: ['Not in training yet', ''], damage: ['', 'warn']};
  const addChart = (grid, key, opts, tag, later = false) => {
    const div = document.createElement('div'); grid.appendChild(div);
    const ch = new LineChart(div, {height: 210, ...opts, label: opts.title});
    const [text, cls] = TAG[tag];
    ch.head.insertAdjacentHTML('beforeend', `<span class="chip tag ${cls}">${text}</span>`);
    if (later) {        // on a phone, physics training does not use yet starts folded
      div.classList.add('later', 'folded');
      const b = document.createElement('button'); b.className = 'btn btn-sm fold'; b.textContent = 'Show'; b.setAttribute('aria-expanded', 'false');
      b.onclick = () => { const f = div.classList.toggle('folded'); b.textContent = f ? 'Show' : 'Hide'; b.setAttribute('aria-expanded', String(!f)); if (!f) ch.render(); };
      ch.head.appendChild(b);
    }
    charts[key] = ch;
    return ch;
  };
  const group = (id, title, sub) => {
    const sec = document.createElement('section'); sec.id = id; sec.className = 'phys-group';
    sec.innerHTML = `<div class="group-title"><span class="label kicker">${title}</span><span class="muted">${sub}</span></div><div class="grid3"></div>`;
    host.appendChild(sec);
    return sec.querySelector('.grid3');
  };
  const refs = p => [{key: p + 'lo', name: 'Low wings', color: WINGS[0]}, {key: p + 'hi', name: 'High wings', color: WINGS[1]}, {key: p + 'me', name: 'This setup', color: SETUP_COLOR}];

  const aeroG = group('phAero', 'Aero', 'Downforce, drag and balance. Follows the setup lab');
  addChart(aeroG, 'grip', {title: 'Cornering grip', series: refs('g'), xName: 'Speed', xFmt: v => v + ' km/h', fmt: v => v.toFixed(1) + ' g', xInteger: false, yMin: 0,
    note: 'The most sideways grip with fresh tyres, in g, against speed. Downforce grows with speed squared, so fast corners can be taken far faster than slow ones.'}, 'yes');
  addChart(aeroG, 'accel', {title: 'Braking and acceleration', series: [{key: 'brake', name: 'Braking', color: SLOTS[0]}, {key: 'accel', name: 'Acceleration', color: SLOTS[1]}],
    xName: 'Speed', xFmt: v => v + ' km/h', fmt: v => v.toFixed(1) + ' g', xInteger: false, yMin: 0,
    note: 'For this setup, in g, against speed. Downforce helps braking; drag helps braking too but eats acceleration, which reaches zero at the top speed. More wing: better braking and cornering, lower top speed.'}, 'yes');
  addChart(aeroG, 'balance', {title: 'Aero balance', series: [{key: 'b0', name: 'Rear wing 0%', color: WINGS[0]}, {key: 'b1', name: 'Rear wing 100%', color: WINGS[1]}, {key: 'bme', name: 'This rear wing', color: SETUP_COLOR}],
    xName: 'Front wing', xFmt: v => v + '%', fmt: v => v.toFixed(0) + '%', xInteger: false,
    note: 'Share of the downforce on the front axle, against the front wing angle. More front: sharper turn-in but a looser rear. More rear: stable but slower to turn.'}, 'yes');
  addChart(aeroG, 'corner', {title: 'Corner speed', series: refs('v'), xName: 'Radius', xFmt: v => v + ' m', fmt: v => v.toFixed(0) + ' km/h', xInteger: false, yMin: 0,
    note: 'The fastest steady speed around a corner of that radius, with fresh tyres. Where a line goes flat the corner is taken flat out, at the car\'s top speed.'}, 'yes');

  const tyreG = group('phTyres', 'Tyres', 'Grip, temperature and wear');
  addChart(tyreG, 'slip', {title: 'Slip angle', series: [{key: 'front', name: 'Front', color: SLOTS[0]}, {key: 'rear', name: 'Rear', color: SLOTS[1]}], xName: 'Slip', xFmt: v => v + '°',
    fmt: v => v.toFixed(0) + '%', xInteger: false, finding: 'Tyres grip most at about <b>6° of slip</b>, then let go.',
    note: `Sideways force as a share of the tyre's nominal grip, against the angle between where the wheel points and where it goes. The wider rears are stiffer and grip ${Math.round(100 * (RG - 1))}% more (mid suspension setting), which keeps the car stable.`}, 'yes').update(fixed.tyre);
  addChart(tyreG, 'temp', {title: 'Compounds', series: COMPOUNDS.map((k, i) => ({key: 'c' + i, name: k.name[0].toUpperCase() + k.name.slice(1), color: ['#e8202a', '#f5c518', '#e9e9ee'][i] ?? k.color})),
    xName: 'Temperature', xFmt: v => v + ' °C', fmt: v => v.toFixed(0) + '%', xInteger: false, yMin: 75, yMax: 100, finding: '<b>Softs grip most</b>, but only when hot.',
    note: `Grip against tyre temperature, as a share of the softs' best. Each team starts on its own compound. Softs wear ${COMPOUNDS[0].wearRate}× as fast as mediums, hards ${COMPOUNDS[2].wearRate}× (wear is off in training). Tyres leave the pits at ${T_BLANKET} °C.`}, 'yes').update(fixed.temp);
  addChart(tyreG, 'wear', {title: 'Wear', series: [{key: 'grip', name: 'Grip', color: SLOTS[0]}], xName: 'Wear', xFmt: v => v + '%', fmt: v => v.toFixed(0) + '%', xInteger: false, yMin: 70, yMax: 100,
    finding: 'Worn tyres fall off a <b>cliff past 70%</b>.', note: 'Grip against wear, as a share of a new tyre\'s. Sliding wears the tyres, so pushing too hard costs grip later in a stint. Training runs with wear off for now.'}, 'no', true).update(fixed.wear);

  const raceG = group('phRacing', 'Racing', 'Following other cars, and contact');
  addChart(raceG, 'wake', {title: 'Dirty air & slipstream', series: [{key: 'down', name: 'Downforce lost', color: SLOTS[0]}, {key: 'drag', name: 'Drag saved', color: SLOTS[1]}],
    xName: 'Gap', xFmt: v => v + ' m', fmt: v => v.toFixed(0) + '%', xInteger: false, yMin: 0, finding: 'Following: <b>slower in corners</b>, <b>faster on straights</b>.',
    note: 'Directly behind another car: downforce lost in its dirty air and drag saved in its slipstream, against the gap. Dirty air also heats the tyres. Training drives each car alone for now: practice races (pre-season phase 3) will bring this in.'}, 'no', true).update(fixed.wake);
  const dmg = addChart(raceG, 'damage', {title: 'Damage', series: [{key: 'chassis', name: 'Chassis', color: SLOTS[0]}, {key: 'wing', name: 'Front wing', color: SLOTS[1]}, {key: 'floor', name: 'Floor', color: SLOTS[3]}, {key: 'susp', name: 'Suspension', color: SLOTS[2]}],
    xName: 'Impact', xFmt: v => v.toFixed(0) + ' km/h', fmt: v => v.toFixed(0) + '%', xInteger: false, yMin: 0, yMax: 100, finding: 'Damage grows <b>fast with impact speed</b>.',
    note: `Damage from one hit, against the speed into the wall or the other car. Which parts it reaches depends on where the car is hit: the front wing on the nose or a front wheel, the floor on the body, the suspension on a wheel, the chassis always. 100% chassis or suspension damage retires the car; a damaged wing or floor loses downforce. Hitting another car with a wheel can also puncture the tyre: the chance rises from 0 at ${fixed.puncture.from} km/h to ${fixed.puncture.max}% at ${fixed.puncture.full} km/h. In training, damage comes from wall hits only.`}, 'damage');
  dmg.update(fixed.damage);

  // ---------------- the setup-dependent charts
  function updateCharts() {
    const lo = aero(0, 0), hi = aero(1, 1), me = aero(setup.fw, setup.rw), tops = [lo, hi, me].map(topSpeed);
    charts.grip.update(range(40, 340, 5).map(x => ({x, glo: cornerG(lo, x), ghi: cornerG(hi, x), gme: cornerG(me, x)})));
    charts.grip.setFinding(`This setup: <b>${cornerG(me, 300).toFixed(1)} g</b> at 300 km/h, <b>${cornerG(me, 80).toFixed(1)} g</b> at 80.`);
    charts.accel.update(range(40, Math.ceil(tops[2] / 10) * 10, 5).map(x => ({x, brake: brakeG(me, x), accel: x <= tops[2] ? Math.max(0, accelG(me, x)) : null})));
    charts.accel.setFinding(`This setup: top speed <b>${tops[2].toFixed(0)} km/h</b>, <b>${brakeG(me, 300).toFixed(1)} g</b> of braking at 300.`);
    charts.balance.update(range(0, 1, 0.05).map(fw => { const f = a => 100 * a.clf / a.cla; return {x: fw * 100, b0: f(aero(fw, 0)), b1: f(aero(fw, 1)), bme: f(aero(fw, setup.rw))}; }));
    charts.balance.setFinding(`This setup: <b>${(100 * me.clf / me.cla).toFixed(0)}%</b> of the downforce on the front.`);
    charts.corner.update(range(15, 400, 5).map(R => ({x: R, vlo: cornerSpeed(lo, R), vhi: cornerSpeed(hi, R), vme: cornerSpeed(me, R)})));
    const flat = range(15, 2000, 5).find(R => cornerSpeed(me, R) >= tops[2] - 0.5);
    charts.corner.setFinding(`This setup: <b>${cornerSpeed(me, 100).toFixed(0)} km/h</b> through a 100 m corner${flat ? `, flat out above <b>${flat} m</b>` : ''}.`);
  }

  let queued = false;
  const refresh = (charts = true) => {
    setVal('#phFwV', `${Math.round(100 * setup.fw)}%`); setVal('#phRwV', `${Math.round(100 * setup.rw)}%`); setVal('#phSpV', `${setup.kmh} km/h`);
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; drawCar(); if (charts) updateCharts(); });
  };
  const fromSliders = () => { setup.fw = fwIn.value / 100; setup.rw = rwIn.value / 100; setup.team = null; markTeam(); refresh(); };
  fwIn.oninput = rwIn.oninput = fromSliders;
  spIn.oninput = () => { setup.kmh = +spIn.value; refresh(false); };

  // ---------------- a team's own setup from the run
  const teamsEl = $('.lab-teams');
  const markTeam = () => { for (const b of teamsEl.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.team === String(setup.team))); };
  function renderTeams() {
    const t = ctx?.trainer;
    const btn = (id, label, color, fw, rw) => `<button class="pick" data-team="${id}" data-fw="${fw}" data-rw="${rw}" aria-pressed="false">${color ? `<i style="background:${color}"></i>` : ''}${label}</button>`;
    teamsEl.innerHTML = btn('mid', 'Mid wings', '', 0.5, 0.5)
      + (t ? t.teams.map(tm => btn(tm.id, TEAMS[tm.id % TEAMS.length].name, TEAMS[tm.id % TEAMS.length].color, tm.genes[0], tm.genes[1])).join('') : '');
    for (const b of teamsEl.querySelectorAll('button')) b.onclick = () => {
      setup.fw = +b.dataset.fw; setup.rw = +b.dataset.rw; setup.team = b.dataset.team;
      fwIn.value = Math.round(100 * setup.fw); rwIn.value = Math.round(100 * setup.rw);
      markTeam(); refresh();
    };
    markTeam();
  }

  // ---------------- spec strip, full specification, the jump row
  const tops = [aero(0, 0), aero(0.5, 0.5), aero(1, 1)].map(topSpeed);
  $('.spec-strip').innerHTML = [
    ['Mass', sp.mass, 'kg', 'car and driver, no fuel'], ['Power', sp.power / 1000, 'kW', `${Math.round(sp.power / 745.7).toLocaleString()} hp`],
    ['Top speed', tops[0].toFixed(0), 'km/h', `low wings; ${tops[1].toFixed(0)} mid, ${tops[2].toFixed(0)} high`],
    ['Cornering', cornerG(aero(0.5, 0.5), 300).toFixed(1), 'g', `mid wings at 300 km/h; ${cornerG(aero(0.5, 0.5), 80).toFixed(1)} g at 80`],
    ['Braking', sp.maxBrakeForce / 1000, 'kN', 'most brake force'],
  ].map(([k, v, u, d]) => `<div><span class="label">${k}</span><span class="num">${v}<small>${u}</small></span><span class="sub">${d}</span></div>`).join('');
  const rows = [
    ['Wheelbase / centre of gravity to front axle', `${sp.wheelbase} m / ${sp.a} m (front-heavy)`], ['Peak tyre friction', sp.mu],
    ['Front downforce coefficient (ClA)', `${sp.clfBase} – ${sp.clfBase + sp.clfRange} (front wing angle)`],
    ['Rear downforce coefficient (ClA)', `${sp.clrBase} – ${sp.clrBase + sp.clrRange} (rear wing angle)`],
    ['Drag coefficient (CdA)', `${sp.cdaBase} – ${(sp.cdaBase + sp.cdaFront + sp.cdaRear).toFixed(2)}`],
    ['Most steering at the wheels', `${(sp.maxSteer * 180 / Math.PI).toFixed(0)}° at ${(sp.steerRate * 180 / Math.PI).toFixed(0)}°/s`],
    ['Most braking force', `${sp.maxBrakeForce / 1000} kN (rear brake-by-wire, no ABS on the fronts)`],
    ['Tyre wear / heating', `${WEAR_K} per J of sliding / ${HEAT_K} °C per J, cooling ${COOL_K}/s, ambient ${T_AMBIENT} °C`],
    ['Simulation step', '1/120 s; drivers decide 10 times a second (every 0.1 s)'],
  ];
  $('.spec').innerHTML = `<tbody>${rows.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join('')}</tbody>`;
  for (const b of root.querySelectorAll('.phys-jump button')) b.onclick = () => document.getElementById(b.dataset.to)?.scrollIntoView({behavior: 'smooth', block: 'start'});

  return {
    show() {
      renderTeams();
      const p = preseason();
      const tag = dmg.head.querySelector('.tag');
      tag.textContent = p ? `In training from round ${(p.damageFrom + 1).toLocaleString()}` : 'In training';
      refresh();
    },
  };
}
