// Runs the test page in a headless Chromium, so tests don't need the Claude window in front. Local inspection only.
//   node tools/p2/headless.mjs [url]         starts the browser and a control server on 127.0.0.1:8799
//   curl -s --data-binary @expr.js 127.0.0.1:8799/eval   evaluates JS in the page (await allowed), prints JSON
//   curl -s 127.0.0.1:8799/shot?path=/abs/out.png       screenshot (/frame?q=55: JPEG bytes in the response);  /console?n=50 recent console lines;  /goto?url=...  /quit
//   /rec?dir=/abs/frames  starts saving screencast frames (JPEG, named by capture time in ms); /rec?stop=1 stops (tools/p2/demo/video.sh)
//   HEADLESS_PORT=8800: a second instance's control port (default 8799)
//   /weval?w=N  evaluate in pthread worker N (shared memory: HEAPU32), for a hung main thread
//   /pause   call stack of whatever the page runs right now (works when it hangs)
//   /mouse?x=&y=&steps=  /wheel?dy=  /click?x=&y=  /key?down=w|up=w|press=Space   real input
//   curl -s '127.0.0.1:8799/profile?ms=3000&n=40'      CPU profile: the n functions with the most self time (&by=total: inclusive; &callers=fn: who calls fn)
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || new URL('./node_modules/playwright-core', import.meta.url).pathname);

