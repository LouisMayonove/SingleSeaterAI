// A circuit in numbers: fastest possible lap and speed profile, tightest corner, corners, longest straight, widths, run-off.
import {reachableSpeed} from '../limits.js';

export function stats(tr) {
  // the fastest the car can go at each point on a flying lap: grip in corners, braking for what comes
  // next, and what the engine can gain out of the corner before (mid wings, fresh tyres)
  const n = tr.n, prof = reachableSpeed(tr);
  let lap = 0, kmax = 0, corners = 0, inCorner = false, straight = 0, run = 0;
  let wMin = Infinity, wMax = 0, rMin = Infinity;
  for (let i = 0; i < n; i++) {
    lap += tr.segLen[i] / prof[i];
    const k = Math.abs(tr.curv[i]);
    kmax = Math.max(kmax, k);
    if (k > 1 / 150 && !inCorner) corners++;
    inCorner = k > 1 / 300 ? (inCorner || k > 1 / 150) : false;
    run = k < 1 / 500 ? run + tr.segLen[i] : 0; straight = Math.max(straight, run);
    wMin = Math.min(wMin, 2 * tr.hw[i]); wMax = Math.max(wMax, 2 * tr.hw[i]);
    rMin = Math.min(rMin, tr.wallL[i] - tr.hw[i], tr.wallR[i] - tr.hw[i]);
  }
  return {prof, lap, radius: 1 / kmax, corners, straight, wMin, wMax, runoffMin: rMin};
}
