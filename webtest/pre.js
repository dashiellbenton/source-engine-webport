// Local test only: game files appear as lazy files fetched from the local server. The release uses the player's picked folder instead.
// Local test only: ?prof samples the main thread from the start. __profStop(from, to) returns the top functions in that time window.
if (typeof window !== 'undefined' && /[?&]prof/.test(location.search) && window.Profiler) {
  window.__prof = new Profiler({ sampleInterval: 20, maxBufferSize: 500000 });
  window.__profStop = function (from, to) {
    return window.__prof.stop().then(function (t) {
      var self = {}, incl = {}, n = 0;
      var name = function (i) { var f = t.frames[i]; return f.name || ('anon@' + (f.line || 0)); };
      t.samples.forEach(function (s) {
        if (s.timestamp < from || s.timestamp > to || s.stackId === undefined) return;
        n++;
        var id = s.stackId, seen = {};
        self[name(t.stacks[id].frameId)] = (self[name(t.stacks[id].frameId)] || 0) + 1;
        while (id !== undefined) { var x = name(t.stacks[id].frameId); if (!seen[x]) { seen[x] = 1; incl[x] = (incl[x] || 0) + 1; } id = t.stacks[id].parentId; }
      });
      var top = function (o, k) { return Object.keys(o).sort(function (a, b) { return o[b] - o[a]; }).slice(0, k).map(function (x) { return x + ' ' + (100 * o[x] / n).toFixed(1); }); };
      return { samples: n, self: top(self, 40), inclusive: top(incl, 90) };
    });
  };
}
// Real Portal 2 reads raw mouse input (m_rawinput 1). A plain pointer lock goes through the OS's acceleration, which makes turning feel wrong.
if (typeof window !== 'undefined' && window.Element && Element.prototype.requestPointerLock) {
  var plainLock = Element.prototype.requestPointerLock;
  Element.prototype.requestPointerLock = function () {
    var el = this, r;
    Module.p2wantLock = true;
    try { r = plainLock.call(el, { unadjustedMovement: true }); } catch (err) { r = null; }
    // Only an unsupported raw mode is retried plain; a refused request (no user gesture yet, or too soon after leaving the lock) is
    // left for the next click, as retrying it at once doubled the requests and its rejection went uncaught
    if (r && r.then) return r.then(function () { Module.p2mouse = 'raw'; }, function (err) {
      Module.p2mouse = 'accelerated: ' + err.name;
      if (err.name !== 'NotSupportedError') return;
      var p = plainLock.call(el);
      return p && p.catch ? p.catch(function (e2) { Module.p2mouse = 'not locked: ' + e2.name; }) : p;
    });
    Module.p2mouse = 'unknown';
    return r;
  };
  var plainExit = Document.prototype.exitPointerLock;
  Document.prototype.exitPointerLock = function () { Module.p2wantLock = false; return plainExit.call(this); };
  // The engine asks for the lock only when its cursor state changes (appframework/sdlmgr.cpp); after Esc releases it, a click on the
  // game takes it again, when the page's "Lock/hide mouse pointer" box is ticked
  window.addEventListener('mousedown', function (ev) {
    var box = document.getElementById('pointerLock');
    if (Module.p2wantLock && !document.pointerLockElement && ev.target && ev.target.id === 'canvas' && (!box || box.checked)) ev.target.requestPointerLock();
  }, true);
}
// Render at the window's real pixel size, not a fixed 1024x640 stretched to fit. ?res=WxH overrides.
// ?game=portal: the original Portal, run by the fork's own game code (built with --build-games=portal, as yikes.pw/portal does) on the
// player's own Portal install: its own gameinfo.txt and shaders, none of the lifted Portal 2 libraries. Default: Portal 2.
// ?mod=name: a mod the local server serves inside the game's custom folder (webtest/serve.js, mods)
var P2_MOD = typeof location !== 'undefined' ? (/[?&]mod=([a-z0-9_]+)/.exec(location.search) || [])[1] : '';
var P2_GAME = typeof location !== 'undefined' && /[?&]game=portal\b/.test(location.search) ? 'portal' : 'portal2', P2_FILES = P2_GAME === 'portal' ? '/p1/' : '/p2/';
// Release: the launcher page (release/index.html) runs this page in a frame and holds the player's picked folder or pack file as
// P2SOURCE: { list: [[path, size]...], chunk(path, index) -> bytes of that CHUNK-sized piece, url(path) -> a URL for the whole file }.
// Without it (the local test server), files come over HTTP from /p1/ or /p2/.
var P2SOURCE = typeof window !== 'undefined' && window.parent !== window && (function () { try { return window.parent.P2SOURCE || null; } catch (err) { return null; } })() || null;
// Where the page's own files are (the lifter's sources), so the release works from any folder of a static server
var P2_BASE = typeof location !== 'undefined' ? location.href.replace(/[?#].*$/, '').replace(/\/[^\/]*$/, '') : '';
if (P2SOURCE && typeof XMLHttpRequest !== 'undefined') {
  // The game's libraries (/p1/bin/..., /p2/.../*.so) come from the picked files; the page's own files from beside the page
  var plainOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments);
    if (typeof url === 'string' && url.indexOf(P2_FILES) === 0) args[1] = P2SOURCE.url(decodeURI(url.slice(P2_FILES.length)));
    // the page's own files (/lifter/..., /lifted_shaders.json) are named from the server's root; the release may sit in a folder
    // (GitHub Pages: /<repository>/)
    else if (typeof url === 'string' && url[0] === '/' && url[1] !== '/') args[1] = P2_BASE + url;
    return plainOpen.apply(this, args);
  };
}
var P2_W = 1024, P2_H = 640;
if (typeof window !== 'undefined') {
  var resArg = /[?,]res=(\d+)x(\d+)/.exec(location.search);
  if (resArg) { P2_W = +resArg[1]; P2_H = +resArg[2]; }
  else if (!/shot/.test(location.search)) {
    // CSS pixels: the engine sizes the canvas's style to its resolution, so scaling by devicePixelRatio would overflow the window.
    var fit = Math.min(1920 / innerWidth, 1200 / innerHeight, 1);
    P2_W = Math.max(640, Math.round(innerWidth * fit) & ~1); P2_H = Math.max(400, Math.round((innerHeight - 60) * fit) & ~1);
  }
}
Module['arguments'] = ['-game', P2_GAME, '-noip', '-language', 'english', '-windowed', '-w', String(P2_W), '-h', String(P2_H), '+mat_hdr_level', '0', '+mat_picmip', '0', '+mat_trilinear', '1', '+mat_forceaniso', '8', '+dsp_off', '1', '-dxlevel', '95', '-dev', '+developer', '1', '+contimes', '0', '-nosound', '-nojoy'];
// Local test only: ?set=name,value,name,value sets console variables at launch.
if (typeof location !== 'undefined') { var setArg = /[?&]set=([a-z0-9_.,-]+)/.exec(location.search); if (setArg) setArg[1].split(',').forEach(function (v, i) { Module['arguments'].push(i % 2 ? v : '+' + v); }); }
// ?server: the lifted server.so runs as the engine's game DLL (engine/lifted_server.cpp)
// The local network backdoor creates client entities directly and needs them made; the lifted client's create calls come in step 3b
// The client and server share a loopback channel, so updates and commands go faster than the frame rate (100) instead of the network
// defaults (20, 30; the fork's sv_maxupdaterate 60 too): at 20 a second movement visibly stepped, and at 60 or 66 a snapshot missed every
// other 60 fps frame
if (typeof location !== 'undefined' && /[?&]server\b/.test(location.search)) Module['arguments'].push('-liftedserver', '+cl_localnetworkbackdoor', '0', '+sv_maxupdaterate', '100', '+sv_maxcmdrate', '100', '+cl_updaterate', '100', '+cl_cmdrate', '100', '+rate', '786432');
// ?clientview: the lifted client draws the view (View_Render, lifted_client.cpp)
// Integer HDR: Portal 2 is lit for its auto exposure (up to 50x in dark areas), which only the shaders' HDR path can apply before the
// frame is 8-bit. Default for Portal 2; ?nohdr turns it off, ?hdr turns it on for Portal.
Module.p2hdr = typeof location !== 'undefined' && (/[?&]hdr\b/.test(location.search) || (P2_GAME === 'portal2' && !/[?&]nohdr\b/.test(location.search)));
if (Module.p2hdr) { var hdrAt = Module['arguments'].indexOf('+mat_hdr_level'); Module['arguments'][hdrAt + 1] = '2'; Module['arguments'].push('-webhdr'); }
if (typeof location !== 'undefined' && /[?&]clientview\b/.test(location.search)) Module['arguments'].push('-liftedview');
// ?cmd=a%201;b%202: console commands at launch (+a 1 +b 2), for tests
if (typeof location !== 'undefined') { var cmdArg = /[?&]cmd=([^&]*)/.exec(location.search); if (cmdArg) decodeURIComponent(cmdArg[1]).split(';').forEach(function (c) { var w = c.trim().split(/\s+/); if (w[0]) Module['arguments'].push('+' + w[0], ...w.slice(1)); }); }
if (typeof location !== 'undefined') { var mapArg = /[?&,]map=([a-z0-9_]+)/.exec(location.search); if (mapArg) Module['arguments'].push('+map', mapArg[1]); }
Module['preRun'] = Module['preRun'] || [];
// What the engine waits for before it starts, on the shell's status line: each part's step, and one bar over the parts that count
// ("text (done/total)" is the shell's progress form). p2progress(part, null) drops a finished part.
// The engine's startup blocks the page from its first call, so the last part to finish lets the line repaint before the engine starts
// (the p2paint dependency).
Module.p2progress = (function () {
  var parts = {}, gate = false;
  Module['preRun'].push(function () {
    addRunDependency('p2paint'); gate = true;
    setTimeout(function () { if (!Object.keys(parts).length) Module.p2progress(); }, 0); // nothing to translate (?nativeshaders)
  });
  return function (part, text, done, total) {
    if (text === null) delete parts[part]; else if (part) parts[part] = { text: text, done: done || 0, total: total || 0 };
    var names = Object.keys(parts), d = 0, t = 0;
    if (!names.length) {
      Module.setStatus('Starting the engine and loading the map. The page stops responding for up to a minute here.');
      if (gate) { gate = false; requestAnimationFrame(function () { setTimeout(function () { removeRunDependency('p2paint'); }, 0); }); }
      return;
    }
    names.forEach(function (k) { d += parts[k].done; t += parts[k].total; });
    Module.setStatus('Getting ready: ' + names.map(function (k) { var p = parts[k]; return k + ' ' + p.text + (p.total ? ' ' + p.done + '/' + p.total + (k === 'game files' ? ' MB' : '') : ''); }).join(', ') + (t ? ' (' + d + '/' + t + ')' : ''));
  };
})();
// The shell's own line ("Preparing... (1/3)") counts dependencies, which says nothing about how long each takes
Module.monitorRunDependencies = function () {};
// Emscripten clears the line when main() starts, but the engine's startup and the first map load still block the page for a while after:
// keep the line until frames come steadily (ten in a row under 100 ms apart)
(function () {
  var set = Module.setStatus, held = '', steady = 0, last = 0;
  Module.setStatus = function (text) {
    if (text === 'Running...' || text === '') { if (!held) { held = 'wait'; requestAnimationFrame(tick); } return; }
    set.call(Module, text);
  };
  function tick(now) {
    steady = last && now - last < 100 ? steady + 1 : 0; last = now;
    if (steady >= 10) { Module.setStatus = set; set.call(Module, ''); bindShift(); return; }
    requestAnimationFrame(tick);
  }
  // Shift crouches too: Ctrl (the game's crouch key) with W is the browser's close-tab shortcut, which a page can't block, so crouch-walking
  // forward with Ctrl brought up the leave-page prompt and the game lost the keys. Portal 2 leaves Shift unbound (Portal binds it to
  // +speed, which it has no use for). Bound once the game runs: Portal 2 executes the player's config (unbindall first) after the
  // command line's +commands.
  function bindShift() { var f = Module._p2_cmd || resolveGlobalSymbol('p2_cmd').sym; if (f) { var p = stringToNewUTF8('bind SHIFT +duck'); f(p); _free(p); } }
})();
// File reads come from the main thread either way (the page's file system is there), so an I/O thread only adds a round trip per read,
// and the main thread spun waiting on it (about a third of startup). ?async keeps the engine's I/O threads.
if (typeof location !== 'undefined' && !/[?&]async\b/.test(location.search)) Module['arguments'].push('-noasync');
if (P2_GAME === 'portal' && /[?&]nativeshaders\b/.test(location.search)) Module['arguments'].push('-nativeshaders'); // the leak's own shaders, which don't match the shipped shader files
if (P2_GAME === 'portal2') Module['preRun'].push(function () { Module.p2move.start(); });
if (P2_GAME === 'portal') Module['preRun'].push(function () { Module.p2move.readout(); }); // the frame rate box (Portal 2's comes with start)
if (typeof location !== 'undefined' && /[?&]client\b/.test(location.search)) Module['preRun'].push(function () { Module.p2client.start(); });
// Text-mode sync XHR works on the main thread, where binary doesn't; chunks stay in JS memory, oldest dropped past a limit.
var CHUNK = 1 << 20, CHUNK_LIMIT = 800 * 1048576, chunks = new Map(), chunkBytes = 0;
// A map load is one long frame, and each chunk read here blocks it. So remember which chunks loads use, and fetch those in the background, off the
// blocking path, before the next one. The release reads them from the player's picked folder or pack, off the main thread too.
var usedChunks = Module.p2usedChunks = new Set();
var CHUNK_LIST = P2SOURCE ? 'p2chunks-picked' : 'p2chunks'; // the release names chunks by install path, the local server by URL
function loadedChunkList() { try { return JSON.parse(localStorage.getItem(CHUNK_LIST) || '[]'); } catch (err) { return []; } }
function saveChunkList() {
  // Most recently used last. The list can outgrow the cache, so what the last load used has to win.
  try { var all = loadedChunkList().filter(function (k) { return !usedChunks.has(k); }).concat(Array.from(usedChunks)); localStorage.setItem(CHUNK_LIST, JSON.stringify(all.slice(-3000))); } catch (err) {}
}
// Before the engine starts (its startup and the first map load block the page), read the chunks loads use without blocking: about 13
// times faster than the blocking reads (the release's sync read of a picked file costs about 20 ms a MB), and the engine then finds them
// in memory. The list is what earlier loads here used, or else the shipped list of what the first map uses (warm_<game>.json: offsets
// in Steam's own files, which are the same in every install).
if (typeof window !== 'undefined' && typeof fetch !== 'undefined') {
  setInterval(saveChunkList, 5000);
  Module['preRun'].push(function () {
    var list = loadedChunkList().reverse();
    if (!list.length) {
      try { var w = new XMLHttpRequest(); w.open('GET', P2_BASE + '/warm_' + P2_GAME + '.json', false); w.send(); if (w.status === 200) list = JSON.parse(w.responseText).map(function (k) { return P2SOURCE ? k : P2_FILES + encodeURI(k); }); } catch (err) { list = []; }
    }
    if (P2SOURCE) list = list.filter(function (k) { return P2SOURCE.blobOf(k.slice(0, k.lastIndexOf('#'))); }); // the other game's, or not in this install
    list = list.slice(0, Math.floor(CHUNK_LIMIT / CHUNK));
    if (!list.length) return;
    var at = 0, done = 0, running = 0, t0 = performance.now(), mb = function (n) { return Math.round(n * CHUNK / 1048576); };
    addRunDependency('p2files');
    var next = function () {
      if (at >= list.length) {
        if (!running) { Module.p2prefetch = { done: done, total: list.length, ms: Math.round(performance.now() - t0), bytes: chunkBytes }; Module.p2progress('game files', null); removeRunDependency('p2files'); }
        return;
      }
      var key = list[at++], cut = key.lastIndexOf('#'), url = key.slice(0, cut), idx = +key.slice(cut + 1);
      if (chunks.has(key)) { done++; next(); return; }
      var blob = P2SOURCE && P2SOURCE.blobOf(url);
      running++;
      (blob ? blob.slice(idx * CHUNK, idx * CHUNK + CHUNK).arrayBuffer() : fetch(url, { headers: { Range: 'bytes=' + idx * CHUNK + '-' + (idx * CHUNK + CHUNK - 1) } }).then(function (r) { return r.ok ? r.arrayBuffer() : null; })).then(function (b) {
        if (b && !chunks.has(key) && chunkBytes + b.byteLength <= CHUNK_LIMIT) { chunks.set(key, new Uint8Array(b)); chunkBytes += b.byteLength; }
      }).catch(function () {}).then(function () { running--; done++; if (done % 16 === 0) Module.p2progress('game files', 'reading', mb(done), mb(list.length)); next(); });
    };
    Module.p2progress('game files', 'reading', 0, mb(list.length));
    for (var k = 0; k < 8; k++) next();
  });
}
function getChunk(url, idx) {
  var key = url + '#' + idx, c = chunks.get(key);
  usedChunks.delete(key); usedChunks.add(key);
  if (c) { chunks.delete(key); chunks.set(key, c); return c; }
  if (P2SOURCE) {
    var a = P2SOURCE.chunk(url, idx);
    chunks.set(key, a); chunkBytes += a.length;
    while (chunkBytes > CHUNK_LIMIT) { var old = chunks.keys().next().value; chunkBytes -= chunks.get(old).length; chunks.delete(old); }
    return a;
  }
  var x = new XMLHttpRequest(); x.open('GET', url, false); x.overrideMimeType('text/plain; charset=x-user-defined');
  // A leading byte order mark would win over the charset above and decode the chunk as UTF-16, so the server sends one pad byte first.
  x.setRequestHeader('X-Pad', '1');
  x.setRequestHeader('Range', 'bytes=' + idx * CHUNK + '-' + (idx * CHUNK + CHUNK - 1)); x.send();
  var t = x.responseText, a = new Uint8Array(t.length - 1);
  for (var k = 0; k < a.length; k++) a[k] = t.charCodeAt(k + 1) & 255;
  chunks.set(key, a); chunkBytes += a.length;
  while (chunkBytes > CHUNK_LIMIT) { var old = chunks.keys().next().value; chunkBytes -= chunks.get(old).length; chunks.delete(old); }
  return a;
}
Module['preRun'].push(function () {
  // Search paths probe for many missing files, and each failure builds an Error with a stack trace: about a tenth of a map load.
  var PlainErrno = FS.ErrnoError;
  FS.ErrnoError = function (errno) {
    var limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 0;
    try { return new PlainErrno(errno); } finally { Error.stackTraceLimit = limit; }
  };
  FS.ErrnoError.prototype = PlainErrno.prototype;
  var list;
  if (P2SOURCE) list = P2SOURCE.list;
  else { var x = new XMLHttpRequest(); x.open('GET', '/filelist.json?game=' + P2_GAME + (P2_MOD ? '&mod=' + P2_MOD : ''), false); x.send(); list = JSON.parse(x.responseText); }
  list.forEach(function (e) {
    var f = e[0], size = e[1], d = f.substring(0, f.lastIndexOf('/')), n = f.substring(f.lastIndexOf('/') + 1), url = P2SOURCE ? f : P2_FILES + encodeURI(f);
    FS.mkdirTree('/' + d);
    var node = FS.createFile('/' + d, n, {}, true, false);
    node.usedBytes = size;
    var ops = {};
    Object.keys(node.stream_ops).forEach(function (k) { ops[k] = node.stream_ops[k]; });
    ops.read = function (stream, buffer, offset, length, position) {
      if (position >= size) return 0;
      var n2 = Math.min(length, size - position), done = 0;
      while (done < n2) {
        var p = position + done, i = Math.floor(p / CHUNK), c = getChunk(url, i), o = p - i * CHUNK, m = Math.min(c.length - o, n2 - done);
        if (m <= 0) break;
        buffer.set(c.subarray(o, o + m), offset + done); done += m;
      }
      return done;
    };
    node.stream_ops = ops;
  });
  // Game code names files in any case (dejavusans.ttf for DejaVuSans.ttf), as it could on Windows, so lookups ignore case. The release mount needs this too.
  var dirOps = MEMFS.ops_table.dir.node, exactLookup = dirOps.lookup;
  dirOps.lookup = function (parent, name) {
    var c = parent.contents, keys = Object.keys(c);
    if (!parent.lcNames || parent.lcCount !== keys.length) {
      parent.lcNames = new Map(); parent.lcCount = keys.length;
      keys.forEach(function (k) { parent.lcNames.set(k.toLowerCase(), k); });
    }
    var real = parent.lcNames.get(name.toLowerCase());
    if (real === undefined || real === name) return exactLookup(parent, name); // MEMFS's lookup only ever means "not found"
    return FS.lookupNode(parent, real);
  };
  // The Portal 2 engine mounts each search path's pak01_dir.vpk itself; the fork needs them named in gameinfo.txt. Portal's own
  // gameinfo.txt is already the fork's kind.
  if (P2_GAME !== 'portal2') return;
  FS.unlink('/portal2/gameinfo.txt');
  var paths = ['update', 'portal2_dlc2', 'portal2_dlc1', 'portal2', 'platform'], sp = '';
  paths.forEach(function (p) {
    var has = list.some(function (e) { return e[0] === p + '/pak01_dir.vpk'; });
    if (has) sp += '\t\t\tGame ' + p + '/pak01_dir.vpk\n';
    sp += '\t\t\tGame ' + p + '\n';
    if (p === 'platform') sp += '\t\t\tplatform ' + p + '\n';
  });
  FS.writeFile('/portal2/gameinfo.txt', '"GameInfo"\n{\n\tgame "PORTAL 2"\n\ttitle "PORTAL 2"\n\tFileSystem\n\t{\n\t\tSteamAppId 620\n\t\tSearchPaths\n\t\t{\n' + sp + '\t\t\tmod+mod_write+default_write_path portal2\n\t\t}\n\t}\n}\n');
});