const url = process.argv[2] || 'http://localhost:8766/hl2_launcher.html?map=sp_a1_intro1&server&client&clientframe&clientview&serverwatch';
const browser = await chromium.launch({
  executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`,
  headless: true,
  // Real GPU through ANGLE where the driver allows it, and no throttling of a page nobody looks at
  // HEADLESS_PLAIN=1: no GPU flags, as a normal browser would start (to see what users get when their GPU is blocklisted)
  // HEADLESS_ANGLE=gl: ANGLE on OpenGL, the default for Chromium-based browsers on Linux, instead of Vulkan
  args: ['--headless=new'].concat(process.env.HEADLESS_PLAIN ? [] : (process.env.HEADLESS_ANGLE === 'gl' ? ['--use-angle=gl', '--ignore-gpu-blocklist'] : ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']),
    // HEADLESS_RENDERER_PREFIX=/path/wrap.sh: start the page's renderer process through a wrapper (e.g. one that runs it under gdb as its parent,
    // so a stuck renderer can be stopped with SIGINT and backtraced even with ptrace limited to ancestors)
    process.env.HEADLESS_RENDERER_PREFIX ? ['--no-sandbox', '--no-zygote', `--renderer-cmd-prefix=${process.env.HEADLESS_RENDERER_PREFIX}`] : [],
    // HEADLESS_JSFLAGS='--perf-basic-prof': V8 flags for the page. --perf-basic-prof writes /tmp/perf-<pid>.map (JIT address -> JS or wasm
    // function name) as code is made, which names the code a renderer stuck in a loop is in (backtraced under HEADLESS_RENDERER_PREFIX)
    process.env.HEADLESS_JSFLAGS ? ['--no-sandbox', `--js-flags=${process.env.HEADLESS_JSFLAGS}`] : [],
    ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']),
});
// HEADLESS_SIZE=1920x1080: window size (default 1280x800)
const [vw, vh] = (process.env.HEADLESS_SIZE || '1280x800').split('x').map(Number);
const page = await browser.newPage({ viewport: { width: vw, height: vh } });
const log = [];
// Emscripten's warning for getrusage (asked every frame in Portal mode) would push everything else out of the buffer
page.on('console', (m) => { const t = m.text(); if (t.startsWith('warning: unsupported syscall: __syscall_getrusage')) return; log.push(t); if (log.length > 20000) log.shift(); });
page.on('pageerror', (e) => log.push('pageerror: ' + (e.stack || e.message)));
// A CDP session made before anything runs: a session made later can't attach while the page's main thread is stuck in a loop
const cdp0 = await page.context().newCDPSession(page);
let rec = null; // /rec screencast
await page.goto(url);

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  let body = '';
  for await (const c of req) body += c;
  try {
    let out;
    if (u.pathname === '/eval') out = await page.evaluate(`(async () => { return (${body}); })()`);
    else if (u.pathname === '/frame') { // the page as a JPEG in the response (tools/p2/live: the live view)
      const img = await page.screenshot({ type: 'jpeg', quality: +u.searchParams.get('q') || 55 });
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); res.end(img); return;
    }
    else if (u.pathname === '/shot') { const c = u.searchParams.get('clip'); await page.screenshot({ path: u.searchParams.get('path'), quality: u.searchParams.get('path').endsWith('.jpg') ? 90 : undefined, clip: c ? (([x, y, width, height]) => ({ x, y, width, height }))(c.split(',').map(Number)) : undefined }); out = 'ok'; } // &clip=x,y,w,h: part of the page (the canvas)
    // /weval: evaluate in a pthread worker, which shares the page's memory (HEAPU32 there): reads guest memory while the main thread hangs
    else if (u.pathname === '/weval') { const ws = page.workers(); const w = ws[+(u.searchParams.get('w') || 0)]; out = w ? await w.evaluate(`(() => { return (${body}); })()`) : 'no worker (' + ws.length + ')'; }
    else if (u.pathname === '/console') out = log.slice(-(+u.searchParams.get('n') || 50));
    else if (u.pathname === '/goto') { log.length = 0; await page.goto(u.searchParams.get('url') || url); out = 'ok'; }
    else if (u.pathname === '/profile') {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: +u.searchParams.get('interval') || 200 }); // &interval=µs
      await cdp.send('Profiler.start');
      await new Promise((r) => setTimeout(r, +u.searchParams.get('ms') || 3000));
      const { profile } = await cdp.send('Profiler.stop');
      await cdp.detach();
      if (u.searchParams.get('save')) (await import('node:fs')).writeFileSync(u.searchParams.get('save'), JSON.stringify(profile)); // &save=path: raw profile, e.g. to slice a stall by sample time
      // self time per function name, from sample counts
      // anonymous functions are named by file:line:column; &by=total counts inclusive time (each function once per sample)
      const byId = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map(), self = new Map();
      for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
      const name = (f) => f.functionName || `(anon ${f.url.split('/').pop().split('?')[0]}:${f.lineNumber + 1}:${f.columnNumber + 1})`;
      const inclusive = u.searchParams.get('by') === 'total', callers = u.searchParams.get('callers');
      for (const id of profile.samples) {
        if (callers) { // &callers=fn: self samples of fn, by the chain of its 3 nearest callers
          if (name(byId.get(id).callFrame) !== callers) continue;
          const chain = [];
          for (let x = parent.get(id); x !== undefined && chain.length < 3; x = parent.get(x)) chain.push(name(byId.get(x).callFrame));
          const k = chain.join(' < '); self.set(k, (self.get(k) || 0) + 1); continue;
        }
        if (!inclusive) { const k = name(byId.get(id).callFrame); self.set(k, (self.get(k) || 0) + 1); continue; }
        const seen = new Set();
        for (let x = id; x !== undefined; x = parent.get(x)) seen.add(name(byId.get(x).callFrame));
        for (const k of seen) self.set(k, (self.get(k) || 0) + 1);
      }
      const total = profile.samples.length;
      out = [...self].sort((a, b) => b[1] - a[1]).slice(0, +u.searchParams.get('n') || 40).map(([k, v]) => (100 * v / total).toFixed(1) + '% ' + k);
    }
    // input: /mouse?x=&y=&steps=  /wheel?dy=  /key?down=w | ?up=w | ?press=Space  /click?x=&y=
    else if (u.pathname === '/mouse') { await page.mouse.move(+u.searchParams.get('x'), +u.searchParams.get('y'), { steps: +u.searchParams.get('steps') || 1 }); out = 'ok'; }
    else if (u.pathname === '/files') { await page.setInputFiles(u.searchParams.get('sel'), u.searchParams.get('path')); out = 'ok'; } // a file input: &sel=#folder&path=/a/folder (or a file)
    else if (u.pathname === '/wheel') { await page.mouse.wheel(0, +u.searchParams.get('dy')); out = 'ok'; }
    else if (u.pathname === '/click') { await page.mouse.click(+u.searchParams.get('x'), +u.searchParams.get('y')); out = 'ok'; }
    else if (u.pathname === '/key') { const q = u.searchParams; if (q.get('down')) await page.keyboard.down(q.get('down')); if (q.get('up')) await page.keyboard.up(q.get('up')); if (q.get('press')) await page.keyboard.press(q.get('press')); out = 'ok'; }
    // /pause: stops the page's JS wherever it is (also inside a wasm loop that never returns) and returns its call stack, then resumes
    else if (u.pathname === '/pause') {
      const paused = new Promise((r) => cdp0.once('Debugger.paused', r));
      await cdp0.send('Debugger.enable'); await cdp0.send('Debugger.pause');
      const ev = await paused;
      out = ev.callFrames.map((f) => f.functionName || `(anon ${f.url.split('/').pop()}:${f.location.lineNumber + 1}:${(f.location.columnNumber || 0) + 1})`);
      await cdp0.send('Debugger.resume'); await cdp0.send('Debugger.disable');
    }
    // /prof?ms=: CPU profile of the page for ms (default 2000), top functions by samples. Works on a page stuck in a loop, where /pause
    // (the debugger) can't stop it: enabling the debugger recompiles all wasm first
    else if (u.pathname === '/prof') {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 1000 }); await cdp.send('Profiler.start');
      await new Promise((r) => setTimeout(r, +u.searchParams.get('ms') || 2000));
      const { profile } = await cdp.send('Profiler.stop'); await cdp.detach();
      const byId = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map(), self = new Map();
      for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
      for (const id of profile.samples) self.set(id, (self.get(id) || 0) + 1);
      const name = (n) => (n.callFrame.functionName || '(anon)') + (n.callFrame.url ? ' ' + n.callFrame.url.split('/').pop() + ':' + (n.callFrame.lineNumber + 1) : '');
      out = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id, k]) => { const st = []; for (let x = id; x !== undefined && st.length < 14; x = parent.get(x)) st.push(name(byId.get(x))); return k + ' samples: ' + st.join(' < '); });
    }
    else if (u.pathname === '/rec') {
      const fsm = await import('node:fs');
      if (u.searchParams.get('stop')) { if (rec) { await rec.cdp.send('Page.stopScreencast'); await rec.cdp.detach(); out = rec.n; rec = null; } else out = 0; }
      else {
        const dir = u.searchParams.get('dir'), cdp = await page.context().newCDPSession(page);
        fsm.mkdirSync(dir, { recursive: true });
        rec = { cdp, n: 0 };
        cdp.on('Page.screencastFrame', (f) => { fsm.writeFileSync(`${dir}/${String(Math.round(f.metadata.timestamp * 1000)).padStart(14, '0')}.jpg`, Buffer.from(f.data, 'base64')); rec && rec.n++; cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: +u.searchParams.get('nth') || 2 }); // &nth=: every nth frame (default 2: 30 a second at 60 fps)
        out = 'recording';
      }
    }
    else if (u.pathname === '/quit') { res.end('bye\n'); await browser.close(); process.exit(0); }
    res.end(JSON.stringify(out) + '\n');
  } catch (e) { res.end('error: ' + e.message + '\n'); }
}).listen(+process.env.HEADLESS_PORT || 8799, '127.0.0.1');
console.log('headless control on 127.0.0.1:' + (+process.env.HEADLESS_PORT || 8799));
