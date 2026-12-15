// Shared by the pages of the lifted libraries (client_lift.js, server_move.js). A native object reaches the guest as a proxy {vtable, native*}:
// the vtable's slots come from the generated tables (lifted_client.json, GCC order from the private SDK) and call the generated native
// wrappers with the arguments read off the guest stack. Each lifted library has its own runtime, so each gets its own proxies and vtables.
//   o.shift      header slot to real slot moves, per class (see SLOT_SHIFT in client_lift.js)
//   o.special    (cls, row, direct) -> a hand-written slot, or nothing
//   o.before     (cls, row, args) -> nothing, { skip: true, value } to answer without the native call, or { after: fn(result) }
//   o.onFile     (text) for each file the guest opens or reads
//   o.rawClass   class taken for an unwrapped native object whose vtable hasn't been seen through a proxy
Module.p2adapters = function (rt, regs, natives, tables, o) {
  o = o || {};
  var table = Module.wasmTable, vtables = {}, proxies = new Map(), classOfVtable = new Map(), rawByVtable = new Map(), shifts = o.shift || {}, modeRb = 0;
  // CUtlBuffer, from the install's SDK: m_pMemory 0, m_nAllocationCount 4, m_Get 12, m_Put 16, m_nMaxPut 28, m_nOffset 32.
  var BUFFER_LAYOUT = { maxPut: 28, offset: 32 };
  var at = function (n) { return rt.r32((regs.esp.value >>> 0) + n); };
  function soft(k) { var s = globalThis.softSlots; if (s) s[k] = (s[k] || 0) + 1; return 0; }
  // Native code would grow a guest CUtlBuffer with its own allocator, so the native side only supplies bytes and the buffer is filled here.
  function readFile() {
    var rows = tables.IBaseFileSystem, row = function (name, n) { return rows.filter(function (x) { return x.name === name && (n === undefined || x.a.length === n); })[0]; }, call = function (x) { return table.get(natives.wrappers[x.w]).apply(null, [natives.fsBase].concat([].slice.call(arguments, 1))); };
    var name = at(8), path = at(12), buf = at(16), max = at(20) | 0, start = at(24) | 0;
    var fp = call(row('Open'), name, modeRb = modeRb || rt.strAlloc('rb'), path);
    if (o.onFile) o.onFile('ReadFile ' + rt.cstr(name) + ' path=' + (path ? rt.cstr(path) : '') + ' -> ' + (fp ? 'open' : 'missing'));
    if (!fp) return 0;
    var size = call(row('Size', 1), fp) | 0;
    if (start > 0) { call(row('Seek'), fp, start, 0); size -= start; }
    if (max > 0 && max < size) size = max;
    var mem = rt.malloc(size + 1), got = call(row('Read'), mem, size, fp) | 0;
    call(row('Close'), fp);
    if (got < 0) got = 0;
    rt.u8[mem + got] = 0;
    rt.w32(buf, mem); rt.w32(buf + 4, size + 1); rt.w32(buf + 12, 0); rt.w32(buf + 16, got);
    rt.w32(buf + BUFFER_LAYOUT.maxPut, got); rt.w32(buf + BUFFER_LAYOUT.offset, 0);
    return 1;
  }
  // surfacedata_t as server.so reads it (maxSpeedFactor at 0x50, jumpFactor 0x54, material 0x60, sound handles 0x64), which is neither the
  // fork's nor the private SDK's: physics 0 (5 floats); audio 20 with the three pitch occlusions after the fork's six floats; 12 sound
  // names at 56 (the fork has 10: one step pair, used for walk and run); game 80 (maxSpeedFactor, jumpFactor, penetration and damage
  // modifiers, material, climbable); 12 sound handles at 100. 124 bytes. Read as the fork's, the player's speed factor was two sound
  // indices and it never accelerated.
  var SURFACE_SIZE = 124, SURFACE_COPIES = 512, surfaceBlock = rt.malloc(SURFACE_COPIES * SURFACE_SIZE), surfaceCopies = new Map();
  function guestSurfaceData(fork) {
    if (!fork) return 0;
    var g = surfaceCopies.get(fork);
    if (g) return g;
    if (surfaceCopies.size >= SURFACE_COPIES) return fork;
    g = surfaceBlock + surfaceCopies.size * SURFACE_SIZE; // the copies come from one block taken up front: allocating here corrupted the heap
    var f32 = function (o, v) { rt.dv.setFloat32(g + o, v, true); };
    var names = function (from, to) {
      for (var k = 0; k < 4; k++) rt.u8.copyWithin(to + k * 2, from + (k & 1) * 2, from + (k & 1) * 2 + 2);
      rt.u8.copyWithin(to + 8, from + 4, from + 20);
    };
    rt.u8.fill(0, g, g + SURFACE_SIZE);
    rt.u8.copyWithin(g, fork, fork + 44);
    f32(44, 1); f32(48, 1); f32(52, 1);
    names(fork + 44, g + 56);
    rt.u8.copyWithin(g + 80, fork + 64, fork + 72);
    f32(88, 1); f32(92, 1);
    rt.u8.copyWithin(g + 96, fork + 72, fork + 76);
    names(fork + 76, g + 100);
    surfaceCopies.set(fork, g);
    return g;
  }
  var rayCopy = rt.malloc(80 + 15) + 15 & ~15;
  function forkRay(guest) {
    rt.u8.copyWithin(rayCopy, guest, guest + 64);
    rt.u8[rayCopy + 64] = rt.u8[guest + 68]; rt.u8[rayCopy + 65] = rt.u8[guest + 69];
    return rayCopy;
  }
  function slot(cls, r, direct) {
    var special = o.special && o.special(cls, r, direct);
    if (special) return special;
    if (cls === 'IBaseFileSystem' && r.name === 'ReadFile') return readFile;
    if (cls === 'IBaseFileSystem' && /^(WriteFile|UnzipFile)$/.test(r.name)) return function () { return soft(cls + '.' + r.name); };
    // TraceBoxAA(ray, collide, trace): Portal 2's axis-aligned trace against a collide at the origin (the portal simulator's local
    // world), which the fork lacks. As a soft slot it never filled the trace, so the simulator's own floor and walls weren't there for
    // the player. The fork's TraceBox(ray, collide, origin, angles, trace) at zero origin and angles does the same.
    if (cls === 'IPhysicsCollision' && r.name === 'TraceBoxAA') {
      var box = tables[cls].filter(function (x) { return x.name === 'TraceBox' && x.a && x.a.length === 5; })[0], traceBox = table.get(natives.wrappers[box.w]), zero = rt.malloc(24);
      rt.u8.fill(0, zero, zero + 24);
      var voidTraceAA = typeof location !== 'undefined' && /[?&]voidtraceaa\b/.test(location.search);
      return function () {
        var self = at(4);
        var tr = at(16);
        traceBox(direct ? self : rt.r32(self + 4), forkRay(at(8)), at(12), zero, zero + 12, tr);
        // The result is a bool the simulator checks before it looks at the trace ("hit anything"): as void, the guest read a leftover eax
        // and kept or dropped the portal walls' hits at random
        if (voidTraceAA) return undefined; // ?voidtraceaa: as before, to compare
        return rt.dv.getFloat32(tr + 44, true) < 1 || rt.u8[tr + 54] || rt.u8[tr + 55] ? 1 : 0;
      };
    }
    // DrawModulated(diffuse modulation, first index, index count): Portal 2's IMesh draws with a colour and alpha multiplied in; the fork's
    // IMesh has only Draw(first index, index count) (slot 11; slot 13 takes a primitive list). The modulation is dropped. As a soft slot
    // the batched particle renderers drew nothing.
    if (cls === 'IMesh' && r.name === 'DrawModulated') {
      var drawRow = tables[cls].filter(function (x) { return x.name === 'Draw' && x.slot === 11 && x.w !== undefined; })[0], drawMesh = drawRow && table.get(natives.wrappers[drawRow.w]);
      if (drawMesh) return function () { var self = at(4); drawMesh(direct ? self : rt.r32(self + 4), at(12) | 0, at(16) | 0); return undefined; };
    }
    if (r.w === undefined) return function () { return soft(cls + '.' + r.name); };
    var f = table.get(natives.wrappers[r.w]);
    // Argument kinds once per slot (0 int, 1 float, 2 double, 3 proxied object), so a call reads the stack in one loop: these run for every
    // proxied call, thousands a frame
    var sret = r.r === 'S', kinds = r.a.map(function (t) { return t === 'i' ? 0 : t === 'f' ? 1 : t === 'd' ? 2 : 3; }), nk = kinds.length;
    var selfIsObject = cls === 'IBaseFileSystem' ? 0 : direct || cls === 'IMaterialVar' ? 1 : 2, dv = rt.dv;
    return function () {
      var esp = regs.esp.value >>> 0, sp = esp + (sret ? 12 : 8), self = dv.getUint32(esp + (sret ? 8 : 4), true), out = sret ? dv.getUint32(esp + 4, true) : 0;
      var a = [selfIsObject === 0 ? natives.fsBase : selfIsObject === 1 ? self : dv.getUint32(self + 4, true)];
      if (sret) a.push(out);
      for (var k = 0; k < nk; k++) {
        var kind = kinds[k];
        if (kind === 0) { a.push(dv.getInt32(sp, true)); sp += 4; }
        else if (kind === 1) { a.push(dv.getFloat32(sp, true)); sp += 4; }
        else if (kind === 2) { a.push(dv.getFloat64(sp, true)); sp += 8; }
        else { var g = dv.getUint32(sp, true); sp += 4; a.push(g ? dv.getUint32(g + 4, true) : 0); }
      }
      if (o.onFile && cls === 'IBaseFileSystem' && (r.name === 'Open' || r.name === 'FileExists')) o.onFile(r.name + ' ' + rt.cstr(a[1]));
      // Portal 2's Ray_t has m_pWorldAxisTransform at 64, so m_IsRay and m_IsSwept sit at 68 and 69 where the fork's are at 64 and 65: the
      // ray crosses as a fork-layout copy (the TraceBox overloads taking a Ray_t, with 5 and 7 arguments)
      if (cls === 'IPhysicsCollision' && r.name === 'TraceBox' && r.a.length !== 8 && a[1]) a[1] = forkRay(a[1] >>> 0);
      var hook = o.before ? o.before(cls, r, a) : null, retAddr = globalThis.__proxyWatch ? rt.r32(regs.esp.value >>> 0) >>> 0 : 0, entryEsp = regs.esp.value >>> 0;
      if (hook && hook.skip) return hook.value;
      var v;
      try { v = f.apply(null, a); }
      catch (err) { // which guest code handed the native side a dead object: its return address, as a client.so offset (first few only)
        var fails = adapterFails[cls + '.' + r.name] = (adapterFails[cls + '.' + r.name] || 0) + 1;
        if (fails <= 3) { var cb = Module.p2client && Module.p2client.report.imageBase; console.log('[adapter] ' + cls + '.' + r.name + ' threw (' + String(err && err.message || err) + ') self 0x' + (a[0] >>> 0).toString(16) + ' from ' + (cb ? 'client+' + ((rt.r32(entryEsp) - cb) >>> 0).toString(16) : '0x' + (rt.r32(entryEsp) >>> 0).toString(16)) + (cb ? ' stack ' + guestStackWords(rt, entryEsp, cb, Module.p2client.report.imageBytes) : '')); }
        throw err;
      }
      if (hook && hook.after) hook.after(v);
      if (globalThis.__proxyWatch) globalThis.__proxyWatch(cls, r.name, a, v, retAddr, entryEsp); // tests and probes (retAddr: the guest's return address, entryEsp its stack)
      if (globalThis.__traceLog && cls === 'IPhysicsCollision' && r.name === 'TraceBox' && r.a.length !== 8) { var tb = a[r.a.length] >>> 0, rb = a[1] >>> 0; globalThis.__traceLog.push({ op: 'pcTraceBox', start: [0, 4, 8].map(function (o) { return rt.dv.getFloat32(rb + o, true); }), delta: [16, 20, 24].map(function (o) { return rt.dv.getFloat32(rb + o, true); }), ext: [48, 52, 56].map(function (o) { return rt.dv.getFloat32(rb + o, true); }), frac: rt.dv.getFloat32(tb + 44, true), solid: rt.u8[tb + 55], collide: (a[r.a.length === 5 ? 2 : 4] >>> 0).toString(16) }); } // tests
      if (cls === 'IPhysicsCollision' && r.name === 'PolyhedronFromConvex' && v) polyhedronCalls(rt.r32(v >>> 0));
      if (cls === 'IPhysicsSurfaceProps' && r.name === 'GetSurfaceData') return guestSurfaceData(v >>> 0);
      if (sret) { regs.esp.value = (regs.esp.value + 4) | 0; return out; }
      if (r.r === 'v') return undefined;
      if (r.r === 'f' || r.r === 'd') { rt.retF(v); return undefined; }
      // A 64-bit native result (the fork's GetFileTime returns time_t) reaches JS as a BigInt: low half in eax, high half in edx, as GCC returns it
      if (typeof v === 'bigint') { if (regs.edx) regs.edx.value = Number(BigInt.asIntN(32, v >> 32n)); return Number(BigInt.asIntN(32, v)); }
      return r.r === 'i' ? v : proxyFor(r.r.slice(2), v);
    };
  }
  // A raw native object's vtable entry: native function indices, matched to the guest's slot by position. Classes are known from objects
  // proxied before; anything else is taken to be o.rawClass.
  // CPolyhedron (PolyhedronFromConvex) reaches the guest unwrapped, as the private SDK and the fork lay it out alike (four pointers, four
  // counts, then virtuals): the guest reads its arrays and calls Release, slot 2 after the destructor pair, which is the native one
  function polyhedronCalls(vt) {
    if (rawByVtable.has(vt)) return;
    var release = rt.r32(vt + 8);
    rawByVtable.set(vt, new Map([[release, { name: 'CPolyhedron.Release (raw)', fn: function () { table.get(release)(at(4)); return undefined; } }]]));
  }
  function rawCall(vt, target) {
    var calls = rawByVtable.get(vt);
    if (!calls) {
      var cls = classOfVtable.get(vt) || o.rawClass;
      if (!cls) return null;
      calls = new Map();
      tables[cls].forEach(function (r, k) { calls.set(rt.r32(vt + k * 4), { name: cls + '.' + r.name + ' (raw)', fn: slot(cls, r, true) }); });
      rawByVtable.set(vt, calls);
    }
    return calls.get(target) || null;
  }
  function proxyFor(cls, p) {
    p >>>= 0;
    if (!p) return 0;
    var key = cls + ':' + p, g = proxies.get(key);
    if (g) return g;
    if (!vtables[cls]) {
      var rows = tables[cls], vt = rt.malloc((rows.length + 4) * 4), shift = shifts[cls] || [];
      var real = function (k) { var d = 0; shift.forEach(function (x) { if (k >= x[0]) d = x[1]; }); return d === null ? -1 : k + d; };
      for (var k0 = 0; k0 < rows.length + 4; k0++) rt.w32(vt + k0 * 4, rt.stub(cls + '[' + k0 + ']', function () { return 0; }));
      rows.forEach(function (r, k) { if (real(k) >= 0) rt.w32(vt + real(k) * 4, rt.stub(cls + '.' + r.name, slot(cls, r))); });
      vtables[cls] = vt;
    }
    g = rt.malloc(8); rt.w32(g, vtables[cls]); rt.w32(g + 4, p); proxies.set(key, g);
    if (!classOfVtable.has(rt.r32(p))) classOfVtable.set(rt.r32(p), cls);
    return g;
  }
  return { proxyFor: proxyFor, rawCall: rawCall, slot: slot, vtables: vtables, classOfVtable: classOfVtable };
};