// Ctrl+W (crouch and walk) would close the tab; browsers only let a page ask first, not block it.
if (typeof window !== 'undefined') window.addEventListener('beforeunload', function (ev) { ev.preventDefault(); ev.returnValue = ''; });
// Local test: the console's buffer floods, so keep the first errors where they can be read back.
if (typeof window !== 'undefined') window.__errors = [];
if (typeof window !== 'undefined') window.addEventListener('error', function (ev) { if (window.__errors.length < 20) window.__errors.push(String(ev.message) + ' | ' + String(ev.error && ev.error.stack).slice(0, 1200)); if (/watch/.test(location.search)) { var x = new XMLHttpRequest(); x.open('POST', '/log', false); x.send('ERROR ' + ev.message + ' ' + String(ev.error && ev.error.stack).slice(0, 800)); } });
// Local test: ?shot also copies each presented frame to an overlay, because automated screenshots read the live canvas as black. Clicks pass through it.
if (typeof window !== 'undefined' && /capture|shot/.test(location.search)) Module['preRun'].push(function () {
  var c = document.getElementById('canvas'), real = c.getContext.bind(c), done = false;
  c.getContext = function (t, o) {
    var gl = real(t, o);
    if (gl && t === 'webgl2' && !done) {
      done = true;
      if (/glcheck/.test(location.search)) {
        var R = window.__r = { bad: {}, samples: {} }, P = WebGL2RenderingContext.prototype, ge = gl.getError.bind(gl);
        Object.getOwnPropertyNames(P).forEach(function (n) {
          var d = Object.getOwnPropertyDescriptor(P, n);
          if (!d || typeof d.value !== 'function' || /^get|^is|^check/.test(n)) return;
          var f = d.value;
          gl[n] = function () {
            var r = f.apply(gl, arguments), e = ge();
            if (n === 'texSubImage2D' || n === 'texImage2D') { var u = window.__up = window.__up || {}, key = n + ' ' + arguments[3] + 'x' + arguments[4]; if (arguments.length >= 9) { key = n + ' ' + (n === 'texImage2D' ? arguments[2].toString(16) : '') + ' ' + (n === 'texImage2D' ? arguments[3] + 'x' + arguments[4] : arguments[4] + 'x' + arguments[5]) + ' fmt ' + (n === 'texImage2D' ? arguments[6] : arguments[6]).toString(16) + ' type ' + (n === 'texImage2D' ? arguments[7] : arguments[7]).toString(16) + (e ? ' ERR' + e : ''); } u[key] = (u[key] || 0) + 1; }
            if (e) { var k = n + ':' + e; R.bad[k] = (R.bad[k] || 0) + 1; if (!R.samples[k]) R.samples[k] = Array.prototype.map.call(arguments, function (x) { return typeof x === 'number' ? '0x' + x.toString(16) : typeof x; }).join(','); }
            return r;
          };
        });
      }
      var cap = document.createElement('canvas'); cap.width = P2_W; cap.height = P2_H; cap.id = 'p2capture'; cap.style.cssText = 'width:640px;position:fixed;left:0;top:0;z-index:9999;border:2px solid red;pointer-events:none';
      if (/shot/.test(location.search)) document.body.appendChild(cap); if (/native/.test(location.search)) cap.style.width = '';
      window.__labels = function () {
        var L = window.__l = {}, d = gl.drawElements, seen = new Map();
        gl.drawElements = function () {
          var p = gl.getParameter(gl.CURRENT_PROGRAM), lab = seen.get(p);
          if (lab === undefined) { var sh = gl.getAttachedShaders(p), src = ''; for (var k = 0; k < sh.length; k++) if (gl.getShaderParameter(sh[k], gl.SHADER_TYPE) === gl.FRAGMENT_SHADER) src = gl.getShaderSource(sh[k]); var m = /ps-file (\S+)/.exec(src); lab = m ? m[1] : '?'; seen.set(p, lab); }
          L[lab] = (L[lab] || 0) + 1;
          return d.apply(this, arguments);
        };
      };
      window.__probe = function () {
        var P = window.__pr = { rows: [], left: 400 }, d = gl.drawElements, px = new Uint8Array(4);
        gl.drawElements = function () {
          var before = null, vp = gl.getParameter(gl.VIEWPORT), w = vp[2], h = vp[3];
          if (P.left > 0) { gl.readPixels(vp[0] + (w >> 1), vp[1] + (h >> 1), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); before = px.join(','); }
          var r = d.apply(this, arguments);
          if (P.left-- > 0) {
            gl.readPixels(vp[0] + (w >> 1), vp[1] + (h >> 1), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            var prog = gl.getParameter(gl.CURRENT_PROGRAM), cm = gl.getParameter(gl.COLOR_WRITEMASK), info = { n: arguments[1], vp: w + 'x' + h, fb: !!gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), st: gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, cw: cm.join(''), dt: gl.isEnabled(gl.DEPTH_TEST), blend: gl.isEnabled(gl.BLEND), before: before, after: px.join(',') };
            if (P.rows.length < 12 || before !== info.after) {
              var nu = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS), names = [];
              for (var k = 0; k < nu && k < 30; k++) { var u = gl.getActiveUniform(prog, k); names.push(u.name + (u.size > 1 ? '*' + u.size : '')); }
              info.u = names.join(' ');
              var loc = gl.getUniformLocation(prog, 'pc[0]') || gl.getUniformLocation(prog, 'pc');
              if (loc) { var v = gl.getUniform(prog, loc); info.pc0 = v && Array.prototype.slice.call(v, 0, 4).join(','); }
              P.rows.push(info);
            }
          }
          return r;
        };
      };
      var texLog = window.__texLog = new Map(), ti = gl.texImage2D, tsi = gl.texSubImage2D, boundTex = function () { return gl.getParameter(gl.TEXTURE_BINDING_2D); };
      var scan = function (args, at) {
        var d = args[at], off = args[at + 1] || 0, nz = 0, n = 0;
        if (d && d.length) { var len = Math.min(d.length - off, 1 << 20); for (var k = 0; k < len; k++) { n++; if (d[off + k]) nz++; } }
        return [n, nz];
      };
      gl.texImage2D = function () { var t = boundTex(), r = ti.apply(this, arguments); if (arguments.length >= 9 && t && arguments[1] === 0) { var e = texLog.get(t) || { w: arguments[3], h: arguments[4], fmt: arguments[2].toString(16), image: 0, sub: 0, nz: 0, bytes: 0 }, z = scan(arguments, 8); e.image++; e.nz += z[1]; e.bytes += z[0]; texLog.set(t, e); } return r; };
      gl.texSubImage2D = function () { var t = boundTex(), r = tsi.apply(this, arguments); if (arguments.length >= 9 && t) { var e = texLog.get(t) || { w: 0, h: 0, fmt: '?', image: 0, sub: 0, nz: 0, bytes: 0 }, z = scan(arguments, 8); e.sub++; e.nz += z[1]; e.bytes += z[0]; texLog.set(t, e); } return r; };
      var x = cap.getContext('2d'), s = window.__s = { draws: 0, frames: 0, errs: {}, t0: 0, fps: 0 }, de = gl.drawElements, dr = gl.drawRangeElements, b = gl.blitFramebuffer;
      gl.drawElements = function () { s.draws++; var r = de.apply(this, arguments), e = gl.getError(); if (e) s.errs[e] = (s.errs[e] || 0) + 1; return r; };
      gl.drawRangeElements = function () { s.draws++; var r = dr.apply(this, arguments), e = gl.getError(); if (e) s.errs[e] = (s.errs[e] || 0) + 1; return r; };
      gl.blitFramebuffer = function () { var df = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), r = b.apply(this, arguments); if (!df) { s.frames++; x.drawImage(c, 0, 0, cap.width, cap.height); } return r; };
      Module.p2afterPresent = function () { s.frames++; x.drawImage(c, 0, 0, cap.width, cap.height); };
    }
    return gl;
  };
});

