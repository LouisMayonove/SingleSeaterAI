// Builds mockups/data.js from the real engine: circuit outlines, speed limit and width along the lap,
// track stats, and the Physics tab's curves. The mockups read it as window.MOCK, so they open from file://.
//   node mockups/build-data.mjs
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setCircuits, withTum, getTrack} from '../web/js/tracks.js';
import {speedProfile} from '../web/js/limits.js';
import {G, RHO, CAR, COMPOUNDS} from '../web/js/config.js';
import {T_BLANKET} from '../web/js/physics.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const readJson = f => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
const circuits = withTum(readJson(path.join(here, '../web/tracks/circuits.json')), readJson(path.join(here, '../web/tracks/tum-widths.json')));
setCircuits(circuits);
const r1 = v => Math.round(v * 10) / 10, r3 = v => Math.round(v * 1000) / 1000;

// same statistics as web/js/tabs/tracks.js
function stats(tr) {
  const n = tr.n, prof = speedProfile(tr, 1);
  let kmax = 0, corners = 0, inCorner = false, straight = 0, run = 0, wMin = Infinity, wMax = 0, rMin = Infinity;
  for (let i = 0; i < n; i++) {
    const k = Math.abs(tr.curv[i]);
    kmax = Math.max(kmax, k);
    if (k > 1 / 150 && !inCorner) corners++;
    inCorner = k > 1 / 300 ? (inCorner || k > 1 / 150) : false;
    run = k < 1 / 500 ? run + tr.segLen[i] : 0; straight = Math.max(straight, run);
    wMin = Math.min(wMin, 2 * tr.hw[i]); wMax = Math.max(wMax, 2 * tr.hw[i]);
    rMin = Math.min(rMin, tr.wallL[i] - tr.hw[i], tr.wallR[i] - tr.hw[i]);
  }
  return {prof, radius: 1 / kmax, corners, straight, wMin, wMax, runoffMin: rMin};
}

const keys = [...circuits.circuits.map(c => `real:${c.id}`), 'gen:1006', 'gen:1007'];
const tracks = keys.map(key => {
  const tr = getTrack(key), s = stats(tr), meta = circuits.circuits.find(c => `real:${c.id}` === key);
  const step = Math.max(1, Math.round(tr.n / 360));
  const pts = [], prof = [], width = [], edges = [];
  for (let i = 0; i < tr.n; i += step) {
    // world y points north; SVG y points down
    pts.push([r1(tr.px[i]), r1(-tr.py[i])]);
    edges.push([r1(tr.hw[i]), r1(tr.wallL[i]), r1(tr.wallR[i])]);
    prof.push([r3(tr.cum[i] / 1000), Math.round(s.prof[i] * 3.6)]);
    width.push([r3(tr.cum[i] / 1000), r1(2 * tr.hw[i])]);
  }
  return {
    key, name: meta ? meta.name : `Generated #${key.split(':')[1]}`,
    sub: meta ? `${meta.country} · real circuit from OpenStreetMap · official lap ${(meta.officialLength / 1000).toFixed(3)} km` : `Generated from seed ${tr.seed}`,
    real: !!meta, length: r3(tr.length / 1000), corners: s.corners, radius: Math.round(s.radius), straight: Math.round(s.straight / 10) / 100,
    width: s.wMin === s.wMax ? `${s.wMin.toFixed(1)} m` : `${s.wMin.toFixed(1)} – ${s.wMax.toFixed(1)} m`, runoff: r1(s.runoffMin),
    widthData: meta?.widthSources ? Object.entries(meta.widthSources).map(([k, v]) => `${v} ${k}`).join(', ') : null,
    top: Math.max(...prof.map(p => p[1])), slowest: Math.min(...prof.map(p => p[1])),
    pts, edges, prof, widthProf: width,
  };
});