// The generated tables, fetched once and shared.
Module.p2tables = (function () {
  var tables = null;
  return function () {
    if (!tables) { var x = new XMLHttpRequest(); x.open('GET', '/lifted_client.json', false); x.send(); tables = JSON.parse(x.responseText); }
    return tables;
  };
})();

// The key parser for physics key data (vcollide text), shared by the lifted libraries: each passes its own runtime, its argument reader
// (n-th argument after this) and a counter. One maker per runtime: it returns create(text) with create.destroy(parser). Parsers are pooled,
// since each new one is an interface of fresh stubs; the game parses every model's key data, and a parser per parse grew the server's stub
// table by 400 entries each time (half a million by intro5) and its lookup tables with it, about 45 MB of arena a level.
Module.p2makeKeyParser = function (rt, argAt, counted) {
  var made = Module.p2makeKeyParser.made || (Module.p2makeKeyParser.made = new WeakMap());
  if (!made.has(rt)) made.set(rt, Module.p2keyParserPool(rt, argAt, counted));
  return made.get(rt);
};
Module.p2keyParserPool = function (rt, argAt, counted) {
  // IVPhysicsKeyParser in the page, after the node harness's: Portal 2's solid_t (private SDK) is name[512] 0, parent[512] 512,
  // surfaceprop[512] 1024, massCenterOverride 1536, index 1548, contents 1552, objectparams_t 1556 (mass +4, inertia +8, damping +12,
  // rotdamping +16, volume +32, drag +36, enableCollisions +40), 1604 bytes; the fork's parser would write the wrong offsets. GCC slots:
  // GetCurrentBlockName 2, Finished 3, ParseSolid 4, ParseFluid 5, ParseRagdollConstraint 6, ParseSurfaceTable 7, ParseCustom 8,
  // ParseVehicle 9, SkipBlock 10, ParseCollisionRules 11, ParseRagdollAnimatedFriction 12. Handlers are guest IVPhysicsKeyHandlers
  // (ParseKeyValue 0, SetDefaults 1). Blocks other than solids and custom ones are stepped over.
  // The parser being called is `this` (argument -1); its tokens and position live here. Strings handed to the guest are freed once the
  // handler has them (handlers copy them), and the block name when the next one is asked for.
  var states = new Map(), pool = [], toks, i;
  var enter = function () { var st = states.get(argAt(-1) >>> 0) || { toks: [], i: 0 }; toks = st.toks; i = st.i; return st; };
  var leave = function (st) { st.i = i; return undefined; };
  var handPair = function (h, data, k, v) { var pk = rt.strAlloc(k), pv = rt.strAlloc(v); rt.method(h, 0, data, pk, pv); rt.free(pk); rt.free(pv); };
  var impl = (function () {
    var pairs = function () { // the current block's key/value pairs; nested blocks are stepped over
      var out = []; i++;
      if (toks[i] !== '{') return out;
      i++; var depth = 1;
      while (i < toks.length && depth) {
        var t = toks[i];
        if (t === '{') { depth++; i++; } else if (t === '}') { depth--; i++; } else if (depth === 1 && toks[i + 1] !== '{') { out.push([t, toks[i + 1] || '']); i += 2; } else i++;
      }
      return out;
    };
    var putStr = function (p, v, n) { v = v.slice(0, n - 1); for (var k = 0; k < v.length; k++) rt.u8[p + k] = v.charCodeAt(k) & 255; rt.u8[p + v.length] = 0; };
    var f32 = function (p, v) { rt.dv.setFloat32(p, parseFloat(v) || 0, true); };
    var skip = function () { var st = enter(); pairs(); return leave(st); };
    return {
      2: function () { var st = enter(); if (st.name) rt.free(st.name); st.name = rt.strAlloc(toks[i] || ''); return st.name; },
      3: function () { enter(); return i >= toks.length ? 1 : 0; },
      4: function () {
        var st = enter(), p = argAt(0), h = argAt(1), kv = pairs(), P = p + 1556;
        if (h) rt.method(h, 1, p); else rt.u8.fill(0, p, p + 1604);
        rt.u8[P + 40] = 0;
        kv.forEach(function (x) {
          var k = x[0], v = x[1];
          switch (k.toLowerCase()) {
            case 'index': rt.w32(p + 1548, parseInt(v, 10) || 0); break;
            case 'contents': rt.w32(p + 1552, parseInt(v, 10) || 0); break;
            case 'name': putStr(p, v, 512); break;
            case 'parent': putStr(p + 512, v, 512); break;
            case 'surfaceprop': putStr(p + 1024, v, 512); break;
            case 'mass': f32(P + 4, v); break;
            case 'inertia': f32(P + 8, v); break;
            case 'damping': f32(P + 12, v); break;
            case 'rotdamping': f32(P + 16, v); break;
            case 'volume': f32(P + 32, v); break;
            case 'drag': f32(P + 36, v); break;
            case 'masscenteroverride': v.split(/\s+/).slice(0, 3).forEach(function (c, n) { f32(p + 1536 + n * 4, c); }); rt.w32(P, p + 1536); break;
            case 'rollingdrag': break;
            default: if (h) handPair(h, p, k, v);
          }
        });
        return leave(st);
      },
      5: skip, 6: skip, 7: skip, 9: skip, 11: skip, 12: skip,
      8: function () {
        var st = enter(), data = argAt(0), h = argAt(1), kv = pairs();
        if (!h) return leave(st);
        rt.method(h, 1, data);
        kv.forEach(function (x) { handPair(h, data, x[0], x[1]); });
        return leave(st);
      },
      10: skip,
    };
  })();
  var create = function (text) {
    var t = [], re = /"([^"]*)"|([{}])|([^\s{}"]+)/g, mt;
    while ((mt = re.exec(text))) t.push(mt[1] !== undefined ? mt[1] : (mt[2] || mt[3]));
    var obj = pool.length ? pool.pop() : rt.iface('IVPhysicsKeyParser', impl) >>> 0;
    states.set(obj, { toks: t, i: 0, name: 0 });
    if (counted) counted();
    return obj;
  };
  create.destroy = function (obj) {
    var st = states.get(obj >>> 0);
    if (!st) return undefined;
    if (st.name) rt.free(st.name);
    states.delete(obj >>> 0); pool.push(obj >>> 0);
    return undefined;
  };
  return create;
};

