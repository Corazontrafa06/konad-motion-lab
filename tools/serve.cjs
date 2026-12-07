'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const root = path.resolve(__dirname, '../dist/hosted-02');
const config = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const port = Number(process.env.PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be 1..65535');
const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary',
  '.json': 'application/json', '.txt': 'text/plain; charset=utf-8'};
const headers = Object.fromEntries(config.headers[0].headers.map(({key, value}) => [key, value]));
const server = http.createServer((req, res) => {
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, {'Allow': 'GET, HEAD'}).end(); return; }
  let target;
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    target = path.resolve(root, decodeURIComponent(url.pathname.slice(1) || 'index.html'));
  } catch (_) { res.writeHead(400).end(); return; }
  if (!target.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(target, (error, bytes) => {
    if (error) { res.writeHead(404, headers).end(); return; }
    res.writeHead(200, {...headers, 'Content-Type': types[path.extname(target)] || 'application/octet-stream', 'Content-Length': bytes.length});
    res.end(req.method === 'HEAD' ? undefined : bytes);
  });
});
server.listen(port, '127.0.0.1', () => console.log('Konad Motion Lab: http://127.0.0.1:' + port));
server.on('error', error => { console.error(error.message); process.exitCode = 1; });
