// Worker for the profiling at the end of the pre-season (screens/profiling.js): runs one test job.
import {setCircuits, getTrack} from '../tracks.js';
import {runProfileJob} from './profiling.js';

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') { setCircuits(m.circuits); return; }
  try { self.postMessage({type: 'result', id: m.id, result: runProfileJob(m.job, getTrack)}); }
  catch (err) { self.postMessage({type: 'error', id: m.id, error: String(err?.stack || err)}); }
};