// Mirrors of the engine's own console variables for a lifted library: a name the guest hasn't registered is looked up in the fork's ICvar
// (LiftedServer_CvarString in lifted_client.cpp, native 25), and the guest gets an 88-byte ConVar with its own library's vtables (ConVar and
// its IConVar part, found through RTTI 6ConVar) holding the fork's value at that moment. Layout from the private SDK's convar.h: name +12,
// help +16, flags +20, IConVar vptr +24, parent +28, default +32, string +36, string length +40, float +44, int +48, change callbacks
// (CUtlVector) +68. Mirrors don't follow later changes on the engine side. Returns the lookup: name -> guest ConVar, or 0.
Module.p2cvarMirror = function (rt, imageBase, convarVt, iconvarVt, record) {
  var mirrors = new Map();
  return function (name) {
    var key = name.toLowerCase();
    if (mirrors.has(key)) return mirrors.get(key);
    // Guest memory is the engine's own wasm memory, so the native side reads these directly
    var pName = rt.strAlloc(name), pFlags = rt.malloc(4);
    var str = Module.wasmTable.get(Module.p2client.natives.cvarString)(pName, pFlags) >>> 0, flags = rt.r32(pFlags), v = 0;
    rt.free(pName); rt.free(pFlags);
    if (str) {
      var text = rt.cstr(str), num = parseFloat(text) || 0;
      v = rt.malloc(88); rt.u8.fill(0, v, v + 88);
      rt.w32(v, imageBase + convarVt); rt.w32(v + 8, 1); rt.w32(v + 12, rt.strAlloc(name)); rt.w32(v + 16, rt.strAlloc('')); rt.w32(v + 20, flags);
      rt.w32(v + 24, imageBase + iconvarVt); rt.w32(v + 28, v); rt.w32(v + 32, rt.strAlloc(text));
      rt.w32(v + 36, rt.strAlloc(text)); rt.w32(v + 40, text.length + 1); rt.dv.setFloat32(v + 44, num, true); rt.dv.setInt32(v + 48, num | 0, true);
    }
    mirrors.set(key, v);
    if (record) record(name, str ? rt.cstr(str) : null);
    return v;
  };
};