// Local test: ?shot records GL errors from texture uploads in window.__tex.
if (typeof window !== 'undefined' && /shot/.test(location.search)) { window.__tex = []; window.__texCount = {}; var realGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type) { var g = realGetContext.apply(this, arguments); if (!g || !/webgl/.test(type) || g.__hooked) return g; g.__hooked = true;
    ['texImage2D', 'texSubImage2D', 'texStorage2D', 'compressedTexImage2D', 'compressedTexSubImage2D', 'generateMipmap'].forEach(function (n) { var f = g[n]; g[n] = function () { g.getError(); var r = f.apply(g, arguments), er = g.getError(); var key = n + ' ' + (n === 'generateMipmap' ? '' : [arguments[1], n === 'texImage2D' ? arguments[2] : '', arguments[6], arguments[7]].map(function (x) { return ArrayBuffer.isView(x) ? 'data' : x; }).join(',') + ' ' + (n === 'texImage2D' ? arguments[3] + 'x' + arguments[4] : '')); window.__texCount[key] = (window.__texCount[key] || 0) + 1; if (er && window.__tex.length < 60) { var a = []; for (var i = 0; i < arguments.length; i++) { var v = arguments[i]; a.push(v && v.byteLength !== undefined ? 'buf' + v.byteLength : v); } window.__tex.push(n + ' err=' + er + ' ' + a.join(',')); } return r; }; });
    // window.__grab = 1 lists the state of each draw in the next frames in window.__draws.
    window.__draws = []; ['drawElements', 'drawRangeElements', 'drawArrays'].forEach(function (n) { var f = g[n]; g[n] = function () { if (window.__grab && window.__draws.length < 400) { var t = g.getParameter(g.TEXTURE_BINDING_2D), v = g.getParameter(g.VIEWPORT), sc = g.getParameter(g.SCISSOR_BOX), cm = g.getParameter(g.COLOR_WRITEMASK); window.__draws.push([n, n === 'drawRangeElements' ? arguments[4] : arguments[1], 'tu' + (g.getParameter(g.ACTIVE_TEXTURE) - g.TEXTURE0), t ? (t.name || t.__id || 'tex') : 'none', 'blend' + +g.isEnabled(g.BLEND), g.getParameter(g.BLEND_SRC_RGB) + '/' + g.getParameter(g.BLEND_DST_RGB) + '/' + g.getParameter(g.BLEND_SRC_ALPHA) + '/' + g.getParameter(g.BLEND_DST_ALPHA), 'z' + +g.isEnabled(g.DEPTH_TEST) + ':' + g.getParameter(g.DEPTH_FUNC), 'st' + +g.isEnabled(g.STENCIL_TEST), 'sc' + +g.isEnabled(g.SCISSOR_TEST) + ':' + Array.from(sc).join(','), 'vp' + Array.from(v).join(','), 'mask' + cm.map(Number).join(''), 'fb' + (g.getParameter(g.FRAMEBUFFER_BINDING) ? 1 : 0)].join(' ')); } return f.apply(g, arguments); }; });
    return g; }; }

