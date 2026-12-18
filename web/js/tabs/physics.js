// Physics tab: curves computed from the same constants the simulation uses.
import {G, RHO, CAR, COMPOUNDS} from '../config.js';
import {WEAR_K, HEAT_K, COOL_K, T_AMBIENT, T_BLANKET} from '../physics.js';
import {LineChart} from '../chart.js';
import {SLOTS, WINGS} from './colors.js';

const range = (a, b, step) => Array.from({length: Math.round((b - a) / step) + 1}, (_, i) => +(a + i * step).toFixed(6));
const wingName = w => ({0: 'low wing', 0.5: 'mid wing', 1: 'high wing'})[w];

function curves() {
  const sp = CAR, m = sp.mass + 15, rg = 1 + sp.rearGripRange / 2, L = sp.wheelbase;
  const aero = w => {
    const clf = sp.clfBase + sp.clfRange * w, clr = sp.clrBase + sp.clrRange * w;
    return {clf, clr, cla: clf + clr, cda: sp.cdaBase + (sp.cdaFront + sp.cdaRear) * w};
  };
  const speed = range(40, 340, 5).map(kmh => {
    const v = kmh / 3.6, q = 0.5 * RHO * v * v, r = {x: kmh};
    for (const w of [0, 0.5, 1]) {
      const a = aero(w), fz = m * G + q * a.cla;
      r['corner' + w] = sp.mu * fz * (1 + rg) / 2 / m / G;
      r['brake' + w] = (Math.min(sp.maxBrakeForce, sp.mu * fz) + q * a.cda) / m / G;
      const drive = Math.min(sp.power / v, sp.maxDriveForce, sp.mu * rg * (m * G * sp.a / L + q * a.clr));
      r['accel' + w] = (drive - q * a.cda - sp.rollingResist * m * G) / m / G;
    }
    return r;
  });
  const top = w => (2 * sp.power / (RHO * aero(w).cda)) ** (1 / 3) * 3.6;
  const corner = range(15, 400, 5).map(R => {
    const r = {x: R};
    for (const w of [0, 0.5, 1]) {
      const denom = 1 / R - sp.mu * 0.5 * RHO * aero(w).cla / m;
      const v = denom > 1e-6 ? Math.sqrt(sp.mu * G / denom) * 3.6 : Infinity;
      r['v' + w] = v < 380 ? v : null;
    }
    return r;
  });
  const balance = range(0, 1, 0.05).map(fw => {
    const r = {x: fw * 100}, clf = sp.clfBase + sp.clfRange * fw;
    for (const rw of [0, 0.5, 1]) r['b' + rw] = 100 * clf / (clf + sp.clrBase + sp.clrRange * rw);
    return r;
  });
  const tyre = range(-15, 15, 0.25).map(deg => {
    const a = deg * Math.PI / 180;
    return {x: deg, front: Math.sin(sp.mfC * Math.atan(sp.mfB * a)), rear: rg * Math.sin(sp.mfC * Math.atan(sp.mfBRear * a))};
  });
  const temp = range(30, 160, 2).map(T => {
    const r = {x: T};
    COMPOUNDS.forEach((c, k) => { r['c' + k] = c.grip * Math.min(1, Math.max(0.8, 1 - 7e-5 * (T - c.tOpt) ** 2)); });
    return r;
  });
  const wear = range(0, 1, 0.02).map(w => ({x: w * 100, grip: 1 - 0.12 * w - 1.5 * Math.max(w - 0.7, 0) ** 2}));
  const wake = range(0, 160, 2).map(g => ({x: g, down: 40 * Math.exp(-g / 45), drag: 35 * Math.exp(-g / 22)}));
  const damage = range(0, 30, 0.5).map(sev => ({x: sev * 3.6,
    chassis: 100 * Math.min((Math.max(sev - 3, 0) / 20) ** 2, 1), wing: 100 * Math.min(Math.max(sev - 2.5, 0) / 9, 1),
    susp: 100 * Math.min(Math.max(sev - 6, 0) / 12, 1), punct: 100 * Math.min(Math.max((sev - 2) / 7, 0), 0.85)}));
  return {speed, top, corner, balance, tyre, temp, wear, wake, damage};
}