// The lifted code's `unresolved` import through webtest/fast_stubs.wat: stubs for pure functions (memcpy, strcmp, constant answers, ...)
// run in wasm and never reach `slow`, the page's JavaScript handler. Thousands of such calls a frame crossed into JavaScript before.
// Stubs are found by name; ones made later are picked up when the slow path first sees them. cells: {stub name: guest address of a word
// the stub returns}.
Module.p2fastStubs = function (rt, memory, regs, base, step, slow, cells) {
  var OPS = { memcpy: 1, memmove: 1, memset: 2, strlen: 3, strcmp: 4, strcasecmp: 5, ThreadInterlockedAssignIf64: 8, toupper: 9, tolower: 10 };
  var CONSTS = { ThreadInMainThread: 1, ThreadGetCurrentId: 1, 'VEngineClient015[130] split-screen': 1 };
  var bytes = Uint8Array.from(atob(Module.p2fastStubsWasm), function (c) { return c.charCodeAt(0); });
  var count = 0, cap = 0, ops = 0, values = 0, fx;
  var refresh = function () {
    var n = rt.stubs.length;
    if (n > cap) { cap = n + 4096; ops = rt.malloc(cap); values = rt.malloc(cap * 4); count = 0; }
    for (var k = count; k < n; k++) {
      var name = rt.stubs[k].name, op = OPS[name] || 0;
      rt.u8[ops + k] = op;
      if (name in CONSTS) { rt.u8[ops + k] = 6; rt.w32(values + k * 4, CONSTS[name]); }
      if (cells && name in cells) { rt.u8[ops + k] = 7; rt.w32(values + k * 4, cells[name]); }
    }
    count = n;
    fx.setup(base, step, count, ops, values);
  };
  fx = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { memory: memory, slow: function (a) {
    if ((a >>> 0) >= base && ((a >>> 0) - base) / step >= count && ((a >>> 0) - base) / step < rt.stubs.length) refresh();
    slow(a);
  } }, regs: { esp: regs.esp, eax: regs.eax } }).exports;
  refresh();
  return { unresolved: fx.unresolved, refresh: refresh };
};