// Brightness: the engine hands over a hardware gamma ramp, which browsers don't have, so it becomes an SVG filter on the canvas.
Module.p2gamma = function (r, g, b) {
  var canvas = Module.canvas || document.getElementById('canvas');
  if (!canvas) return;
  // The picture's tone scale was matched to the real game at the brightest setting, mat_monitorgamma 1.8, so the ramp is neutral there.
  // The engine's ramp is x^(gamma / 2.2), which gives this curve x^(gamma / 1.8).
  var exponents = [r, g, b].map(function (ptr) {
    return Math.log(HEAPU16[(ptr >> 1) + 128] / 65535) / Math.log(128 / 255) * 2.2 / 1.8;
  });
  if (exponents.every(function (e) { return Math.abs(e - 1) < 0.01; })) { canvas.style.filter = 'none'; return; }
  var svg = document.getElementById('p2gamma-svg');
  if (!svg) {
    var NS = 'http://www.w3.org/2000/svg';
    svg = document.createElementNS(NS, 'svg');
    svg.id = 'p2gamma-svg';
    svg.setAttribute('style', 'position:absolute;width:0;height:0');
    var filter = document.createElementNS(NS, 'filter');
    filter.id = 'p2gamma';
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    var transfer = document.createElementNS(NS, 'feComponentTransfer');
    ['feFuncR', 'feFuncG', 'feFuncB'].forEach(function (name) {
      var fn = document.createElementNS(NS, name);
      fn.setAttribute('type', 'table');
      transfer.appendChild(fn);
    });
    filter.appendChild(transfer);
    svg.appendChild(filter);
    document.body.appendChild(svg);
  }
  var funcs = svg.querySelectorAll('feFuncR,feFuncG,feFuncB');
  exponents.forEach(function (e, i) {
    var table = [];
    for (var j = 0; j < 256; j += 5) table.push(Math.pow(j / 255, e).toFixed(4));
    funcs[i].setAttribute('tableValues', table.join(' '));
  });
  canvas.style.filter = 'url(#p2gamma)';
};

