// A pool of Web Workers that runs a list of jobs in parallel and returns the results in order.

export class WorkerPool {
  constructor(size, circuits) {
    this.circuits = circuits;
    this.workers = [];
    this.resize(size);
  }

  resize(size) {
    size = Math.max(1, size | 0);
    while (this.workers.length > size) this.workers.pop().terminate();
    while (this.workers.length < size) {
      const w = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
      w.postMessage({type: 'init', circuits: this.circuits});
      this.workers.push(w);
    }
  }
  get size() { return this.workers.length; }

  // Run jobs; onProgress(done, total) after each one. Rejects on the first error.
  run(jobs, onProgress = null) {
    return new Promise((resolve, reject) => {
      const results = new Array(jobs.length);
      let next = 0, done = 0, failed = false;
      if (!jobs.length) { resolve(results); return; }
      const feed = w => {
        if (failed || next >= jobs.length) return;
        const id = next++;
        w.postMessage({type: 'job', id, job: jobs[id]});
      };
      for (const w of this.workers) {
        w.onmessage = e => {
          const m = e.data;
          if (m.type === 'error') { failed = true; reject(new Error(m.error)); return; }
          if (m.type !== 'result') return;
          results[m.id] = m.result;
          done++;
          if (onProgress) onProgress(done, jobs.length);
          if (done === jobs.length) resolve(results); else feed(w);
        };
        w.onerror = e => { failed = true; reject(new Error(e.message || 'worker failed to start')); };
        feed(w);
      }
    });
  }

  terminate() { this.workers.forEach(w => w.terminate()); this.workers = []; }
}