// GetSinglePlayerSharedMemorySpace(name, ent) on IVEngineServer (slot 114) and IVEngineClient (141), Portal 2 only: named blocks of
// memory that the single-player server and client share (CSharedVar, e.g. "SharedVar_m_sharedBlobData" of an entity). As soft stubs they
// answered NULL and the game called through it (sp_a3_jump_intro: "call to an address that is not a function: 0x0"). The blocks come from
// the native heap, so both lifted sides see the same bytes; each side gets its own ISPSharedMemory object per block (Init 0, Base 1,
// Size 2, AddRef 3, Release 4). Init answers whether this call created the memory. Blocks are kept for the session.
Module.p2spShared = Module.p2spShared || new Map();
Module.p2spSharedMemory = function (rt, argAt) {
  var objects = new Map();
  return function () {
    var key = (argAt(0) ? rt.cstr(argAt(0)) : '') + '#' + (argAt(1) | 0), obj = objects.get(key);
    if (obj) return obj;
    if (!Module.p2spShared.has(key)) Module.p2spShared.set(key, { base: 0, size: 0 });
    var block = Module.p2spShared.get(key);
    obj = rt.iface('ISPSharedMemory ' + key, {
      0: function () {
        if (block.base) return 0;
        var n = argAt(0) >>> 0; block.base = _malloc(n || 4); HEAPU8.fill(0, block.base, block.base + n); block.size = n;
        return 1;
      },
      1: function () { return block.base; },
      2: function () { return block.size; },
      3: function () { return undefined; },
      4: function () { return undefined; },
    });
    objects.set(key, obj);
    return obj;
  };
};

// IPhysicsCollision::VCollideAllocUserData(vcollide, size) and VCollideFreeUserData(vcollide), Portal 2 only (the fork's vphysics has
// neither). The game keeps each model's ragdoll data in vcollide_t::pUserData (+0xc, a field the fork's vcollide_t now has too) and
// builds it once when that is NULL. As soft stubs they answered NULL and the game copied the ragdoll data to address 0 (sp_a2_bts4:
// "The application has corrupted its heap memory area (address zero)"). The data lives in the guest's heap; argAt(n) reads argument n.
Module.p2vcollideUserData = function (rt, argAt, free) {
  if (free) return function () { var vc = argAt(0); if (vc && rt.r32(vc + 12)) { rt.free(rt.r32(vc + 12)); rt.w32(vc + 12, 0); } return undefined; };
  return function () {
    var vc = argAt(0), size = argAt(1) >>> 0;
    if (!vc) return 0;
    if (rt.r32(vc + 12)) rt.free(rt.r32(vc + 12));
    var p = rt.malloc(size || 4); rt.u8.fill(0, p, p + size);
    rt.w32(vc + 12, p);
    return p;
  };
};

// VPrecacheSystem001 (IPrecacheSystem, Portal 2's datacache) for a lifted library. The game's PRECACHE_REGISTER lists (static
// IResourcePrecachers, linked per system) are handed over with Register, and the game later asks for a system's lists to be run with
// Cache, passing its own handler. As a stand-in nothing was kept, so nothing on those lists was precached: on sp_a1_wakeup the portal
// models were never precached and the first portal's SetModel stopped the level. Slots, from the install's order: IAppSystem 0-7,
// Cache 8 (handler, system, name, precache, resource list, build list), UncacheAll 9, Register 10 (first, system), LimitResourceAccess 11,
// EndLimitedResourceAccess 12. IResourcePrecacher: Cache 0 (handler, precache, resource list, ignore conditionals), GetSystem 1,
// GetName 2, GetNext 3, SetNext 4.
// One object per runtime: the server sets up its interfaces again at each level start, but the game registers its lists only once (at
// DLLInit), so a fresh object had empty lists from the second level on; nothing precached the portal models and sp_a4_finale2 stopped
// on "UTIL_SetModel: not precached: models/portals/portal1.mdl" after a level change.
Module.p2precacheSystem = function (rt, regs) {
  var made = Module.p2precacheSystem.made = Module.p2precacheSystem.made || new WeakMap();
  if (made.has(rt)) return made.get(rt);
  var arg = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4); };
  var first = [0, 0, 0, 0, 0];
  var obj = rt.iface('VPrecacheSystem001', {
    0: function () { return 1; }, 1: function () { return undefined; }, 3: function () { return 0; }, 4: function () { return undefined; },
    8: function () {
      var handler = arg(0), system = arg(1), name = arg(2) ? rt.cstr(arg(2)).toLowerCase() : null, precache = arg(3) & 255, list = arg(4), build = arg(5) & 255;
      for (var p = first[system] || 0; p; p = rt.method(p, 3) >>> 0) {
        if (name !== null && rt.cstr(rt.method(p, 2) >>> 0).toLowerCase() !== name) continue;
        rt.method(p, 0, handler, precache, list, build);
      }
      return undefined;
    },
    9: function () { return undefined; },
    10: function () { if (arg(1) < first.length) first[arg(1)] = arg(0); return undefined; },
    11: function () { return undefined; }, 12: function () { return undefined; },
  });
  made.set(rt, obj);
  return obj;
};

// VEngineRandom001 (IUniformRandomStream: SetSeed 0, RandomFloat 1, RandomInt 2, RandomFloatExp 3) for a lifted library. The stand-in
// answered 0 and left RandomFloat's x87 result unset; particles, sound variations and AI picks read whatever was on the FPU stack.
Module.p2engineRandom = function (rt, regs) {
  var f = function (n) { return rt.dv.getFloat32((regs.esp.value >>> 0) + 8 + n * 4, true); };
  var i = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4) | 0; };
  return rt.iface('VEngineRandom001', {
    0: function () { return 0; },
    1: function () { var lo = f(0), hi = f(1); rt.retF(lo + Math.random() * (hi - lo)); return undefined; },
    2: function () { var lo = i(0), hi = i(1); return hi <= lo ? lo : lo + Math.floor(Math.random() * (hi - lo + 1)); },
    3: function () { var lo = f(0), hi = f(1), ex = f(2); rt.retF(lo + Math.pow(Math.random(), ex) * (hi - lo)); return undefined; },
  });
};

