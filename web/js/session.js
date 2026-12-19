// Runs a season (rl/season.js) on the page's worker threads: one step at a time (a training round, a
// practice round, qualifying, a race), saving after each, until the user pauses or the season reaches a
// step it stops before. The screens listen through the callbacks; nothing here draws.
//
//   const runner = new SeasonRunner(season, pool, {onStep, onProgress, onError, save});
//   await runner.run({stopBefore: 'races'});    // 'races' (qualifying and races; default), 'sessions', 'nothing'
//   runner.pause();                             // stops after the step under way
//   const r = await runner.readiness();         // the readiness test races (season.readiness)
//
// onStep({kind, info, result, seconds}): after every step, with `info` = season.info() for the next one;
//   for a race, `result` is its result (shown only once watched or skipped: season.markSeen).
// onProgress(done, total, info): while a step's jobs come back.

export class SeasonRunner {
  constructor(season, pool, {onStep = null, onProgress = null, onError = null, save = null} = {}) {
    Object.assign(this, {season, pool, onStep, onProgress, onError, save, running: false, pausing: false});
  }

  // Run steps until paused, or until the next step is one to stop before. The first step always runs
  // (the user asked for it).
  async run({stopBefore = 'races'} = {}) {
    if (this.running) return;
    this.running = true; this.pausing = false;
    try {
      let first = true;
      while (!this.pausing) {
        const before = this.season.info();
        if (!first && this.stopHere(before, stopBefore)) break;
        if (!await this.step()) break;
        first = false;
        const now = this.season.info();
        if (stopBefore === 'sessions' && now.session !== before.session) break;
      }
    } finally { this.running = false; this.pausing = false; }
  }
  stopHere(info, stopBefore) {
    if (info.stage !== 'preseason' && info.stage !== 'season') return true;
    return stopBefore !== 'nothing' && info.stop;
  }
  pause() { if (this.running) this.pausing = true; }

  // One step; false when there is nothing to do or it failed.
  async step() {
    const next = this.season.next();
    if (!next) return false;
    const info = this.season.info(), t0 = performance.now();
    let results;
    try {
      results = await this.pool.run(next.jobs, (d, n) => this.onProgress?.(d, n, info));
    } catch (err) {
      this.onError?.(err);
      return false;
    }
    const seconds = (performance.now() - t0) / 1000;
    this.season.complete(results, seconds);
    if (this.save) { try { await this.save(this.season.state()); } catch (err) { this.onError?.(err); } }
    this.onStep?.({kind: next.kind, info: this.season.info(), result: next.kind === 'race' ? results[0] : null, seconds});
    return true;
  }

  // The readiness test races, on the workers; stored in season.readiness and saved.
  async readiness() {
    const results = await this.pool.run(this.season.readinessJobs());
    const r = this.season.readinessResult(results);
    if (this.save) await this.save(this.season.state());
    return r;
  }
}
