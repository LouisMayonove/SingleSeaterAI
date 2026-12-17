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
  const specs = [
    {title: `Downforce: ${at(c.speed, 'corner0.5', 300).toFixed(1)} g of cornering at 300 km/h, ${at(c.speed, 'corner0.5', 80).toFixed(1)} g at 80`,
      note: 'Maximum lateral grip with fresh tyres. Downforce grows with speed squared, so fast corners are taken far faster than slow ones.',
      rows: c.speed, o: {series: wingSeries('corner'), xName: 'Speed (km/h)', fmt: v => v.toFixed(1) + ' g', xInteger: false, yMin: 0}},
    {title: `Wing trade-off: top speed ${c.top(0).toFixed(0)} km/h with low wings, ${c.top(1).toFixed(0)} with high`,
      note: 'Braking (solid) and acceleration (dashed). Both wing angles are part of the car setup, so every team finds its own compromise.',
      rows: c.speed, o: {series: [...wingSeries('brake', w => 'brake, ' + wingName(w)), {key: 'accel0', name: 'accel, low wing', color: WINGS[0], dash: true},
        {key: 'accel1', name: 'accel, high wing', color: WINGS[1], dash: true}], xName: 'Speed (km/h)', fmt: v => v.toFixed(1) + ' g', xInteger: false, yMin: 0}},
    {title: 'Aero balance: front wing against rear wing',
      note: 'Share of downforce on the front axle. More front: sharp turn-in but a loose rear at speed. More rear: stable but lazy.',
      rows: c.balance, o: {series: [0, 0.5, 1].map(w => ({key: 'b' + w, name: `rear wing ${w * 100}%`, color: WINGS[w]})), xName: 'Front wing (%)', fmt: v => v.toFixed(0) + '%', xInteger: false}},
    {title: 'Corner speed by radius',
      note: 'Steady-state limit with fresh tyres. Past a certain radius a high-downforce car is flat out (the line stops).',
      rows: c.corner, o: {series: wingSeries('v'), xName: 'Corner radius (m)', fmt: v => v.toFixed(0) + ' km/h', xInteger: false, yMin: 0, yMax: 400}},
    {title: 'Tyres peak at about 6° of slip, then let go',
      note: 'Lateral force as a share of available grip. The wider rears are stiffer and grip more, which keeps the car stable.',
      rows: c.tyre, o: {series: [{key: 'front', name: 'Front', color: SLOTS[0]}, {key: 'rear', name: 'Rear', color: SLOTS[1]}], xName: 'Slip angle (°)', fmt: v => v.toFixed(2), xInteger: false}},
    {title: 'Compounds: softs grip most, but only when hot',
      note: `Grip against tyre temperature. Softs wear ${COMPOUNDS[0].wearRate}× as fast as mediums, hards ${COMPOUNDS[2].wearRate}×. Tyres leave the pits at ${T_BLANKET} °C.`,
      rows: c.temp, o: {series: COMPOUNDS.map((k, i) => ({key: 'c' + i, name: k.name[0].toUpperCase() + k.name.slice(1), color: k.color})), xName: 'Tyre temperature (°C)', fmt: v => v.toFixed(2), xInteger: false, yMin: 0.75, yMax: 1}},
    {title: 'Worn tyres fall off a cliff past 70%',
      note: 'Grip against wear. Sliding wears the tyres, so pushing too hard costs grip later in the stint.',
      rows: c.wear, o: {series: [{key: 'grip', name: 'Grip', color: SLOTS[0]}], xName: 'Wear (%)', fmt: v => v.toFixed(2), xInteger: false, yMin: 0.7, yMax: 1}},
    {title: 'Following: slower in corners, faster on straights',
      note: 'Directly behind another car: downforce lost in its dirty air, and drag saved in its slipstream. Dirty air also heats the tyres.',
      rows: c.wake, o: {series: [{key: 'down', name: 'Downforce lost', color: SLOTS[0]}, {key: 'drag', name: 'Drag saved', color: SLOTS[1]}], xName: 'Gap behind (m)', fmt: v => v.toFixed(0) + '%', xInteger: false, yMin: 0}},
    {title: 'Damage grows fast with impact speed',
      note: 'Damage from one hit (closing speed at the contact). 100% chassis or suspension retires the car. Puncture: chance per wheel-to-car contact.',
      rows: c.damage, o: {series: [{key: 'chassis', name: 'Chassis', color: SLOTS[0]}, {key: 'wing', name: 'Front wing', color: SLOTS[1]},
        {key: 'susp', name: 'Suspension', color: SLOTS[2]}, {key: 'punct', name: 'Puncture chance', color: SLOTS[3]}], xName: 'Impact speed (km/h)', fmt: v => v.toFixed(0) + '%', xInteger: false, yMin: 0, yMax: 100}},
  ];
  const grid = root.querySelector('.charts');
  for (const s of specs) {
    const div = document.createElement('div'); grid.appendChild(div);
    new LineChart(div, {title: s.title, note: s.note, ...s.o, height: 200}).update(s.rows);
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
    ['Simulation step', '1/120 s; drivers decide 20 times a second'],
  ];
  root.querySelector('.spec').innerHTML = rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('');
  return {show() {}};
}
