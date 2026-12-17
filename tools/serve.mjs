// Serve the app locally (no dependencies):  node tools/serve.mjs [port]
// The app uses ES modules and Web Workers, so it must be served over http, not opened as a file.
// Also serves the experiments folder at /experiments/ (live viewer: /experiments/viewer.html), with
// /experiments/runs listing the experiment logs.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const EXP = path.resolve(ROOT, '..', 'experiments');
const PORT = +(process.argv[2] || 8000);
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.gz': 'application/gzip', '.svg': 'image/svg+xml', '.png': 'image/png'};

http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (url === '/experiments/runs') {
    const dir = path.join(EXP, 'logs'), runs = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.log'))
      .map(f => {
        // state: finished (the log ends with "# done"), running (written in the last 3 min) or stopped
        const file = path.join(dir, f), st = fs.statSync(file), fd = fs.openSync(file, 'r'), tail = Buffer.alloc(Math.min(300, st.size));
        fs.readSync(fd, tail, 0, tail.length, st.size - tail.length); fs.closeSync(fd);
        const state = /# done/.test(tail.toString()) ? 'finished' : Date.now() - st.mtimeMs < 180e3 ? 'running' : 'stopped';
        return {name: f.slice(0, -4), started: st.birthtimeMs, updated: st.mtimeMs, state};
      }).sort((a, b) => b.started - a.started || a.name.localeCompare(b.name)) : [];
    res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-cache'}).end(JSON.stringify(runs));
    return;
  }
  const [base, rel] = url.startsWith('/experiments/') ? [EXP, url.slice('/experiments'.length)] : [ROOT, url];
  const file = path.join(base, rel.endsWith('/') ? rel + 'index.html' : rel);
  if (!file.startsWith(base)) { res.writeHead(403).end(); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, {'Content-Type': 'text/plain'}).end('not found'); return; }
    res.writeHead(200, {'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache'});
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`SingleSeater AI: http://localhost:${PORT}/  (Ctrl+C to stop)`));
