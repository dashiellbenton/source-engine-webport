// Local test, behind ?client: lifts Portal 2's client.so in the page next to the fork's own client and runs its startup against stub
// interfaces. Nothing here touches the game yet. It measures browser cost and lists which interface slots startup reaches.
Module.p2client = (function () {
  var STUB_BASE = 0x7f400000, STUB_STEP = 16, REGION = 0x64000000, REGION_END = 0x74000000;
  var heapCheck = typeof location !== 'undefined' && /[?&]heapcheck\b/.test(location.search);
  var report = { state: 'idle' }, rt, e = {}, regs, base = 0, clientGlobals = 0, globalsArg = 0, guestCreateInterface = 0, guestProxyFactory = 0, proxyClient = 0;
  function fail(err) {
    report.state = 'failed'; report.error = String(err && err.message || err);
    try { report.regs = { eax: (regs.eax.value >>> 0).toString(16), ebx: regs.ebx && (regs.ebx.value >>> 0).toString(16), edx: regs.edx && (regs.edx.value >>> 0).toString(16), base: base.toString(16) }; } catch (ignored) {}
    try { var ra = [], sp = regs.esp.value >>> 0; for (var n = 0; n < 0x4000 && ra.length < 12; n += 4) { var v = rt.r32(sp + n) - base; if (v >= 0 && v < report.imageBytes) ra.push(v.toString(16)); } report.stack = ra; } catch (ignored) {}
    finish();
  }
  function finish() { if (rt) report.registered = rt.cvars.size; if (globalThis.softSlots) { report.slots = Object.keys(globalThis.softSlots).sort(); } if (rt) report.asked = rt.asked.slice(); console.log('[client.so] ' + JSON.stringify({ state: report.state, error: report.error, stack: report.stack, ms: report.ms })); }
  function start() {
    var boot = Module.p2move.boot, t0 = performance.now();
    report.state = 'lifting';
    Module.addRunDependency('p2client');
    var done = function () { Module.p2progress('client.so', null); Module.removeRunDependency('p2client'); };
    Module.p2progress('client.so', 'reading');
    boot.fetchBytes('/p2/portal2/bin/linux32/client.so', function (raw) {
      try {
        var memory = Module.wasmMemory, createRuntime = boot.req('guest_runtime'), at = REGION;
        var region = function (n, align) { align = align || 16; at = (at + align - 1) & ~(align - 1); var p = at; at += n; if (at > REGION_END) throw new Error('client region full'); return p; };
        var arenaSize = 0x4000000, arena = report.arena = region(arenaSize), x87Base = region(64);
        rt = createRuntime({ memory: memory, e: e, STUB_BASE: STUB_BASE, STUB_STEP: STUB_STEP, x87Base: x87Base, arena: arena, arenaSize: arenaSize,
            moreArena: function (n) { return typeof _malloc === 'function' ? _malloc(n) : 0; } /* past the first 64 MB: more arena from the engine heap */,
          heapCheck: heapCheck }); // debug: rt.heapScan() names blocks written past their size
        activeCell = rt.malloc(4); rt.w32(activeCell, 0); splitCells['VEngineClient015[127] split-screen'] = activeCell;
        var resolved = {}, d = new DataView(raw.buffer), phoff = d.getUint32(28, true), phn = d.getUint16(44, true), size = 0;
        for (var k = 0; k < phn; k++) { var p = phoff + k * 32; if (d.getUint32(p, true) === 1) size = Math.max(size, d.getUint32(p + 8, true) + d.getUint32(p + 20, true)); }
        report.imageBytes = size;
        base = report.imageBase = region(size + 0x20000, 0x10000);
        var lib = boot.req('./elf.js').mapElf(raw, base, function (n, weak) { var a = rt.resolve(n, weak); resolved[n] = a; return a; });
        rt.u8.set(lib.image, base);
        // As in run_elf.js: the vmi class inherits catch and two-argument upcast from the runtime already in the library.
        if (rt.vmiVt && lib.exportsByName._ZTIN10__cxxabiv120__si_class_type_infoE) { const si = rt.r32(rt.r32(lib.exportsByName._ZTIN10__cxxabiv120__si_class_type_infoE)); rt.w32(rt.vmiVt + 8 + 4 * 4, rt.r32(si + 4 * 4)); rt.w32(rt.vmiVt + 8 + 5 * 4, rt.r32(si + 5 * 4)); }
        var lookupBase = report.lookupBase = region(size * 4 + 64), w = new Worker(URL.createObjectURL(new Blob([boot.workerSrc], { type: 'text/javascript' })));
        w.onerror = function (err) { fail(err.message); done(); };
        w.onmessage = function (ev) {
          var m = ev.data;
          if (m.progress) { Module.p2progress('client.so', m.progress, m.done, m.total); return; }
          w.terminate();
          if (m.error) { fail(m.error); done(); return; }
          report.functions = m.functions; report.lo = m.lo; report.wasmBytes = m.wasm.length; report.liftMs = Math.round(performance.now() - t0);
          var L = boot.req('./lifter.js');
          WebAssembly.compile(m.wasm).then(function (compiled) {
            regs = new WebAssembly.Instance(new WebAssembly.Module(L.regsModuleBytes())).exports;
            var env = Object.assign({ memory: memory }, L.hostMath(memory), {
              unimpl: function (id) { throw new Error('unimplemented x86: ' + m.gapNames[id]); },
              unresolved: function (a) {
                a >>>= 0;
                var s = a >= STUB_BASE ? rt.stubs[(a - STUB_BASE) / STUB_STEP] : null;
                // A real IMaterialVar's vtable entry: native function indices, matched to the guest's slot by position
                // The only native objects that reach the guest unwrapped are IMaterialVars, so the first such call teaches their vtable
                // A raw native object's vtable entry: native function indices, matched to the guest's slot by position. Classes are known from
                // objects proxied before; anything else unwrapped is taken to be an IMaterialVar, the one class that crosses unwrapped on purpose.
                if (!s && a < 0x100000) { var self0 = rt.r32((regs.esp.value >>> 0) + 4); if (self0) s = rawCall(rt.r32(self0), a); }
                if (!s) throw new Error('call to an address that is not a function: 0x' + a.toString(16) + ' from image+0x' + (rt.r32(regs.esp.value) - base).toString(16));
                if (espWord) rt.w32(espWord, regs.esp.value >>> 0); // ?clientwatch: the stack watcher reads it
                // A blocked page can't be asked anything, so with ?clientlog it reports to the test server as it goes.
                if (clientLog && watchdogFrom && !/^(powf?|sinf?|cosf?|atan2?f?|sqrtf?|ceilf?|floorf?|malloc|free|realloc|memcpy|memset|memmove|strlen|strcmp|strcpy|strncpy|strcasecmp|strncasecmp|strncmp|strchr|strstr|__cxa_guard_acquire|__cxa_guard_release|__cxa_atexit|IMemAlloc.*)$/.test(s.name) && (beaconCount++ < 4000 || performance.now() - lastBeacon > 500)) { lastBeacon = performance.now(); var bx = new XMLHttpRequest(); bx.open('POST', '/log', false); bx.send('client t=' + (lastBeacon / 1000 | 0) + ' stub=' + s.name + ' ret=' + (rt.r32(regs.esp.value >>> 0) - base).toString(16) + ' vgui=' + report.vguiCalls + ' file=' + ((report.files || []).slice(-1)[0] || '')); }
                // Startup runs on the main thread: a loop in it would hang the page with nothing to read, so stop it with its location instead.
                // Emscripten keeps a cookie at address 0; a guest write through a null object overwrites it. Report the first stub that sees it change.
                if (clientLog && zeroWords) { var zc = [rt.r32(0), rt.r32(4), rt.r32(8), rt.r32(12)].join(','); if (zc !== zeroWords) { mark('address zero changed to ' + zc + ' before ' + s.name + ' ret=' + (rt.r32(regs.esp.value >>> 0) - base).toString(16) + ' after ' + lastStubName + ' fn=' + (entryWord ? (rt.r32(entryWord) - base).toString(16) : '') + ' last=' + ((report.vguiLog || []).slice(-1)[0] || '')); zeroWords = ''; } }
                lastStubName = s.name;
                if (clientLog) { var sp0 = regs.esp.value >>> 0, ring = report.stubRing = report.stubRing || []; ring.push(s.name + ' esp=' + sp0.toString(16) + ' ret=+' + (rt.r32(sp0) - base).toString(16) + ' a0=' + rt.r32(sp0 + 4).toString(16) + ' ebx=' + (regs.ebx.value >>> 0).toString(16)); if (ring.length > 24) ring.shift(); }
                if (watchdogFrom && performance.now() - watchdogFrom > 180000) { watchdogFrom = 0; report.lastStub = s.name; throw new Error('startup watchdog at ' + s.name); }
                var r = s.fn();
                if (r !== undefined) regs.eax.value = r;
                regs.esp.value = (regs.esp.value + 4) | 0;
              },
            });
            // Pure host functions answer in wasm (adapters.js p2fastStubs); ?clientlog keeps every call in the logging handler above, ?nofast too
            if (!clientLog && !/[?&]nofast\b/.test(location.search)) { fastStubs = Module.p2fastStubs(rt, memory, regs, STUB_BASE, STUB_STEP, env.unresolved, splitCells); env.unresolved = fastStubs.unresolved; }
            return WebAssembly.instantiate(compiled, { env: env, regs: regs });
          }).then(function (instance) {
            e.g_esp = regs.esp; e.g_eax = regs.eax; e.g_ftop = regs.ftop; e.g_ebx = regs.ebx; e.g_ebp = regs.ebp; e.g_esi = regs.esi; e.g_edi = regs.edi; e.dispatch = instance.exports.dispatch;
            regs.esp.value = region(0x400000) + 0x400000 - 64;
            globalThis.softSlots = {};
            var t1 = performance.now();
            lib.init.forEach(function (f) { if (f && f !== 0xffffffff) rt.call(f); });
            report.constructors = lib.init.length; report.ctorMs = Math.round(performance.now() - t1);
            guestCreateInterface = lib.exportsByName.CreateInterface;
            var obj = rt.call(lib.exportsByName.CreateInterface, rt.strAlloc('VClient016'), rt.malloc(4));
            proxyClient = obj >>> 0;
            var gv = clientGlobals = rt.malloc(0x100); rt.u8.fill(0, gv, gv + 0x100); rt.dv.setFloat32(gv + 28, 1 / 60, true); rt.w32(gv + 20, 1);
            // Portal 2's CGlobalVarsBase defaults: nTimestampNetworkingBase 0x34 = 100, nTimestampRandomizeWindow 0x38 = 32 (time recv proxies divide by them)
            rt.w32(gv + 0x34, 100); rt.w32(gv + 0x38, 32);
            startup = function () {
            report.state = 'connect'; report.connect = rt.method(obj, 0, rt.factory, gv);
            report.state = 'init'; report.init = rt.method(obj, 2, rt.factory, gv);
            // ?server: the lifted client's classes become the engine's receive tables (lifted_client_classes.cpp), GetAllClasses 8 and
            // GetStandardRecvProxies 46 from Portal 2's IBaseClientDLL
            // No Steam in the page: steamapicontext (client.so 0x18aa5bc, pointing at the static CClientSteamContext) is cleared, so code that checks
            // the context skips Steam; its members (SteamUtils at +0xc and the rest) are NULL anyway, and LevelInitPreEntity called through them
            if (/[?&]server\b/.test(location.search)) rt.w32(base + 0x18aa5bc, 0);
            // ?server: the engine sets up render targets through the fork client's IClientRenderTargets, never the lifted one, so the lifted
            // client's InitClientRenderTargets (client.so 0x92edd0: _rt_ targets, then g_pClientShadowMgr's InitRenderTargets, which loads
            // decals/simpleshadow and the other shadow materials) is called here with its own material system and hardware config
            if (/[?&]server\b/.test(location.search)) {
              var crt = rt.call(lib.exportsByName.CreateInterface, rt.strAlloc('ClientRenderTargets001'), 0) >>> 0, sp0 = regs.esp.value, ft0 = regs.ftop.value;
              var ask = function (n) { return rt.call(rt.factory, rt.strAlloc(n), 0) >>> 0; };
              // The fork's material system creates render targets only between Begin- and EndRenderTargetAllocation (NULL otherwise)
              var allocation = function (name) { var r = tables.IMaterialSystem.filter(function (x) { return x.name === name; })[0]; Module.wasmTable.get(natives.wrappers[r.w])(natives.materials); };
              allocation('BeginRenderTargetAllocation');
              try { if (crt) { rt.method(crt, 0, ask('VMaterialSystem080'), ask('MaterialSystemHardwareConfig013')); report.renderTargets = 'ok'; } else report.renderTargets = 'missing'; }
              catch (err) { regs.esp.value = sp0; regs.ftop.value = ft0; report.renderTargets = String(err && err.message || err).slice(0, 200); }
              finally { allocation('EndRenderTargetAllocation'); }
            }
            if (/[?&]server\b/.test(location.search)) { recvClient = obj; report.clientClasses = Module.wasmTable.get(natives.useClientClasses)(rt.method(obj, 8) >>> 0, rt.method(obj, 46) >>> 0); }
            // The client's second video service (client.so global 0x1904c58, used for movies that aren't .bik; nothing in client.so sets it)
            // stays NULL here, and a video material then called through address 0. A stand-in whose CreateMaterial (slot 13) answers
            // 0xffff, the invalid handle, sends those materials the same way as the soft VBik001 does.
            if (!rt.r32(base + 0x1904c58)) rt.w32(base + 0x1904c58, rt.iface('VideoStandIn', { 13: function () { return 0xffff; } }));
            report.state = 'done'; report.ms = Math.round(performance.now() - t0); report.regionUsed = at - REGION;
            // ?clientui: Portal 2's own GameUI (BaseModUI) takes over from the fork's, through CLiftedGameUI in lifted_client.cpp.
            if (/[?&]clientui\b/.test(location.search)) {
              gameUI = rt.call(lib.exportsByName.CreateInterface, rt.strAlloc('GameUI011'), 0);
              report.gameUI = gameUI ? 'found' : 'missing';
              if (gameUI) { mark('gameui'); Module.wasmTable.get(natives.useGameUI)(); mark('gameui started ' + (report.gameUIError || 'ok')); }
            }
            // ?clientframe: the engine's frame calls (HudProcessInput, HudUpdate, FrameStageNotify) also reach the lifted client.
            if (/[?&]clientframe\b/.test(location.search)) { client = obj; Module.wasmTable.get(natives.enableFrames)(); }
            // The player's config ran at engine start, before the lifted client's ConVars existed: run it again so they get the
            // player's values (closecaption, subtitles and the rest); queued, it runs on the engine's next command pass
            // The local server's network rates go after it. With a config's cl_cmdrate 30 / cl_updaterate 20 (Portal 2's defaults), or
            // even the fork's sv_maxupdaterate 60 (a 16.7 ms snapshot interval against 16.7 ms frames), snapshots came every other frame
            // and the player's own movement stepped 30 times a second on a 60 fps screen. 100 leaves a snapshot for every frame.
            var cfg = stringToNewUTF8('exec config.cfg' + (/[?&]server\b/.test(location.search) ? '; sv_maxupdaterate 100; sv_maxcmdrate 100; cl_updaterate 100; cl_cmdrate 100; rate 786432; sv_alternateticks 0' : '')); resolveGlobalSymbol('p2_cmd').sym(cfg); _free(cfg);
            finish();
            };
            startup.client = obj;
            mark('lift ready');
            runWhenReady();
          }).catch(fail).finally(done);
        };
        if (clientLog) entryWord = report.entryWord = region(32); // tests: a worker can sample which lifted function runs
        w.postMessage({ raw: raw, base: base, resolved: resolved, lookupBase: lookupBase, x87Base: x87Base, memory: memory, origin: P2_BASE, entryWord: entryWord,
          storeWatch: /[?&]storewatch\b/.test(location.search) }); // debug, with ?clientlog: lifter.js storeWatch
      } catch (err) { fail(err); done(); }
    });
  }
  // The engine's vgui arrives once main is running, so Connect and Init wait for both it and the lift.
  // Opt-in with ?clientwatch: once the guest runs normally its frame guesses read garbage and throw RangeErrors in the worker.
  // A hang with no stub calls can't report itself, but memory is shared: this worker reads the guest stack from outside and posts return addresses in the image.
  var espWord = 0, entryWord = 0, zeroWords = '', lastStubName = '', fastStubs = null, activeCell = 0, splitCells = {};
  function stackWatcher(ready) {
    espWord = rt.malloc(4);
    // Every 5 s: the lifted function last entered and the words around its esp (with ?clientlog; else the last stub-call esp) (below it: frames entered since, still live) that point into client.so (return addresses among them), from a worker, so
    // a blocked page still reports where it is (?clientwatch).
    var src = 'onmessage=function(e){var d=e.data,dv=new DataView(d.memory.buffer),r=function(a){return dv.getUint32(a,true)>>>0;},h=function(v){return v.toString(16);};postMessage("ready");setInterval(function(){var esp=d.entryWord?r(d.entryWord+4):r(d.espWord),out=[];for(var a=esp-0x6000;a<esp+0x1000;a+=4){var v=r(a)-d.base;if(v>=0x400000&&v<d.size)out.push(h(a-esp+0x6000)+":"+h(v));}var x=new XMLHttpRequest();x.open("POST",d.origin+"/log",false);x.send("stack fn="+(d.entryWord?h(r(d.entryWord)-d.base):"?")+" esp="+h(esp)+" (offsets from esp-0x6000) | "+out.join(" "));},5000);};';
    var w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    // The worker can only start while this thread is free, so startup waits for it.
    w.onmessage = function () { w.onmessage = null; ready(); };
    w.postMessage({ memory: Module.wasmMemory, espWord: espWord, entryWord: entryWord, base: base, size: report.imageBytes, origin: P2_BASE });
  }
  function mark(text) { if (!clientLog) return; var bx = new XMLHttpRequest(); bx.open('POST', '/log', false); bx.send('client t=' + (performance.now() / 1000 | 0) + ' mark=' + text); }
  var startup = null, natives = null, watchdogFrom = 0, lastBeacon = 0, beaconCount = 0, clientLog = typeof location !== 'undefined' && /[?&]clientlog/.test(location.search);
  function runWhenReady() {
    if (!startup || !natives) return;
    var run = startup; startup = null;
    setTimeout(function () { var go = function () { try { mark('run'); zeroWords = [0, 4, 8, 12].map(function (a) { return new DataView(Module.wasmMemory.buffer).getUint32(a, true); }).join(','); watchdogFrom = performance.now(); run(); mark('run done zero=' + [0, 4, 8, 12].map(function (a) { return new DataView(Module.wasmMemory.buffer).getUint32(a, true); }).join(',')); } catch (err) { mark('failed ' + err + ' lastRaw=' + report.lastRaw + ' last=' + ((report.vguiLog || []).slice(-1)[0] || '')); fail(err); } watchdogFrom = 0; };
      try { mark('adapters'); adapters(); if (/[?&]clientwatch/.test(location.search)) stackWatcher(go); else go(); } catch (err) { fail(err); } }, 0);
  }
  // The install's vtables differ from the private SDK's order. Each [from, d] moves header slots from `from` on to slot + d, until the next entry.
  // IMaterialSystem, from materialsystem.so's own vtable (found through its RTTI): the binary adds a thread check at 15 (left as a 0-stub here),
  // has OverrideConfig before UpdateConfig (19, 20) and GetRecommendedConfigurationInfo before GetCurrentConfigForVideoCard (21, 22), then runs one
  // past the header to the end (GetDisplayAdapterCount 23, adapter queries forwarding to the shader device manager's 8..12; BeginFrame and SwapBuffers
  // by their profiling names, FindTexture by _rt_FullFrameFB1, FindMaterial from client 0xeba081).
  // IVEngineClient, from engine.so's CEngineClient vtable: the header's order through 89 (IsInGame 25, IsDrawingLoadingImage 27, GetGameDirectory 35,
  // demo player forwards 84 and 85, IsHLTV 89); this build has none of the header's replay calls 90-94, so from 95 on each is 5 lower, through the
  // split-screen queries (134, 135 read from the loop at client.so 0xd7f4ed), the paint calls (183-187, with the header's argument shapes) and the
  // SOS opvar pair at 204 and 205. Slot 206 is an extra that returns 0. A null shift drops header slots the binary doesn't have.
  // IMatRenderContext, from materialsystem.so's CMatRenderContext vtable: one extra slot at 114 (CopyTextureToRenderTargetEx, after
  // CopyRenderTargetToTextureEx; the private SDK lacks it), so from the header's PerspectiveOffCenterX every slot is one higher: the client
  // calls SetIntRenderingParameter at 117, SetVectorRenderingParameter at 118, SetStencilState at 119; GetLocalCubemap (header 130,
  // binary 131 returns the member at 0x1c), EnableClipping 133 (toggles bit 3 at 0x1ec), BeginBatch 138 (stores the
  // mesh at 0x204), EndBatch 141 (clears it), SetToneMappingScaleLinear 145. The binary lacks AntiAliasingHint (163), GetCurrentNumBones and
  // GetCurrentProxy (165, 166): GetCurrentMaterial is 164 (returns the member at 0x10), EnableColorCorrection 165 and AddLookup/RemoveLookup
  // 166/167 (forwards to the color correction system's slots 2 and 3). Past about 170 the order is unchecked.
  var SLOT_SHIFT = { IMaterialSystem: [[15, 1], [18, 2], [19, 0], [20, 2], [21, 0], [22, 1]], IVEngineClient: [[90, null], [95, -5]], IMatRenderContext: [[114, 1], [163, null], [164, 0], [165, null], [167, -2]] };
  var IFACES = [['VGUI_Surface031', 'ISurface'], ['VGUI_Panel009', 'IPanel'], ['VGUI_ivgui008', 'IVGui'], ['VGUI_Input005', 'IInput'], ['VGUI_System010', 'ISystem'], ['VGUI_Scheme010', 'IScheme_Manager']];
  var leafInts = { at: 0, size: 0 }, vtables = {}, classOfVtable = null, tables = null, proxyFor = null, rawCall = null, guestPanels = new Set();
  var clientPhysics = null, clientPhysicsOff = typeof location !== "undefined" && /[?&]noclientphysics\b/.test(location.search); // Module.p2physicsBridge, side 1
  // Red and blue of n vertices' colour and specular bytes, in place (see the IMesh unlocks in before)
  function swapVertexColors(desc, n) {
    if (!desc) return;
    var u8 = rt.u8;
    for (var k = 0; k < 2; k++) {
      var stride = rt.r32(desc + 16 + k * 4) | 0, p = rt.r32(desc + 100 + k * 4) >>> 0;
      if (stride <= 0 || !p) continue;
      for (var v = 0, end = p + n * stride; p < end; p += stride) { v = u8[p]; u8[p] = u8[p + 2]; u8[p + 2] = v; }
    }
  }
  // Same shape as the shader adapters in lifted.js: a guest object is {vtable, native}. A slot with no wrapper counts in softSlots and answers 0.
  function adapters() {
    tables = Module.p2tables();
    var table = Module.wasmTable;
    var at = function (n) { return rt.r32((regs.esp.value >>> 0) + n); };
    var frustumBuf = 0, frustumArgs = 0, modelArgs = rt.malloc(16);
    function special(cls, r) {
      // As on the server (server_move.js): native vphysics, the model cache and the event manager would call guest callback objects through
      // their x86 vtables, so registering one is dropped and counted
      // Portal 2's solid_t isn't the fork's, so the key parser is the page's (adapters.js), as on the server. Slot 40 is the vcollide_t
      // overload the fork lacks (it answered 0 and LevelInitPostEntity called through it); 41 Destroy.
      if (cls === 'IPhysicsCollision' && /^VPhysicsKeyParser(Create|Destroy)$/.test(r.name)) {
        var argAt = function (n) { return at(8 + n * 4); }, parser = Module.p2makeKeyParser(rt, argAt, function () { report.keyParsers = (report.keyParsers || 0) + 1; });
        if (r.name === 'VPhysicsKeyParserDestroy') return function () { return parser.destroy(argAt(0)); };
        return r.slot === 40 ? function () { var vc = argAt(0); return parser(vc ? rt.cstr(rt.r32(vc + 8)) : ''); } : function () { return parser(argAt(0) ? rt.cstr(argAt(0)) : ''); };
      }
      if (cls === 'IVEngineClient' && r.name === 'GetSinglePlayerSharedMemorySpace') return Module.p2spSharedMemory(rt, function (n) { return at(8 + n * 4); }); // adapters.js
      if (cls === 'IPhysicsCollision' && /^VCollide(Alloc|Free)UserData$/.test(r.name)) return Module.p2vcollideUserData(rt, function (n) { return at(8 + n * 4); }, r.name === 'VCollideFreeUserData'); // adapters.js
      // Key_LookupBindingEx(binding, user, start count, flags), Portal 2's form: the fork's Key_LookupBinding for the first match, none after.
      // As a stand-in it answered no key, so the instructor's key-binding hints ("[E] use bed") had nothing to draw and stayed hidden.
      if (cls === 'IVEngineClient' && r.name === 'Key_LookupBindingEx') {
        var lookRow = tables.IVEngineClient.filter(function (x) { return x.name === 'Key_LookupBinding'; })[0];
        return function () { if (at(16) | 0) return 0; return table.get(natives.wrappers[lookRow.w])(natives.engineClient, at(8) >>> 0) | 0; };
      }
      // The client's own material proxy factory is a guest object: the page keeps it for proxyCall, and native code never sees it
      if (cls === 'IMaterialSystem' && r.name === 'SetMaterialProxyFactory') return function () { guestProxyFactory = at(8) >>> 0; return undefined; };
      if (cls === 'IMaterialSystem' && r.name === 'GetMaterialProxyFactory') return function () { return guestProxyFactory; };
      // ComputeTranslucencyType(model, skin, body): the fork's model info lacks it (lifted_model_render.cpp, native 38 slot -20)
      // HasAnimBlockBeenPreloaded(studiohdr, block), Portal 2 only. Answered no, the game posed models from the few frames saved in the .mdl
      // instead of their animation blocks (.ani): Wheatley's hatch in the container ride lay flat under the ceiling instead of hanging open in
      // its hatch, and the ride's other animated parts sat in the wrong poses. The fork's GetAnimBlock loads the block; the answer is whether
      // it is there. ?noanimblocks answers no again, to compare.
      if (cls === 'IVModelInfo' && r.name === 'HasAnimBlockBeenPreloaded' && !/[?&]noanimblocks\b/.test(location.search)) {
        var abRow = tables.IVModelInfo.filter(function (x) { return x.name === 'GetAnimBlock' && x.w !== undefined; })[0];
        return function () { var esp = regs.esp.value >>> 0; return abRow && table.get(natives.wrappers[abRow.w])(rt.r32(rt.r32(esp + 4) + 4), rt.r32(esp + 8), rt.r32(esp + 12)) ? 1 : 0; };
      }
      if (cls === 'IVModelInfo' && r.name === 'ComputeTranslucencyType') return function () { rt.w32(modelArgs, at(8)); return Module.wasmTable.get(natives.modelRender)(-20, modelArgs) | 0; };
      // Shadow depth textures (flashlight shadows): the fork's GL caps have them (NV_DST16, as togl reports for depth textures) but no
      // query for them. The formats go straight back to the fork's CreateNamedRenderTargetTextureEx, so they are the fork's values:
      // IMAGE_FORMAT_NV_DST16 30, IMAGE_FORMAT_NV_NULL 36. Answered 0, the client never made shadow maps.
      if (cls === 'IMaterialSystemHardwareConfig' && r.name === 'SupportsShadowDepthTextures') return function () { return /[?&]noshadowdepth\b/.test(location.search) ? 0 : 1; };
      if (cls === 'IMaterialSystemHardwareConfig' && r.name === 'GetShadowDepthTextureFormat') return function () { return 30; };
      if (cls === 'IMaterialSystemHardwareConfig' && r.name === 'GetNullTextureFormat') return function () { return 0; }; // RGBA8888: togl has no NV_NULL, and the depth view's viewport came out the back buffer's height
      if (cls === 'IMaterialSystemHardwareConfig' && r.name === 'GetShadowDepthBias') return function () { rt.retF(0.0001); return undefined; };
      if (cls === 'IMaterialSystemHardwareConfig' && r.name === 'GetShadowSlopeScaleDepthBias') return function () { rt.retF(2); return undefined; };
      // Portal 2 brackets late render targets (the flashlight depth maps, CClientShadowMgr) with ReEnableRenderTargetAllocation_... and
      // FinishRenderTargetAllocation; the fork only creates them (CreateNamedRenderTargetTextureEx2) between Begin- and
      // EndRenderTargetAllocation, so the two map onto those. As stubs every depth map came back NULL and shadows read as all shadowed.
      if (cls === 'IMaterialSystem' && (/^ReEnableRenderTargetAllocation/.test(r.name) || r.name === 'FinishRenderTargetAllocation')) {
        var rtRow = tables.IMaterialSystem.filter(function (x) { return x.name === (r.name === 'FinishRenderTargetAllocation' ? 'EndRenderTargetAllocation' : 'BeginRenderTargetAllocation'); })[0];
        return function () { table.get(natives.wrappers[rtRow.w])(rt.r32(at(4) + 4)); return undefined; };
      }
      // GetDeltaFrameTime: as on the server (server_move.js), the simulation timestep; answered 0, client physics props went infinite
      if (cls === 'IPhysicsEnvironment' && r.name === 'GetDeltaFrameTime') {
        var stepRow = tables.IPhysicsEnvironment.filter(function (x) { return x.name === 'GetSimulationTimestep' && x.w !== undefined; })[0];
        return function () { var v = +table.get(natives.wrappers[stepRow.w])(rt.r32(at(4) + 4)); rt.retF(v > 0 ? v : 0.015); return undefined; };
      }
      // UsesEnvCubemap(model): from the fork's model flags (native 38 slot -21); answered 0, models never asked for a cubemap
      if (cls === 'IVModelInfo' && r.name === 'UsesEnvCubemap') return function () { rt.w32(modelArgs, at(8)); return Module.wasmTable.get(natives.modelRender)(-21, modelArgs) | 0; };
      // SetStencilState(const ShaderStencilState_t &): m_bEnable 0, fail/zfail/pass ops 4-12, compare 16, reference 20, test mask 24, write
      // mask 28, with the fork's enum values: render view native slot -11 sets each through the fork's own call. As a soft stub the portal
      // stencil did nothing.
      if (cls === 'IMatRenderContext' && r.name === 'SetStencilState') {
        var stArgs = rt.malloc(48); report.stencilLog = []; // tests: the last states set
        return function () { var sp = at(8); if (report.stencilLog) { report.stencilLog.push([0, 4, 8, 12, 16, 20, 24, 28].map(function (o) { return o ? rt.r32(sp + o) >>> 0 : rt.u8[sp]; }).join(',')); if (report.stencilLog.length > 12) report.stencilLog.shift(); } rt.w32(stArgs, sp); Module.wasmTable.get(natives.renderView)(-11, stArgs); return undefined; };
      }
      // GetLevelNameShort (Portal 2 only): the map name without "maps/" and ".bsp", from the fork's GetLevelName. Unanswered, the chamber
      // signs (CVGUI_SP_ProgressSignScreen) never found their map in scripts/vscripts/transitions/sp_lightboard_icons.txt and showed "00"
      // with no icons.
      if (cls === 'IVEngineClient' && r.name === 'GetLevelNameShort') {
        var lnRow = tables.IVEngineClient.filter(function (x) { return x.name === 'GetLevelName' && x.w !== undefined; })[0], shortName = rt.malloc(260), shortFrom = -1;
        return function () {
          var full = table.get(natives.wrappers[lnRow.w])(natives.engineClient) >>> 0, s = full ? rt.cstr(full) : '';
          s = s.replace(/^.*[\/\\]/, '').replace(/\.bsp$/i, '').slice(0, 255);
          if (s !== shortFrom) { for (var i = 0; i < s.length; i++) rt.u8[shortName + i] = s.charCodeAt(i) & 255; rt.u8[shortName + s.length] = 0; shortFrom = s; }
          return shortName;
        };
      }
      // The engine's BSP tree query as Portal 2's ISpatialQuery (spatialQuery below), instead of the raw native one
      if (cls === 'IVEngineClient' && r.name === 'GetBSPTreeQuery') return function () { return spatialQuery(); };
      // ISurface's Color overloads of DrawSetColor (14) and DrawSetTextColor (24) take the colour as one packed 32-bit value (r, g, b, a
      // bytes). Unwrapped, they did nothing, so HUD text (the caption box) kept the last colour set, often fully transparent.
      if (cls === 'ISurface' && (r.name === 'DrawSetColor' || r.name === 'DrawSetTextColor') && r.w === undefined) {
        var intRow = tables.ISurface.filter(function (x) { return x.name === r.name && x.w !== undefined; })[0];
        return function () { var c = at(8) >>> 0; table.get(natives.wrappers[intRow.w])(rt.r32(at(4) + 4), c & 255, (c >>> 8) & 255, (c >>> 16) & 255, c >>> 24); return undefined; };
      }
      // GetFrustumList(Frustum_t **list, int max): the leaf system culls each renderable against its area's frustum (client.so 0x9515b8).
      // The fork has one view frustum and no area frustums, so every area gets it, in Portal 2's SIMD layout (lifted_render_view.cpp,
      // render view native slot -8). Unanswered, the list was stack garbage and every entity was culled.
      if (cls === 'IVEngineClient' && r.name === 'GetFrustumList') return function () {
        if (!frustumBuf) { frustumBuf = (rt.malloc(0x150) + 15) & ~15; frustumArgs = rt.malloc(8); rt.w32(frustumArgs, frustumBuf); }
        Module.wasmTable.get(natives.renderView)(-8, frustumArgs);
        var list = at(8) >>> 0, n = at(12) | 0;
        for (var k = 0; k < n; k++) rt.w32(list + k * 4, frustumBuf);
        return n;
      };
      // A string table's change callback is a guest function the engine would call natively, so the page calls it instead
      // (stringCallbacks, polled every frame). Without it the client never precached its particle systems (ParticleEffectNames) and
      // drew none. GameRulesCreation stays with clientLevel, which makes the game rules before LevelInitPreEntity.
      if (cls === 'INetworkStringTable' && r.name === 'SetStringChangedCallback') return function () {
        var table = rt.r32((regs.esp.value >>> 0) + 4), name = rt.cstr(rt.method(table, 2) >>> 0);
        if (name !== 'GameRulesCreation') stringCallbacks.set(name, { table: table, name: name, object: at(8), fn: at(12), seen: 0 }); // a new level's table replaces the old one
        return undefined;
      };
      // The material system's release, restore, end-frame, level-shutdown and mode-change callbacks are guest functions the native side would
      // call directly (RestoreShaderObjects faulted on the shadow manager's after an HDR switch), so registering them is dropped too
      if (cls === 'IMaterialSystem' && /^(Add|Remove)(ReleaseFunc|RestoreFunc|EndFrameCleanupFunc|OnLevelShutdownFunc|ModeChangeCallBack)$/.test(r.name)) return function () { var k = cls + '.' + r.name + ' (callback dropped)'; globalThis.softSlots[k] = (globalThis.softSlots[k] || 0) + 1; return 0; };
      // The collision solver, collision events and motion controllers have native stand-ins (Module.p2physicsBridge, side 1): without the
      // solver the client's debris (tb_intro's papers and monitors) collided with each other and its physics took three quarters of each frame
      if ((/^IPhysics(Environment)?$/.test(cls) && (clientPhysicsOff ? /^(SetCollisionEventHandler|SetObjectEventHandler|SetConstraintEventHandler|SetCollisionSolver|CreateMotionController|SetDebugOverlay|TraceRay|SweepCollideable)$/ : /^(SetObjectEventHandler|SetConstraintEventHandler|SetDebugOverlay|TraceRay|SweepCollideable)$/).test(r.name)) || (cls === 'IMDLCache' && r.name === 'SetCacheNotify')) return function () { var k = cls + '.' + r.name + ' (callback dropped)'; globalThis.softSlots[k] = (globalThis.softSlots[k] || 0) + 1; return 0; };
      // The client asks the material system for its own Portal 2 version name, which the fork's doesn't know. Answer with the proxy, as the real one would.
      if (cls === 'IMaterialSystem' && r.name === 'QueryInterface') return function () { return rt.cstr(at(8)) === 'VMaterialSystem080' ? at(4) : 0; };
      if (cls === 'IScheme' && r.name === 'GetColor') return function () {
        var out = at(4);
        table.get(natives.hand[0])(rt.r32(at(8) + 4), out, at(12), at(16));
        regs.esp.value = (regs.esp.value + 4) | 0; // the callee pops the hidden pointer
        return out;
      };
      if (cls === 'ISurface' && r.w === undefined && (r.name === 'DrawSetColor' || r.name === 'DrawSetTextColor')) { var hand = natives.hand[r.name === 'DrawSetColor' ? 1 : 2]; return function () { table.get(hand)(rt.r32(at(4) + 4), at(8)); return undefined; }; }
    }
    function resourceName(cls, p) {
      var row = tables[cls].filter(function (x) { return x.name === 'GetName'; })[0];
      var nm = row ? table.get(natives.wrappers[row.w])(p) >>> 0 : 0;
      return nm ? rt.cstr(nm) : '?';
    }
    function before(cls, r, a) {
      if (!clientPhysicsOff && (cls === 'IPhysicsEnvironment' || cls === 'IPhysicsMotionController')) {
        if (!clientPhysics) clientPhysics = Module.p2physicsBridge(1, rt, regs, function (c, p) { return proxyFor(c, p); }, report);
        clientPhysics.handle(cls, r, a);
      }
      // Game event listeners: the guest's object becomes a native listener that calls it back (lifted_client.cpp LiftedEventListener)
      if (cls === 'IGameEventManager2' && /Listener$/.test(r.name) && a[1]) a[1] = resolveGlobalSymbol('LiftedEventListener').sym(0, a[1]) >>> 0;
      // Tests: report.matCalls counts render context calls; report.recordMat = n logs the next n with their arguments to report.matSeq;
      // report.skipMat = {name: 1} drops a call
      if (report.surfCalls && cls === 'ISurface') { var sk = r.name + (r.name === 'DrawSetTextureFile' && a[2] ? ':' + rt.cstr(a[2]) : ''); report.surfCalls[sk] = (report.surfCalls[sk] || 0) + 1; } // tests: report.surfCalls = {}
      if (report.surfLog && cls === 'ISurface' && report.surfLog.length < 40 && /^Draw(SetColor|SetTexture|TexturedPolygon)$/.test(r.name)) report.surfLog.push(r.name + ' ' + a.slice(1, 5).join(',') + (r.name === 'DrawTexturedPolygon' ? ' v=' + [0, 1, 2, 3, 4, 5, 6, 7].map(function (k) { return rt.dv.getFloat32(a[2] + k * 4, true).toFixed(2); }).join(',') : '')); // tests: report.surfLog = []
      if (report.findVars && cls === 'IMaterial' && r.name === 'FindVar' && a[1]) { var fv = rt.cstr(a[1]); report.findVars[fv] = (report.findVars[fv] || 0) + 1; } // tests: report.findVars = {}
      if (cls === 'IMatRenderContext' && (clientLog || report.recordMat || report.skipMat || report.skipQuads)) {
        var mc = report.matCalls = report.matCalls || {}; mc[r.name] = (mc[r.name] || 0) + 1;
        // pointer arguments that are materials or textures are logged by name
        if (report.recordMat > 0) { report.recordMat--; (report.matSeq = report.matSeq || []).push(r.name + ' ' + a.slice(1).map(function (x, k) { var t = r.a[k] || ''; if (/^P:I(Material|Texture)$/.test(t) && x) return t.slice(3) + ':' + resourceName(t.slice(2), x); return typeof x === 'number' ? (Number.isInteger(x) ? (x >>> 0).toString(16) : x.toFixed(2)) : String(x); }).join(' ')); }
        if (report.skipMat && report.skipMat[r.name]) return { skip: true, value: 0 };
        // report.skipQuads = {n: 1} drops the view's n-th DrawScreenSpaceRectangle (counted from each Push3DView)
        if (r.name === 'DrawScreenSpaceRectangle') { var qi = report.quadIdx = (report.quadIdx || 0) + 1; if (report.skipQuads && report.skipQuads[qi]) return { skip: true, value: 0 }; }
      }
      // Native vgui keeps this and calls it, so it gets a native panel that forwards to the guest's.
      if (cls === 'IPanel' && r.name === 'Init') { a[2] = table.get(natives.makePanel)(a[2]); guestPanels.add(a[1] >>> 0); }
      // KeyValues cross as copies. PostMessage hands its copy to vgui, which frees it after delivery; the guest's tree is leaked, as the real one would be freed by vgui.
      // SendMessage and RequestInfo are synchronous: the copy is freed after, and RequestInfo's answers are copied back into the guest's tree.
      var kvGuest = 0, kvNative = 0;
      // The client ticks its mouse-focus panel; when that's the engine's GameUI root (an EditablePanel), the fork's message map dispatches
      // OnMouseFocusTicked into EditablePanel::OnRequestFocus and calls through a null VPANEL. Native panels don't need the tick, so it stops here.
      if (cls === 'IPanel' && r.name === 'SendMessage' && a[2] && !table.get(natives.isGuestPanel)(a[1] >>> 0) && rt.cstr(rt.kvName(rt.r32(a[2] >>> 0) & 0xffffff) || 0) === 'OnMouseFocusTicked') { report.droppedTicks = (report.droppedTicks || 0) + 1; return { skip: true, value: undefined }; }
      if ((cls === 'IVGui' && r.name === 'PostMessage') || (cls === 'IPanel' && (r.name === 'RequestInfo' || r.name === 'SendMessage'))) { kvGuest = a[2] >>> 0; if (clientLog && kvGuest) { (report.lastKVs = report.lastKVs || []).push(r.name + ' to ' + (a[1] >>> 0).toString(16) + ' ' + kvText(kvGuest)); if (report.lastKVs.length > 4) report.lastKVs.shift(); } kvNative = a[2] = kvGuest ? kvToNative(kvGuest, 0) : 0; report.messages = (report.messages || 0) + 1; }
      // A material's proxies are Portal 2's own where the client has them (proxyCall), so a bind's proxy data, the guest's entity, goes
      // through as it is. The fork client's proxies that remain get none (CLiftedMaterialProxy, engine/materialproxyfactory.cpp).
      // GetLeavesArea takes Portal 2's 16-bit leaf list (from ListLeavesInBox); the fork reads ints
      if (cls === 'IVEngineClient' && r.name === 'GetLeavesArea' && a[1]) {
        var nl = a[2] | 0, ints = leafInts.at;
        if (leafInts.size < nl) { ints = leafInts.at = rt.malloc(nl * 4); leafInts.size = nl; }
        for (var li = 0; li < nl; li++) rt.w32(ints + li * 4, rt.u8[(a[1] >>> 0) + li * 2] | (rt.u8[(a[1] >>> 0) + li * 2 + 1] << 8));
        a[1] = ints;
      }
      // Materials made from KeyValues get a native copy (the fork read the guest's tree as its own and faulted in InitializeShader). The
      // material system owns what it gets, so the copy stays; the guest's tree is left as it is.
      var kvArg = { 'IMaterialSystem.CreateMaterial': 2, 'IMaterialSystem.FindProceduralMaterial': 3, 'IMaterial.SetShaderAndParams': 1 }[cls + '.' + r.name];
      if (kvArg && a[kvArg]) { a[kvArg] = kvToNative(a[kvArg] >>> 0, 0); report.materialKVs = (report.materialKVs || 0) + 1; }
      // The fork's IndexDesc_t::m_nIndexSize is one byte where Portal 2 reads four: start the client's MeshDesc_t zeroed so the upper bytes are 0.
      if (cls === 'IMesh' && r.name === 'LockMesh' && a[3]) rt.u8.fill(0, a[3] >>> 0, (a[3] >>> 0) + natives.meshDescSize);
      // The client writes vertex colours in D3DCOLOR byte order (B, G, R, A); the fork's GL path reads the bytes as R, G, B, A (its own mesh
      // builder swaps them, OPENGL_SWAP_COLORS). Swap red and blue of what the client wrote before the fork takes the vertices: unswapped,
      // an orange portal's edge glowed blue and a blue one's red. VertexDesc_t (the fork's, at the start of MeshDesc_t): colour and specular
      // sizes at 16 and 20, their pointers at 100 and 104.
      if (cls === 'IMesh' && (r.name === 'UnlockMesh' || r.name === 'Unlock') && a[1] > 0) swapVertexColors(a[r.name === 'UnlockMesh' ? 3 : 2] >>> 0, a[1] | 0);
      // Per-call bookkeeping for debugging (?clientlog): building these strings for every proxied call cost about a tenth of each frame
      if (clientLog) { report.vguiCalls = (report.vguiCalls || 0) + 1; var vn = report.vguiNames = report.vguiNames || {}, vk = cls + '.' + r.name; vn[vk] = (vn[vk] || 0) + 1; if (cls === 'ISurface' && /^Draw(SetText|Unicode|PrintText)/.test(r.name) && (report.textLog = report.textLog || []).length < 60) report.textLog.push(vk + '(' + a.slice(1).map(function (v) { return typeof v === 'number' ? v.toString(16) : v; }).join(',') + ')'); (report.vguiLog = report.vguiLog || []).push(cls + '.' + r.name + '(' + a.slice(1).map(function (v) { return typeof v === 'number' ? v.toString(16) : v; }).join(',') + ') from ' + (rt.r32(regs.esp.value >>> 0) - base).toString(16)); if (report.vguiLog.length > 40) report.vguiLog.shift(); }
      if (kvNative && cls === 'IPanel') return { after: function () { if (r.name === 'RequestInfo') kvCopyBack(kvNative, kvGuest); table.get(natives.kv[2])(kvNative); } };
    }
    // The only native objects that reach the client unwrapped on purpose are IMaterialVars, so an unknown vtable is taken to be one.
    var ad = Module.p2adapters(rt, regs, natives, tables, { shift: SLOT_SHIFT, special: special, before: before, rawClass: 'IMaterialVar', onFile: function (t) { (report.files = report.files || []).push(t); if (report.files.length > 60) report.files.shift(); if (/partic|\.pcf/i.test(t)) (report.particleFiles = report.particleFiles || []).push(t); } }); // particleFiles: every particle manifest and .pcf the client opened or read
    vtables = ad.vtables; classOfVtable = ad.classOfVtable; proxyFor = ad.proxyFor;
    rawCall = function (vt, target) { var hit = ad.rawCall(vt, target); report.lastRaw = (hit ? hit.name : 'none') + ' vt=' + vt.toString(16) + ' known=' + classOfVtable.has(vt); if (report.rawNames) { var rn = hit ? hit.name : 'none'; report.rawNames[rn] = (report.rawNames[rn] || 0) + 1; } return hit; }; // tests: report.rawNames = {} counts raw calls
    // Native vgui hands the guest raw IScheme objects too, so learn their vtable from the real default scheme
    var smRow = function (n) { return tables.ISchemeManager.filter(function (x) { return x.name === n; })[0]; };
    var defScheme = table.get(natives.wrappers[smRow('GetDefaultScheme').w])(natives.list[5]);
    var schemeObj = table.get(natives.wrappers[smRow('GetIScheme').w])(natives.list[5], defScheme);
    if (schemeObj) classOfVtable.set(rt.r32(schemeObj), 'IScheme');
    IFACES.forEach(function (x, k) { var cls = x[1] === 'IScheme_Manager' ? 'ISchemeManager' : x[1]; rt.provide(x[0], proxyFor(cls, natives.list[k])); });
    // IMatSystemSurface (MatSystemSurface006): the client uses it only for DrawPanelIn3DSpace (slot 164, after ISurface's 151 slots and
    // IMatSystemSurface's first 13), which C_VGuiScreen calls to draw its panel in the world. Render view native slot -13 makes the call
    // on the fork's surface. As a soft interface every vgui_screen (chamber signs, indicator panels) drew nothing.
    var panel3d = rt.malloc(24);
    rt.provide('MatSystemSurface006', rt.iface('MatSystemSurface006', {
      // DrawSetTextureMaterial(id, material): the movie screens' material (a proxy from VBik001 slot 12) on a surface texture ID
      165: function () { var m0 = rt.arg(2) >>> 0, m = m0; if (m && rt.r32(m) === vtables.IMaterial) m = rt.r32(m + 4); var t = report.surfaceMaterials = report.surfaceMaterials || []; if (t.length < 8) t.push([rt.arg(1), m0.toString(16), m.toString(16), (rt.r32(m0) >>> 0).toString(16), (vtables.IMaterial >>> 0).toString(16)]); resolveGlobalSymbol('p2_surface_texture_material').sym(rt.arg(1), m); }, // tests: report.surfaceMaterials, the first few [id, argument, material, its vtable, the IMaterial proxy vtable]
      164: function () { for (var k = 0; k < 6; k++) rt.w32(panel3d + k * 4, at(8 + k * 4)); Module.wasmTable.get(natives.renderView)(-13, panel3d); return undefined; } }));
    // IResourceAccessControl (VResourceAccessControl001): IsAccessAllowed(type, name) is slot 12. A new particle effect asks it with type 3
    // (particle system) and takes the "error" definition when refused, so as a soft interface every particle effect (portal edges, the
    // portal gun, sparks, dust) ran the error system's empty debug material and drew nothing. Everything is allowed.
    rt.provide('VResourceAccessControl001', rt.iface('VResourceAccessControl001', { 12: function () { var c = report.accessCalls = report.accessCalls || {}, k = rt.arg(1) + ':' + rt.cstr(rt.arg(2) >>> 0); c[k] = (c[k] || 0) + 1; return 1; } })); // tests: report.accessCalls counts IsAccessAllowed(type, name)
    // VBik001, Portal 2's Bink interface (elevator and in-world movie screens): short handles over the fork's IVideoServices, in
    // engine/lifted_video.cpp. SetFrame (slot 18; the screens ask for frame 1 when they come into view) is left alone: the movies loop.
    var bik = function (n) { var b = report.bik = report.bik || {}; b[n] = (b[n] || 0) + 1; return resolveGlobalSymbol('p2_bik_' + n).sym; }, bikHandle = function () { return rt.arg(1) & 0xffff; }; // tests: report.bik counts calls per slot
    rt.provide('VBik001', rt.iface('VBik001', {
      8: function () { return bik('create')(rt.arg(1), rt.arg(2), rt.arg(3), rt.arg(4) & 0xff) & 0xffff; },
      9: function () { bik('destroy')(bikHandle()); },
      10: function () { return bik('update')(bikHandle()) & 1; },
      12: function () { return proxyFor('IMaterial', bik('material')(bikHandle())); },
      13: function () { bik('texcoords')(bikHandle(), rt.arg(2), rt.arg(3)); },
      14: function () { bik('framesize')(bikHandle(), rt.arg(2), rt.arg(3)); },
      16: function () { return bik('framecount')(bikHandle()); },
      18: function () {}
    }));
    report.proxy = proxyFor;
    // The material system's slots come from the private SDK, unchecked against the binary except where noted. IMaterial and ITexture results cross as proxies.
    rt.provide('VMaterialSystem080', proxyFor('IMaterialSystem', natives.materials));
    // Localize_001 is the engine's localizer: slots 8-32 through native 17, the format forms 33-36 through 18. The order is the SDK's, which matches the
    // install's localize.so vtable (Find calls FindIndex at 14, FindSafe checks Find at 10, FindAsUTF8 calls Find). KeyValues arguments cross as copies.
    var locSlots = {};
    for (var ls = 8; ls <= 36; ls++) (function (k) {
      locSlots[k] = function () {
        var a = [1, 2, 3, 4, 5].map(rt.arg), kv = 0;
        if ((k === 26 || k === 27 || k === 35 || k === 36) && a[3]) kv = a[3] = kvToNative(a[3] >>> 0, 0);
        report.localize = (report.localize || 0) + 1;
        var v = k >= 33 ? (table.get(natives.localize[1])(k, a[0], a[1], a[2], a[3], a[4]), 0) : table.get(natives.localize[0])(k, a[0], a[1], a[2], a[3]);
        if (kv) table.get(natives.kv[2])(kv);
        return v;
      };
    })(ls);
    rt.provide('Localize_001', rt.iface('Localize_001', locSlots));
    rt.provide('VEngineVGui001', rt.iface('VEngineVGui001', {
      2: function () { return table.get(natives.enginePanel)(rt.r32((regs.esp.value >>> 0) + 8)); },
      3: function () { return table.get(natives.uiState)(0); },
      4: function () { return table.get(natives.uiState)(2); },
    }));
    // IFileSystem's base part at +4 is real: its 17 slots match the install's headers by name. The primary part stays a counted stub, because its slot order isn't verified.
    // Slot 78 is LoadKeyValues(head, type, file, path), read from the call at client.so 0xa2d811 (the private SDK has it at 79). The real one only adds a preload cache,
    // so this goes straight to the client's own KeyValues::LoadFromFile at 0xdcbf10, which reads through the real base part. That address is this install's build.
    // 72 ReadEx, 85 GetOptimalIOConstraints, 86 AllocOptimalReadBuffer and 87 FreeOptimalReadBuffer: slots read from KeyValues::LoadFromFile at client.so 0xdcbf10 and 0x846c4d.
    // 85 answers false, so callers use no alignment. Freed buffers aren't reused: this allocator doesn't free.
    var readRow = tables.IBaseFileSystem.filter(function (x) { return x.name === 'Read'; })[0];
    var fs = rt.iface('VFileSystem017', Object.assign(Module.p2fileSystemSlots(rt, regs), {
      72: function () {
        var sp = regs.esp.value >>> 0, out = rt.r32(sp + 8), v = table.get(natives.wrappers[readRow.w])(natives.fsBase, out, rt.r32(sp + 16), rt.r32(sp + 20));
        // ?heapcheck: did the read itself write past the guest's buffer (rt.heapScan's canary)?
        if (heapCheck && out) { var c = rt.r32(out - 8), n = rt.r32(out - 4); if (c >= 5 && c <= 31) for (var k = out + n; k < out - 16 + (1 << c); k++) if (rt.u8[k] !== 0xa5) { console.log('[client.so] ReadEx wrote past its buffer: dest size ' + rt.r32(sp + 12) + ' read size ' + rt.r32(sp + 16) + ' returned ' + v + ' block ' + n + ' first at +' + (k - out)); break; } }
        return v;
      },
      85: function () { return 0; },
      86: function () {
        var p = rt.malloc(rt.r32((regs.esp.value >>> 0) + 12) + 16);
        // ?heapcheck&storewatch: the newest file buffer's unused tail is the store-watch range (lifter.js storeWatch)
        // ?storewatch=K arms it on the K-th file buffer only (report.fileBuffers lists them, in order, to pick K from a heapScan)
        if (heapCheck) { (report.fileBuffers = report.fileBuffers || []).push(p); var want = +(/[?&]storewatch=(\d+)/.exec(location.search) || [])[1];
          if (entryWord && report.fileBuffers.length - 1 === want) { var c = rt.r32(p - 8), n = rt.r32(p - 4); rt.w32(entryWord + 12, p + n); rt.w32(entryWord + 16, (1 << c) - 16 - n); } }
        return p;
      },
      87: function () { return 0; },
      78: function () { var sp = regs.esp.value >>> 0; report.loadKeyValues = (report.loadKeyValues || 0) + 1; return rt.call(base + 0xdcbf10, rt.r32(sp + 8), rt.r32(sp + 4) + 4, rt.r32(sp + 16), rt.r32(sp + 20), 0) & 0xff; },
    }));
    proxyFor('IBaseFileSystem', natives.fsBase);
    rt.w32(fs + 4, vtables.IBaseFileSystem);
    rt.provide('VFileSystem017', fs);
    // The engine's client interface, with the split-screen block (real 127-135, which the fork doesn't have) answered here for one local player.
    // The active slot is a word in guest memory, so the fast stub layer answers GetActiveSplitScreenPlayerSlot (thousands of calls a frame) itself
    var engineProxy = proxyFor('IVEngineClient', natives.engineClient), engineVt = rt.r32(engineProxy), split = {
      127: function () { return rt.r32(activeCell); },
      128: function () { var old = rt.r32(activeCell); rt.w32(activeCell, rt.r32((regs.esp.value >>> 0) + 8)); return old; },
      129: function () { return 0; },
      130: function () { return 1; },
      // GetSplitScreenPlayer(slot): the local player's entity index for slot 0. Answering 0 left the client without a local player
      // (client.so 0x9c7523 compares it with the player's index), so its view had no origin or fov.
      131: function () { if (rt.r32((regs.esp.value >>> 0) + 8) !== 0) return -1; var row = tables.IVEngineClient.filter(function (x) { return x.name === 'GetLocalPlayer'; })[0]; return table.get(natives.wrappers[row.w])(natives.engineClient) | 0; },
      132: function () { return 0; },
      133: function () { return rt.r32((regs.esp.value >>> 0) + 8) === 0 ? 1 : 0; },
      134: function () { return 0; },
      135: function () { return -1; },
    };
    Object.keys(split).forEach(function (k) { rt.w32(engineVt + k * 4, rt.stub('VEngineClient015[' + k + '] split-screen', split[k])); });
    // GetInputContext (header 196, real 191) and the input stack the client hands its answers to (g_pInputStackSystem at client.so 0x1998b34).
    // The fork has no input stack, so the engine's two contexts are answered from its own state: the game's is topmost while neither GameUI nor
    // the console is up, GameUI's otherwise. Contexts the client pushes itself sit above both. The client calls SetCursorPosition (14) and
    // IsTopmostEnabledContext (15) from its mouse code; cursor calls change nothing yet.
    var CONTEXT_GAME = 1, CONTEXT_GAMEUI = 2, pushed = [], nextContext = 3, enabled = {};
    rt.w32(engineVt + 191 * 4, rt.stub('VEngineClient015[191] GetInputContext', function () { return rt.r32((regs.esp.value >>> 0) + 8) ? CONTEXT_GAMEUI : CONTEXT_GAME; }));
    function topmost() {
      for (var i = pushed.length - 1; i >= 0; i--) if (enabled[pushed[i]] !== false) return pushed[i];
      if (enabled[CONTEXT_GAMEUI] !== false && (table.get(natives.uiState)(0) || table.get(natives.uiState)(1))) return CONTEXT_GAMEUI;
      return enabled[CONTEXT_GAME] !== false ? CONTEXT_GAME : 0;
    }
    function arg(k) { return rt.r32((regs.esp.value >>> 0) + 4 + k * 4); }
    rt.provide('InputStackSystemVersion001', rt.iface('InputStackSystemVersion001', {
      8: function () { pushed.push(nextContext); return nextContext++; },
      9: function () { delete enabled[pushed.pop()]; return 0; },
      10: function () { enabled[arg(1)] = (arg(2) & 0xff) !== 0; return 0; },
      11: function () { return 0; },
      12: function () { return 0; },
      13: function () { return 0; },
      14: function () { return 0; },
      15: function () { return arg(1) === topmost() ? 1 : 0; },
    }));
    rt.provide('VEngineClient015', engineProxy);
    // IEngineTrace for the client (EngineTraceClient004; slots as the server's EngineTraceServer004 in server_move.js). Unprovided, its stand-in
    // returned from TraceRay without filling the trace, so every client trace read garbage: the game instructor's locator saw each
    // world-attached hint as occluded and never drew it (sp_a1_intro1's "use" hint on the bed). The world goes through the fork's trace
    // (native trace ops, lifted_client.cpp), and a world hit reports the client's world entity. The client's own entities aren't traced yet.
    rt.provide('EngineTraceClient004', (function () {
      var arg = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4) >>> 0; }, none = function () { return 0; };
      var world = function (op, a, mask, b) { return Module.wasmTable.get(natives.trace)(op, a, mask >>> 0, b) | 0; };
      var worldEnt = function () { var L = rt.r32(base + 0x18aa594) >>> 0; return L ? rt.r32(L + 4) >>> 0 : 0; };
      var clear = function (ray, tr) { // no hit: the trace runs its whole length
        rt.u8.fill(0, tr, tr + 84);
        for (var k = 0; k < 3; k++) { var s = rt.dv.getFloat32(ray + k * 4, true) + rt.dv.getFloat32(ray + 32 + k * 4, true); rt.dv.setFloat32(tr + k * 4, s, true); rt.dv.setFloat32(tr + 12 + k * 4, s + rt.dv.getFloat32(ray + 16 + k * 4, true), true); }
        rt.dv.setFloat32(tr + 44, 1, true);
      };
      var trace = function (ray, mask, filter, tr) {
        report.clientTraces = (report.clientTraces || 0) + 1;
        if (filter && (rt.method(filter, 1) | 0) === 2) { clear(ray, tr); return; } // TRACE_ENTITIES_ONLY
        rt.w32(tr + 76, world(0, ray, mask, tr) ? worldEnt() : 0);
      };
      return rt.iface('EngineTraceClient004', {
        0: function () { if (arg(2)) rt.w32(arg(2), 0); return world(1, arg(0), 0, 0); },
        1: function () { return world(1, arg(0), 0, 0); },
        2: none,
        3: function () { clear(arg(0), arg(3)); return undefined; },
        4: function () { clear(arg(0), arg(3)); return undefined; },
        5: function () { trace(arg(0), arg(1), arg(2), arg(3)); return undefined; },
        6: none, 7: none,
        8: function () { trace(arg(0), arg(2), arg(3), arg(4)); return undefined; },
        9: function () { var tr = arg(6); rt.u8.fill(0, tr, tr + 84); rt.dv.setFloat32(tr + 44, 1, true); return undefined; },
        10: none, 11: none, 12: none, 13: none, 14: none, 15: none, 16: none, 17: none, 18: none,
        19: function () { return world(2, arg(0), 0, 0); },
        20: function () { return world(3, arg(0), 0, 0); },
        21: function () { return rt.iface('TraceListData'); }, 22: none, 23: none, 24: none, 25: none,
      });
    })());
    rt.provide('VSoundEmitter003', Module.p2soundEmitter(rt, regs)); // adapters.js
    rt.provide('IEngineSoundClient003', Module.p2engineSound(rt, regs, true)); // adapters.js
    rt.provide('VDataCache003', Module.p2dataCache(rt, regs)); // adapters.js; the caption cache's section
    rt.provide('VEngineRandom001', Module.p2engineRandom(rt, regs)); // adapters.js
    rt.provide('VPrecacheSystem001', Module.p2precacheSystem(rt, regs)); // adapters.js
    // ?server: in a level the client needs the fork's physics, model cache, model info and game events, as the server has them (same generated
    // tables; IVModelInfoClient starts with IVModelInfo's slots). Without them its level start-up left members NULL and called through them.
    if (/[?&]server\b/.test(location.search)) {
      var forkIface = function (name) { var n = rt.strAlloc(name), p = Module.wasmTable.get(natives.iface)(n) >>> 0; rt.free(n); return p; };
      [['VPhysics031', 'IPhysics'], ['VPhysicsCollision007', 'IPhysicsCollision'], ['VPhysicsSurfaceProps001', 'IPhysicsSurfaceProps'],
       ['VModelInfoClient004', 'IVModelInfo', 'VModelInfoClient006'], ['MDLCache004', 'IMDLCache'], ['GAMEEVENTSMANAGER002', 'IGameEventManager2'],
       // Portal 2's 013 is the fork's 012 plus shadow-depth and preference queries; shaderapidx9.so's CHardwareConfig has the private SDK's 63
       // slots in header order (and 3 past the end). Without it CClientShadowMgr::Init found no shadow support and left its materials NULL.
       ['MaterialSystemHardwareConfig013', 'IMaterialSystemHardwareConfig', 'MaterialSystemHardwareConfig012'],
       // The engine's client string tables (Scenes, the precache tables, GameRulesCreation): Portal 2's container drops CreateStringTableEx
       // and adds CreateDictionary (answers 0); INetworkStringTable is the same
       ['VEngineClientStringTable001', 'INetworkStringTableContainer']].forEach(function (x) {
        var p = forkIface(x[2] || x[0]); (report.levelIfaces = report.levelIfaces || {})[x[0]] = p ? 'fork' : 'missing';
        if (p) rt.provide(x[0], proxyFor(x[1], p));
      });
      rt.provide('VEngineRenderView013', renderView());
      // Model drawing (lifted_model_render.cpp): the batched draw, lighting and decal slots go to natives 37 and 38; other slots stay stubs
      rt.provide('VStudioRender026', nativeSlots('VStudioRender026', natives.studioRender, [26, 27, 32, 46, 47, 48]));
      var modelRenderObj = nativeSlots('VEngineModel016', natives.modelRender, [1, 26, 27, 28, 29]);
      rt.provide('VEngineModel016', modelRenderObj);
      // Render-to-texture shadows (CClientShadowMgr::DrawShadowHierarchy): DrawModelShadowSetup (11) asks the guest renderable for its
      // model (IClientRenderable slot 8) and bones (SetupBones, slot 13), with the studio data from native 38 slot -22, and fills Portal
      // 2's DrawModelInfo_t; DrawModelShadow (12) draws it with the shadow-build material (slot -23). As stubs no prop shadow was drawn.
      (function () {
        var mr = Module.wasmTable.get(natives.modelRender), args = rt.malloc(48), studio = rt.malloc(16), maxBones = 256;
        var bones = (rt.malloc(maxBones * 48 + 16) + 15) & ~15, vt = rt.r32(modelRenderObj), f32 = new Float32Array(1), i32 = new Int32Array(f32.buffer);
        var arg = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4) >>> 0; };
        rt.w32(vt + 11 * 4, rt.stub('VEngineModel016.DrawModelShadowSetup', function () {
          if (window.__noRttSetup) return 0; // tests
          var rend = arg(0), body = arg(1), skin = arg(2), info = arg(3), custom = arg(4);
          var model = rt.method(rend, 8) >>> 0;
          if (!model) return 0;
          rt.w32(args, model); rt.w32(args + 4, studio);
          if (!(mr(-22, args) | 0)) return 0;
          var hdr = rt.r32(studio), hw = rt.r32(studio + 4), nb = rt.r32(studio + 8) | 0, lod = rt.r32(studio + 12) | 0;
          if (nb > maxBones) return 0;
          rt.u8.fill(0, info, info + 40);
          rt.w32(info, hdr); rt.w32(info + 4, hw); rt.w32(info + 8, 0xffffffff); rt.w32(info + 12, skin); rt.w32(info + 16, body);
          rt.w32(info + 24, rend); rt.w32(info + 28, lod);
          var out = custom || bones;
          f32[0] = clientGlobals ? rt.dv.getFloat32(clientGlobals + 12, true) : 0;
          var ok = rt.method(rend, 13, out, nb, 0x400 << lod, i32[0]) & 255;
          (report.rttShadow = report.rttShadow || { setup: 0, ok: 0 }).setup++; if (ok) report.rttShadow.ok++;
          return ok ? out : 0;
        }));
        // DrawModelSetup (18) and DrawModelExecute (19): every model the client draws by itself rather than in the batched arrays (NPCs
        // such as Wheatley, flexed and translucent models). Both take the render context first (as the binary has them, unlike the private
        // SDK header): Setup(context, info, state, bones out), Execute(context, state, info, custom bones). Setup fills Portal 2's DrawModelState_t (studiohdr 0, hardware data 4,
        // renderable 8, model-to-world 12, decals 16, draw flags 20, LOD 24) and the guest renderable's bones; Execute draws them with
        // the fork's studiorender (native 38 slot -25). As stand-ins answering false, none of those models was ever drawn.
        // ModelRenderInfo_t: origin 0, angles 12, renderable 24, model 28, model-to-world 32, lighting offset 36, lighting origin 40,
        // flags 44, entity 48, skin 52, body 56, hitbox set 60, instance 64.
        var setupBones = (rt.malloc(maxBones * 48 + 16) + 15) & ~15, drawArgs = rt.malloc(40);
        rt.w32(vt + 18 * 4, rt.stub('VEngineModel016.DrawModelSetup', function () {
          var info = arg(1), state = arg(2), out = arg(3), rend = rt.r32(info + 24) >>> 0;
          var model = rt.r32(info + 28) >>> 0 || (rend ? rt.method(rend, 8) >>> 0 : 0);
          if (!model || !rend || !state) return 0;
          rt.w32(args, model); rt.w32(args + 4, studio);
          if (!(mr(-22, args) | 0)) return 0;
          var hdr = rt.r32(studio), hw = rt.r32(studio + 4), nb = rt.r32(studio + 8) | 0;
          if (nb > maxBones) return 0;
          var lod = 0; // the root LOD: the fork's LOD choice isn't reached from here
          rt.w32(state, hdr); rt.w32(state + 4, hw); rt.w32(state + 8, rend); rt.w32(state + 12, rt.r32(info + 32)); rt.w32(state + 16, 0xffffffff);
          rt.w32(state + 20, rt.r32(info + 44)); rt.w32(state + 24, lod);
          f32[0] = clientGlobals ? rt.dv.getFloat32(clientGlobals + 12, true) : 0;
          if (!(rt.method(rend, 13, setupBones, nb, 0x7ff00, i32[0]) & 255)) return 0; // SetupBones(out, max, BONE_USED_BY_ANYTHING, time)
          if (out) rt.w32(out, setupBones);
          (report.singleModels = report.singleModels || { setup: 0 }).setup++;
          return 1;
        }));
        rt.w32(vt + 19 * 4, rt.stub('VEngineModel016.DrawModelExecute', function () {
          var state = arg(1), info = arg(2), custom = arg(3);
          var bonesAt = custom || setupBones, lightAt = rt.r32(info + 40) >>> 0 || info;
          rt.w32(drawArgs, rt.r32(state)); rt.w32(drawArgs + 4, rt.r32(state + 4)); rt.w32(drawArgs + 8, rt.r32(info + 52)); rt.w32(drawArgs + 12, rt.r32(info + 56));
          rt.w32(drawArgs + 16, rt.r32(state + 24)); rt.w32(drawArgs + 20, bonesAt); rt.w32(drawArgs + 24, lightAt); rt.w32(drawArgs + 28, rt.r32(state + 20));
          mr(-25, drawArgs);
          return undefined;
        }));
        rt.w32(vt + 12 * 4, rt.stub('VEngineModel016.DrawModelShadow', function () {
          var rend = arg(0);
          rt.w32(args, arg(1)); rt.w32(args + 4, arg(2)); rt.w32(args + 8, rt.method(rend, 1) >>> 0); // GetRenderOrigin
          mr(-23, args);
          return undefined;
        }));
      })();
      // Flashlights (lifted_shadow_mgr.cpp): the shadow manager's slots go to native 39. UpdateFlashlightState's state (slot 16) is copied
      // with its spotlight texture (+100) unwrapped; the client keeps its own copy.
      var lightState = rt.malloc(320);
      rt.provide('VEngineShadowMgr002', nativeSlots('VEngineShadowMgr002', natives.shadowMgr, Array.from({ length: 37 }, function (x, k) { return k; }), function (k, args, unwrap) {
        if (k !== 16) return;
        var src = rt.r32(args + 4) >>> 0;
        rt.u8.copyWithin(lightState, src, src + 320);
        rt.w32(lightState + 100, unwrap(rt.r32(lightState + 100) >>> 0));
        rt.w32(args + 4, lightState);
      }));
      // The engine's own console variables (snd_soundmixer and others) as mirrors, through the runtime's ICvar fallback: client.so's ConVar
      // vtable 0x14314ac and IConVar part 0x143151c (from its destructor at 0xdc2340). FRAME_RENDER_START called through a NULL FindVar.
      // ?nomirror: without them (to isolate a hang)
      if (!/[?&]nomirror\b/.test(location.search)) rt.cvarFallback = Module.p2cvarMirror(rt, base, 0x14314ac, 0x143151c, function (n, value) { (report.cvarMirrors = report.cvarMirrors || {})[n] = value; });
    }
  }
  // Portal 2's ISpatialQuery (bsptreedata.h, 8 slots; the fork's has 0-4): every query lists leaves through native 36 (op 0 LeafCount, op 1
  // the leaves in a box), and the Enumerate forms call the guest enumerator (ISpatialLeafEnumerator::EnumerateLeaf, slot 0) per leaf until it
  // answers false. Points, spheres and rays become boxes around them. The flag-set forms ignore the flags, and slot 7 passes every leaf it
  // is given through: supersets, not misses.
  var spatialObj = 0;
  function spatialQuery() {
    if (spatialObj) return spatialObj;
    var call = Module.wasmTable.get(natives.spatial), box = rt.malloc(24), list = rt.malloc(4096 * 2);
    var arg = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4) >>> 0; };
    var f = function (p) { return rt.dv.getFloat32(p, true); };
    var setBox = function (lo, hi) { for (var k = 0; k < 3; k++) { rt.dv.setFloat32(box + k * 4, lo[k], true); rt.dv.setFloat32(box + 12 + k * 4, hi[k], true); } };
    var vec = function (p) { return [f(p), f(p + 4), f(p + 8)]; };
    var enumerate = function (en, ctx) {
      var n = call(1, box, box + 12, list, 4096) | 0;
      for (var k = 0; k < n; k++) if (!(rt.method(en, 0, rt.u8[list + k * 2] | (rt.u8[list + k * 2 + 1] << 8), ctx) & 0xff)) return 0;
      return 1;
    };
    var sphere = function (c, r) { var v = vec(c); setBox(v.map(function (x) { return x - r; }), v.map(function (x) { return x + r; })); };
    spatialObj = rt.iface('ISpatialQuery', {
      0: function () { return call(0, 0, 0, 0, 0) | 0; },
      1: function () { var v = vec(arg(0)); setBox(v, v); return enumerate(arg(1), arg(2)); },
      2: function () { setBox(vec(arg(0)), vec(arg(1))); return enumerate(arg(2), arg(3)); },
      3: function () { sphere(arg(0), rt.dv.getFloat32((regs.esp.value >>> 0) + 12, true)); return enumerate(arg(2), arg(3)); },
      // Ray_t: m_Start 0, m_Delta 16, m_StartOffset 32, m_Extents 48 (VectorAligned)
      4: function () { var ray = arg(0), s0 = vec(ray), d = vec(ray + 16), e = vec(ray + 48), lo = [], hi = [];
        for (var k = 0; k < 3; k++) { lo[k] = Math.min(s0[k], s0[k] + d[k]) - e[k]; hi[k] = Math.max(s0[k], s0[k] + d[k]) + e[k]; }
        setBox(lo, hi); return enumerate(arg(1), arg(2)); },
      5: function () { sphere(arg(0), rt.dv.getFloat32((regs.esp.value >>> 0) + 12, true)); return enumerate(arg(2), arg(3)); },
      6: function () { return call(1, arg(0), arg(1), arg(2), arg(3) | 0) | 0; },
      // ListLeavesInSphereWithFlagSet(int *out, center, radius, nLeafCount, const uint16 *leafs, stride, flags)
      7: function () { var out = arg(0), n = arg(3) | 0, leafs = arg(4), stride = arg(5) | 0 || 2;
        for (var k = 0; k < n; k++) rt.w32(out + k * 4, rt.u8[leafs + k * stride] | (rt.u8[leafs + k * stride + 1] << 8));
        return n; },
    });
    return spatialObj;
  }
  // Portal 2's IVRenderView (VEngineRenderView013) for the lifted client: every slot goes to native 34 (lifted_render_view.cpp) with ten
  // argument words copied after a spare word (GetLightAtPoint's hidden result pointer, slot 27, goes there). Arguments that are page
  // proxies are swapped for their native objects. World lists come back wrapped: {vtable, native list}, AddRef 0 and Release 1 through
  // native 35. GetBlend (5) and GetFieldOfView (30) return floats.
  // A guest interface whose listed slots pass their first 12 stack arguments to a native (slot, args); proxied engine objects (materials,
  // textures) are unwrapped to their native pointers on the way. pre(slot, args, unwrap), if given, can rewrite the arguments first.
  function nativeSlots(name, fn, list, pre) {
    var scratch = rt.malloc(48), call = Module.wasmTable.get(fn), slots = {};
    list.forEach(function (k) {
      slots[k] = function () {
        var vts = new Set(Object.keys(vtables).map(function (n) { return vtables[n] >>> 0; }));
        var unwrap = function (v) { return v && v < rt.u8.length - 8 && vts.has(rt.r32(v) >>> 0) ? rt.r32(v + 4) >>> 0 : v; };
        for (var n = 0; n < 12; n++) rt.w32(scratch + n * 4, unwrap(rt.r32((regs.esp.value >>> 0) + 8 + n * 4) >>> 0));
        if (pre) pre(k, scratch, unwrap);
        var c = (report.modelCalls = report.modelCalls || {}), key = name + '[' + k + ']'; c[key] = (c[key] || 0) + 1;
        return call(k, scratch) | 0;
      };
    });
    if (fn === natives.studioRender) report.modelCounters = function () { return { drawn: call(-1, scratch), rejected: call(-2, scratch) }; };
    return rt.iface(name, slots);
  }
  function renderView() {
    var scratch = rt.malloc(48), call = Module.wasmTable.get(natives.renderView), listCall = Module.wasmTable.get(natives.renderList), lists = new Map();
    report.staticProps = function () { return call(-2, scratch); };
    report.toggleStaticProps = function () { return call(-3, scratch); }; // tests
    report.culledStaticProps = function () { return [-4, -5, -6].map(function (k) { return call(k, scratch); }); }; // frustum, fade, occlusion
    report.brushModels = function () { return call(-7, scratch); }; // brush models drawn through DrawBrushModelArray
    var stack = function (n) { return rt.r32((regs.esp.value >>> 0) + n) >>> 0; };
    // tests: report.listLog = [] records each create, AddRef and Release (site, list, refcount after); report.listFrom = {} counts the world lists' AddRef and Release call sites (with report.rvFrom for CreateWorldList, slot 11)
    var listVt = rt.r32(rt.iface('IWorldRenderList', {
      0: function () { if (report.listFrom) { var fk = 'addref@' + ((stack(0) - base) >>> 0).toString(16); report.listFrom[fk] = (report.listFrom[fk] || 0) + 1; } var lp = rt.r32(stack(4) + 4), rc = listCall(0, lp) | 0; if (report.listLog && report.listLog.length < 5000) report.listLog.push(['a', ((stack(0) - base) >>> 0).toString(16), lp, rc]); return rc; },
      1: function () { if (report.listFrom) { var fk = 'release@' + ((stack(0) - base) >>> 0).toString(16); report.listFrom[fk] = (report.listFrom[fk] || 0) + 1; } var lp = rt.r32(stack(4) + 4), rc = listCall(1, lp) | 0; if (report.listLog && report.listLog.length < 5000) report.listLog.push(['r', ((stack(0) - base) >>> 0).toString(16), lp, rc]); return rc; },
    })) >>> 0;
    var proxyVts = function () { var set = new Set([listVt]); Object.keys(vtables).forEach(function (k) { set.add(vtables[k] >>> 0); }); return set; };
    var slots = {};
    for (var k0 = 0; k0 < 56; k0++) (function (k) {
      slots[k] = function () {
        var sret = k === 27, first = sret ? 12 : 8, vts = proxyVts();
        if (sret) rt.w32(scratch, stack(4));
        for (var n = 0; n < 10; n++) {
          var v = stack(first + n * 4);
          if (v && v < rt.u8.length - 8 && vts.has(rt.r32(v) >>> 0)) v = rt.r32(v + 4) >>> 0;
          rt.w32(scratch + 4 + n * 4, v);
        }
        report.renderViewCalls = report.renderViewCalls || {}; report.renderViewCalls[k] = (report.renderViewCalls[k] || 0) + 1;
        if (report.watchView) { var wr = rt.r32(report.watchView + 4) | 0; if (wr !== report.watchLast && report.watchLog.length < 400) { report.watchLog.push(k + '@' + ((stack(0) - base) >>> 0).toString(16) + ':' + wr); report.watchLast = wr; } } // tests: a view's refcount at each render call (report.watchNext)
        if (report.rvFrom) { var fk = k + '@' + ((stack(0) - base) >>> 0).toString(16); report.rvFrom[fk] = (report.rvFrom[fk] || 0) + 1; } // tests: report.rvFrom = {} records each slot's call sites
        if (k === 39 || k === 51) report.quadIdx = 0;
        if (k === 39 || k === 51) { report.pushTargets = report.pushTargets || {}; var key = [stack(first + 8), stack(first + 12)].map(function (x) { return (x >>> 0).toString(16); }).join('/'); report.pushTargets[key] = (report.pushTargets[key] || 0) + 1; } // clear flags / render target, for tests
        if (report.skipSlots && report.skipSlots[k]) return 0; // tests: report.skipSlots = {38: 1} hides the client's 2D paint
        if ((k === 39 || k === 51) && !report.push3dArgs) report.push3dArgs = [4, 8, 12, 16, 20, 24].map(function (o) { return stack(o).toString(16); });
        // tests: the frame's first view drawn to the screen (no render target) is the main view: origin, angles and fov as the player sees them
        if ((k === 39 || k === 51) && !stack(first + 8)) { var fno = (report.clientCalls || {})[11] || 0; if (report.mainViewFrame !== fno) { var mv = stack(first + 4); report.mainViewFrame = fno; report.mainView = [112, 116, 120, 124, 128, 132, 104].map(function (o) { return rt.dv.getFloat32(mv + o, true); }); } }
        if (k === 39 || k === 51) { var g = stack(first + 4); report.lastView = [16, 24].map(function (o) { return rt.r32(g + o) | 0; }).concat([104, 112, 116, 120].map(function (o) { return Math.round(rt.dv.getFloat32(g + o, true)); })); }
        var v0 = call(k, scratch + 4);
        if (k === 53 && !report.brushEntity) { var be = stack(first); report.brushEntity = [be.toString(16), ((rt.r32(be) - base) >>> 0).toString(16)]; } // tests: a guest entity drawn as a brush, and its vtable
        if (k === 10) { var fv = stack(first + 8); report.fogVolume = [rt.r32(fv) | 0, rt.r32(fv + 4) | 0, rt.u8[fv + 8], rt.dv.getFloat32(fv + 12, true), rt.dv.getFloat32(fv + 16, true)]; } // tests: last GetVisibleFogVolume answer
        if (k === 12) { var li = stack(first + 4); report.leafCounts = report.leafCounts || []; if (report.leafCounts.length > 50) report.leafCounts.shift(); report.leafCounts.push(rt.r32(li + 4) | 0); report.lastLeafInfo = li; if (rt.u8[li + 8]) report.waterLists = (report.waterLists || 0) + 1; } // tests: leaves per world list
        if (k === 5 || k === 30) { rt.retF(v0); return undefined; }
        if (sret) { var out = rt.r32(scratch); regs.esp.value = (regs.esp.value + 4) | 0; return out; }
        if (k === 11 && v0 && report.listLog && report.listLog.length < 5000) report.listLog.push(['c', ((stack(0) - base) >>> 0).toString(16), v0 >>> 0, regs.ebx.value >>> 0, ((rt.r32((regs.ebp.value >>> 0) + 4) - base) >>> 0).toString(16) + '<' + ((rt.r32((rt.r32(regs.ebp.value >>> 0) >>> 0) + 4) - base) >>> 0).toString(16) + '<' + ((rt.r32((rt.r32(rt.r32(regs.ebp.value >>> 0) >>> 0) >>> 0) + 4) - base) >>> 0).toString(16)]);
        if (k === 11 && v0 && report.watchNext) { report.watchNext = 0; report.watchView = regs.ebx.value >>> 0; report.watchLog = []; report.watchLast = -1; }
        if (k === 11 && v0) {
          var w = lists.get(v0 >>> 0);
          if (!w) { w = rt.malloc(8); rt.w32(w, listVt); rt.w32(w + 4, v0 >>> 0); lists.set(v0 >>> 0, w); }
          return w;
        }
        return v0 | 0;
      };
    })(k0);
    return rt.iface('VEngineRenderView013', slots);
  }
  // ISurface.GetScreenSize through the guest calling convention, as a check that a proxy reaches the real engine.
  function checkSurface() {
    var row = tables.ISurface.filter(function (r) { return r.name === 'GetScreenSize'; })[0], out = rt.malloc(8);
    rt.method(proxyFor('ISurface', natives.list[0]), row.slot, out, out + 4);
    return { slot: row.slot, wide: rt.r32(out), tall: rt.r32(out + 4) };
  }
  function bind(wrappers, n, list) {
    var dv = new DataView(Module.wasmMemory.buffer), w = [], l = [];
    for (var k = 0; k < n; k++) w.push(dv.getUint32(wrappers + k * 4, true));
    for (var j = 0; j < IFACES.length; j++) l.push(dv.getUint32(list + j * 4, true));
    mark('bind');
    natives = { wrappers: w, list: l, makePanel: dv.getUint32(list + IFACES.length * 4, true), engineClient: dv.getUint32(list + 19 * 4, true), useGameUI: dv.getUint32(list + 20 * 4, true), meshDescSize: dv.getUint32(list + 21 * 4, true), isGuestPanel: dv.getUint32(list + 22 * 4, true), uiState: dv.getUint32(list + 23 * 4, true), enableFrames: dv.getUint32(list + 24 * 4, true), cvarString: dv.getUint32(list + 25 * 4, true), engineServer: dv.getUint32(list + 26 * 4, true), iface: dv.getUint32(list + 27 * 4, true), modelKeyValue: dv.getUint32(list + 28 * 4, true), trace: dv.getUint32(list + 29 * 4, true), edictOf: dv.getUint32(list + 30 * 4, true), useClasses: dv.getUint32(list + 31 * 4, true), useClientClasses: dv.getUint32(list + 32 * 4, true), syncEdicts: dv.getUint32(list + 33 * 4, true), renderView: dv.getUint32(list + 34 * 4, true), renderList: dv.getUint32(list + 35 * 4, true), spatial: dv.getUint32(list + 36 * 4, true), studioRender: dv.getUint32(list + 37 * 4, true), modelRender: dv.getUint32(list + 38 * 4, true), shadowMgr: dv.getUint32(list + 39 * 4, true), localize: [17, 18].map(function (k) { return dv.getUint32(list + k * 4, true); }), kv: [13, 14, 15, 16].map(function (k) { return dv.getUint32(list + k * 4, true); }), hand: [7, 8, 9].map(function (k) { return dv.getUint32(list + k * 4, true); }), fsBase: dv.getUint32(list + 10 * 4, true), materials: dv.getUint32(list + 11 * 4, true), enginePanel: dv.getUint32(list + 12 * 4, true) };
    if (/[?&]client\b/.test(location.search)) runWhenReady();
  }
  // KeyValues cross as copies, through natives 13-16 in lifted_client.cpp. The client's layout, from the install's SDK: name symbol in the low 24 bits
  // of +0, string +4, wide string +8, value +12, type byte +16, peer +20, sub +24, chain +28, 36 bytes in all. A uint64 lives behind the string pointer.
  var KV_SIZE = 36, kvOut = 0, kvEmpty = 0;
  // Portal 2 declares OnRequestFocus with MESSAGE_FUNC_ENUM_ENUM, so its panels are raw VPANELs; the fork reads vgui handles.
  function ivguiCall(name, v) { var row = tables.IVGui.filter(function (x) { return x.name === name && x.w !== undefined; })[0]; return Module.wasmTable.get(natives.wrappers[row.w])(natives.list[2], v) >>> 0; }
  function isFocusKey(g, parent, guestSide) { return parent && rt.u8[g + 16] === 2 && /^(subFocus|defaultPanel)$/.test(guestSide ? rt.cstr(rt.kvName(rt.r32(g) & 0xffffff) || 0) : ''); }
  function kvToNative(g, parent, focus) {
    var type = rt.u8[g + 16], lo = rt.r32(g + 12), hi = 0;
    if (focus && isFocusKey(g, parent, true) && lo) lo = ivguiCall('PanelToHandle', lo);
    if (type === 1) lo = rt.r32(g + 4);
    else if (type === 5) lo = rt.r32(g + 8);
    else if (type === 7) { var p = rt.r32(g + 4); lo = p ? rt.r32(p) : 0; hi = p ? rt.r32(p + 4) : 0; }
    else if (type > 7) { if (type !== 8) lo = type - 9; type = 2; } // the compiled-format int types
    var n = Module.wasmTable.get(natives.kv[0])(parent, rt.kvName(rt.r32(g) & 0xffffff) || (kvEmpty = kvEmpty || rt.strAlloc('')), type, lo, hi);
    if (!parent) focus = rt.cstr(rt.kvName(rt.r32(g) & 0xffffff) || 0) === 'OnRequestFocus';
    for (var s = rt.r32(g + 24); s; s = rt.r32(s + 20)) kvToNative(s, n, focus);
    return n;
  }
  function kvText(g) { var out = rt.cstr(rt.kvName(rt.r32(g) & 0xffffff) || 0) + '<' + rt.u8[g + 16] + ':' + rt.r32(g + 12).toString(16) + '>{'; for (var s = rt.r32(g + 24); s; s = rt.r32(s + 20)) out += kvText(s) + ' '; return out + '}'; }
  function kvInfo(n) { if (!kvOut) kvOut = rt.malloc(24); Module.wasmTable.get(natives.kv[1])(n, kvOut); return [0, 4, 8, 12, 16, 20].map(function (o) { return rt.r32(kvOut + o); }); }
  function kvToGuest(n, focus) {
    var i = kvInfo(n), type = i[1], g = rt.malloc(KV_SIZE), name = rt.cstr(i[0]);
    if (focus && type === 2 && /^(subFocus|defaultPanel)$/.test(name) && i[2]) i[2] = ivguiCall('HandleToPanel', i[2]);
    if (focus === undefined) focus = name === 'OnRequestFocus';
    rt.u8.fill(0, g, g + KV_SIZE);
    rt.w32(g, rt.kvSymbol(name) & 0xffffff);
    rt.u8[g + 16] = type;
    if (type === 1) rt.w32(g + 4, rt.strAlloc(i[2] ? rt.cstr(i[2]) : ''));
    else if (type === 5) { var len = 0; while (i[2] && rt.r32(i[2] + len * 4)) len++; var w = rt.malloc(len * 4 + 4); rt.u8.copyWithin(w, i[2], i[2] + len * 4); rt.w32(w + len * 4, 0); rt.w32(g + 8, w); }
    else if (type === 7) { var p = rt.malloc(8); rt.w32(p, i[2]); rt.w32(p + 4, i[3]); rt.w32(g + 4, p); }
    else rt.w32(g + 12, i[2]);
    for (var s = i[4], prev = 0; s; s = kvInfo(s)[5]) { var c = kvToGuest(s, focus); rt.w32(prev ? prev + 20 : g + 24, c); prev = c; }
    return g;
  }
  // Frees a tree kvToGuest made. Only for those: guest-made trees may come from the guest's KeyValues pool.
  function kvFreeGuest(g) {
    for (var s = rt.r32(g + 24), next; s; s = next) { next = rt.r32(s + 20); kvFreeGuest(s); }
    var type = rt.u8[g + 16];
    if (type === 1 || type === 7) rt.free(rt.r32(g + 4)); else if (type === 5) rt.free(rt.r32(g + 8));
    rt.free(g);
  }
  // After a native RequestInfo: the guest's tree takes the answered copy's keys (the old ones are left to leak).
  function kvCopyBack(n, g) { var c = kvToGuest(n); rt.w32(g + 24, rt.r32(c + 24)); }
  // Native vgui calling a guest panel. The guest's arguments are the panel's slot arguments; unused ones sit harmlessly above them.
  // RequestInfo (11) and OnMessage (15) carry an engine KeyValues, so the guest gets its own copy; RequestInfo's answers go back into the engine's tree.
  // The engine calling Portal 2's GameUI. Initialize (0) and Connect (2) get the page's factory. A throw stops the GameUI here rather than in the engine.
  var gameUI = 0;
  function gameUICall(slot, a, b, c, d) {
    // A frame that throws is dropped and counted; the next one runs. Only a long run of failures stops the GameUI.
    if (!gameUI || (report.gameUIFailStreak || 0) > 300) return 0;
    try { report.gameUICalls = (report.gameUICalls || 0) + 1; var v = rt.method(gameUI, slot, slot === 0 || slot === 2 ? rt.factory : a, b, c, d) | 0; report.gameUIFailStreak = 0; return v; }
    catch (err) { report.gameUIFailStreak = (report.gameUIFailStreak || 0) + 1; report.gameUIFailures = (report.gameUIFailures || 0) + 1; if (report.gameUIFailures > 3) return 0; report.gameUIError = 'slot ' + slot + ': ' + err; report.gameUIStack = String(err.stack || '').slice(0, 1500); report.gameUIRing = (report.stubRing || []).slice(); report.gameUIRegs = ['eax', 'ebx', 'ecx', 'edx', 'esi', 'edi', 'esp', 'ebp'].map(function (r) { return r + '=' + ((regs[r] ? regs[r].value : 0) >>> 0).toString(16); }).join(' ');
      if (report.lastTarget) { var pr = function (n) { return tables.IPanel.filter(function (x) { return x.name === n && x.w !== undefined; })[0]; }, call = function (n) { try { var v = Module.wasmTable.get(natives.wrappers[pr(n).w])(natives.list[1], report.lastTarget); return v ? rt.cstr(v) : ''; } catch (e2) { return '?' + e2; } }; report.lastTargetName = call('GetName') + ' / ' + call('GetClassName') + ' / module ' + call('GetModuleName'); } mark('gameui failed ' + report.gameUIError + ' last=' + ((report.vguiLog || []).slice(-1)[0] || '')); return 0; }
  }
  // Same rules as gameUICall: a failed call is dropped and counted, and a long run of failures stops them.
  // A guest recv proxy called by the engine's decoder (lifted_client_classes.cpp's thunks). Failures are counted, not thrown into the engine.
  var recvClient = 0;
  function recvProxy(fn, a, b, c, d) {
    report.recvCalls = (report.recvCalls || 0) + 1;
    var sp = regs.esp.value, ftop = regs.ftop.value;
    try { rt.call(fn >>> 0, a, b, c, d); }
    catch (err) { regs.esp.value = sp; regs.ftop.value = ftop; report.recvFailures = (report.recvFailures || 0) + 1; if (report.recvFailures <= 3) (report.recvErrors = report.recvErrors || []).push('fn +' + ((fn >>> 0) - base).toString(16) + ': ' + String(err && err.message || err).slice(0, 200)); }
  }
  // The engine's calls on the lifted client's entities (lifted_client_classes.cpp): a create function (two arguments, or none for a temp
  // entity's event object) and IClientNetworkable slots. Failures are counted and answer 0.
  function guestFailed(kind, err, sp, ftop) {
    regs.esp.value = sp; regs.ftop.value = ftop;
    var f = report.entityFailures = report.entityFailures || {}; f[kind] = (f[kind] || 0) + 1;
    if (Object.keys(report.entityErrors = report.entityErrors || {}).length < 8 && !report.entityErrors[kind]) report.entityErrors[kind] = String(err && err.message || err).slice(0, 200) + ' | ' + String(err && err.stack || '').split('\n').slice(1, 6).join(' / ').slice(0, 500);
    return 0;
  }
  function clientCreate(fn, a, b, n) {
    var sp = regs.esp.value, ftop = regs.ftop.value;
    report.creates = (report.creates || 0) + 1;
    try { return (n ? rt.call(fn >>> 0, a, b) : rt.call(fn >>> 0)) | 0; }
    catch (err) { return guestFailed('create', err, sp, ftop); }
  }
  // The engine's level calls to the lifted client once its classes are in (?server): IBaseClientDLL slots 5, 6, 7
  // The commentary HUD (CHudCommentary, client.so vtable 0x12409d0) fades itself out on its first Paint with no commentary node: it sets a
  // flag (panel +0x66c) and starts the HideCommentary sequence, Alpha 255 to 0 over 0.5 s. When that first paint came less than 0.5 s before a
  // level change, the level's init cleared the HUD's running animations with the fade half done: the flag kept it from starting again, and its
  // speaker icon and bar stayed at alpha 136-153 under every caption on every later level. On the desktop the first paint comes after the level
  // is up. After LevelInitPostEntity, a commentary panel with the fade started, no node (+0x158 -1) and alpha left over gets the fade's end value.
  // Panel offsets are vgui::Panel's (alpha +0x120) as Paint (0xa0c530) reads them.
  var clientDllName = 0;
  function finishCommentaryFade() {
    var row = function (cls, name) { return tables[cls].filter(function (x) { return x.name === name && x.w !== undefined; })[0]; };
    var ip = natives.list[1], tbl = Module.wasmTable, fixed = 0;
    var call = function (name) { var args = [ip].concat([].slice.call(arguments, 1)); return tbl.get(natives.wrappers[row('IPanel', name).w]).apply(null, args); };
    var mod = clientDllName || (clientDllName = rt.strAlloc('ClientDLL')), root = tbl.get(natives.wrappers[row('ISurface', 'GetEmbeddedPanel').w])(natives.list[0]) >>> 0;
    var walk = function (p, d) {
      if (!p || d > 14) return;
      var nm = call('GetName', p);
      if (nm && rt.cstr(nm) === 'HudCommentary') {
        var cp = call('GetPanel', p, mod) >>> 0;
        if (cp && rt.u8[cp + 0x66c] && (rt.r32(cp + 0x158) | 0) === -1 && rt.dv.getFloat32(cp + 0x120, true) > 0) { rt.dv.setFloat32(cp + 0x120, 0, true); fixed++; }
        return;
      }
      for (var i = 0, k = call('GetChildCount', p) | 0; i < k; i++) walk(call('GetChild', p, i) >>> 0, d + 1);
    };
    walk(root, 0);
    if (fixed) report.commentaryFadeFixed = (report.commentaryFadeFixed || 0) + fixed;
  }
  function clientLevel(slot, a) {
    if (!recvClient) return;
    syncGlobals();
    var sp = regs.esp.value, ftop = regs.ftop.value, t = performance.now(), soft = globalThis.softSlots || {}, before = {};
    Object.keys(soft).forEach(function (k) { before[k] = soft[k]; });
    // The stubbed slots the call reached (the client's NULL members come from stubs answering 0), kept per slot
    var diff = function () { var d = {}; Object.keys(soft).forEach(function (k) { if (soft[k] !== before[k]) d[k] = soft[k] - (before[k] || 0); }); (report.levelSoft = report.levelSoft || {})[slot] = d; };
    // Before LevelInitPreEntity: the client's game rules come from the server's GameRulesCreation string table through a change callback
    // (client.so 0x812500, OnGameRulesCreationStringChanged; newData is the class name), but its string tables are still stand-ins. The
    // callback is called here with the single-player class, as the table would.
    if (slot === 5) {
      try { var cls = rt.strAlloc('CPortalGameRules'); rt.call(base + 0x812500, 0, 0, 0, cls, cls); report.gameRules = (rt.r32(base + 0x195b430) >>> 0).toString(16); }
      catch (err) { regs.esp.value = sp; regs.ftop.value = ftop; report.gameRules = String(err && err.message || err).slice(0, 200); }
      // The paint blob renderer works on the main thread: the port has no worker pool (lifter/guest_runtime.js CreateNewThreadPool), and
      // jobs queued on the stand-in are worker loops that never finish, so the renderer waited forever. Set each level: at startup the
      // client's variables aren't visible to the console yet (config.cfg's r_paintblob lines are unknown commands there). Configs run
      // later can set it back to 4, so the ConVar also gets a maximum of 1 (m_bHasMax +0x3c, m_fMaxVal +0x40), which every set clamps to.
      var pbVar = rt.r32(base + 0x1a0fa9c);
      if (pbVar) { rt.w32(pbVar + 0x3c, 1); HEAPF32[(pbVar + 0x40) >> 2] = 1; }
      var pb = stringToNewUTF8('r_paintblob_max_number_of_threads 1'); resolveGlobalSymbol('p2_cmd').sym(pb); _free(pb);
    }
    try {
      if (slot === 26 || slot === 6) runStringCallbacks();
      if (slot === 7) stringCallbacks.clear(); // LevelShutdown: the level's tables go away; the next level's register again
      rt.method(recvClient, slot, a); diff();
      if (slot === 6) try { finishCommentaryFade(); } catch (e) { report.commentaryFadeError = String(e).slice(0, 200); }
      // View_Render (26) comes every frame: counted and timed instead of listed
      if (slot === 26) { if (!exposure) startExposure(); report.views = (report.views || 0) + 1; report.viewMs = (report.viewMs || 0) + performance.now() - t; }
      else { (report.levelCalls = report.levelCalls || []).push(slot + ' ' + Math.round(performance.now() - t) + ' ms'); if (slot !== 34) console.log('[client.so] level call ' + slot + ' (' + Math.round(performance.now() - t) + ' ms) t=' + performance.now().toFixed(0)); }
    }
    catch (err) {
      // Before esp goes back: words on the guest stack that point into client.so, as image offsets (return addresses among them)
      var ra = [], at = regs.esp.value >>> 0;
      for (var q = 0; q < 0x2000 && ra.length < 24; q += 4) { var v = (rt.r32(at + q) - base) >>> 0; if (v >= 0x10000 && v < (report.imageBytes || 0)) ra.push(v.toString(16)); }
      diff(); guestFailed('level ' + slot, err, sp, ftop);
      if (slot !== 26) console.log('[client.so] level call ' + slot + ' failed: guest stack ' + ra.join(' ') + ' ' + String(err && err.stack || err).slice(0, 1500));
    }
  }
  function clientMethod(obj, slot, a, b) {
    var sp = regs.esp.value, ftop = regs.ftop.value, calls = report.entityCalls = report.entityCalls || {};
    calls[slot] = (calls[slot] || 0) + 1;
    try { return rt.method(obj >>> 0, slot, a, b) | 0; }
    catch (err) { return guestFailed('slot ' + slot, err, sp, ftop); }
  }
  var client = 0;
  // String tables whose change callbacks the client set (SetStringChangedCallback above): name -> {table, name, object, fn, seen}. Each frame
  // the strings past `seen` go to the callback as the engine would send them: fn(object, table, index, string, userdata). A table that
  // shrank (a new level) starts over. INetworkStringTable GetNumStrings 4, GetString 10, GetStringUserData 12.
  var stringCallbacks = new Map(), stringLength = 0;
  function runStringCallbacks() {
    stringCallbacks.forEach(function (cb, name) {
      var table = cb.table, n;
      var sp0 = regs.esp.value, ftop0 = regs.ftop.value;
      try { n = rt.method(table, 4) | 0; } catch (err) { regs.esp.value = sp0; regs.ftop.value = ftop0; stringCallbacks.delete(name); return; } // a table from a level that's gone
      if (n < cb.seen) cb.seen = 0;
      if (!stringLength) stringLength = rt.malloc(4);
      for (; cb.seen < n; cb.seen++) {
        var sp = regs.esp.value, ftop = regs.ftop.value;
        try {
          var str = rt.method(table, 10, cb.seen) >>> 0, data = rt.method(table, 12, cb.seen, stringLength) >>> 0;
          rt.call(cb.fn, cb.object, table, cb.seen, str, data);
        } catch (err) { regs.esp.value = sp; regs.ftop.value = ftop; report.stringCallbackError = cb.name + ': ' + String(err && err.message || err).slice(0, 200); }
      }
      report.stringCallbacks = report.stringCallbacks || {}; report.stringCallbacks[cb.name] = cb.seen;
    });
  }
  // Auto-exposure. Portal 2 measures the frame's luminance histogram with occlusion queries that count pixels; WebGL2's only report
  // whether any sample passed, so every bucket looked full and the tone-map scale sat at mat_autoexposure_min (0.5). The page measures
  // instead: every 8th present the frame is reduced to 16x16 by a linear blit and read back (asynchronously). The exposure follows the
  // game's own rule (client viewpostprocess, new algorithm): the luminance below which all but mat_tonemap_percent_bright_pixels of the
  // pixels lie is brought to mat_tonemap_percent_target, the median to at least mat_tonemap_min_avglum, within the map's tonemap
  // controller range (else mat_autoexposure_min and max), at mat_hdr_manual_tonemap_rate per second. The browser build is LDR, where the
  // tone-map scale reaches no shader, so above EXPOSURE_REF (the exposure the LDR picture matches: sp_a1_intro1's first room, whose range
  // tops out at 1.5) the fork brightens the frame before the HUD by (exposure / EXPOSURE_REF) ^ (1 / 2.2), through p2_set_exposure
  // (CMatRenderContext::DrawScreenSpaceRectangle). Darker than the reference is left alone. ?noexposure: the client's own.
  var EXPOSURE_REF = 1.5;
  var exposure = null;
  function startExposure() {
    if (exposure || typeof GLctx === 'undefined' || /[?&]noexposure\b/.test(location.search)) return;
    var gl = GLctx, cv = function (n) { return rt.cvars.get(n) || 0; }, force = cv('mat_force_tonemap_scale');
    if (!force) return;
    var fl = function (b, d) { return b ? rt.dv.getFloat32(rt.r32(b + 28) + 44, true) : d; };
    var tex = gl.createTexture(), fb = gl.createFramebuffer(), px = new Uint8Array(16 * 16 * 4), lin = new Float32Array(256), lum = new Float32Array(256);
    for (var k = 0; k < 256; k++) { var c = k / 255; lin[k] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
    var prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 16, 16, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); gl.bindTexture(gl.TEXTURE_2D, prevTex);
    var prevFb = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevFb);
    var blit = gl.blitFramebuffer, n = 0, last = performance.now(), pbo = gl.createBuffer(), pending = null;
    var prevPackInit = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.bufferData(gl.PIXEL_PACK_BUFFER, px.length, gl.STREAM_READ); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPackInit);
    // The previous probe's pixels into px once its fence has signalled (true), else false
    var collectProbe = function () {
      if (!pending || gl.clientWaitSync(pending, 0, 0) === gl.TIMEOUT_EXPIRED) return false;
      gl.deleteSync(pending); pending = null;
      var prevPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPack);
      return true;
    };
    exposure = { scale: 1, scene: 0, gain: 1 };
    rt.dv.setFloat32(rt.r32(force + 28) + 44, 1, true);
    report.exposure = exposure;
    gl.blitFramebuffer = function (x0, y0, x1, y1) {
      if (gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) === null && (++n & 7) === 0) {
        var read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        if (read) {
          var scissor = gl.isEnabled(gl.SCISSOR_TEST); if (scissor) gl.disable(gl.SCISSOR_TEST);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb);
          blit.call(gl, x0, y0, x1, y1, 0, 0, 16, 16, gl.COLOR_BUFFER_BIT, gl.LINEAR);
          // Read back asynchronously: into a pixel buffer with a fence, collected on a later frame once the GPU is done. A plain
          // readPixels here waited for the whole frame to finish on the GPU every eighth frame.
          var collected = collectProbe();
          if (!pending) {
            var prevPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, 0);
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPack); pending = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
          }
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
          if (scissor) gl.enable(gl.SCISSOR_TEST);
          if (!collected) return blit.apply(gl, arguments);
          var sum = 0;
          for (var i = 0; i < 1024; i += 4) {
            sum += 0.2126 * lin[px[i]] + 0.7152 * lin[px[i + 1]] + 0.0722 * lin[px[i + 2]];
            lum[i >> 2] = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255; // display values, as the game's histogram reads them
          }
          lum.sort();
          var now = performance.now(), dt = Math.min(0.5, (now - last) / 1000); last = now;
          var hdrOn = !!Module.p2hdr, shown = hdrOn ? exposure.scale : Math.max(exposure.scale, EXPOSURE_REF); // the exposure the measured frame was drawn at (?hdr: the shaders apply it)
          exposure.scene = Math.max(1e-4, sum / 256 / shown);
          var lo = fl(cv('mat_autoexposure_min'), 0.5), hi = fl(cv('mat_autoexposure_max'), 2), rate = fl(cv('mat_hdr_manual_tonemap_rate'), 1);
          // The map's env_tonemap_controller, as the client copied it (0x9e1d00): custom min at 0x19917f0 if the byte at 0x19917f6 is set,
          // custom max at 0x19917ec if 0x19917f5 (times mat_autoexposure_max_multiplier, as the client's own range at 0xd90c20)
          if (rt.u8[base + 0x19917f6]) { var cmin = rt.dv.getFloat32(base + 0x19917f0, true); if (cmin > 0) lo = cmin; }
          if (rt.u8[base + 0x19917f5]) { var cmax = rt.dv.getFloat32(base + 0x19917ec, true); if (cmax > 0) hi = cmax * fl(cv('mat_autoexposure_max_multiplier'), 1); }
          hi = Math.max(hi, lo);
          var bright = fl(cv('mat_tonemap_percent_bright_pixels'), 2), target = fl(cv('mat_tonemap_percent_target'), 60) / 100, minAvg = fl(cv('mat_tonemap_min_avglum'), 3) / 100;
          var atBright = lum[Math.min(255, Math.floor(256 * (1 - bright / 100)))], atMedian = lum[128];
          var scalar = Math.max(target / Math.max(1e-3, atBright), minAvg / Math.max(1e-3, atMedian));
          exposure.atBright = atBright; exposure.atMedian = atMedian;
          var want = Math.min(hi, Math.max(lo, shown * scalar));
          exposure.scale += (want - exposure.scale) * Math.min(1, dt * rate * 2);
          rt.dv.setFloat32(rt.r32(force + 28) + 44, exposure.scale, true);
          exposure.gain = hdrOn ? 1 : Math.min(2, Math.pow(Math.max(1, exposure.scale / EXPOSURE_REF), 1 / 2.2));
          if (!exposure.set) { try { exposure.set = resolveGlobalSymbol('p2_set_exposure').sym; } catch (err) { exposure.set = function () {}; } }
          exposure.set(exposure.gain);
          if (hdrOn) { if (!exposure.tonemap) { try { exposure.tonemap = resolveGlobalSymbol('p2_set_tonemap').sym; } catch (err) { exposure.tonemap = function () {}; } } exposure.tonemap(exposure.scale); }
        }
      }
      return blit.apply(gl, arguments);
    };
  }
  // The client's gpGlobals (curtime, frametime, tickcount...) from the engine's client globals, before each call into the client (render
  // view native -9). Left as set at startup, curtime stayed 0: HUD animations, time-based material proxies and interpolation stood still.
  function syncGlobals() {
    if (!clientGlobals || !natives) return;
    if (!globalsArg) { globalsArg = rt.malloc(8); rt.w32(globalsArg, clientGlobals); }
    Module.wasmTable.get(natives.renderView)(-9, globalsArg);
  }
  function clientCall(slot, a, b) {
    if (!client || (report.clientFailStreak || 0) > 300) return 0;
    syncGlobals();
    var calls = report.clientCalls = report.clientCalls || {};
    calls[slot] = (calls[slot] || 0) + 1;
    if (slot === 36) { var um = report.userMessageTypes = report.userMessageTypes || {}; um[a] = (um[a] || 0) + 1; } // tests
    var t = performance.now();
    try { var v = (b === undefined ? rt.method(client, slot, a) : rt.method(client, slot, a, b)) | 0; report.clientFailStreak = 0; return v; }
    catch (err) { report.clientFailStreak = (report.clientFailStreak || 0) + 1; report.clientFailures = (report.clientFailures || 0) + 1; if (report.clientFailures <= 3) (report.clientErrors = report.clientErrors || []).push('slot ' + slot + ' arg ' + a + ': ' + err + ' last=' + ((report.vguiLog || []).slice(-1)[0] || '') + ' ring=' + JSON.stringify((report.stubRing || []).slice(-6)).slice(0, 800)); return 0; }
    finally { var ms = report.clientMs = report.clientMs || {}; ms[slot] = (ms[slot] || 0) + performance.now() - t; }
  }
  // Portal 2's material proxies, for the engine (CGuestMaterialProxy, engine/materialproxyfactory.cpp). op 0: a proxy by name from
  // CHLClient::InstantiateMaterialProxy (client.so's CHLClient vtable at 0x1219830, slot 73 = 0x937ff0, which passes the name to the
  // proxy dictionary; the source-order slot list says 65, but the binary has 8 more slots before it), else a factory the client set, else its
  // CreateInterface (<name>_IMaterialProxy003); 0 if none has one. 1 Init(material, KeyValues): the
  // material as a proxy object, the KeyValues as a guest copy freed after; 2 OnBind(data): data only if it is a guest object (its vtable
  // inside client.so), since native binds pass native renderables such as static props; 3 Release; 4 GetMaterial, unwrapped.
  // IMaterialProxy's slots: Init 0, OnBind 1, Release 2, GetMaterial 3; IMaterialProxyFactory's CreateProxy is 0.
  var proxyNames = new Map(), proxyKind = new Map();
  function proxyCall(op, p, a, b) {
    p >>>= 0;
    try {
      if (op === 0) {
        if (!guestCreateInterface) return 0;
        var name = rt.cstr(a), g = 0, str = proxyNames.get(name);
        if (!str) { str = [rt.strAlloc(name), rt.strAlloc(name + '_IMaterialProxy003')]; proxyNames.set(name, str); }
        if (proxyClient) g = rt.method(proxyClient, 73, str[0]) >>> 0;
        if (!g && guestProxyFactory) g = rt.method(guestProxyFactory, 0, str[0]) >>> 0;
        if (!g) g = rt.call(guestCreateInterface, str[1], 0) >>> 0;
        (report.proxies = report.proxies || {})[name] = g ? 'portal2' : 'fork';
        if (g) proxyKind.set(g, name);
        return g;
      }
      if (op === 1) {
        // Which materials use which proxy, for finding them in a map: IMaterial's GetName is native slot 0.
        var mn = rt.cstr(Module.wasmTable.get(rt.r32(rt.r32(a)))(a)), pk = proxyKind.get(p) || '?', pm = report.proxyMats = report.proxyMats || {};
        if ((pm[pk] = pm[pk] || []).indexOf(mn) < 0) pm[pk].push(mn);
      }
      if (op === 1) { var kv = b ? kvToGuest(b) : 0, ok = rt.method(p, 0, proxyFor('IMaterial', a), kv) & 255; if (kv) kvFreeGuest(kv); return ok; }
      if (op === 2 && report.skipProxy && report.skipProxy[proxyKind.get(p)]) return 0; // tests: report.skipProxy = {FizzlerVortex: 1}
      if (op === 2) {
        var d = a >>> 0;
        // Small values pass as they are: the shadow proxies' data is the client's shadow handle (lifted_shadow_mgr.cpp)
        if (d >= 0x10000) { var dvt = d + 4 <= rt.u8.length ? rt.r32(d) - base : -1; if (dvt < 0 || dvt >= report.imageBytes) d = 0; }
        rt.method(p, 1, d);
        report.proxyBinds = (report.proxyBinds || 0) + 1;
        var bk = proxyKind.get(p) || '?', pb = report.proxyBindsBy = report.proxyBindsBy || {}; pb[bk] = (pb[bk] || 0) + 1;
        return 0;
      }
      if (op === 3) { rt.method(p, 2); return 0; }
      if (op === 4) { var m = rt.method(p, 3) >>> 0, vts = Object.keys(vtables).map(function (k) { return vtables[k] >>> 0; }); return m && vts.indexOf(rt.r32(m) >>> 0) >= 0 ? rt.r32(m + 4) : m; }
    } catch (err) {
      report.proxyFailures = (report.proxyFailures || 0) + 1;
      if (report.proxyFailures <= 3) (report.proxyErrors = report.proxyErrors || []).push('op ' + op + ' proxy ' + p.toString(16) + ': ' + err);
    }
    return 0;
  }
  // A client panel call that throws returns 0 to vgui instead of unwinding through native code; the first few are kept for the log.
  function panelCall(guest, slot, a, b, c, d) {
    try { return panelCallInner(guest, slot, a, b, c, d); }
    catch (err) {
      report.panelFailures = (report.panelFailures || 0) + 1;
      if (report.panelFailures <= 3) (report.panelErrors = report.panelErrors || []).push('slot ' + slot + ' guest ' + (guest >>> 0).toString(16) + ': ' + err + ' last=' + ((report.vguiLog || []).slice(-1)[0] || '') + ' | ' + String(err.stack || '').split('\n').slice(1, 6).join(' / ').slice(0, 600));
      return 0;
    }
  }
  function panelCallInner(guest, slot, a, b, c, d) {
    if ((slot !== 11 && slot !== 15) || !a) return rt.method(guest, slot, a, b, c, d) | 0;
    var g = kvToGuest(a), v = rt.method(guest, slot, g, b, c, d) | 0;
    if (slot === 11) { Module.wasmTable.get(natives.kv[3])(a); for (var s = rt.r32(g + 24); s; s = rt.r32(s + 20)) kvToNative(s, a); }
    kvFreeGuest(g);
    return v;
  }
  // A lifted wasm-function[k] in a stack trace, as an image offset: the lookup table holds k - 5 at the function's start.
  function fnAt(k) { var lb = report.lookupBase; for (var i = 0; i < report.imageBytes; i++) if (rt.r32(lb + i * 4) === k - 5) return '+' + (report.lo + i - base).toString(16); return '?'; }
  // Console commands for the lifted libraries (engine/cmd.cpp LiftedConsole_Execute): a CCommand (argc 0, argv0 size 4, ArgS buffer inline at 8,
  // argv 1032 on) whose name the lifted client has, or a ConVar of the lifted server's, runs there. ConCommandBase: IsCommand 2,
  // Dispatch 15 (a ConCommand takes the fork's CCommand as it is); a ConVar is set through its IConVar at +24 (SetValue(const char *) 0),
  // so its change callbacks run (returns 2: the engine also sets its own of that name). With no value a ConVar's value is printed.
  // Returns 1 when handled. Input buttons (+/-) go to the lifted client only when it has them (below).
  Module.p2console = function (cmd) {
    var name = rt ? rt.cstr(rt.r32(cmd + 1032)).toLowerCase() : '';
    if (!name) return 0;
    // Input buttons (+/-): the fork's input system builds the user commands, so those it has stay its own (2: the engine runs its copy
    // too). Ones only the lifted client has, like +zoom_in / +zoom_out on the mouse wheel, run there.
    if (name[0] === '+' || name[0] === '-') {
      var bp = rt && rt.cvars.get(name);
      if (!bp || !(rt.method(bp, 2) & 255)) return 0;
      rt.method(bp, 15, cmd);
      return 2;
    }
    var argc = rt.r32(cmd) | 0, server = Module.p2move && Module.p2move.rt;
    var run = function (r, p, allowCommand) {
      var isCommand = r.method(p, 2) & 255;
      if (isCommand) { if (!allowCommand) return 0; r.method(p, 15, cmd); return 1; }
      var q = r.r32(p + 28) || p;
      if (argc < 2) { console.log('"' + name + '" = "' + r.cstr(r.r32(q + 36)) + '"'); return 1; }
      var argS = rt.cstr(cmd + 8 + rt.r32(cmd + 4)).trim().replace(/^"(.*)"$/, '$1'), str = r.strAlloc(argS);
      r.method(p + 24, 0, str); r.free(str);
      report.consoleSets = (report.consoleSets || 0) + 1;
      return 2;
    };
    try {
      var p = rt.cvars.get(name);
      // Server ConCommands reach the server through the engine's forwarding (server_move.js, ClientCommand); its ConVars don't. A ConVar
      // both have (the replicated ones: sv_gravity, sv_cheats, ...) is set on the server too, which owns it; the client's copy alone
      // changed nothing in the game.
      var sp = server && server.cvars.get(name);
      if (p && sp && argc >= 2 && !(rt.method(p, 2) & 255) && !(server.method(sp, 2) & 255)) { run(server, sp, false); return run(rt, p, true); }
      if (p) return run(rt, p, true);
      if (sp) return run(server, sp, false);
    } catch (err) { report.consoleErrors = (report.consoleErrors || 0) + 1; report.consoleError = name + ': ' + String(err && err.message || err).slice(0, 200); }
    return 0;
  };
  // A game event for a guest listener (lifted_client.cpp CLiftedEventListener): FireGameEvent, slot 2, with the event proxied
  function eventCall(guest, event, name) {
    var en = report.gameEventNames = report.gameEventNames || {}, n = name ? UTF8ToString(name) : '?'; en[n] = (en[n] || 0) + 1; // tests
    try { report.gameEvents = (report.gameEvents || 0) + 1; rt.method(guest, 2, proxyFor('IGameEvent', event)); }
    catch (err) { report.eventFailures = (report.eventFailures || 0) + 1; if (report.eventFailures <= 3) (report.clientErrors = report.clientErrors || []).push('game event: ' + err); }
  }
  return { eventCall: eventCall, start: start, report: report, fnAt: fnAt, bind: bind, proxyCall: proxyCall, checkSurface: checkSurface, panelCall: panelCall, gameUICall: gameUICall, clientCall: clientCall, recvProxy: recvProxy, clientCreate: clientCreate, clientMethod: clientMethod, clientLevel: clientLevel, kvToNative: kvToNative, kvToGuest: kvToGuest, kvInfo: kvInfo, slotShift: SLOT_SHIFT, get rt() { return rt; }, get natives() { return natives; }, get tables() { return tables; } };
})();
