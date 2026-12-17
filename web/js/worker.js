// Web Worker: trains one team for a round (driving with exploration, then a PPO update) and
// evaluates its driver, off the main thread.
import {setCircuits, getTrack} from './tracks.js';
import {runTeamJob} from './rl/teams.js';

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') { setCircuits(m.circuits); return; }
  if (m.type === 'job') {
    try {
      const t0 = performance.now();
      const result = runTeamJob(m.job, getTrack);
      result.ms = performance.now() - t0;
      self.postMessage({type: 'result', id: m.id, result});
    } catch (err) {
      self.postMessage({type: 'error', id: m.id, error: String(err && err.stack || err)});
    }
  }
};
