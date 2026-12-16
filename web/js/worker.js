// Web Worker: runs training jobs (time trials and races) off the main thread.
import {setCircuits, getTrack} from './tracks.js';
import {runJob} from './evolution.js';

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') { setCircuits(m.circuits); return; }
  if (m.type === 'job') {
    try {
      const t0 = performance.now();
      const result = runJob(m.job, getTrack);
      result.ms = performance.now() - t0;
      self.postMessage({type: 'result', id: m.id, result});
    } catch (err) {
      self.postMessage({type: 'error', id: m.id, error: String(err && err.stack || err)});
    }
  }
};