export function init(root) {
  const c = curves();
  const at = (rows, key, x) => rows.reduce((b, r) => Math.abs(r.x - x) < Math.abs(b.x - x) ? r : b)[key];
  const wingSeries = (p, f = w => wingName(w)) => [0, 0.5, 1].map(w => ({key: p + w, name: f(w), color: WINGS[w]}));
  const cap = t => t[0].toUpperCase() + t.slice(1);
  const g300 = at(c.speed, 'corner0.5', 300), g80 = at(c.speed, 'corner0.5', 80), topLow = c.top(0).toFixed(0), topHigh = c.top(1).toFixed(0);

  // the car at a glance
  root.querySelector('.spec-strip').innerHTML = [
    ['Mass', CAR.mass, 'kg', 'car and driver, no fuel'], ['Power', CAR.power / 1000, 'kW', `${Math.round(CAR.power / 745.7).toLocaleString()} hp`],
    ['Top speed', topLow, 'km/h', `low wings; ${topHigh} with high`], ['Cornering', g300.toFixed(1), 'g', `at 300 km/h; ${g80.toFixed(1)} g at 80`],
    ['Braking', CAR.maxBrakeForce / 1000, 'kN', 'rear brake-by-wire'],
  ].map(([k, v, u, d]) => `<div><span class="label">${k}</span><span class="num">${v}<small>${u}</small></span><span class="sub">${d}</span></div>`).join('');

  const groups = [
    {title: 'Aero', sub: 'Downforce, drag and balance', charts: [
      {title: 'Downforce', finding: `<b>${g300.toFixed(1)} g</b> of cornering at 300 km/h, <b>${g80.toFixed(1)} g</b> at 80.`,
        note: 'Maximum lateral grip with fresh tyres, for three wing settings. Downforce grows with speed squared, so fast corners are taken far faster than slow ones.',
        rows: c.speed, o: {series: wingSeries('corner', w => cap(wingName(w))), xName: 'Speed', xFmt: v => v + ' km/h', fmt: v => v.toFixed(1) + ' g', xInteger: false, yMin: 0}},
      {title: 'Wing trade-off', finding: `Top speed <b>${topLow} km/h</b> with low wings, <b>${topHigh}</b> with high.`,
        note: 'Braking (solid) and acceleration (dashed), in g, against speed. Both wing angles are part of the car setup, so every team finds its own compromise.',
        rows: c.speed, o: {series: [...wingSeries('brake', w => 'Brake, ' + wingName(w)), {key: 'accel0', name: 'Accel, low wing', color: WINGS[0], dash: true},
          {key: 'accel1', name: 'Accel, high wing', color: WINGS[1], dash: true}], xName: 'Speed', xFmt: v => v + ' km/h', fmt: v => v.toFixed(1) + ' g', xInteger: false, yMin: 0}},
      {title: 'Aero balance', finding: 'More front wing: <b>sharp turn-in</b>, loose rear. More rear: <b>stable</b> but lazy.',
        note: 'Share of the downforce on the front axle, against the front wing setting, for three rear wing settings.',
        rows: c.balance, o: {series: [0, 0.5, 1].map(w => ({key: 'b' + w, name: `Rear ${w * 100}%`, color: WINGS[w]})), xName: 'Front wing', xFmt: v => v + '%', fmt: v => v.toFixed(0) + '%', xInteger: false}},
      {title: 'Corner speed', finding: 'Past a certain radius a high-downforce car is <b>flat out</b>: the line stops.',
        note: 'Steady-state speed limit against corner radius, with fresh tyres, for three wing settings.',
        rows: c.corner, o: {series: wingSeries('v', w => cap(wingName(w))), xName: 'Radius', xFmt: v => v + ' m', fmt: v => v.toFixed(0) + ' km/h', xInteger: false, yMin: 0, yMax: 400}},
    ]},
    {title: 'Tyres', sub: 'Grip, temperature and wear', charts: [
      {title: 'Slip angle', finding: 'Tyres peak at about <b>6° of slip</b>, then let go.',
        note: 'Lateral force as a share of the available grip, against slip angle. The wider rears are stiffer and grip more, which keeps the car stable.',
        rows: c.tyre, o: {series: [{key: 'front', name: 'Front', color: SLOTS[0]}, {key: 'rear', name: 'Rear', color: SLOTS[1]}], xName: 'Slip', xFmt: v => v + '°', fmt: v => v.toFixed(2), xInteger: false}},
      {title: 'Compounds', finding: '<b>Softs grip most</b>, but only when hot.',
        note: `Grip against tyre temperature. Softs wear ${COMPOUNDS[0].wearRate}× as fast as mediums, hards ${COMPOUNDS[2].wearRate}×. Tyres leave the pits at ${T_BLANKET} °C.`,
        rows: c.temp, o: {series: COMPOUNDS.map((k, i) => ({key: 'c' + i, name: cap(k.name), color: ['#e8202a', '#f5c518', '#e9e9ee'][i] ?? k.color})), xName: 'Temperature', xFmt: v => v + ' °C', fmt: v => v.toFixed(2), xInteger: false, yMin: 0.75, yMax: 1}},
      {title: 'Wear', finding: 'Worn tyres fall off a <b>cliff past 70%</b>.',
        note: 'Grip against wear. Sliding wears the tyres, so pushing too hard costs grip later in the stint.',
        rows: c.wear, o: {series: [{key: 'grip', name: 'Grip', color: SLOTS[0]}], xName: 'Wear', xFmt: v => v + '%', fmt: v => v.toFixed(2), xInteger: false, yMin: 0.7, yMax: 1}},
    ]},
    {title: 'Racing', sub: 'Following other cars, and contact', charts: [
      {title: 'Dirty air & slipstream', finding: 'Following: <b>slower in corners</b>, <b>faster on straights</b>.',
        note: 'Directly behind another car: downforce lost in its dirty air, and drag saved in its slipstream, against the gap. Dirty air also heats the tyres.',
        rows: c.wake, o: {series: [{key: 'down', name: 'Downforce lost', color: SLOTS[0]}, {key: 'drag', name: 'Drag saved', color: SLOTS[1]}], xName: 'Gap', xFmt: v => v + ' m', fmt: v => v.toFixed(0) + '%', xInteger: false, yMin: 0}},
      {title: 'Damage', finding: 'Damage grows <b>fast with impact speed</b>.',
        note: 'Damage from one hit, against the closing speed at the contact. 100% chassis or suspension damage retires the car. Puncture: the chance per wheel-to-car contact. Training has no damage yet.',
        rows: c.damage, o: {series: [{key: 'chassis', name: 'Chassis', color: SLOTS[0]}, {key: 'wing', name: 'Front wing', color: SLOTS[1]},
          {key: 'susp', name: 'Suspension', color: SLOTS[2]}, {key: 'punct', name: 'Puncture', color: SLOTS[3]}], xName: 'Impact', xFmt: v => v.toFixed(0) + ' km/h', fmt: v => v.toFixed(0) + '%', xInteger: false, yMin: 0, yMax: 100}},
    ]},
  ];
  const host = root.querySelector('.groups');
  for (const g of groups) {
    const sec = document.createElement('section');
    sec.innerHTML = `<div class="group-title"><span class="label kicker">${g.title}</span><span class="muted">${g.sub}</span></div><div class="grid3"></div>`;
    host.appendChild(sec);
    for (const s of g.charts) {
      const div = document.createElement('div'); sec.querySelector('.grid3').appendChild(div);
      new LineChart(div, {title: s.title, finding: s.finding, note: s.note, ...s.o, height: 210, label: `${s.title}: ${s.finding.replace(/<[^>]+>/g, '')}`}).update(s.rows);
    }
  }
  const rows = [
    ['Mass (car + driver, no fuel)', `${CAR.mass} kg`], ['Power', `${CAR.power / 1000} kW (${Math.round(CAR.power / 745.7)} hp)`],
    ['Wheelbase / CG to front axle', `${CAR.wheelbase} m / ${CAR.a} m (front-heavy)`], ['Peak tyre friction', CAR.mu],
    ['Front downforce coefficient (ClA)', `${CAR.clfBase} – ${CAR.clfBase + CAR.clfRange} (front wing setting)`],
    ['Rear downforce coefficient (ClA)', `${CAR.clrBase} – ${CAR.clrBase + CAR.clrRange} (rear wing setting)`],
    ['Drag coefficient (CdA)', `${CAR.cdaBase} – ${(CAR.cdaBase + CAR.cdaFront + CAR.cdaRear).toFixed(2)}`],
    ['Max steering at the wheels', `${(CAR.maxSteer * 180 / Math.PI).toFixed(0)}° at ${(CAR.steerRate * 180 / Math.PI).toFixed(0)}°/s`],
    ['Max braking force', `${CAR.maxBrakeForce / 1000} kN (rear brake-by-wire, no ABS on the fronts)`],
    ['Tyre wear / heating', `${WEAR_K} per J of sliding / ${HEAT_K} °C per J, cooling ${COOL_K}/s, ambient ${T_AMBIENT} °C`],
    ['Simulation step', '1/120 s; drivers decide 10 times a second (every 0.1 s)'],
  ];
  root.querySelector('.spec').innerHTML = `<tbody>${rows.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join('')}</tbody>`;
  return {show() {}};
}
