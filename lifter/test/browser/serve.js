// Local only: serves lifter/ and the user's own server.dll on 127.0.0.1 for the browser check.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const dll = '/home/dbenton/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Portal 2/portal2/bin/server.dll';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
http.createServer((req, res) => {
  const u = req.url.split('?')[0], f = u === '/dll/server.dll' ? dll : path.join(root, path.normalize(u));
  if (u !== '/dll/server.dll' && !f.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, d) => { if (err) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); });
}).listen(8765, '127.0.0.1');