// same curves as web/js/tabs/physics.js
const range = (a, b, step) => Array.from({length: Math.round((b - a) / step) + 1}, (_, i) => +(a + i * step).toFixed(6));
const sp = CAR, m = sp.mass + 15, rg = 1 + sp.rearGripRange / 2, L = sp.wheelbase;
const aero = w => { const clf = sp.clfBase + sp.clfRange * w, clr = sp.clrBase + sp.clrRange * w; return {clf, clr, cla: clf + clr, cda: sp.cdaBase + (sp.cdaFront + sp.cdaRear) * w}; };
const speed = range(40, 340, 10).map(kmh => {
  const v = kmh / 3.6, q = 0.5 * RHO * v * v, r = {x: kmh};
  for (const w of [0, 0.5, 1]) {
    const a = aero(w), fz = m * G + q * a.cla;
    r['corner' + w] = r3(sp.mu * fz * (1 + rg) / 2 / m / G);
    r['brake' + w] = r3((Math.min(sp.maxBrakeForce, sp.mu * fz) + q * a.cda) / m / G);
    const drive = Math.min(sp.power / v, sp.maxDriveForce, sp.mu * rg * (m * G * sp.a / L + q * a.clr));
    r['accel' + w] = r3((drive - q * a.cda - sp.rollingResist * m * G) / m / G);
  }
  return r;
});
const top = w => Math.round((2 * sp.power / (RHO * aero(w).cda)) ** (1 / 3) * 3.6);
const corner = range(15, 400, 5).map(R => {
  const r = {x: R};
  for (const w of [0, 0.5, 1]) { const d = 1 / R - sp.mu * 0.5 * RHO * aero(w).cla / m; const v = d > 1e-6 ? Math.sqrt(sp.mu * G / d) * 3.6 : Infinity; r['v' + w] = v < 380 ? Math.round(v) : null; }
  return r;
});
const balance = range(0, 1, 0.05).map(fw => { const r = {x: Math.round(fw * 100)}, clf = sp.clfBase + sp.clfRange * fw; for (const rw of [0, 0.5, 1]) r['b' + rw] = r1(100 * clf / (clf + sp.clrBase + sp.clrRange * rw)); return r; });
const tyre = range(-15, 15, 0.5).map(deg => { const a = deg * Math.PI / 180; return {x: deg, front: r3(Math.sin(sp.mfC * Math.atan(sp.mfB * a))), rear: r3(rg * Math.sin(sp.mfC * Math.atan(sp.mfBRear * a)))}; });
const temp = range(30, 160, 2).map(T => { const r = {x: T}; COMPOUNDS.forEach((c, k) => { r['c' + k] = r3(c.grip * Math.min(1, Math.max(0.8, 1 - 7e-5 * (T - c.tOpt) ** 2))); }); return r; });
const wear = range(0, 1, 0.02).map(w => ({x: Math.round(w * 100), grip: r3(1 - 0.12 * w - 1.5 * Math.max(w - 0.7, 0) ** 2)}));
const wake = range(0, 160, 4).map(g => ({x: g, down: r1(40 * Math.exp(-g / 45)), drag: r1(35 * Math.exp(-g / 22))}));
const damage = range(0, 30, 0.5).map(sev => ({x: r1(sev * 3.6), chassis: r1(100 * Math.min((Math.max(sev - 3, 0) / 20) ** 2, 1)), wing: r1(100 * Math.min(Math.max(sev - 2.5, 0) / 9, 1)),
  susp: r1(100 * Math.min(Math.max(sev - 6, 0) / 12, 1)), punct: r1(100 * Math.min(Math.max((sev - 2) / 7, 0), 0.85))}));
const at = (rows, key, x) => rows.reduce((b, r) => Math.abs(r.x - x) < Math.abs(b.x - x) ? r : b)[key];
const physics = {speed, corner, balance, tyre, temp, wear, wake, damage,
  facts: {g300: at(speed, 'corner0.5', 300), g80: at(speed, 'corner0.5', 80), topLow: top(0), topHigh: top(1),
    softWear: COMPOUNDS[0].wearRate, hardWear: COMPOUNDS[2].wearRate, blanket: T_BLANKET},
  spec: [
    ['Mass (car + driver, no fuel)', `${CAR.mass} kg`], ['Power', `${CAR.power / 1000} kW (${Math.round(CAR.power / 745.7)} hp)`],
    ['Wheelbase / CG to front axle', `${CAR.wheelbase} m / ${CAR.a} m (front-heavy)`], ['Peak tyre friction', String(CAR.mu)],
    ['Front downforce coefficient (ClA)', `${CAR.clfBase} – ${CAR.clfBase + CAR.clfRange} (front wing setting)`],
    ['Rear downforce coefficient (ClA)', `${CAR.clrBase} – ${CAR.clrBase + CAR.clrRange} (rear wing setting)`],
    ['Drag coefficient (CdA)', `${CAR.cdaBase} – ${(CAR.cdaBase + CAR.cdaFront + CAR.cdaRear).toFixed(2)}`],
    ['Max steering at the wheels', `${(CAR.maxSteer * 180 / Math.PI).toFixed(0)}° at ${(CAR.steerRate * 180 / Math.PI).toFixed(0)}°/s`],
    ['Max braking force', `${CAR.maxBrakeForce / 1000} kN (rear brake-by-wire, no ABS on the fronts)`],
    ['Simulation step', '1/120 s; drivers decide 20 times a second'],
  ]};

const out = `// Generated by mockups/build-data.mjs from the real engine. Do not edit by hand.\nwindow.MOCK = ${JSON.stringify({attribution: circuits.attribution, tracks, physics})};\n`;
fs.writeFileSync(path.join(here, 'data.js'), out);
console.log(`data.js: ${tracks.length} tracks, ${(out.length / 1024).toFixed(0)} KiB`);
