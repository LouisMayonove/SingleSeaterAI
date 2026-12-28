// Startup check of the pages in a real browser (no dependencies):  node tools/smoke.mjs [--season]
// Opens every page in a headless Chrome or Chromium, starts a quick season and opens a team card and every guide page;
// fails on any error in the page, its workers or its files. The GitHub Pages workflow runs it before publishing.
// --season: also watches the quick season to its champion (some minutes).
// The browser: $CHROME, else one found on the PATH or installed by Playwright.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SEASON = process.argv.includes('--season');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function findBrowser() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'])
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) if (fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  for (const d of fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse() : [])
    for (const f of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux64/chrome', 'chrome-linux/headless_shell', 'chrome-linux/chrome'])
      if (fs.existsSync(path.join(cache, d, f))) return path.join(cache, d, f);
  return null;
}
const exe = findBrowser();
if (!exe) { console.error('No Chrome or Chromium found: set CHROME to its path.'); process.exit(1); }

// ---------------------------------------------------------------- the server and the browser
const port = await new Promise(done => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
const server = spawn(process.execPath, [path.join(HERE, 'serve.mjs'), String(port)], {stdio: ['ignore', 'pipe', 'inherit']});
await new Promise((ok, no) => { server.stdout.once('data', ok); server.once('exit', () => no(new Error('the server did not start'))); });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'singleseater-smoke-'));
// the DevTools protocol over a pipe: messages on file descriptors 3 (to the browser) and 4 (from it), ended by a zero byte
const browser = spawn(exe, ['--headless', '--remote-debugging-pipe', '--no-sandbox', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`],
  {stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
let seq = 0, buf = '';
const waiting = new Map(), sessions = new Map();
browser.stdio[4].setEncoding('utf8').on('data', d => {
  const parts = (buf + d).split('\0'); buf = parts.pop();
  for (const p of parts) {
    const m = JSON.parse(p), w = waiting.get(m.id);
    if (w) { waiting.delete(m.id); m.error ? w.no(new Error(m.error.message)) : w.ok(m.result); }
    else sessions.get(m.sessionId)?.(m);
  }
});
const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
  const id = ++seq; waiting.set(id, {ok, no});
  browser.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
});
function stop() { browser.kill(); server.kill(); }
process.on('exit', stop);

// ---------------------------------------------------------------- one page, in its own profile
async function open(url) {
  const {browserContextId} = await send('Target.createBrowserContext');
  const {targetId} = await send('Target.createTarget', {url: 'about:blank', browserContextId, width: 1280, height: 800});
  const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
  const errors = [];
  const listen = id => sessions.set(id, ({method, params: p}) => {
    if (method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text);
    if (method === 'Runtime.consoleAPICalled' && p.type === 'error') errors.push(p.args.map(a => a.description ?? a.value).join(' '));
    if (method === 'Log.entryAdded' && p.entry.level === 'error' && !p.entry.url?.endsWith('/favicon.ico')) errors.push(`${p.entry.text} ${p.entry.url ?? ''}`);
    if (method === 'Target.attachedToTarget') watch(p.sessionId);          // a worker
  });
  const watch = id => { listen(id); return Promise.all(['Runtime.enable', 'Log.enable'].map(m => send(m, {}, id).catch(() => {}))); };
  await watch(sessionId);
  await send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId);
  await send('Page.navigate', {url: `http://localhost:${port}${url}`}, sessionId);
  const run = async expression => {
    const r = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (what, expression, seconds = 60) => {
    for (const end = Date.now() + 1000 * seconds; Date.now() < end; await sleep(200)) {
      if (errors.length) throw new Error(errors.join('\n'));
      if (await run(expression).catch(() => false)) return;
    }
    throw new Error(`timed out waiting for: ${what}`);
  };
  return {run, until, errors, close: () => send('Target.disposeBrowserContext', {browserContextId})};
}

let failed = 0;
async function check(name, url, steps) {
  const t = Date.now(), page = await open(url);
  let err = null;
  try { await steps(page); await sleep(500); if (page.errors.length) throw new Error(page.errors.join('\n')); } catch (e) { err = e; }
  await page.close();
  if (err) failed++;
  console.log(`${err ? 'FAIL' : 'PASS'}  ${name}  (${((Date.now() - t) / 1000).toFixed(1)} s)${err ? '\n      ' + err.message.replace(/\n/g, '\n      ') : ''}`);
}

const APP = `(await import('/js/main.js')).default`;
await Promise.all([
  check('app: start screen, a season starts and trains, team card', '/?quick', async p => {
    await p.until('the start screen', `document.querySelector('#screen[data-screen=start] [data-act=new]') && !!document.querySelector('.guide-btn')`);
    await p.run(`document.querySelector('[data-act=new]').click()`);
    await p.until('a round trained and saved', `(async () => { const a = ${APP}; return a.screenName === 'preseason' && a.season.pre.round >= 1 && a.id != null; })()`, 120);
    await p.run(`(async () => { (${APP}).openTeam(0); })()`);
    await sleep(1500);
    // saved to a file and read back: the same season
    const same = await p.run(`(async () => {
      const {importRun} = await import('/js/store.js'), a = ${APP};
      let file = null; const make = URL.createObjectURL;
      URL.createObjectURL = b => { file = b; return make.call(URL, b); };
      document.querySelector('#exportBtn').click();
      for (let k = 0; k < 50 && !file; k++) await new Promise(r => setTimeout(r, 100));
      const st = await importRun(file);
      return st.kind === 'season' && st.pre.teams.length === a.season.pre.teams.length && st.pre.round >= 1;
    })()`);
    if (!same) throw new Error('the season saved to a file does not read back');
    if (SEASON) {
      await p.run(`(async () => { (${APP}).closeTeam(); })()`);
      for (const [screen, s] of [['profile', 600], ['weekend', 900]]) {
        await p.until(`the ${screen} screen`, `(async () => (${APP}).screenName === '${screen}')()`, s);
        if (screen === 'profile') { await p.until('the profiling', `(async () => !!(${APP}).season.ui.profile)()`, 900); await sleep(1000); await p.run(`(async () => { (${APP}).profileSeen(); })()`); }
      }
      await p.until('the end of the season', `(async () => (${APP}).season.stage === 'finished')()`, 900);
      await p.run(`(async () => { const a = ${APP}; for (const w of a.season.weekends) for (const r of ['race1', 'race2']) a.season.markSeen(w, r); a.refresh(); })()`);
    }
  }),
  check('guide: every page', '/', async p => {
    await p.until('the guide', `document.querySelector('#screen[data-screen=start]') && !!document.querySelector('.guide-btn')`);
    await p.run(`document.querySelector('.guide-btn').click()`);
    await p.until('its contents', `document.querySelectorAll('a[href^="#guide/"]').length > 5`);
    const pages = await p.run(`[...new Set([...document.querySelectorAll('a[href^="#guide/"]')].map(a => a.getAttribute('href')))]`);
    for (const h of pages) { await p.run(`location.hash = ${JSON.stringify(h)}`); await sleep(250); }
  }),
  check('circuit checker', '/experiments/circuits.html', p => p.until('a circuit', `document.querySelectorAll('#pick option').length >= 10 && document.querySelector('#facts').textContent`)),
  check('experiment viewer', '/experiments/viewer.html', p => p.until('its run list or note', `document.querySelector('#run option') || document.querySelector('#progress').textContent`)),
  check('speed test page', '/speed.html', p => p.until('its button', `!!document.querySelector('#go').onclick`)),
]);
stop();
await sleep(300);
fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
console.log(failed ? `\n${failed} page check(s) failed` : '\nAll pages start.');
process.exit(failed ? 1 : 0);
