// Local test only, 127.0.0.1: the built launcher, plus the user's own install under /p2/ with Range support. Never published.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const common = '/home/dbenton/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common';
// /p2/: Portal 2's install; /p1/ and ?game=portal: the original Portal's
const games = { portal2: { install: common + '/Portal 2', roots: ['portal2', 'platform', 'update', 'portal2_dlc1', 'portal2_dlc2'] }, portal: { install: common + '/Portal', roots: ['portal', 'hl2', 'platform'] } };
const install = games.portal2.install;
// Local test mods, outside the repo: served inside the game's own custom folder (Portal's gameinfo mounts portal/custom/*), with ?mod=name
const mods = { wcs_portaltfv: { game: 'portal', dir: '/home/dbenton/p2mods/portal1_wcs_tfv' } };
const out = path.join(__dirname, 'out');
const lists = {};
const walk = (d, rel, o) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel + '/' + e.name; if (e.isDirectory()) { if (!/^(bin|maps\/soundcache)$/.test(e.name)) walk(path.join(d, e.name), r, o); } else if (e.isFile()) o.push([r, fs.statSync(path.join(d, e.name)).size]); } };
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
http.createServer((req, res) => {
  const h = { 'Document-Policy': 'js-profiling', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  const u = decodeURIComponent(req.url.split('?')[0]);
  if (u === '/log') { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { fs.appendFileSync(path.join(out, 'log.txt'), b + '\n'); res.writeHead(200, h); res.end(); }); return; }
  if (u === '/filelist.json') {
    const g = games[(/game=([a-z0-9]+)/.exec(req.url) || [])[1]] ? (/game=([a-z0-9]+)/.exec(req.url))[1] : 'portal2', G = games[g];
    if (!lists[g]) { lists[g] = []; for (const r of G.roots) if (fs.existsSync(path.join(G.install, r))) walk(path.join(G.install, r), r, lists[g]); }
    const mn = (/mod=([a-z0-9_]+)/.exec(req.url) || [])[1], M = mods[mn];
    let list = lists[g];
    if (M && M.game === g) { if (!M.list) { M.list = []; walk(M.dir, g + '/custom/' + mn, M.list); } list = M.list.concat(list); }
    res.writeHead(200, { ...h, 'content-type': 'application/json' }); return res.end(JSON.stringify(list));
  }
  const lifter = path.join(__dirname, '..', 'lifter');
  const p1 = games.portal.install;
  const mm = /^\/p1\/portal\/custom\/([a-z0-9_]+)\/(.*)$/.exec(u);
  if (mm && mods[mm[1]]) { const md = mods[mm[1]].dir, fm = path.join(md, path.normalize(mm[2])); if (!fm.startsWith(md)) { res.writeHead(403, h); return res.end(); } return sendFile(fm, req, res, h); }
  if (u.startsWith('/p1/')) {
    const f1 = path.join(p1, path.normalize(u.slice(4))); if (!f1.startsWith(p1)) { res.writeHead(403, h); return res.end(); }
    // Linux files gone from the install (the game switched to Proton, which swaps in the Windows build): the Linux binaries depot,
    // downloaded beside it with Steam's console: download_depot 400 404 <manifest>
    if (!fs.existsSync(f1)) { const d404 = path.resolve(common, '../../steamrt64/steamapps/content/app_400/depot_404'), f2 = path.join(d404, path.normalize(u.slice(4))); if (f2.startsWith(d404) && fs.existsSync(f2)) return sendFile(f2, req, res, h); }
    return sendFile(f1, req, res, h);
  }
  const f = u.startsWith('/p2/') ? path.join(install, path.normalize(u.slice(4))) : u.startsWith('/lifter/') ? path.join(lifter, path.normalize(u.slice(8))) : path.join(out, path.normalize(u === '/' ? 'hl2_launcher.html' : u));
  if (u.startsWith('/p2/') ? !f.startsWith(install) : u.startsWith('/lifter/') ? !f.startsWith(lifter) : !f.startsWith(out)) { res.writeHead(403, h); return res.end(); }
  sendFile(f, req, res, h);
}).listen(8766, '127.0.0.1');
function sendFile(f, req, res, h) {
  fs.stat(f, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, h); return res.end(); }
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || ''), ct = { 'content-type': types[path.extname(f)] || 'application/octet-stream' };
    if (req.method === 'HEAD') { res.writeHead(200, { ...h, ...ct, 'content-length': st.size }); return res.end(); }
    if (m) { const a = +m[1], b = Math.min(m[2] ? +m[2] : st.size - 1, st.size - 1), pad = req.headers['x-pad'] ? 1 : 0; res.writeHead(206, { ...h, ...ct, 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 + pad }); if (pad) res.write('.'); fs.createReadStream(f, { start: a, end: b }).pipe(res); } else { res.writeHead(200, { ...h, ...ct, 'content-length': st.size }); fs.createReadStream(f).pipe(res); }
  });
}
