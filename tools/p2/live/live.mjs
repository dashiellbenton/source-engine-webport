// Live view of the headless test page, for a second monitor: node tools/p2/live/live.mjs, then open http://127.0.0.1:8790
// It asks the headless control server (127.0.0.1:8799, tools/p2/headless.mjs) only while the page is open, so an unopened tab costs nothing.
//   /frame   the headless page as a JPEG
//   /state   replay progress, web vs desktop player origin at the current command (the wiki demo's view samples), console tail
//   /status  logs/live/status.json (the port's status, as the status artifact has it)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const HP = 'http://127.0.0.1:' + (process.env.HEADLESS_PORT || 8799);
let noFrame = false; // set when the headless page has no /frame; retried when it comes back
const demos = new Map(); // map name -> { cmds ticks, views }

function demoFor(map) {
  if (!map) return null;
  if (demos.has(map)) return demos.get(map);
  let d = null;
  for (const dir of ['logs/demo/wiki', 'logs/demo/portal1', 'logs/demo']) {
    const f = path.join(root, dir, map + '.json');
    if (fs.existsSync(f)) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); d = { ticks: j.cmds.map((c) => c.tick), views: j.views }; break; }
  }
  demos.set(map, d);
  return d;
}

function viewAt(views, tick) { // binary search: the last view sample at or before tick
  let lo = 0, hi = views.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (views[m].tick <= tick) lo = m; else hi = m - 1; }
  return views[lo];
}

const probe = `(() => { const R = Module.p2replay, o = { map: null, i: null, n: null };
  try { if (R) { o.map = R.map; o.i = R.i; o.n = R.cmds.length; const c = R.cmds[Math.max(0, R.i - 1)]; if (c) { o.buttons = c.buttons >>> 0; o.mouse = c.mouse; o.move = c.move; } }
    if (globalThis.__t) { o.web = __t.sorigin().map((x) => +x.toFixed(1)); o.ang = __t.sangles().map((x) => +x.toFixed(1)); o.curtime = +__t.scurtime().toFixed(2); }
    o.mapNow = (Module.p2mapName || (globalThis.__t && __t.mapName && __t.mapName())) || null;
  } catch (e) { o.err = String(e); }
  return o; })()`;

async function hp(p, body) {
  const r = await fetch(HP + p, body ? { method: 'POST', body, signal: AbortSignal.timeout(4000) } : { signal: AbortSignal.timeout(4000) });
  return r;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(fs.readFileSync(path.join(root, 'tools/p2/live/index.html'))); return; }
    if (u.pathname === '/frame') {
      let img = null;
      if (!noFrame) { const r = await hp('/frame?q=' + (u.searchParams.get('q') || 55)); if ((r.headers.get('content-type') || '').startsWith('image/')) img = Buffer.from(await r.arrayBuffer()); else noFrame = true; }
      if (!img) { // a headless page started before /frame existed: its /shot writes the screenshot to a file
        const f = path.join(os.tmpdir(), 'p2live-frame.jpg');
        await hp('/shot?path=' + encodeURIComponent(f)); img = fs.readFileSync(f);
      }
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' }); res.end(img); return;
    }
    if (u.pathname === '/state') {
      const s = await (await hp('/eval', probe)).json();
      if (s.curtime != null && s.curtime < 2) noFrame = false; // a new page: try /frame again
      const d = demoFor(s.map);
      if (d && s.i != null && d.ticks[Math.min(s.i, d.ticks.length - 1)] != null) {
        const v = viewAt(d.views, d.ticks[Math.min(s.i, d.ticks.length - 1)]);
        s.desk = v.origin.map((x) => +x.toFixed(1)); s.deskAng = v.angles.map((x) => +x.toFixed(1));
        if (s.web) s.drift = +Math.hypot(s.web[0] - s.desk[0], s.web[1] - s.desk[1], s.web[2] - s.desk[2]).toFixed(1);
      }
      try { s.console = await (await hp('/console?n=' + (u.searchParams.get('n') || 30))).json(); } catch (e) { s.console = []; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(s)); return;
    }
    if (u.pathname === '/status') {
      const f = path.join(root, 'logs/live/status.json');
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(fs.existsSync(f) ? fs.readFileSync(f) : '{}'); return;
    }
    res.writeHead(404); res.end();
  } catch (e) {
    res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ offline: true, err: String(e) }));
  }
}).listen(+process.env.LIVE_PORT || 8790, '127.0.0.1');
console.log('live view on http://127.0.0.1:' + (+process.env.LIVE_PORT || 8790));
