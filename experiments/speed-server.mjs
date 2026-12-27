// Serves web/ and prints what speed.html measures on any device that opens it with ?report (add &auto to start at once).
//   node experiments/speed-server.mjs 8003        then open http://<this computer>:8003/speed.html?report on the phone
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web'), TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css'};
http.createServer((q, r) => {
  if (q.method === 'POST' && q.url === '/report') { let b = ''; q.on('data', d => { b += d; if (b.length > 1e5) q.destroy(); }); q.on('end', () => { console.log(b); r.end('ok'); }); return; }
  const f = path.join(WEB, path.normalize(decodeURIComponent(q.url.split('?')[0])));
  if (!f.startsWith(WEB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, {'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store'}); fs.createReadStream(f).pipe(r);
}).listen(+(process.argv[2] ?? 8003), () => console.log('ready'));