// Menu transition: Portal 2's CBaseModTransitionPanel. It captures the old and new screen, then flips the screen-grid tiles that changed
// over ui_transition_time, under a 90 degree perspective, with each changed tile in a row starting one step after the last.
Module.p2transition = (function () {
  var overlay, gl, program, buffer, loc, oldShot, newShot, params, raf = 0;
  function game() { return Module.canvas || document.getElementById('canvas'); }
  function snapshot() {
    var c = game(), shot = document.createElement('canvas');
    shot.width = c.width; shot.height = c.height;
    shot.getContext('2d').drawImage(c, 0, 0);
    return shot;
  }
  function stop() {
    if (raf) clearTimeout(raf);
    raf = 0;
    if (overlay) overlay.style.display = 'none';
  }
  function texture(unit, image) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  function setup() {
    if (overlay) return;
    overlay = document.createElement('canvas');
    overlay.style.cssText = 'position:fixed;pointer-events:none;display:none;z-index:5';
    document.body.appendChild(overlay);
    gl = overlay.getContext('webgl2', { depth: true, alpha: false, antialias: true, preserveDrawingBuffer: true });
    function shader(type, source) { var s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s; }
    program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, '#version 300 es\nin vec3 p;in vec2 t;out vec2 v;void main(){v=t;float w=-p.z;gl_Position=vec4(p.x,p.y,(w-1.0)/512.0*w,w);}'));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision mediump float;uniform sampler2D s;in vec2 v;out vec4 c;void main(){c=vec4(texture(s,v).rgb,1.0);}'));
    gl.linkProgram(program);
    buffer = gl.createBuffer();
    loc = { p: gl.getAttribLocation(program, 'p'), t: gl.getAttribLocation(program, 't'), s: gl.getUniformLocation(program, 's') };
  }
  function changedTiles(grid) {
    var scale = 8, w = grid.cols * scale, h = grid.rows * scale, shots = [oldShot, newShot].map(function (shot) {
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      var x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(shot, -grid.x * scale / grid.w, -grid.y * scale / grid.h, shot.width * scale / grid.w, shot.height * scale / grid.h);
      return x.getImageData(0, 0, w, h).data;
    });
    var dirty = [], any = false;
    for (var r = 0; r < grid.rows; r++) for (var c = 0; c < grid.cols; c++) {
      var changed = false;
      for (var y = 0; y < scale && !changed; y++) for (var x = 0; x < scale && !changed; x++) {
        var i = ((r * scale + y) * w + c * scale + x) * 4;
        if (Math.abs(shots[0][i] - shots[1][i]) + Math.abs(shots[0][i + 1] - shots[1][i + 1]) + Math.abs(shots[0][i + 2] - shots[1][i + 2]) > 24) changed = true;
      }
      dirty.push(changed);
      any = any || changed;
    }
    return any ? dirty : null;
  }
  return {
    begin: function (dir, tileW, tileT, pinX, pinY, time, step) {
      stop();
      params = { dir: dir, w: tileW, h: tileT, pinX: pinX, pinY: pinY, time: time, step: step };
      queueMicrotask(function () { oldShot = snapshot(); });
    },
    hold: function () {
      queueMicrotask(function () {
        if (!oldShot) return;
        setup();
        var c = game(), rect = c.getBoundingClientRect();
        overlay.width = c.width; overlay.height = c.height;
        overlay.style.left = rect.left + 'px'; overlay.style.top = rect.top + 'px';
        overlay.style.width = rect.width + 'px'; overlay.style.height = rect.height + 'px';
        overlay.style.filter = c.style.filter;
        overlay.style.display = 'block';
        texture(0, oldShot);
        gl.viewport(0, 0, overlay.width, overlay.height);
        draw(null, 0);
      });
    },
    start: function () {
      queueMicrotask(function () {
        if (!oldShot) return;
        newShot = snapshot();
        var W = newShot.width, H = newShot.height, g = { w: params.w, h: params.h };
        g.x = ((params.pinX % g.w) + g.w) % g.w; if (g.x) g.x -= g.w;
        g.y = ((params.pinY % g.h) + g.h) % g.h; if (g.y) g.y -= g.h;
        g.cols = Math.ceil((W - g.x) / g.w); g.rows = Math.ceil((H - g.y) / g.h);
        var dirty = changedTiles(g);
        if (!dirty) { stop(); oldShot = null; return; }
        var tiles = [], now = performance.now() / 1000, base = 0;
        for (var r = 0; r < g.rows; r++) {
          var offset = base, anyDirty = false;
          for (var n = 0; n < g.cols; n++) {
            var col = params.dir > 0 ? n : g.cols - 1 - n, d = dirty[r * g.cols + col];
            var t = { c: col, r: r, dirty: d, begin: 0 };
            if (d) { t.begin = now + offset; offset += params.step; anyDirty = true; }
            tiles.push(t);
          }
          if (anyDirty) base += params.step;
        }
        var end = tiles.reduce(function (last, t) { return Math.max(last, t.begin); }, now) + params.time;
        texture(1, newShot);
        oldShot = null;
        (function frame() {
          var time = performance.now() / 1000;
          draw({ tiles: tiles, grid: g }, time);
          raf = time < end ? setTimeout(frame, 16) : 0;
          if (!raf) stop();
        })();
      });
    }
  };
  function draw(state, time) {
    var W = overlay.width, H = overlay.height, faces = [[], []];
    function quad(list, x0, y0, x1, y1, angle) {
      // Screen maps to -128..128 at z = -128, which fills a 90 degree view exactly
      var sx = 256 / W, sy = 256 / H, ax0 = x0 * sx - 128, ax1 = x1 * sx - 128, ay0 = 128 - y0 * sy, ay1 = 128 - y1 * sy;
      var cx = (ax0 + ax1) / 2, co = Math.cos(angle), si = Math.sin(angle);
      function vertex(ax, ay, u, v) {
        var dx = ax - cx;
        list.push(cx + dx * co, ay, -128 - dx * si, u, v);
      }
      var u0 = x0 / W, u1 = x1 / W, v0 = 1 - y0 / H, v1 = 1 - y1 / H;
      vertex(ax0, ay0, u0, v0); vertex(ax1, ay0, u1, v0); vertex(ax1, ay1, u1, v1);
      vertex(ax0, ay0, u0, v0); vertex(ax1, ay1, u1, v1); vertex(ax0, ay1, u0, v1);
    }
    if (!state) quad(faces[0], 0, 0, W, H, 0);
    else state.tiles.forEach(function (t) {
      var g = state.grid, x0 = g.x + t.c * g.w, y0 = g.y + t.r * g.h, x1 = x0 + g.w, y1 = y0 + g.h;
      if (!t.dirty) { quad(faces[1], x0, y0, x1, y1, 0); return; }
      var p = Math.min(1, Math.max(0, (time - t.begin) / params.time)), angle = Math.PI * params.dir * p;
      var cx = (x0 + x1) / 2 * 256 / W - 128;
      var facing = 128 * Math.cos(angle) - cx * Math.sin(angle) > 0;
      if (facing) quad(faces[0], x0, y0, x1, y1, angle);
      else quad(faces[1], x0, y0, x1, y1, angle + Math.PI);
    });
    gl.useProgram(program);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(loc.p); gl.enableVertexAttribArray(loc.t);
    gl.vertexAttribPointer(loc.p, 3, gl.FLOAT, false, 20, 0);
    gl.vertexAttribPointer(loc.t, 2, gl.FLOAT, false, 20, 12);
    faces.forEach(function (list, unit) {
      if (!list.length) return;
      gl.uniform1i(loc.s, unit);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(list), gl.STREAM_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, list.length / 5);
    });
  }
})();