// VDataCache003 for a lifted library: sections that keep what's added until it's removed (no size limit, nothing evicted). The stand-in
// answered AddSection with 0, so the client's caption cache (CAsyncCaptionResourceManager) called through a null section and the first
// caption threw. IDataCache keeps the private SDK's order after IAppSystem (AddSection 12, RemoveSection 13, FindSection 14); the binary's
// IDataCacheSection has a destructor pair first, so its methods are the header's plus 2 (EnsureCapacity 7, Add 8, Find 9, Lock 12,
// Unlock 13, Get 14, Touch 23, AddEx 31). A handle is an index into the page's list, 0 invalid.
Module.p2dataCache = function (rt, regs) {
  var at = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4); };
  var items = [null], sections = new Map(), cache = 0, counter = rt.malloc(4);
  rt.w32(counter, 0);
  var add = function (client, data, size, out) { items.push({ client: client, data: data, size: size, locks: 0 }); if (out) rt.w32(out, items.length - 1); return 1; };
  var item = function (h) { return h > 0 && h < items.length ? items[h] : null; };
  var data = function (h) { var it = item(h); return it ? it.data : 0; };
  var section = function (name) {
    var nameAddr = rt.strAlloc(name), zero = function () { return 0; };
    var log = function (k) { if (globalThis.__dcLog && globalThis.__dcLog.length < 300) globalThis.__dcLog.push([name, k, at(0), at(1)]); }; // tests
    var impl = {
      2: function () { return cache; }, 3: function () { return nameAddr; }, 4: zero, 5: zero,
      6: function () { if (at(0)) rt.u8.fill(0, at(0), at(0) + 24); return 0; }, 7: zero,
      8: function () { return add(at(0), at(1), at(2), at(3)); },
      9: function () { for (var h = 1; h < items.length; h++) if (items[h] && items[h].client === at(0)) return h; return 0; },
      10: function () { var h = at(0), it = item(h); if (!it) return 2; if (at(1)) rt.w32(at(1), it.data); if (at(2)) rt.w32(at(2), it.size); items[h] = null; return 0; }, // DC_OK, DC_NOT_FOUND
      11: function () { return item(at(0)) ? 1 : 0; },
      12: function () { var it = item(at(0)); if (!it) return 0; it.locks++; return it.data; },
      13: function () { var it = item(at(0)); if (!it) return 0; it.locks = Math.max(0, it.locks - 1); return it.locks; },
      14: function () { return data(at(0)); }, 15: function () { return data(at(0)); },
      16: zero, 17: zero, 18: function () { return data(at(0)); }, 19: zero, 20: function () { return counter; },
      21: function () { var it = item(at(0)); return it ? it.locks : 0; }, 22: function () { var it = item(at(0)); if (!it) return 0; var n = it.locks; it.locks = 0; return n; },
      23: function () { return item(at(0)) ? 1 : 0; }, 24: function () { return item(at(0)) ? 1 : 0; }, 25: zero, 26: zero, 27: zero,
      28: function () { var it = item(at(0)); if (it) it.size = at(1); return 0; }, 29: zero, 30: zero,
      31: function () { return add(at(0), at(1), at(2), at(4)); }, 32: zero,
      33: function () { for (var k = 0; k < at(1); k++) { var it = item(rt.r32(at(2) + k * 4)); if (it) it.locks++; rt.w32(at(0) + k * 4, it ? it.data : 0); } return 0; },
    };
    Object.keys(impl).forEach(function (k) { var f = impl[k]; impl[k] = function () { log(+k); return f(); }; });
    return rt.iface('IDataCacheSection ' + name, impl);
  };
  var get = function (name) { if (!sections.has(name)) sections.set(name, section(name)); return sections.get(name); };
  Module.p2dataCacheItems = items; // tests
  cache = rt.iface('VDataCache003', {
    0: function () { return 1; }, 3: function () { return 1; }, // Connect, Init (INIT_OK)
    12: function () { return get(rt.cstr(at(1))); },
    13: function () { return 0; },
    14: function () { var n = rt.cstr(at(0)); return sections.has(n) ? sections.get(n) : 0; },
  });
  return cache;
};

// VFileSystem017 slots answered by the fork's filesystem through lifted_client.cpp's LiftedFileSystem (search paths, finds, file name
// handles, ReadFileEx), for a lifted library's own VFileSystem017 table: merged into it by the caller. ReadFileEx's buffer is copied into
// the guest's heap (or the guest's own buffer, when it passes one).
Module.p2fileSystemSlots = function (rt, regs) {
  var args = rt.malloc(8 * 4), slots = {};
  var at = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4); };
  var native = function (slot) { for (var k = 0; k < 8; k++) rt.w32(args + k * 4, at(k)); return resolveGlobalSymbol('LiftedFileSystem').sym(slot, args) | 0; };
  [15, 16, 17, 18, 19, 20, 21, 30, 31, 32, 33, 34, 36, 37, 38, 39, 40, 74].forEach(function (k) { slots[k] = function () { return native(k); }; });
  slots[73] = function () {
    var n = native(73), fs = resolveGlobalSymbol('LiftedFileSystem').sym;
    if (n <= 0) return n;
    var src = fs(1000, 0) >>> 0, out = at(2), nul = at(3) & 255, buf = rt.r32(out) >>> 0;
    if (!buf) { buf = rt.malloc(n + nul + 16); rt.w32(out, buf); }
    rt.u8.copyWithin(buf, src, src + n);
    if (nul) rt.u8[buf + n] = 0;
    fs(1001, 0);
    if (globalThis.__fsLog) globalThis.__fsLog.push(['ReadFileEx', rt.cstr(at(0)), n]); // tests
    return n;
  };
  // The async reads, done at once: AsyncReadMultiple (41) reads each request (FileAsyncRequest_t: file 0, data 4, offset 8, bytes 12,
  // callback 16, context 20, priority 24, flags 28, path ID 32, async file 36, alloc 40), calls its callback (request, bytes read,
  // status) and gives one control handle for the batch (callbacks run after the guest's call returns, below); AsyncFinish (51), AsyncStatus (54) and the rest then report it done (FSASYNC_OK 0,
  // FSASYNC_ERR_FILEOPEN -1). AsyncGetResult (52) gives the last request's data. The client's captions load their text this way.
  var controls = new Map(), nextControl = 1;
  slots[41] = function () {
    var reqs = at(0), count = at(1), out = at(2), fs = resolveGlobalSymbol('LiftedFileSystem').sym, control = nextControl++, result = { data: 0, size: 0 };
    controls.set(control, result);
    if (out) rt.w32(out, control);
    for (var k = 0; k < count; k++) {
      var r = reqs + k * 44, n = native.range(fs, rt.r32(r), rt.r32(r + 32), rt.r32(r + 8), rt.r32(r + 12)), buf = rt.r32(r + 4) >>> 0;
      if (n > 0) {
        if (!buf) buf = rt.r32(r + 40) ? rt.call(rt.r32(r + 40), rt.r32(r), n) >>> 0 : rt.malloc(n + 16);
        var src = fs(1000, 0) >>> 0;
        rt.u8.copyWithin(buf, src, src + n);
        fs(1001, 0);
        result.data = buf; result.size = n;
      }
      if (globalThis.__fsLog) globalThis.__fsLog.push(['AsyncRead', rt.cstr(rt.r32(r)), n]); // tests
      // The callback runs once the guest's current call is over, as a real async read completes later: the caption cache marks a block
      // as loading after AsyncReadMultiple returns, so a callback inside it was overwritten by that mark and the block never became ready.
      // The request is copied, since the caller's may be on its stack.
      if (rt.r32(r + 16)) {
        var copy = rt.malloc(44);
        rt.u8.copyWithin(copy, r, r + 44);
        if (n > 0 && !rt.r32(copy + 4)) rt.w32(copy + 4, buf);
        pendingCallbacks.push([rt.r32(r + 16), copy, Math.max(n, 0), n < 0 ? -1 : 0]);
      }
    }
    if (pendingCallbacks.length) Promise.resolve().then(runCallbacks);
    return 0;
  };
  var pendingCallbacks = [];
  var runCallbacks = function () {
    var list = pendingCallbacks; pendingCallbacks = [];
    list.forEach(function (c) { rt.call(c[0], c[1], c[2], c[3]); rt.free && rt.free(c[1]); });
  };
  native.range = function (fs, file, path, offset, bytes) { rt.w32(args, file); rt.w32(args + 4, path); rt.w32(args + 8, offset); rt.w32(args + 12, bytes); return fs(1002, args) | 0; };
  [44, 45, 46, 51, 53, 54, 55, 56, 57].forEach(function (k) { slots[k] = function () { return 0; }; });
  slots[47] = slots[48] = function () { return 1; };
  slots[52] = function () { var c = controls.get(at(0)); if (at(1)) rt.w32(at(1), c ? c.data : 0); if (at(2)) rt.w32(at(2), c ? c.size : 0); return c ? 0 : -1; };
  return slots;
};

