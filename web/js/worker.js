// Web Worker: trains one team for a round (driving with exploration, then a PPO update) and
// evaluates its driver, off the main thread; or runs a season's race or one team's qualifying (weekend.js).
import {setCircuits, getTrack} from './tracks.js';
import {runTeamJob} from './rl/teams.js';
import {runRace, qualify} from './rl/weekend.js';

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') { setCircuits(m.circuits); return; }
  if (m.type === 'job') {
    try {
      const t0 = performance.now();
      const j = m.job;
      const result = j.kind === 'race' ? {kind: 'race', ...runRace(j.spec, getTrack)} : j.kind === 'qualify' ? {kind: 'qualify', ...qualify(j, getTrack)} : runTeamJob(j, getTrack);
      result.ms = performance.now() - t0;
      self.postMessage({type: 'result', id: m.id, result});
    } catch (err) {
      self.postMessage({type: 'error', id: m.id, error: String(err && err.stack || err)});
    }
  }
};