// Saves: the newest save lives in this browser's storage and returns to the save folder at the next start. Save Game also downloads it, and Load Game takes an uploaded one.
Module.p2saves = (function () {
  var DIR = '/' + P2_GAME + '/save', UPLOAD = P2_GAME + '_upload.sav', wantDownload = 0, uploaded = false, storedTime = 0, seen = { name: '', time: 0, size: -1 }, status = { stored: 0, downloads: 0 };
  function open() {
    return new Promise(function (resolve, reject) {
      var r = indexedDB.open('p2saves', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('saves'); };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }
  function put(rec) {
    return open().then(function (db) { return new Promise(function (resolve, reject) { var t = db.transaction('saves', 'readwrite'); t.objectStore('saves').put(rec, 'last'); t.oncomplete = function () { db.close(); status.stored++; resolve(); }; t.onerror = function () { db.close(); reject(t.error); }; }); });
  }
  function get() {
    return open().then(function (db) { return new Promise(function (resolve, reject) { var q = db.transaction('saves').objectStore('saves').get('last'); q.onsuccess = function () { db.close(); resolve(q.result || null); }; q.onerror = function () { db.close(); reject(q.error); }; }); });
  }
  function newest() {
    var best = null;
    try {
      FS.readdir(DIR).forEach(function (name) {
        // An upload isn't known to be good yet. The autosave on entering its level stores it if it is.
        if (!/\.sav$/i.test(name) || name === UPLOAD) return;
        var st = FS.stat(DIR + '/' + name), t = +st.mtime;
        if (!best || t > best.time) best = { name: name, time: t, size: st.size };
      });
    } catch (err) {}
    return best;
  }
  function download(bytes) {
    var a = document.createElement('a'), d = new Date(), pad = function (n) { return (n < 10 ? '0' : '') + n; };
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    a.download = 'portal2-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.sav';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
    status.downloads++;
  }
  // A file counts as written once two looks agree on it
  function poll() {
    var b = newest();
    if (!b) return;
    var settled = b.name === seen.name && b.time === seen.time && b.size === seen.size && b.size > 0;
    seen = b;
    if (!settled || b.time <= storedTime) return;
    storedTime = b.time;
    var bytes = FS.readFile(DIR + '/' + b.name);
    put({ name: b.name, time: b.time, bytes: bytes }).catch(function (err) { console.warn('[saves] could not store: ' + err); });
    if (wantDownload && b.time >= wantDownload) { wantDownload = 0; download(bytes); }
  }
  if (typeof document !== 'undefined') Module['preRun'].push(function () {
    addRunDependency('p2saves');
    var done = function () { removeRunDependency('p2saves'); setInterval(poll, 500); };
    try {
      get().then(function (rec) {
        FS.mkdirTree(DIR);
        if (rec) { FS.writeFile(DIR + '/' + rec.name, rec.bytes); storedTime = +FS.stat(DIR + '/' + rec.name).mtime; }
      }).catch(function (err) { console.warn('[saves] could not read storage: ' + err); }).then(done);
    } catch (err) { done(); }
  });
  return {
    status: status,
    expectDownload: function () { wantDownload = Date.now(); },
    takeUpload: function () { var u = uploaded; uploaded = false; return u; },
    pickUpload: function () {
      var input = document.createElement('input');
      input.type = 'file'; input.accept = '.sav';
      input.onchange = function () {
        var f = input.files[0];
        if (!f) return;
        f.arrayBuffer().then(function (buf) {
          var bytes = new Uint8Array(buf);
          if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'JSAV') { alert('That is not a Portal 2 save file.'); return; }
          FS.mkdirTree(DIR);
          FS.writeFile(DIR + '/' + UPLOAD, bytes);
          uploaded = true;
        });
      };
      input.click();
    },
  };
})();

// Local test: ?loadframes keeps frames of the loading screen, which timers can't see because a load blocks the page. Each paint copies the frame before it.
if (typeof location !== 'undefined' && /[?&]loadframes/.test(location.search)) {
  window.__ls = [];
  Module.p2loadingPaint = function () {
    var last = window.__ls[window.__ls.length - 1], now = performance.now();
    if (window.__ls.length >= 40 || (last && now - last.t < 500)) return;
    var c = document.getElementById('canvas'), s = document.createElement('canvas');
    s.width = 320; s.height = 200; s.getContext('2d').drawImage(c, 0, 0, 320, 200); s.t = now;
    window.__ls.push(s);
  };
}
// ?timerloop: the main loop runs on timers instead of animation frames, which stop whenever the browser pane isn't drawn (a covered or
// unfocused window), so a test keeps going unattended. Drawing still happens; only what is shown waits for the window.
if (typeof location !== 'undefined' && /[?&]timerloop\b/.test(location.search)) window.requestAnimationFrame = function (cb) { return setTimeout(function () { cb(performance.now()); }, 16); };
// Software WebGL (SwiftShader, llvmpipe and the like) draws on the CPU at a frame or two a second. When the browser falls back to it
// (hardware acceleration off, or the GPU blocklisted), say so on the page instead of looking frozen. The renderer goes to the console too.
if (typeof window !== 'undefined') (function () {
  var tries = 0, timer = setInterval(function () {
    if (++tries > 120) { clearInterval(timer); return; }
    if (typeof GLctx === 'undefined' || !GLctx) return;
    clearInterval(timer);
    var ext = GLctx.getExtension('WEBGL_debug_renderer_info'), renderer = ext ? GLctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : GLctx.getParameter(GLctx.RENDERER);
    console.log('[graphics] WebGL renderer: ' + renderer);
    if (!/swiftshader|llvmpipe|softpipe|software|basic render/i.test(String(renderer))) return;
    var d = document.createElement('div');
    d.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:9999;padding:10px 14px;background:#b3261e;color:#fff;font:14px/1.4 sans-serif';
    d.textContent = 'Your browser is drawing without the graphics card (' + renderer + '), so this will run at about 1-2 frames a second. ' +
      'Turn on hardware acceleration (Settings > System > "Use graphics acceleration when available"), then check chrome://gpu: ' +
      'WebGL2 should say "Hardware accelerated". If it says the GPU is blocklisted, enable chrome://flags/#ignore-gpu-blocklist and restart the browser.';
    document.body.appendChild(d);
  }, 1000);
})();

// ?alloctrace (debugging): wraps the allocator for every caller and keeps the live total in Module.p2alloc; any request of 1 MB or more
// is logged with its stack. The wrappers go into wasmImports as the main module is instantiated, before the engine's side modules load
// and bind their imports (an onRuntimeInitialized hook is too late), and over Module._malloc for the lifted libraries.
// Leaks: set Module.p2alloc.sample = N to keep every Nth allocation's stack until it is freed (Module.p2alloc.kept).
// Finds what fills the native heap when a level runs out of it ("native heap full" in webtest/sbrk_cap.c).
if (typeof window !== 'undefined' && /[?&]alloctrace\b/.test(location.search)) {
  Module.instantiateWasm = function (info, done) {
    WebAssembly.instantiateStreaming(fetch('hl2_launcher.wasm'), info).then(function (r) {
      var ex = r.instance.exports, st = Module.p2alloc = { live: 0, big: 0, log: [], count: 0, sample: 0, kept: new Map() }, usable = ex.malloc_usable_size;
      var big = function (name, n) { st.big++; if (st.log.length < 400) st.log.push(name + ' ' + n + ' live ' + (st.live >>> 20) + ' MB: ' + new Error().stack.split('\n').slice(2, 16).map(function (l) { return l.trim().replace(/^at /, '').replace(/https?:\/\/[^ )]*\//g, ''); }).join(' | ')); };
      var wrap = function (name, sizeArg, isFree, isRe) {
        var f = ex[name]; if (!f) return;
        var w = function () {
          if (isFree) { if (arguments[0]) { st.live -= usable(arguments[0]); if (st.kept) st.kept.delete(arguments[0]); } return f.apply(this, arguments); }
          if (isRe && arguments[0]) { st.live -= usable(arguments[0]); if (st.kept) st.kept.delete(arguments[0]); }
          var n = arguments[sizeArg] >>> 0, p = f.apply(this, arguments);
          if (p) { st.live += usable(p); if (st.sample && ++st.count % st.sample === 0) st.kept.set(p, [usable(p), new Error().stack.split('\n').slice(3, 12).map(function (l) { return l.trim().replace(/^at /, '').replace(/https?:\/\/[^ )]*\//g, ''); }).join(' | ')]); }
          if (n >= (1 << 20)) big(name, n);
          return p;
        };
        wasmImports[name] = w; st[name] = w;
      };
      wrap('malloc', 0); wrap('calloc', 1); wrap('realloc', 1, false, true); wrap('free', 0, true); wrap('_Znwj', 0); wrap('_Znaj', 0); wrap('_ZdlPv', 0, true); wrap('_ZdaPv', 0, true); wrap('memalign', 1); wrap('aligned_alloc', 1);
      done(r.instance, r.module);
      ['malloc', 'free', 'realloc', 'calloc'].forEach(function (n) { if (st[n]) Module['_' + n] = st[n]; });
    });
    return {};
  };
}