// IEngineSoundServer003 / IEngineSoundClient003 for a lifted library, on the fork's engine sound through lifted_server.cpp's
// LiftedEngineSound: the guest's arguments copied as they are, except a recipient filter (the first argument of EmitSound, the sentence
// call, SetRoomType and SetPlayerDSP), which is read here into {reliable, init, count, indices}. GetSoundDuration (4),
// GetDistGainFromSoundLevel (13) and GetElapsedTimeByGuid (23) return on the x87 stack.
Module.p2engineSound = function (rt, regs, client) {
  var args = rt.malloc(20 * 4), filter = 0, filterMax = 0, slots = {};
  var at = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4); };
  var readFilter = function (f) {
    var n = f ? rt.method(f, 4) | 0 : 0;
    if (n + 3 > filterMax) { filterMax = n + 3 + 16; filter = rt.malloc(filterMax * 4); }
    rt.w32(filter, f ? rt.method(f, 2) & 255 : 0); rt.w32(filter + 4, f ? rt.method(f, 3) & 255 : 0); rt.w32(filter + 8, n);
    for (var k = 0; k < n; k++) rt.w32(filter + 12 + k * 4, rt.method(f, 5, k) | 0);
    return filter;
  };
  var withFilter = { 5: 1, 6: 1, 7: 1, 10: 1, 11: 1 }, floats = { 4: 1, 13: 1, 23: 1 }, bits = new DataView(new ArrayBuffer(4));
  var call = function (slot) {
    return function () {
      for (var k = 0; k < 17; k++) rt.w32(args + k * 4, at(k));
      if (withFilter[slot]) rt.w32(args, readFilter(at(0)));
      var v = resolveGlobalSymbol('LiftedEngineSound').sym(client ? 1 : 0, slot, args) | 0;
      if (globalThis.__soundLog && globalThis.__soundLog.length < 500) globalThis.__soundLog.push([client ? 'c' : 's', slot, slot === 5 || slot === 6 ? rt.cstr(at(5) || at(3)) : 0, v]); // tests
      if (floats[slot]) { bits.setInt32(0, v, true); rt.retF(bits.getFloat32(0, true)); return undefined; }
      return v;
    };
  };
  for (var k = 0; k < 24; k++) slots[k] = call(k);
  return rt.iface(client ? 'IEngineSoundClient003' : 'IEngineSoundServer003', slots);
};

// VSoundEmitter003 for a lifted library, on the fork's VSoundEmitter002 through lifted_client.cpp's LiftedSoundEmitter (by slot, guest
// arguments as they are). IAppSystem's slots 0-7 answer as connected and initialized; AddWaveName (16) and the editing slots stay 0.
// InternalGetParametersForSound (25) answers 0 too (the binary's CSoundParametersInternal differs) but precaches the entry's waves natively.
Module.p2soundEmitter = function (rt, regs) {
  var slots = {}, at = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4); };
  var off = ((/[?&]se_off=([\d,]+)/.exec(location.search) || [])[1] || '').split(',').map(Number); // tests: slots answered 0
  var call = function (slot) {
    return function () {
      var v = resolveGlobalSymbol('LiftedSoundEmitter').sym(slot, at(0), at(1), at(2), at(3), at(4)) | 0;
      if (globalThis.__seLog && globalThis.__seLog.length < 200) globalThis.__seLog.push([slot, at(0), v]); // tests
      return v;
    };
  };
  for (var k = 0; k < 60; k++) slots[k] = k === 0 || k === 3 ? function () { return 1; } : k < 10 || k === 16 || off.indexOf(k) >= 0 ? function () { return 0; } : call(k);
  return rt.iface('VSoundEmitter003', slots);
};

var adapterFails = {};
// Words on the guest stack from esp up that point into a lifted image (base, size): its return addresses among them, as offsets
function guestStackWords(rt, esp, base, size) {
  var out = [];
  for (var q = 0; q < 0x1000 && out.length < 16; q += 4) {
    var w = rt.r32(esp + q) >>> 0, v = (w - base) >>> 0;
    if (v >= 0x10000 && v < size) out.push(v.toString(16));
    else if (w >= 0x10000 && w + 4 <= rt.u8.length) { var vt = (rt.r32(w) - base) >>> 0; if (vt >= 0x10000 && vt < size) out.push('obj(vt ' + vt.toString(16) + ')'); } // an object of the image's classes
  }
  return out.join(' ');
}

