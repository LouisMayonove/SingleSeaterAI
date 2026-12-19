// A pool of Web Workers that runs a list of jobs in parallel and returns the results in order.
//
// Watchdog: a job that has not come back long after the others would (a worker the browser froze,
// crashed or lost) would hold the whole round forever. A job running for more than `slowFactor` times
// the slowest job seen so far (and at least `minWait` s) gets a fresh worker and is sent again; the
// result is the same, since a job carries its own random seed. After `retries` such restarts of one job
// the round fails with an error, as any other worker error does. onRestart(jobId, seconds) is told each time.

export class WorkerPool {
  constructor(size, circuits) {
    this.circuits = circuits;
    this.workers = [];
    this.slowest = 0;                  // the longest a job has taken in this pool, s
    this.slowFactor = 10; this.minWait = 60; this.retries = 2; this.checkEvery = 5;   // s
    this.onRestart = null;
    this.resize(size);
  }

  spawn() {
    const w = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
    w.postMessage({type: 'init', circuits: this.circuits});
    return w;
  }

  resize(size) {
    size = Math.max(1, size | 0);
    while (this.workers.length > size) this.workers.pop().terminate();
    while (this.workers.length < size) this.workers.push(this.spawn());
  }
  get size() { return this.workers.length; }

  // Run jobs; onProgress(done, total) after each one. Rejects on the first error.
  run(jobs, onProgress = null) {
    return new Promise((resolve, reject) => {
      const results = new Array(jobs.length), sent = new Map(), tries = new Array(jobs.length).fill(0);   // worker -> {id, t0}
      let next = 0, done = 0, failed = false, timer = null;
      const fail = err => { if (failed) return; failed = true; clearInterval(timer); reject(err); };
      if (!jobs.length) { resolve(results); return; }
      const send = (w, id) => { sent.set(w, {id, t0: performance.now()}); w.postMessage({type: 'job', id, job: jobs[id]}); };
      const feed = w => {
        if (failed || next >= jobs.length) return;
        send(w, next++);
      };
      const listen = w => {
        w.onmessage = e => {
          const m = e.data, s = sent.get(w);
          if (m.type === 'error') { fail(new Error(m.error)); return; }
          if (m.type !== 'result' || failed || !s || s.id !== m.id) return;
          sent.delete(w);
          this.slowest = Math.max(this.slowest, (performance.now() - s.t0) / 1000);
          results[m.id] = m.result;
          done++;
          if (onProgress) onProgress(done, jobs.length);
          if (done === jobs.length) { clearInterval(timer); resolve(results); } else feed(w);
        };
        w.onerror = e => fail(new Error(e.message || 'worker failed to start'));
      };
      timer = setInterval(() => {
        const limit = Math.max(this.minWait, this.slowFactor * this.slowest) * 1000, now = performance.now();
        for (const [w, s] of [...sent]) {
          if (now - s.t0 < limit) continue;
          if (++tries[s.id] > this.retries) { fail(new Error(`a team's job did not finish after ${this.retries + 1} tries of ${Math.round(limit / 1000)} s`)); return; }
          if (this.onRestart) this.onRestart(s.id, (now - s.t0) / 1000);
          sent.delete(w); w.terminate();
          const k = this.workers.indexOf(w), fresh = this.spawn();
          this.workers[k] = fresh; listen(fresh); send(fresh, s.id);
        }
      }, this.checkEvery * 1000);
      for (const w of this.workers) { listen(w); feed(w); }
    });
  }

  terminate() { this.workers.forEach(w => w.terminate()); this.workers = []; }
}