// World paint (Portal 2's gels), the engine's paint maps: HasPaintmap, SpherePaintSurface, SphereTracePaintSurface, RemoveAllPaint,
// PaintAllSurfaces and RemovePaint on IVEngineServer (slots 129-134). The fork has no paint storage, so these were soft stubs:
// HasPaintmap answered no and every trace came back empty, which the game reads as unpainted (power 4). Placing a portal on a
// surface made portalable with white gel failed (sp_a4_finale1: the shots onto the painted crusher wall fizzled, the player
// never fell through the orange portal and the replay stalled). Powers: 0 bounce, 1 reflect, 2 speed, 3 portal, 4 none (erase).
// The real engine keeps a texel grid per surface at lightmap resolution. Here each model keeps the spheres painted on it, in the
// model's own space (the game passes model-local points), in 32-unit cells; a newer sphere that covers an older one drops it.
// A trace samples a disc of points across the surface (perpendicular to the given direction) and answers the power of the newest
// sphere over each painted point, which the game counts per power (server.so 0x52a890) like the engine's texels.
// Not done: drawing the paint (the client's paint maps), paint on the client side, and saving paint with a save game (RLE slots).
Module.p2paintStore = Module.p2paintStore || { models: new Map(), base: 4, seq: 0, entities: 0, has: false };
Module.p2paint = function (rt, argAt, entitiesString) {
  var store = Module.p2paintStore, CELL = 32;
  var f32 = function (u) { var b = new DataView(new ArrayBuffer(4)); b.setUint32(0, u >>> 0, true); return b.getFloat32(0, true); };
  var vec = function (p) { return [rt.dv.getFloat32(p, true), rt.dv.getFloat32(p + 4, true), rt.dv.getFloat32(p + 8, true)]; };
  var key = function (x, y, z) { return x + ',' + y + ',' + z; };
  var cellsOf = function (c, r, fn) {
    var lo = c.map(function (v) { return Math.floor((v - r) / CELL); }), hi = c.map(function (v) { return Math.floor((v + r) / CELL); });
    for (var x = lo[0]; x <= hi[0]; x++) for (var y = lo[1]; y <= hi[1]; y++) for (var z = lo[2]; z <= hi[2]; z++) fn(key(x, y, z));
  };
  var powerAt = function (cells, p) {
    var list = cells && cells.get(key(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL), Math.floor(p[2] / CELL))), best = null;
    if (list) for (var i = 0; i < list.length; i++) {
      var s = list[i], dx = p[0] - s.c[0], dy = p[1] - s.c[1], dz = p[2] - s.c[2];
      if (dx * dx + dy * dy + dz * dz <= s.r * s.r && (!best || s.seq > best.seq)) best = s;
    }
    return best ? best.power : store.base;
  };
  // The level's paint maps exist when worldspawn says "paintinmap" "1", as engine.so reads it. Checked again on every level change,
  // keyed by the map's name: keyed by the entity string's address, a level change could reuse the address, and the replays (which
  // start on sp_a1_intro1, no paint, then change level) kept "no paint maps" into sp_a4_finale1, where every gel splat was dropped.
  // A new level also starts unpainted: paint is per level, and the old level's models are gone.
  var hasPaintmap = function () {
    var map = (Module.p2move && Module.p2move.server && Module.p2move.server.map) || '';
    if (map !== store.map) {
      var ents = entitiesString() >>> 0, head = '';
      if (ents) { var end = ents; while (end < ents + 4096 && rt.u8[end]) end++; head = new TextDecoder().decode(rt.u8.slice(ents, end)); }
      store.map = map; store.has = /"paintinmap"\s+"1"/.test(head); store.models.clear(); store.base = 4;
    }
    return store.has ? 1 : 0;
  };
  return {
    HasPaintmap: hasPaintmap,
    SpherePaintSurface: function () {
      var model = argAt(0) >>> 0, c = vec(argAt(1) >>> 0), power = argAt(2) & 0xff, r = f32(argAt(3));
      if (!hasPaintmap() || !(r > 0)) return 0;
      var cells = store.models.get(model);
      if (!cells) store.models.set(model, cells = new Map());
      var s = { c: c, r: r, power: power, seq: ++store.seq };
      cellsOf(c, r, function (k) {
        var list = cells.get(k) || [];
        list = list.filter(function (o) { var d = Math.hypot(o.c[0] - c[0], o.c[1] - c[1], o.c[2] - c[2]); return d + o.r > r; });
        list.push(s); cells.set(k, list);
      });
      return 1;
    },
    SphereTracePaintSurface: function () {
      var model = argAt(0) >>> 0, c = vec(argAt(1) >>> 0), d = vec(argAt(2) >>> 0), r = f32(argAt(3)), out = argAt(4) >>> 0;
      if (!out || !hasPaintmap()) return undefined;
      var cells = store.models.get(model);
      if (!cells && store.base === 4) return undefined;
      // A basis across the surface: u and v perpendicular to d
      var len = Math.hypot(d[0], d[1], d[2]) || 1; d = d.map(function (x) { return x / len; });
      var a = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      var u = [d[1] * a[2] - d[2] * a[1], d[2] * a[0] - d[0] * a[2], d[0] * a[1] - d[1] * a[0]], ul = Math.hypot(u[0], u[1], u[2]);
      u = u.map(function (x) { return x / ul; });
      var v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      var found = [], N = 3;
      for (var i = -N; i <= N; i++) for (var j = -N; j <= N; j++) {
        if (i * i + j * j > N * N) continue;
        var s = r * i / N, t = r * j / N, p = [c[0] + u[0] * s + v[0] * t, c[1] + u[1] * s + v[1] * t, c[2] + u[2] * s + v[2] * t];
        var pw = powerAt(cells, p);
        if (pw !== 4) found.push(pw);
      }
      if (!found.length) return undefined;
      // CUtlVector<unsigned char>: memory +0, allocation count +4, grow size +8, size +12, elements +16. The game frees it with its allocator.
      var mem = rt.r32(out) >>> 0, alloc = rt.r32(out + 4) | 0, size = rt.r32(out + 12) | 0, need = size + found.length;
      if (alloc < 0) return undefined; // external memory: leave it
      if (alloc < need) { mem = mem ? rt.realloc(mem, need) >>> 0 : rt.malloc(need) >>> 0; rt.w32(out, mem); rt.w32(out + 4, need); }
      for (var k = 0; k < found.length; k++) rt.u8[mem + size + k] = found[k];
      rt.w32(out + 12, need); rt.w32(out + 16, mem);
      return undefined;
    },
    RemoveAllPaint: function () { store.models.clear(); store.base = 4; return undefined; },
    PaintAllSurfaces: function () { store.models.clear(); store.base = argAt(0) & 0xff; return undefined; },
    RemovePaint: function () { store.models.delete(argAt(0) >>> 0); return undefined; },
  };
};
