// Page side of Portal 2's real movement code (local test; the release reads the same file from the player's picked folder).
// server.so is lifted in a worker while the page stays responsive, then CPortalGameMovement runs on a stand-in player with Portal 2's
// layout. The fork's player and collision stay native: state is copied in and out around each call. Every other virtual on the stand-in
// logs once and returns 0. If anything here fails, the fork's own movement carries on.
// ---- Physics callbacks from the fork's vphysics into a lifted library (server side 0, client side 1) ----
// vphysics calls IMotionEvent::Simulate, IPhysicsCollisionSolver and IPhysicsCollisionEvent on objects the game hands it. The lifted
// game's are x86 objects, so handle() swaps the argument for a native stand-in (lifted_server.cpp CLiftedMotionEvent,
// CLiftedCollisionSolver, CLiftedCollisionEvent), whose calls come back here as the guest's slots, native objects as proxies.
// stats gets the call counts and the first errors (motionCalls, solverCalls, collisionCalls[slot], *Failures, *Errors). Opt-outs for
// tests: ?nomotion, ?nosolver, ?nocollisionevents (server), ?noclientphysics (all three on the client).
Module.p2physicsBridge = function (side, rt, regs, proxyFor, stats) {
  var query = typeof location !== 'undefined' ? location.search : '';
  var off = function (name) { return side === 1 ? /[?&]noclientphysics\b/.test(query) : new RegExp('[?&]' + name + '\\b').test(query); };
  var native = function (name) { return resolveGlobalSymbol((side === 1 ? 'LiftedClient_' : 'LiftedServer_') + name).sym; };
  var floatBits = new Float32Array(1), floatInt = new Int32Array(floatBits.buffer);
  var obj = function (p) { return p ? proxyFor('IPhysicsObject', p >>> 0) : 0; };
  function guarded(kind, fallback, fn) {
    var sp = regs.esp.value, ftop = regs.ftop.value;
    try { return fn(); }
    catch (err) {
      regs.esp.value = sp; regs.ftop.value = ftop;
      var n = stats[kind + 'Failures'] = (stats[kind + 'Failures'] || 0) + 1;
      if (n <= 3) (stats[kind + 'Errors'] = stats[kind + 'Errors'] || []).push(String(err && err.message || err).slice(0, 200));
      return fallback;
    }
  }
  // IMotionEvent::Simulate (slot 0): CGrabController holding a cube, shadow controllers and the like
  function motion(guest, controller, object, dt, linear, angular) {
    stats.motionCalls = (stats.motionCalls || 0) + 1;
    return guarded('motion', 0, function () { floatBits[0] = dt; return rt.method(guest >>> 0, 0, proxyFor('IPhysicsMotionController', controller), obj(object), floatInt[0], linear, angular) | 0; });
  }
  // IPhysicsCollisionSolver slots 0-4: which pairs collide (the game filters debris against debris, doors against their frames and the
  // like; without it vphysics kept every pair colliding), which penetrations to solve, when to freeze
  var solverList = 0, solverListSize = 0;
  function solver(guest, slot, a, b, c, d, e) {
    stats.solverCalls = (stats.solverCalls || 0) + 1;
    return guarded('solver', slot === 0 ? 1 : 0, function () {
      if (slot === 0) return rt.method(guest >>> 0, 0, obj(a), obj(b), c, d) | 0;
      if (slot === 1) { floatBits[0] = e; return rt.method(guest >>> 0, 1, obj(a), obj(b), c, d, floatInt[0]) | 0; }
      if (slot === 2) return rt.method(guest >>> 0, 2, obj(a)) & 255;
      if (slot === 3) return rt.method(guest >>> 0, 3, a) | 0;
      // ShouldFreezeContacts(list, count): the list as guest proxies
      if (b > solverListSize) { solverList = rt.malloc(b * 4); solverListSize = b; }
      for (var k = 0; k < b; k++) rt.w32(solverList + k * 4, obj(rt.r32((a >>> 0) + k * 4)));
      return rt.method(guest >>> 0, 4, solverList, b) & 255;
    });
  }
  // IPhysicsCollisionEvent slots 0-9 (Portal 2 keeps the header's order: slot 8, ObjectEnterTrigger, calls the trigger entity's
  // StartTouch; without it an excursion funnel let the player fall through). Events nest (a handler can move objects), so each depth
  // has its own vcollisionevent_t copy and guest IPhysicsCollisionData, whose slots ask the native one (LiftedServer_CollisionData).
  var depth = 0, scratch = [];
  function scratchAt(d) {
    if (scratch[d]) return scratch[d];
    var s = { native: 0, event: rt.malloc(32) }, get = function (which) { return function () { resolveGlobalSymbol('LiftedServer_CollisionData').sym(s.native, which, rt.arg(1)); }; };
    s.data = rt.iface('IPhysicsCollisionData', { 0: get(0), 1: get(1), 2: get(2) });
    return (scratch[d] = s);
  }
  function collision(guest, slot, a, b, c, d, e) {
    var s = scratchAt(depth), data = function (p) { s.native = p >>> 0; return p ? s.data : 0; };
    stats.collisionCalls = stats.collisionCalls || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; stats.collisionCalls[slot]++;
    if (slot === 5 || slot === 6) return 0; // fluids: Portal 2 has none (goo is a trigger)
    depth++;
    try {
      return guarded('collision', 0, function () {
        if (slot <= 1) {
          // vcollisionevent_t: pObjects[2], surfaceProps[2], isCollision, isShadowCollision, deltaCollisionTime, collisionSpeed, pInternalData
          var ev = s.event; a >>>= 0;
          rt.w32(ev, obj(rt.r32(a))); rt.w32(ev + 4, obj(rt.r32(a + 4)));
          rt.u8.copyWithin(ev + 8, a + 8, a + 28);
          rt.w32(ev + 28, data(rt.r32(a + 28)));
          rt.method(guest >>> 0, slot, ev);
        } else if (slot === 2) { floatBits[0] = e; rt.method(guest >>> 0, 2, obj(a), floatInt[0], b, c, data(d)); }
        else if (slot === 3 || slot === 4) rt.method(guest >>> 0, slot, obj(a), obj(b), data(c));
        else if (slot === 7) rt.method(guest >>> 0, 7);
        else rt.method(guest >>> 0, slot, obj(a), obj(b));
        return 0;
      });
    } finally { depth--; }
  }
  // Called before each proxied call the lifted library makes: swaps a guest handler for its native stand-in
  function handle(cls, r, a) {
    if (!a[1]) return;
    if ((cls === 'IPhysicsEnvironment' && r.name === 'CreateMotionController') || (cls === 'IPhysicsMotionController' && r.name === 'SetEventHandler')) {
      if (off('nomotion')) return;
      try { (stats.motionHandlers = stats.motionHandlers || []).push(r.name + ' ' + rt.cstr(rt.r32(rt.r32(rt.r32(a[1] >>> 0) - 4) + 4))); } catch (e) {} // tests
      a[1] = native('MotionEvent')(a[1] >>> 0) >>> 0;
    } else if (cls === 'IPhysicsEnvironment' && r.name === 'SetCollisionSolver') {
      if (!off('nosolver')) a[1] = native('CollisionSolver')(a[1] >>> 0) >>> 0;
    } else if (cls === 'IPhysicsEnvironment' && r.name === 'SetCollisionEventHandler') {
      if (!off('nocollisionevents')) a[1] = native('CollisionEvent')(a[1] >>> 0) >>> 0;
    }
  }
  var bridge = { handle: handle, motion: motion, solver: solver, collision: collision, enabled: function (name) { return !off(name); } };
  (Module.p2phys = Module.p2phys || [])[side] = bridge;
  return bridge;
};
Module.p2move = (function () {
  var faked = {}, swept = {}, named = {}, STUB_BASE = 0x7f800000, STUB_STEP = 16, ready = false, failed = false, rt, e = {}, regs, mover = 0, globals = 0, nativeTrace = 0, players = {}, logged = {}, world = 0, other = 0, table, nativeContents;
  var L_PLAYER = { origin: 0x1d4, vel: 0x174, ground: 0x160, health: 0x218, movetype: 0xe2, flags: 0xd4, maxspeed: 0xe90, water: 0x15b, viewoffset: 0 };
  var VIEW = 0x3f00, REGION = 0x74000000, REGION_END = 0x7f000000;
  var G = { globals: 0x129801c, gamerules: 0x12177d8, trace: 0x1298208, entlist: 0x11b0d9c, playerType: 0xde23e8 }, lo = 0;
  var log = [];
  function say(s) { log.push(s); console.log('[real movement] ' + s); }
  // The last 16 stub calls of a server step, for error reports: stored raw and formatted only when read (server.ring), as building a
  // string for every stub call cost a few percent of each frame. Assigning server.ring (any value) clears it.
  var ringName = new Array(16), ringRet = new Uint32Array(16), ringAt = 0;
  function stop(err) { failed = true; ready = false; var m = 'off, using the fork\'s: ' + (err && err.stack || err); try { var ra = [], d = rt.dv; for (var sp = regs.esp.value >>> 0, n = 0; n < 0x1000 && ra.length < 16; n += 4) { var v = (d.getUint32(sp + n, true) - lo) >>> 0; if (v >= 0x380000 && v < 0xcf0000) ra.push(v.toString(16)); } m += '\nguest stack ' + ra.join(' '); } catch (x) {} log.push(m); console.error('[real movement] ' + m); }

  var src = 'var ORIGIN=""; var sources={"iced-x86":"/lifter/node_modules/iced-x86/iced_x86.js","./lifter.js":"/lifter/lifter.js","./discover.js":"/lifter/discover.js","./elf.js":"/lifter/elf.js"},cache={};' +
    'function text(u){var x=new XMLHttpRequest();x.open("GET",ORIGIN+u,false);x.send();if(x.status!==200)throw new Error(u+" "+x.status);return x.responseText;}' +
    'function req(n){if(n==="util")return{TextDecoder:TextDecoder,TextEncoder:TextEncoder};if(n==="path")return{join:function(){return Array.prototype.join.call(arguments,"/");}};if(n==="fs")return{readFileSync:function(u){var x=new XMLHttpRequest();x.open("GET",ORIGIN+u,false);x.responseType="arraybuffer";x.send();if(x.status!==200)throw new Error(u+" "+x.status);return new Uint8Array(x.response);}};if(cache[n])return cache[n].exports;var m=cache[n]={exports:{}};new Function("require","module","exports","__dirname","process",text(sources[n]))(req,m,m.exports,"/lifter/node_modules/iced-x86",{argv:[]});return m.exports;}' +
    'onmessage=function(ev){var d=ev.data;ORIGIN=d.origin;try{var L=req("./lifter.js");var lib=req("./elf.js").mapElf(d.raw,d.base,function(n){return d.resolved[n]||0;});var functions=req("./discover.js").discover(lib.image,lib.pe,function(n,t,r){postMessage({progress:"finding functions"+(r?", pass "+(r+1):""),done:n,total:t});}).functions;var image={read:function(a,c){var o=lib.pe.fileAt(a);return lib.image.slice(o,o+c);},u32:lib.pe.u32};var mod=new L.Module(image,functions,{lookupBase:d.lookupBase,x87Base:d.x87Base,shared:true,sharedRegs:true,entryWord:d.entryWord||0,storeWatch:d.storeWatch||0});var built=mod.build(function(n,t){postMessage({progress:"translating",done:n,total:t});});postMessage({progress:"compiling"});new Uint8Array(d.memory.buffer).fill(0,mod.lookupBase,mod.lookupBase+mod.span*4);mod.fillLookup(d.memory);postMessage({wasm:built.wasm,gapNames:built.gapNames,functions:functions.length,lo:mod.lo},[built.wasm.buffer]);}catch(err){postMessage({error:String(err&&err.stack||err)});}};';

  function fetchBytes(u, done) { var x = new XMLHttpRequest(); x.open('GET', u); x.responseType = 'arraybuffer'; x.onload = function () { if (x.status !== 200) stop(u + ' ' + x.status), Module.removeRunDependency('p2move'); else done(new Uint8Array(x.response)); }; x.onerror = function () { stop(u); Module.removeRunDependency('p2move'); }; x.send(); }
  function bootText(u) { var x = new XMLHttpRequest(); x.open('GET', u, false); x.send(); if (x.status !== 200) throw new Error(u + ' ' + x.status); return x.responseText; }
  var mods = {}, paths = { 'iced-x86': '/lifter/node_modules/iced-x86/iced_x86.js', './lifter.js': '/lifter/lifter.js', './discover.js': '/lifter/discover.js', './elf.js': '/lifter/elf.js', guest_runtime: '/lifter/guest_runtime.js' };
  function bootBin(n) { var x = new XMLHttpRequest(); x.open('GET', n, false); x.overrideMimeType('text/plain; charset=x-user-defined'); x.send(); var t = x.responseText, a = new Uint8Array(t.length); for (var k = 0; k < t.length; k++) a[k] = t.charCodeAt(k) & 255; return a; }
  function bootReq(name) {
    if (name === 'util') return { TextDecoder: TextDecoder, TextEncoder: TextEncoder };
    if (name === 'path') return { join: function () { return Array.prototype.join.call(arguments, '/'); } };
    if (name === 'fs') return { readFileSync: bootBin };
    if (mods[name]) return mods[name].exports;
    var m = mods[name] = { exports: {} };
    new Function('require', 'module', 'exports', '__dirname', 'process', bootText(paths[name]))(bootReq, m, m.exports, '/lifter/node_modules/iced-x86', { argv: [], env: {} });
    return m.exports;
  }

  function fake(label, size, slots, ret) {
    var v = rt.malloc(4 * slots + 8) + 8, o = rt.malloc(size), mem = rt;
    mem.u8.fill(0, o, o + size);
    for (var k = 0; k < slots; k++) (function (off) {
      var name = label + '+0x' + off.toString(16);
      mem.w32(v + off, rt.stub(name, function () { if (!logged[name]) { logged[name] = 1; say('stand-in call ' + name); } return ret && ret[off] ? ret[off]() : 0; }));
    })(k * 4);
    mem.w32(o, v);
    return o;
  }
  function setV(at, x, y, z) { rt.dv.setFloat32(at, x, true); rt.dv.setFloat32(at + 4, y, true); rt.dv.setFloat32(at + 8, z, true); }
  function entity(slot, label, size, slots, ret) {
    var o = fake(label, size, slots, ret), list = rt.r32(lo + G.entlist);
    rt.w32(rt.r32(o) - 8, 0); rt.w32(rt.r32(o) - 4, lo + G.playerType);
    rt.w32(list + slot * 24 + 4, o); rt.w32(list + slot * 24 + 8, 0); rt.w32(o + 0x2e8, slot);
    return o;
  }
  function makePlayer(side) {
    var p = 0, slot = side + 1;
    // Slot 0x158 is IsPlayer: the air duck reads the hull through its result and a null player gives garbage. Slot 0x224 is SetViewOffset and 0x220 its getter: the real game sets eye height through them. Kept past the end of the real object.
    p = entity(slot, side ? 'cl_player' : 'sv_player', 0x4000, 800, { 0xc: function () { return p + 0x2e8; }, 0x158: function () { return 1; }, 0x220: function () { return p + VIEW; }, 0x224: function () { var v = rt.arg(1); if (Module.p2move.watch) { players[side].viewLog = (players[side].viewLog || []).slice(-6); var sp = regs.esp.value; players[side].viewLog.push((rt.r32(sp) - lo).toString(16) + ':' + rt.dv.getFloat32(v + 8, true) + ' frac ' + rt.dv.getFloat32(sp + 0x68, true)); } for (var c = 0; c < 12; c += 4) rt.dv.setFloat32(p + VIEW + c, rt.dv.getFloat32(v + c, true), true); return 0; } });
    setV(p + VIEW, 0, 0, 64);
    rt.dv.setFloat32(p + 0x934, 18, true); rt.u8[p + 0x938] = 1; // CPlayerLocalData: step size, and auto movement, without which un-ducking never starts
    // Portal 2 keeps the hull on the player: standing mins and maxs, then ducked. At zero the player is a point.
    setV(p + 0x14b8, -16, -16, 0); setV(p + 0x14c4, 16, 16, 72); setV(p + 0x14d0, -16, -16, 0); setV(p + 0x14dc, 16, 16, 36);
    rt.w32(p + 0x8a8, rt.r32(fake('localdata', 16, 40)));
    rt.w32(p + 0x1594, fake('animstate', 0x100, 60));
    rt.w32(p + 0x13cc, 0xffffffff); rt.w32(p + 0x1564, 0xffffffff);
    rt.dv.setFloat32(p + 0xf60, 1, true);
    setV(p + 0x13dc + 0xa0, 0, 0, 1); setV(p + 0x13dc + 0xc4, 0, 0, 1);
    // The edict's index picks this player's row in the mover's point contents cache. Without one the row is -1 and the cache reads the view vectors as water.
    rt.w32(p + 0x24, rt.r32(globals + 0x58) + slot * 16);
    rt.u8[p + 0x60] = 1; // With an edict, field writes would go on to record network changes; this byte says not to. Nothing here is networked.
    var mv = rt.malloc(0x400); rt.u8.fill(0, mv, mv + 0x400); rt.w32(mv + 4, slot);
    return players[side] = { p: p, mv: mv, slot: slot };
  }
  // Native trace: fills the guest trace_t and returns 0 for no entity, 1 for the world, 2 for anything else.
  function traceRay() {
    var ray = rt.arg(1), mask = rt.arg(2), tr = rt.arg(4);
    var kind = table.get(nativeTrace)(ray, mask, tr);
    rt.w32(tr + 0x4c, kind === 1 ? world : kind === 2 ? other : 0);
    if (Module.p2move.watch) { var d = rt.dv, V = function (at) { return [d.getFloat32(at, true), d.getFloat32(at + 4, true), d.getFloat32(at + 8, true)].map(function (x) { return +x.toFixed(1); }).join(','); }; var w = Module.p2move.watch; w.push('from ' + (rt.r32(regs.esp.value) - lo).toString(16) + ' mask ' + mask.toString(16) + ' start ' + V(ray) + ' delta ' + V(ray + 16) + ' off ' + V(ray + 32) + ' ext ' + V(ray + 48) + ' frac ' + d.getFloat32(tr + 0x2c, true).toFixed(3) + ' ss ' + rt.u8[tr + 0x37] + ' as ' + rt.u8[tr + 0x36] + ' kind ' + kind + ' n ' + V(tr + 0x18)); if (w.length > 24) w.shift(); }
    return 0;
  }

  // Behind ?server: Portal 2's own server game DLL, started the way the engine would start it. First step: DLLInit on the runtime's soft stand-ins,
  // to list what it asks for and how far it gets. The movement stand-ins above stay as they are; gpGlobals is the same CGlobalVars.
  // ServerGameDLL005 is server.so's 14CServerGameDLL, 42 slots in the private SDK's IServerGameDLL order: DLLInit 0, GameInit 1, LevelInit 2.
  var server = { state: 'idle', stubCalls: 0 }, serverLib = null, watchFrom = 0, lastBeacon = 0, serverLookup = null, zeroWatch = typeof location !== 'undefined' && /[?&]serverwatch\b/.test(location.search) ? {} : null;
  Object.defineProperty(server, 'ring', { enumerable: true, get: function () { var out = []; for (var k = Math.max(0, ringAt - 16); k < ringAt; k++) out.push(ringName[k & 15] + ' ret=+' + ((ringRet[k & 15] - lo) >>> 0).toString(16)); return out; }, set: function () { ringAt = 0; } });
  function serverWhenRunning() {
    if (!Module.calledRun || !Module.p2client.natives) { setTimeout(serverWhenRunning, 500); return; }
    setTimeout(serverStart, 0);
  }
  // The server's ICvar (VEngineCvar007; IAppSystem takes 0-7). Guest registrations stay in rt.cvars, as in the runtime's soft one. A name the guest
  // hasn't registered is looked up in the fork's ICvar (LiftedServer_CvarString in lifted_client.cpp, native 25), and the guest gets a mirror: an 88-byte
  // ConVar with the guest's own vtables (server.so 0xe34170, IConVar part at 0xe341e0, from RTTI 6ConVar) and the fork's value at that moment.
  // Layout from the private SDK's convar.h: name +12, help +16, flags +20, IConVar vptr +24, parent +28, default +32, string +36, string length +40,
  // float +44, int +48, change callbacks (CUtlVector) +68. Mirrors don't follow later changes on the engine side.
  // ConVar 0xe34170, IConVar part 0xe341e0 in server.so; built on first use, when the image base is known
  var mirrorOf = null;
  function mirror(name) {
    if (!mirrorOf) mirrorOf = Module.p2cvarMirror(rt, lo, 0xe34170, 0xe341e0, function (n, value) { (server.mirrors = server.mirrors || {})[n] = value; });
    return mirrorOf(name);
  }
  function cvarInterface() {
    var find = function () { var n = rt.cstr(rt.arg(1)); return rt.cvars.get(n.toLowerCase()) || mirror(n); };
    var base = function (b) { return rt.cstr(rt.r32(b + 12)).toLowerCase(); };
    return rt.iface('VEngineCvar007', {
      2: function () { return rt.cstr(rt.arg(1)) === 'VEngineCvar007' ? rt.arg(0) : 0; },
      8: function () { return ++server.cvarIds; },
      9: function () { var b = rt.arg(1); rt.cvars.set(base(b), b); rt.w32(b + 8, rt.r32(b + 8) | 1); return 0; },
      10: function () { rt.cvars.delete(base(rt.arg(1))); return 0; },
      11: function () { return 0; },
      12: function () { return 0; },
      13: find, 14: find, 15: find, 16: find, 17: function () { return rt.cvars.get(rt.cstr(rt.arg(1)).toLowerCase()) || 0; }, 18: function () { return rt.cvars.get(rt.cstr(rt.arg(1)).toLowerCase()) || 0; },
    });
  }
  // The engine's file system and material system, as the client gets them (webtest/adapters.js): IFileSystem's base part at +4 is a real proxy, the primary part a counted
  // stub with the slots KeyValues::LoadFromFile needs (72 ReadEx, 85-87 the optimal-read buffer calls; see the client's). LoadKeyValues (78) isn't
  // answered: the client's goes to its own LoadFromFile by address, and the server's address isn't known yet.
  // The lifted server's edicts are its own, in the page: the fork's edict list belongs to the fork's server, which still runs the game, and
  // Portal 2's edict_t is the same 16 bytes but its m_pNetworkable and m_pUnk are guest objects. CBaseEdict: m_fStateFlags 0, serial 4,
  // m_pNetworkable 8, m_pUnk 12. Edict 0 is the world, 1 the one player; the rest are handed out in order (the node harness did the same).
  // Change accessors and the shared change info are page memory too; the info's first short is a serial starting at 1.
  var EDICT_SIZE = 16, MAX_EDICTS = 2048, edicts = 0, nextEdict = 2, worldMade = false, accessors = 0, changeInfo = 0;
  function edictPool() {
    if (!edicts) {
      edicts = rt.malloc(EDICT_SIZE * MAX_EDICTS); rt.u8.fill(0, edicts, edicts + EDICT_SIZE * MAX_EDICTS);
      accessors = rt.malloc(MAX_EDICTS * 4); rt.u8.fill(0, accessors, accessors + MAX_EDICTS * 4);
      changeInfo = rt.malloc(0x2000); rt.u8.fill(0, changeInfo, changeInfo + 0x2000); rt.dv.setUint16(changeInfo, 1, true);
    }
    return edicts;
  }
  var messageBuf = 0, messageData = 0;
  function scratchMessage() {
    if (!messageBuf) { messageBuf = rt.malloc(32); messageData = rt.malloc(4096); }
    rt.u8.fill(0, messageBuf, messageBuf + 32);
    rt.w32(messageBuf, messageData); rt.w32(messageBuf + 4, 4096); rt.w32(messageBuf + 8, 4096 * 8);
    return messageBuf;
  }
  // ?devmsg=N: print the lifted libraries' DevMsg up to level N from the start (guest_runtime.js), e.g. 2 for entity I/O
  if (/[?&]devmsg=\d/.test(location.search)) globalThis.__devMsg = +/[?&]devmsg=(\d)/.exec(location.search)[1];
  var argAt = function (n) { return rt.r32((regs.esp.value >>> 0) + 8 + n * 4); };
  var edictSlots = {
    CreateEdict: function () {
      edictPool();
      var f = argAt(0) | 0, i = f > 0 ? f : (f === 0 && !worldMade ? (worldMade = true, 0) : nextEdict++);
      if (i >= MAX_EDICTS) throw new Error('lifted server: out of edicts');
      var p = edicts + i * EDICT_SIZE; rt.u8.fill(0, p, p + EDICT_SIZE); server.edicts = Math.max(server.edicts || 0, i + 1);
      return p;
    },
    RemoveEdict: function () { var p = argAt(0); rt.u8.fill(0, p, p + EDICT_SIZE); rt.w32(p, 2); return undefined; }, // FL_EDICT_FREE
    GetEntityCount: function () { return nextEdict; },
    PvAllocEntPrivateData: function () { var n = argAt(0), p = rt.malloc(n); rt.u8.fill(0, p, p + n); return p; },
    FreeEntPrivateData: function () { rt.free(argAt(0)); return undefined; }, // as a no-op every deleted entity leaked its private data
    GetChangeAccessor: function () { edictPool(); return accessors + ((argAt(0) - edicts) / EDICT_SIZE) * 4; },
    GetSharedEdictChangeInfo: function () { edictPool(); return changeInfo; },
    NotifyEdictFlagsChange: function () { return undefined; },
    // These hand native code the guest's edict and ICollideable, which it would walk as its own: dropped and counted, so no touch or
    // trigger events yet (the node harness answered them from its own entity list)
    // SolidMoved(edict, collideable, prev origin, surrounding bounds only): the moved solid against the triggers it overlaps.
    // TriggerMoved(edict, surrounding bounds only): the moved trigger against the solids it overlaps. Both through the game's own
    // MarkEntitiesAsTouching, which keeps track of when touching ends. Boxes are the per-tick ones (entityBoxes); the moved entity's is fresh.
    SolidMoved: function () { server.solidMoved = (server.solidMoved || 0) + 1; touchFrom(argAt(0), argAt(1), false); return undefined; },
    TriggerMoved: function () { server.triggerMoved = (server.triggerMoved || 0) + 1; touchFrom(argAt(0), 0, true); return undefined; },
    // ClientCommandKeyValues(edict, KeyValues): the game's KeyValues (achievement events from logic_achievement, ...) are guest memory
    // from the page's IKeyValuesSystem. The native engine took ownership and freed them with its own allocator, which threw ("remainder
    // by zero" in tier0's Free) on every GameFrame: the event queue retried the same achievement event each tick and nothing queued
    // after it ran (sp_a1_intro1: SURVIVE_CONTAINER_RIDE at the container's exit, then the glass ceiling never broke). Dropped and
    // counted; the KeyValues leak, a few hundred bytes per achievement.
    ClientCommandKeyValues: function () { server.clientKeyValues = (server.clientKeyValues || 0) + 1; return undefined; },
    // User and entity messages: the message numbers are Portal 2's (the server's own list), while the engine still reads the fork's list
    // through the adapter and the fork's client would misread them. Until the lifted client is the engine's client they are written into a
    // scratch bf_write here and dropped (counted). bf_write, same on both sides: m_pData 0, m_nDataBytes 4, m_nDataBits 8, m_iCurBit 12,
    // m_bOverflow 16, m_bAssertOnOverflow 17, m_pDebugName 20.
    // UserMessageBegin(filter, type, name), EntityMessageBegin(ent, ServerClass, reliable), MessageEnd and PlaybackTempEntity(filter,
    // delay, data, SendTable, class) go to the engine through lifted_server.cpp's LiftedServer_Message: the game's filter is read here
    // into a plain list, its ServerClass and SendTable become the converted ones. The engine checks user messages against the lifted
    // server's own list (userMessageInfo) and delivers them to the lifted client. Until 2026-11-14 they were written into a scratch
    // buffer and dropped: no captions, hints, fades or HUD text; temp entities reached the engine with the game's own objects and
    // aborted it (jumping played one). ?nomessages goes back to dropping them.
    UserMessageBegin: function () {
      server.userMessages = (server.userMessages || 0) + 1;
      var names = server.userMessageNames = server.userMessageNames || {}, mname = argAt(2) ? rt.cstr(argAt(2)) : '#' + argAt(1); names[mname] = (names[mname] || 0) + 1; // tests
      if (noMessages) return scratchMessage();
      var fi = readFilter(argAt(0)), w = message(0, argAt(1), fi);
      pendingUserMsg = w ? { type: argAt(1), w: w, tick: globals ? rt.r32(globals + 0x18) | 0 : 0 } : null;
      var log = server.userMessageLog = server.userMessageLog || []; if (log.length < 200) log.push([mname, argAt(1), rt.r32(fi + 8), rt.r32(fi) & 1, w ? 1 : 0]); // tests: name, type, recipients, reliable, sent
      if (!w) { messageScratch = true; return scratchMessage(); }
      return w;
    },
    EntityMessageBegin: function () {
      server.entityMessages = (server.entityMessages || 0) + 1;
      if (noMessages) return scratchMessage();
      var w = message(1, argAt(0), argAt(1), argAt(2) & 255);
      if (!w) { messageScratch = true; return scratchMessage(); }
      return w;
    },
    MessageEnd: function () {
      if (messageScratch) messageScratch = false;
      else if (!noMessages) { if (pendingUserMsg) logUserMessage(pendingUserMsg); message(2); }
      pendingUserMsg = null;
      return undefined;
    },
    PlaybackTempEntity: function () {
      server.tempEntities = (server.tempEntities || 0) + 1;
      if (!noMessages) message(3, readFilter(argAt(0)), argAt(1), argAt(2), argAt(3), argAt(4));
      return undefined;
    },
    // No visibility data on this side yet: everything counts as visible
    CheckOriginInPVS: function () { return 1; },
    CheckBoxInPVS: function () { return 1; },
  };
  var noMessages = typeof location !== 'undefined' && /[?&]nomessages\b/.test(location.search), messageScratch = false, filterBuf = 0, filterMax = 0, pendingUserMsg = null;
  // Each user message the engine sends, as bytes with the server tick (server.userMessageBytes, the last 4000), to compare with the ones a
  // desktop demo recorded (tools/p2/demo/replay.mjs: captions, fades, shakes). bf_write: m_pData 0, m_iCurBit 12.
  function logUserMessage(m) {
    var data = rt.r32(m.w) >>> 0, bits = rt.r32(m.w + 12) | 0, hex = '';
    for (var k = 0; k < (bits + 7) >> 3; k++) hex += (rt.u8[data + k] | 0x100).toString(16).slice(1);
    var L = server.userMessageBytes = server.userMessageBytes || [];
    L.push({ tick: m.tick, type: m.type, hex: hex });
    if (L.length > 4000) L.shift();
  }
  function message(op, a, b, c, d, e) { return resolveGlobalSymbol('LiftedServer_Message').sym(op, a | 0, b | 0, c | 0, d | 0, e | 0) >>> 0; }
  // The game's IRecipientFilter (GCC slots: destructor pair, IsReliable 2, IsInitMessage 3, GetRecipientCount 4, GetRecipientIndex 5) as
  // {reliable, init, count, indices} for LiftedServer_Message
  function readFilter(f) {
    var n = f ? rt.method(f, 4) | 0 : 0;
    if (n + 3 > filterMax) { filterMax = n + 3 + 16; filterBuf = rt.malloc(filterMax * 4); }
    rt.w32(filterBuf, f ? rt.method(f, 2) & 255 : 0); rt.w32(filterBuf + 4, f ? rt.method(f, 3) & 255 : 0); rt.w32(filterBuf + 8, n);
    for (var k = 0; k < n; k++) rt.w32(filterBuf + 12 + k * 4, rt.method(f, 5, k) | 0);
    return filterBuf;
  }
  // IServerGameDLL::GetUserMessageInfo (slot 28) for the engine's user message checks
  function userMessageInfo(type, name, maxlen, size) { return server.dll ? rt.method(server.dll, 28, type, name, maxlen, size) & 255 : 0; }
  // The lifted server's network string tables: plain lists in the page, as in the node harness (nothing is networked yet, and the fork's
  // tables of the same names belong to its own server). GCC slots from the private SDK: INetworkStringTable GetTableName 2, GetTableId 3,
  // GetNumStrings 4, GetMaxStrings 5, GetEntryBits 6, SetTick 7, ChangedSinceTick 8, AddString 9, GetString 10, SetStringUserData 11,
  // GetStringUserData 12, FindStringIndex 13, SetStringChangedCallback 14; INetworkStringTableContainer CreateStringTable 2, RemoveAllTables 3,
  // FindTable 4, GetTable 5, GetNumTables 6, SetAllowClientSideAddString 7, CreateDictionary 8.
  var stringTables = new Map(), tableList = [];
  function makeStringTable(name, maxStrings) {
    var t = { name: name, strings: [], index: new Map(), user: [] }, nameAddr = rt.strAlloc(name);
    var copy = function (n, from) { var p = rt.malloc(n); rt.u8.copyWithin(p, from, from + n); return p; };
    t.obj = rt.iface('INetworkStringTable ' + name, {
      2: function () { return nameAddr; },
      3: function () { return tableList.indexOf(t); },
      4: function () { return t.strings.length; },
      5: function () { return maxStrings; },
      6: function () { return Math.ceil(Math.log2(maxStrings)); },
      7: function () { return 0; }, 8: function () { return 0; },
      9: function () {
        var v = rt.cstr(argAt(1)), i = t.index.get(v.toLowerCase());
        if (i === undefined) { i = t.strings.length; t.strings.push(rt.strAlloc(v)); t.index.set(v.toLowerCase(), i); t.user.push([0, 0]); }
        if (argAt(3)) t.user[i] = [copy(argAt(2), argAt(3)), argAt(2)];
        return i;
      },
      10: function () { return t.strings[argAt(0)] || 0; },
      11: function () { t.user[argAt(0)] = [copy(argAt(1), argAt(2)), argAt(1)]; return 0; },
      12: function () { var u = t.user[argAt(0)] || [0, 0]; if (argAt(1)) rt.w32(argAt(1), u[1]); return u[0]; },
      13: function () { var i = t.index.get(rt.cstr(argAt(0)).toLowerCase()); return i === undefined ? 65535 : i; },
      14: function () { return 0; },
    });
    stringTables.set(name.toLowerCase(), t); tableList.push(t);
    return t;
  }
  function stringTableContainer() {
    return rt.iface('VEngineServerStringTable001', {
      2: function () { return makeStringTable(rt.cstr(argAt(0)), argAt(1)).obj; },
      3: function () { return 0; },
      4: function () { var t = stringTables.get(rt.cstr(argAt(0)).toLowerCase()); return t ? t.obj : 0; },
      5: function () { return tableList[argAt(0)] ? tableList[argAt(0)].obj : 0; },
      6: function () { return tableList.length; },
      7: function () { return 0; },
    });
  }
  // The engine's LevelInit, passed on from sv_plugin.cpp (LiftedServer_LevelInit). Portal 2's CGlobalVars, from the private SDK: curtime +12,
  // frametime +16, maxClients +20, tickcount +24, interval_per_tick +28, mapname +60 (string_t is a char *), maxEntities +80, pEdicts +88.
  // A map the engine starts before the server is up waits for it, with its strings copied (the engine's may be gone by then).
  var pendingLevel = null;
  function serverLevel(map, entities, oldLevel, landmark, loadGame, background) {
    if (!rt) return 0; // never started (?game=portal runs the fork's own game)
    // The engine's LevelInit came before the page started the server: start it now, so LevelInit runs inside the engine's level load
    // (precaching outside it is a Host_Error, which longjmps out as Emscripten's `throw Infinity`)
    if (server.state === 'idle' && Module.p2client && Module.p2client.natives && serverLib) serverStart();
    if (server.state !== 'done' || !server.gameInit) {
      if (server.state !== 'failed') pendingLevel = [map, entities, oldLevel, landmark].map(function (x) { return x ? rt.strAlloc(rt.cstr(x)) : 0; }).concat([loadGame, background]);
      return;
    }
    var sp = regs.esp.value, ftop = regs.ftop.value, t0 = performance.now(), before = {};
    Object.keys(globalThis.softSlots).forEach(function (k) { before[k] = globalThis.softSlots[k]; });
    edictPool();
    rt.w32(globals + 20, 1); rt.dv.setFloat32(globals + 28, 1 / 60, true); rt.w32(globals + 60, rt.strAlloc(rt.cstr(map)));
    // The clock a level starts with, as the engine's server starts its tick count (sv_main.cpp, "start at 1 second"): tickcount +24,
    // curtime +12. At 0, entities spawned in LevelInit that SetNextThink(curtime) got think tick 0, which never thinks: the scene manager
    // never ran, so no choreographed scene advanced and sp_a1_intro1's chained events (its portals) never came.
    var startTick = Math.floor(1 / rt.dv.getFloat32(globals + 28, true)) + 1;
    rt.w32(globals + 24, startTick); rt.dv.setFloat32(globals + 12, startTick * rt.dv.getFloat32(globals + 28, true), true);
    rt.w32(globals + 80, MAX_EDICTS); rt.w32(globals + 88, edicts);
    server.map = rt.cstr(map); server.level = 'running'; server.stubCalls = 0;
    try {
      server.state = 'levelinit'; watchFrom = performance.now();
      // The engine makes the server's string tables before LevelInit; LevelInit writes to them (AddString from 0x4e2b3d)
      // With the engine's tables they were made in the engine's creation window (serverTables); here only the page's own container
      if (!server.engineTables && !tableList.length) { rt.method(server.dll, 12); server.stringTables = tableList.map(function (t) { return t.name; }); }
      partHandles = server.partition.handles = [null]; partFree = []; partHidden.clear(); // the last map's entities are gone, and their handles with them
      server.levelInit = rt.method(server.dll, 2, rt.strAlloc(server.map), entities, oldLevel, landmark, loadGame ? 1 : 0, background ? 1 : 0) & 0xff;
      server.level = 'done';
    } catch (err) {
      server.level = 'failed'; server.levelError = String(err && err.stack || err).slice(0, 1500); server.levelStack = serverStack(err); // image offsets of the lifted frames
      try { var ra = [], d = rt.dv; for (var a = regs.esp.value >>> 0, n = 0; n < 0x2000 && ra.length < 16; n += 4) { var v = (d.getUint32(a + n, true) - lo) >>> 0; if (v >= 0x380000 && v < 0xf00000) ra.push(v.toString(16)); } server.levelStack = ra; } catch (ignored) {}
      regs.esp.value = sp; regs.ftop.value = ftop;
    }
    watchFrom = 0; server.state = 'done';
    server.levelMs = Math.round(performance.now() - t0);
    server.levelSlots = Object.keys(globalThis.softSlots).filter(function (k) { return globalThis.softSlots[k] !== before[k]; }).sort();
    console.log('[server.so] LevelInit ' + JSON.stringify({ map: server.map, result: server.levelInit, level: server.level, ms: server.levelMs, edicts: server.edicts, error: server.levelError && server.levelError.slice(0, 300) }));
  }
  // IVPhysicsKeyParser in the page (adapters.js Module.p2makeKeyParser), with this runtime
  function keyParsers() { return Module.p2makeKeyParser(rt, argAt, function () { server.keyParsers = (server.keyParsers || 0) + 1; }); }
  function makeKeyParser(text) { return keyParsers()(text); }
  // IServerGameEnts (ServerGameEnts001, server.so's own): MarkEntitiesAsTouching is GCC slot 2
  var gameEnts = 0;
  function touchFrom(edict, coll0, isTrigger) {
    if (!edict) return;
    var unk = rt.r32(edict + 12);
    if (!unk) return;
    var coll = coll0 || rt.method(unk, 4) >>> 0;
    if (!coll) return;
    if (!gameEnts) gameEnts = rt.call(serverLib.exportsByName.CreateInterface, rt.strAlloc('ServerGameEnts001'), 0) >>> 0;
    if (!gameEnts) return;
    var movedSolid = rt.method(coll, 11) | 0, b = isTrigger ? collideBounds(coll) : touchBounds(coll, movedSolid), movedObb = movedSolid === SOLID_OBB;
    entityBoxes().forEach(function (it) {
      if (it.unk === unk) return;
      var trigger = !!(it.flags & FSOLID_TRIGGER), solid = it.solid && !(it.flags & (FSOLID_NOT_SOLID | FSOLID_TRIGGER));
      if (isTrigger ? !solid : !trigger) return;
      var ib = isTrigger ? touchBounds(it.coll, it.solid) : it; // the solid's touch box (the trigger's own stays its bounds)
      for (var k = 0; k < 3; k++) if (ib.maxs[k] < b.mins[k] || ib.mins[k] > b.maxs[k]) return;
      if (it.solid === SOLID_OBB && !obbTouchesBox(it.coll, b)) return;
      if (movedObb && !obbTouchesBox(coll, ib)) return;
      if (isTrigger ? !brushTouches(coll, ib) : !brushTouches(it.coll, b)) return;
      rt.method(gameEnts, 2, edict, it.edict);
      server.touches = (server.touches || 0) + 1;
      if (globalThis.__touchLog) globalThis.__touchLog.push([(edict - edicts) / EDICT_SIZE, (it.edict - edicts) / EDICT_SIZE, isTrigger ? 'T' : 'S']); // probes
    });
  }
  // Brush triggers (SOLID_BSP without FSOLID_USE_TRIGGER_BOUNDS) touch what overlaps their brushes, as the engine's ClipRayToCollideable
  // test in CTouchLinks / CTriggerMoved does, not their world AABB. sp_a4_tb_trust_drop's departure elevator has a trigger along its door
  // ring (OnStartTouch sets not_colliding_with_elevator 0) whose AABB is the whole car: the player standing inside counted as in the door,
  // the car never closed and the replay stayed behind. The solid's box (b: mins/maxs) as a zero-length box ray against the trigger's
  // model (native trace op 4); a trigger with no model of its own keeps the box answer.
  var FSOLID_USE_TRIGGER_BOUNDS = 0x80, MASK_SOLID = 0x200400b, touchRay = 0;
  function brushTouches(tcoll, b) {
    if ((rt.method(tcoll, 11) | 0) !== 1 || (rt.method(tcoll, 12) & FSOLID_USE_TRIGGER_BOUNDS)) return true;
    if (!touchRay) touchRay = rt.malloc(80);
    var d = rt.dv;
    rt.u8.fill(0, touchRay, touchRay + 80);
    for (var k = 0; k < 3; k++) {
      d.setFloat32(touchRay + k * 4, (b.mins[k] + b.maxs[k]) / 2, true); // m_Start: the box's center, m_Delta 0 (not swept)
      d.setFloat32(touchRay + 48 + k * 4, (b.maxs[k] - b.mins[k]) / 2, true); // m_Extents
    }
    return clipToEntity(touchRay, MASK_SOLID, { coll: tcoll, solid: 1, unk: 0 }) !== 0;
  }
  // SOLID_OBB triggers (prop_portal) touch what overlaps their rotated box, as the engine's partition test does, not their world AABB.
  // A slanted portal's AABB is far bigger than the portal (sp_a1_intro7's portal_b_rm4, pitch -75: 140 x 113 x 92), so the player's
  // StartTouch came early, from where the portal's one ownership check at StartTouch failed, and the player walked over the portal.
  // Separating axis test of the OBB (OBBMins 1 / OBBMaxs 2 at GetCollisionOrigin 8 / GetCollisionAngles 9) against the moved box.
  var SOLID_OBB = 3;
  function obbTouchesBox(coll, b) {
    var mn = vecAt(rt.method(coll, 1) >>> 0), mx = vecAt(rt.method(coll, 2) >>> 0), org = vecAt(rt.method(coll, 8) >>> 0), ang = vecAt(rt.method(coll, 9) >>> 0);
    var R = Math.PI / 180, sp = Math.sin(ang[0] * R), cp = Math.cos(ang[0] * R), sy = Math.sin(ang[1] * R), cy = Math.cos(ang[1] * R), sr = Math.sin(ang[2] * R), cr = Math.cos(ang[2] * R);
    // AngleVectors: forward, left (-right), up as the OBB's x, y, z axes in world space
    var ax = [[cp * cy, cp * sy, -sp], [-(-sr * sp * cy + cr * sy), -(-sr * sp * sy - cr * cy), -(-sr * cp)], [cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp]];
    var c = [0, 0, 0], h = [0, 0, 0], bc = [0, 0, 0], bh = [0, 0, 0], k, j;
    for (k = 0; k < 3; k++) { var lc = (mn[k] + mx[k]) / 2; h[k] = (mx[k] - mn[k]) / 2; for (j = 0; j < 3; j++) c[j] += ax[k][j] * lc; bc[k] = (b.mins[k] + b.maxs[k]) / 2; bh[k] = (b.maxs[k] - b.mins[k]) / 2; }
    var d = [org[0] + c[0] - bc[0], org[1] + c[1] - bc[1], org[2] + c[2] - bc[2]];
    var axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1], ax[0], ax[1], ax[2]];
    for (k = 0; k < 3; k++) for (j = 0; j < 3; j++) { var e = [0, 0, 0]; e[k] = 1; var a = ax[j]; axes.push([e[1] * a[2] - e[2] * a[1], e[2] * a[0] - e[0] * a[2], e[0] * a[1] - e[1] * a[0]]); }
    for (var i = 0; i < axes.length; i++) {
      var L = axes[i], len = Math.abs(L[0]) + Math.abs(L[1]) + Math.abs(L[2]);
      if (len < 1e-6) continue;
      var dot = function (u, v) { return u[0] * v[0] + u[1] * v[1] + u[2] * v[2]; };
      var rb = bh[0] * Math.abs(L[0]) + bh[1] * Math.abs(L[1]) + bh[2] * Math.abs(L[2]);
      var ro = h[0] * Math.abs(dot(ax[0], L)) + h[1] * Math.abs(dot(ax[1], L)) + h[2] * Math.abs(dot(ax[2], L));
      if (Math.abs(dot(d, L)) > rb + ro) return false;
    }
    return true;
  }
  // The lifted server's IEngineTrace (EngineTraceServer004, the private SDK's 26 slots, no destructor pair). The world comes from the fork's
  // server trace through native 29 (LiftedServer_Trace, world only); the server's own entities come from its edicts in the page, each as the
  // axis-aligned box of its collideable's WorldSpaceSurroundingBounds, gathered once per tick. That's coarse for rotated and brush or
  // vphysics solids, which the node harness traced against their real collision models. Filters and enumerators are the guest's own objects.
  // trace_t (same as the fork's): startpos 0, endpos 12, plane normal 24, dist 36, fraction 44, contents 48, allsolid 54, startsolid 55,
  // m_pEnt 76, 84 bytes. Ray_t: m_Start 0, m_Delta 16, m_StartOffset 32, m_Extents 48, m_pWorldAxisTransform 64, m_IsRay 68, m_IsSwept 69 (native 29 converts it for the fork).
  // IServerUnknown: GetCollideable 4, GetBaseEntity 6. ICollideable: OBBMins 1, OBBMaxs 2, GetSolid 11, GetSolidFlags 12,
  // WorldSpaceSurroundingBounds 15. ITraceFilter: ShouldHitEntity 0, GetTraceType 1. IEntityEnumerator: EnumEntity 0.
  var FSOLID_NOT_SOLID = 4, FSOLID_TRIGGER = 8, CONTENTS_SOLID = 1, TRACE_WORLD_ONLY = 1, TRACE_ENTITIES_ONLY = 2;
  var traceScratch = 0, boxCache = { tick: -1, list: [] }, traceSkip = 0;
  function worldTrace(op, a, mask, b) { return Module.wasmTable.get(Module.p2client.natives.trace)(op, a, mask >>> 0, b) | 0; }
  function vecAt(p) { var d = rt.dv; return [d.getFloat32(p, true), d.getFloat32(p + 4, true), d.getFloat32(p + 8, true)]; }
  function putVec(p, v) { var d = rt.dv; d.setFloat32(p, v[0], true); d.setFloat32(p + 4, v[1], true); d.setFloat32(p + 8, v[2], true); }
  function collideBounds(coll) {
    if (!traceScratch) traceScratch = rt.malloc(128);
    rt.method(coll, 15, traceScratch, traceScratch + 12);
    return { mins: vecAt(traceScratch), maxs: vecAt(traceScratch + 12) };
  }
  // The box a SOLID_BBOX entity (the player, NPCs) touches triggers with: its collision box at its origin (GetCollisionOrigin 8 +
  // OBBMins 1 / OBBMaxs 2), as the engine's touch tests build their ray, not WorldSpaceSurroundingBounds (15), which is looser. With the
  // surrounding box sp_a1_intro3's player touched the podium's east push wall (x -8..-2) from x -25, a unit clear of it, in the tick the
  // podium trigger enabled the walls; the push (300, applied twice) threw the player across the collapsing floor and the replay never
  // reached the portal gun. ?loosetouch: the surrounding box again, to compare.
  var looseTouch = /[?&]loosetouch\b/.test(location.search), SOLID_BBOX = 2;
  function touchBounds(coll, solid) {
    if (looseTouch || solid !== SOLID_BBOX) return collideBounds(coll);
    var org = vecAt(rt.method(coll, 8) >>> 0), mn = vecAt(rt.method(coll, 1) >>> 0), mx = vecAt(rt.method(coll, 2) >>> 0);
    return { mins: [org[0] + mn[0], org[1] + mn[1], org[2] + mn[2]], maxs: [org[0] + mx[0], org[1] + mx[1], org[2] + mx[2]] };
  }
  function worldEntity() { var unk = edicts ? rt.r32(edicts + 12) : 0; return unk ? rt.method(unk, 6) >>> 0 : 0; }
  // Solid entities with their boxes, once per server tick
  function entityBoxes() {
    var tick = (server.ticks || 0) + ':' + nextEdict; // during LevelInit the tick stays 0 while entities are made
    if (boxCache.tick === tick && boxCache.list) return boxCache.list;
    var list = [];
    for (var i = 1; i < nextEdict; i++) {
      var ed = edicts + i * EDICT_SIZE, unk = rt.r32(ed + 12);
      if (!unk || (rt.r32(ed) & 2)) continue; // FL_EDICT_FREE
      var coll = rt.method(unk, 4) >>> 0;
      if (!coll) continue;
      var solid = rt.method(coll, 11) | 0, flags = rt.method(coll, 12) | 0;
      // Solids (for traces and for triggers to touch) and triggers (for solids to touch), as the node harness's partition items
      if (!(flags & FSOLID_TRIGGER) && (!solid || (flags & FSOLID_NOT_SOLID))) continue;
      var b = collideBounds(coll);
      list.push({ unk: unk, edict: ed, coll: coll, flags: flags, solid: solid, mins: b.mins, maxs: b.maxs });
    }
    boxCache = { tick: tick, list: list };
    server.traceBoxes = list.length;
    return list;
  }
  // The server's spatial partition (SpatialPartition001, the private SDK's order): handles and moves are bookkeeping the page doesn't need
  // (entities are read from the edicts), and the queries (in box 12, in sphere 13, along a ray 14, at a point 15) call the game's
  // IPartitionEnumerator (EnumElement, slot 0: ITERATION_STOP 1 ends it) for every entity whose box overlaps. They were stubs answering
  // nothing, so everything that looks around itself found nobody: the player couldn't grab a cube through a portal (sp_a1_intro4, the
  // use search through the portal pair), and box/sphere searches came up empty. List masks: solid 1, trigger 2, non-static 16 (which
  // also takes SOLID_NOT entities). Portal 2's pushable list 1024 is what every pusher (func_tracktrain, func_door, func_movelinear) asks
  // for what rides or blocks it, answered like 16. Unanswered, pushers moved through whatever was in their way, and an elevator rose
  // through a player who sent no command that tick (a stalled tab, a demo replay's idle ticks). sp_a1_intro6's departure car looked
  // blocked by the player once this was answered, but only because the map check dropped the player into the car's roof.
  var partitionCache = { tick: -1, list: [] };
  // Handles (CreateHandle 0 and 1, DestroyHandle 2) name the entity for HideElement 8 / UnhideElement 9: pushers hide themselves while
  // they trace what they push (CPhysicsPushedEntities), and a hidden entity is left out of traces and queries. With every handle 0 and
  // nothing hidden, the elevator's push trace hit the elevator and the player standing on it blocked it.
  // The game's query callbacks (InstallQueryCallback 10, RemoveQueryCallback 11; IPartitionQueryCallback OnPreQuery 0, OnPostQuery 1)
  // run around every query, as the engine's partition does: OnPreQuery is where the server brings its moved entities up to date, and
  // where an entity first gets its handle (CCollisionProperty::UpdatePartition, server.so 0x486190 in build 27xx). Never called, no
  // entity had a handle, so no pusher could hide itself.
  var partHandles = [null], partFree = [], partHidden = new Set(), partCallbacks = [];
  server.partition = { handles: partHandles, hidden: partHidden }; // tests
  function partitionEntities() {
    var tick = (server.ticks || 0) + ':' + nextEdict;
    if (partitionCache.tick === tick) return partitionCache.list;
    var list = [];
    for (var i = 1; i < nextEdict; i++) {
      var ed = edicts + i * EDICT_SIZE, unk = rt.r32(ed + 12);
      if (!unk || (rt.r32(ed) & 2)) continue;
      var coll = rt.method(unk, 4) >>> 0;
      if (!coll) continue;
      var solid = rt.method(coll, 11) | 0, flags = rt.method(coll, 12) | 0, b = collideBounds(coll);
      list.push({ unk: unk, solid: solid, flags: flags, trigger: !!(flags & FSOLID_TRIGGER), isSolid: !!solid && !(flags & (FSOLID_NOT_SOLID | FSOLID_TRIGGER)), mins: b.mins, maxs: b.maxs });
    }
    partitionCache = { tick: tick, list: list };
    return list;
  }
  function partitionQuery(mask, it, test) {
    if (!it) return undefined;
    var qmask = mask | 16; // the server's callback updates only for its own lists; Portal 2's pushable list 1024 isn't one
    for (var c = 0; c < partCallbacks.length; c++) rt.method(partCallbacks[c], 0, qmask);
    try { partitionQueryInner(mask, it, test); } finally { for (var c2 = 0; c2 < partCallbacks.length; c2++) rt.method(partCallbacks[c2], 1, qmask); }
    return undefined;
  }
  function partitionQueryInner(mask, it, test) {
    var list = partitionEntities();
    for (var k = 0; k < list.length; k++) {
      var e = list[k];
      if (partHidden.size && partHidden.has(e.unk)) continue;
      if (!((mask & 16) || ((mask & 1024) && server.pushable !== false) || ((mask & 1) && e.isSolid) || ((mask & 2) && e.trigger))) continue; // server.pushable = false: tests
      if (!test(e)) continue;
      if ((rt.method(it, 0, e.unk) | 0) === 1) break;
    }
    return undefined;
  }
  function spatialPartition() {
    var esp = function () { return regs.esp.value >>> 0; }, a = function (n) { return rt.r32(esp() + 8 + n * 4); };
    var impl = {};
    for (var k = 0; k < 32; k++) impl[k] = function () { return 0; };
    impl[0] = impl[1] = function () { var h = partFree.length ? partFree.pop() : partHandles.length; if (h >= 0xffff) return 0xffff; partHandles[h] = a(0) >>> 0; server.partHandles = partHandles.length; return h; };
    impl[2] = function () { var h = a(0) & 0xffff; if (h && h < partHandles.length && partHandles[h] !== null) { partHidden.delete(partHandles[h]); partHandles[h] = null; partFree.push(h); } return 0; };
    impl[10] = function () { var cb = a(0) >>> 0; if (cb && partCallbacks.indexOf(cb) < 0) partCallbacks.push(cb); return 0; };
    impl[11] = function () { var k = partCallbacks.indexOf(a(0) >>> 0); if (k >= 0) partCallbacks.splice(k, 1); return 0; };
    impl[8] = function () { var h = a(0) & 0xffff, u = partHandles[h]; if (u) partHidden.add(u); return h; };
    impl[9] = function () { var h = a(0) & 0xffff, u = partHandles[h]; if (u) partHidden.delete(u); return 0; };
    impl[12] = function () { var mn = vecAt(a(1)), mx = vecAt(a(2)); return partitionQuery(a(0), a(4), function (e) { for (var q = 0; q < 3; q++) if (e.maxs[q] < mn[q] || e.mins[q] > mx[q]) return false; return true; }); };
    impl[13] = function () { var c = vecAt(a(1)), r = rt.dv.getFloat32(esp() + 8 + 8, true); return partitionQuery(a(0), a(4), function (e) { var d2 = 0; for (var q = 0; q < 3; q++) { var v = c[q] < e.mins[q] ? e.mins[q] - c[q] : c[q] > e.maxs[q] ? c[q] - e.maxs[q] : 0; d2 += v * v; } return d2 <= r * r; }); };
    impl[14] = function () { var ray = a(1); return partitionQuery(a(0), a(3), function (e) { return !!rayBox(ray, e.mins, e.maxs); }); };
    impl[15] = function () { var pt = vecAt(a(1)); return partitionQuery(a(0), a(3), function (e) { for (var q = 0; q < 3; q++) if (pt[q] < e.mins[q] || pt[q] > e.maxs[q]) return false; return true; }); };
    return rt.iface('SpatialPartition001', impl);
  }
  // A ray against one entity's collision model (native trace op 4, lifted_client.cpp): ICollideable GetCollisionModel 7,
  // GetCollisionOrigin 8, GetCollisionAngles 9. The result lands in clipTrace; returns 1 hit, 0 miss, -1 no such model (use the box).
  var clipArgs = 0, clipTrace = 0;
  function clipToEntity(ray, mask, b) {
    if (!clipArgs) { clipArgs = rt.malloc(48); clipTrace = rt.malloc(128); }
    var model = rt.method(b.coll, 7) >>> 0, org = rt.method(b.coll, 8) >>> 0, ang = rt.method(b.coll, 9) >>> 0;
    if (!model || !org || !ang) return -1;
    rt.w32(clipArgs, ray); rt.w32(clipArgs + 4, model);
    for (var k = 0; k < 3; k++) { rt.w32(clipArgs + 8 + k * 4, rt.r32(org + k * 4)); rt.w32(clipArgs + 20 + k * 4, rt.r32(ang + k * 4)); }
    rt.w32(clipArgs + 32, b.solid);
    rt.w32(clipArgs + 36, boneSolid(b.unk));
    rt.u8.fill(0, clipTrace, clipTrace + 128);
    return worldTrace(4, clipArgs, mask, clipTrace);
  }
  // A phys_bone_follower is one convex piece of its parent's model (the arrival elevators, the ride's container): its collision model is the
  // whole model, so only its own solid (CBoneFollower m_solidIndex) may be traced at the bone's transform. Traced whole, the elevator's
  // walls sat inside the player at the bottom of sp_a1_intro2's arrival elevator and the desktop replay walked out while the web player
  // stayed stuck. -1 for every other entity. Offsets from server.so's datamaps: CBaseEntity m_iClassname 104, CBoneFollower m_solidIndex 888.
  var boneFollowerVt = 0;
  function boneSolid(ent) {
    if (!ent) return -1;
    var vt = rt.r32(ent) >>> 0;
    if (!boneFollowerVt) {
      if (rt.cstr(rt.r32(ent + 104) >>> 0) !== 'phys_bone_follower') return -1;
      boneFollowerVt = vt;
    }
    return vt === boneFollowerVt ? rt.r32(ent + 888) | 0 : -1;
  }
  // ClipRayToEntity / ClipRayToCollideable through the real collision model when there is one (brush or VPhysics): true when handled
  function clipCollideable(ray, mask, coll, tr, ent) {
    var solid = rt.method(coll, 11) | 0;
    if (solid !== 1 && solid !== 6) return false;
    var clip = clipToEntity(ray, mask, { coll: coll, solid: solid, unk: ent });
    if (clip === -1) return false;
    if (clip) { rt.u8.copyWithin(tr, clipTrace, clipTrace + 76); rt.w32(tr + 76, ent); }
    return true;
  }
  // Swept box against a box: fraction of entry and the hit axis, or null. Inside at the start is a hit at 0.
  function rayBox(ray, mins, maxs) {
    var s = vecAt(ray), d = vecAt(ray + 16), e = vecAt(ray + 48), t0 = 0, t1 = 1, axis = -1, sign = 0;
    for (var k = 0; k < 3; k++) {
      var lo = mins[k] - e[k], hi = maxs[k] + e[k];
      if (Math.abs(d[k]) < 1e-7) { if (s[k] < lo || s[k] > hi) return null; continue; }
      var a = (lo - s[k]) / d[k], b = (hi - s[k]) / d[k], near = d[k] > 0 ? a : b, far = d[k] > 0 ? b : a;
      if (near > t0) { t0 = near; axis = k; sign = d[k] > 0 ? -1 : 1; }
      if (far < t1) t1 = far;
      if (t0 > t1) return null;
    }
    return { frac: t0, axis: axis, sign: sign };
  }
  function clearTrace(ray, tr) {
    rt.u8.fill(0, tr, tr + 84);
    var s = vecAt(ray), off = vecAt(ray + 32), d = vecAt(ray + 16), start = [s[0] + off[0], s[1] + off[1], s[2] + off[2]];
    putVec(tr, start); putVec(tr + 12, [start[0] + d[0], start[1] + d[1], start[2] + d[2]]); rt.dv.setFloat32(tr + 44, 1, true);
  }
  function hitEntity(ray, tr, hit, ent) {
    if (hit.frac >= rt.dv.getFloat32(tr + 44, true)) return false;
    var s = vecAt(ray), off = vecAt(ray + 32), d = vecAt(ray + 16), f = Math.max(0, hit.frac - 1e-4), end = [0, 0, 0], n = [0, 0, 0];
    for (var k = 0; k < 3; k++) end[k] = s[k] + off[k] + d[k] * f;
    if (hit.axis >= 0) n[hit.axis] = hit.sign;
    rt.dv.setFloat32(tr + 44, f, true); putVec(tr + 12, end); putVec(tr + 24, n);
    rt.dv.setFloat32(tr + 36, n[0] * end[0] + n[1] * end[1] + n[2] * end[2], true);
    rt.w32(tr + 48, CONTENTS_SOLID); rt.u8[tr + 54] = hit.frac === 0 && hit.axis < 0 ? 1 : 0; rt.u8[tr + 55] = hit.frac === 0 ? 1 : 0;
    rt.w32(tr + 76, ent);
    return true;
  }
  // TraceRay: the world through the fork, then the lifted server's solid entities the filter lets through
  function traceRay(ray, mask, filter, tr) {
    var old = globalThis.__oldRay ? [rt.u8[ray + 68], rt.u8[ray + 69]] : null; // tests: the rays as the fork read them before the conversion
    if (old) { rt.u8[ray + 68] = 0; rt.u8[ray + 69] = 0; }
    traceRayInner(ray, mask, filter, tr);
    if (old) { rt.u8[ray + 68] = old[0]; rt.u8[ray + 69] = old[1]; }
    if (globalThis.__traceLog) globalThis.__traceLog.push({ op: 'ray', start: vecAt(ray), delta: vecAt(ray + 16), ext: vecAt(ray + 48), mask: mask, frac: rt.dv.getFloat32(tr + 44, true), solid: rt.u8[tr + 55], ent: rt.r32(tr + 76), surf: rt.r32(tr + 64), type: filter ? rt.method(filter, 1) | 0 : -1, end: vecAt(tr + 12), normal: vecAt(tr + 24), all: rt.u8[tr + 54], ret: (rt.r32(regs.esp.value >>> 0) - lo).toString(16) });
  }
  function traceRayInner(ray, mask, filter, tr) {
    var type = filter ? rt.method(filter, 1) | 0 : 0;
    server.traces = (server.traces || 0) + 1;
    if (type === TRACE_ENTITIES_ONLY) clearTrace(ray, tr);
    else rt.w32(tr + 76, worldTrace(0, ray, mask, tr) ? worldEntity() : 0);
    if (type === TRACE_WORLD_ONLY) return;
    entityBoxes().forEach(function (b) {
      if (b.flags & (FSOLID_NOT_SOLID | FSOLID_TRIGGER)) return;
      if (partHidden.size && partHidden.has(b.unk)) return;
      if (traceSkip && (rt.method(b.unk, 6) >>> 0) === traceSkip) return;
      var hit = rayBox(ray, b.mins, b.maxs);
      if (!hit || hit.frac >= rt.dv.getFloat32(tr + 44, true)) return;
      if (filter && !(rt.method(filter, 0, b.unk, mask) & 0xff)) return;
      // Brush (SOLID_BSP) and VPhysics entities: their real collision model through the engine (trace op 4), not their box. Boxes made
      // a portal's emitter frame a solid block, so the fixed portals "couldn't fit" on their walls.
      if (b.solid === 1 || b.solid === 6) {
        var clip = clipToEntity(ray, mask, b);
        if (clip !== -1) {
          if (!clip || rt.dv.getFloat32(clipTrace + 44, true) >= rt.dv.getFloat32(tr + 44, true)) return;
          rt.u8.copyWithin(tr, clipTrace, clipTrace + 76); // everything before m_pEnt
          rt.w32(tr + 76, rt.method(b.unk, 6) >>> 0);
          return;
        }
      }
      hitEntity(ray, tr, hit, rt.method(b.unk, 6) >>> 0);
    });
  }
  // Test hook: with globalThis.__traceLog set, every slot call of an interface is recorded
  function logSlots(name, slots) {
    Object.keys(slots).forEach(function (k) {
      var f = slots[k];
      slots[k] = function () { if (globalThis.__traceLog) globalThis.__traceLog.push({ op: name + ':' + k }); return f.apply(this, arguments); };
    });
    return rt.iface(name, slots);
  }
  // Two Vectors as six floats for the native trace ops, and a pair of ints for their outputs
  var boxBuf = 0, intBuf = 0;
  function boxArgs(mins, maxs) { if (!boxBuf) boxBuf = rt.malloc(24); rt.u8.copyWithin(boxBuf, mins, mins + 12); rt.u8.copyWithin(boxBuf + 12, maxs, maxs + 12); return boxBuf; }
  function scratchInt() { if (!intBuf) intBuf = rt.malloc(8); rt.w32(intBuf, 0); rt.w32(intBuf + 4, 0); return intBuf; }
  // CBrushQuery's release function (its destructor calls it with the query): frees the brush list the page allocated
  var releaseStub = 0;
  function releaseBrushQuery() {
    if (!releaseStub) releaseStub = rt.stub('CBrushQuery release', function () { var q = rt.r32((regs.esp.value >>> 0) + 4); if (q && rt.r32(q + 16)) rt.free(rt.r32(q + 16)); if (q) { rt.w32(q, 0); rt.w32(q + 4, 0); rt.w32(q + 16, 0); } return undefined; });
    return releaseStub;
  }
  function engineTrace() {
    var buildRay = function (coll, start, end) { // Ray_t::Init(start, end, mins, maxs) for a collideable's OBB
      var r = rt.malloc(80), mn = vecAt(rt.method(coll, 1) >>> 0), mx = vecAt(rt.method(coll, 2) >>> 0), a = vecAt(start), b = vecAt(end), c = [0, 0, 0], ext = [0, 0, 0], d = [0, 0, 0];
      for (var k = 0; k < 3; k++) { c[k] = (mn[k] + mx[k]) / 2; ext[k] = (mx[k] - mn[k]) / 2; d[k] = b[k] - a[k]; }
      rt.u8.fill(0, r, r + 80);
      putVec(r, [a[0] + c[0], a[1] + c[1], a[2] + c[2]]); putVec(r + 16, d); putVec(r + 32, [-c[0], -c[1], -c[2]]); putVec(r + 48, ext);
      rt.w32(r + 64, 0); rt.u8[r + 68] = ext[0] * ext[0] + ext[1] * ext[1] + ext[2] * ext[2] < 1e-6 ? 1 : 0; rt.u8[r + 69] = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] !== 0 ? 1 : 0;
      return r;
    };
    var enumerate = function (test, triggers, enumerator) {
      var list = entityBoxes();
      for (var i = 0; i < list.length; i++) {
        if (!triggers && (list[i].flags & FSOLID_TRIGGER)) continue;
        if (partHidden.size && partHidden.has(list[i].unk)) continue;
        if (!test(list[i])) continue;
        if (globalThis.__traceLog) globalThis.__traceLog.push({ op: 'enum', ent: list[i].unk, solid: list[i].solid, flags: list[i].flags, mins: list[i].mins, maxs: list[i].maxs });
        if (!(rt.method(enumerator, 0, list[i].unk) & 0xff)) return;
      }
    };
    var none = function () { return 0; };
    return logSlots('EngineTraceServer004', {
      0: function () { var pp = argAt(2); if (pp) rt.w32(pp, 0); return worldTrace(1, argAt(0), 0, 0); },
      1: function () { return worldTrace(1, argAt(0), 0, 0); },
      2: function () { var b = collideBounds(argAt(0)), p = vecAt(argAt(1)); for (var k = 0; k < 3; k++) if (p[k] < b.mins[k] || p[k] > b.maxs[k]) return 0; return CONTENTS_SOLID; },
      3: function () {
        var ray = argAt(0), mask = argAt(1), h = argAt(2), tr = argAt(3);
        if (edicts && h === rt.r32(edicts + 12)) { rt.w32(tr + 76, worldTrace(0, ray, mask, tr) ? worldEntity() : 0); return undefined; }
        clearTrace(ray, tr);
        var coll = h ? rt.method(h, 4) >>> 0 : 0;
        if (coll && clipCollideable(ray, mask, coll, tr, rt.method(h, 6) >>> 0)) return undefined;
        var hit = coll ? rayBox(ray, collideBounds(coll).mins, collideBounds(coll).maxs) : null;
        if (hit) hitEntity(ray, tr, hit, rt.method(h, 6) >>> 0);
        return undefined;
      },
      4: function () {
        var ray = argAt(0), coll = argAt(2), tr = argAt(3), b = coll ? collideBounds(coll) : null;
        clearTrace(ray, tr);
        if (coll && clipCollideable(ray, argAt(1), coll, tr, 0)) return undefined;
        var hit = b ? rayBox(ray, b.mins, b.maxs) : null;
        if (hit) hitEntity(ray, tr, hit, 0);
        return undefined;
      },
      5: function () { traceRay(argAt(0), argAt(1), argAt(2), argAt(3)); return undefined; },
      6: none, 7: none,
      8: function () { traceRay(argAt(0), argAt(2), argAt(3), argAt(4)); return undefined; },
      9: function () { var r = buildRay(argAt(0), argAt(1), argAt(2)); traceRay(r, argAt(4), argAt(5), argAt(6)); rt.free(r); return undefined; },
      10: function () { var ray = argAt(0); enumerate(function (b) { return !!rayBox(ray, b.mins, b.maxs); }, argAt(1) & 0xff, argAt(2)); return undefined; },
      11: function () { var mn = vecAt(argAt(0)), mx = vecAt(argAt(1)); enumerate(function (b) { for (var k = 0; k < 3; k++) if (b.maxs[k] < mn[k] || b.mins[k] > mx[k]) return false; return true; }, true, argAt(2)); return undefined; },
      12: function () { var h = argAt(0); return h ? rt.method(h, 4) >>> 0 : 0; },
      // The portal simulator copies the world's brushes and displacements around each portal into its own collision (native trace ops
      // 5-7). As stubs its copy was empty: a player in a portal's environment had no floor there and sank into the real one, stuck.
      // server.so has CS:GO's forms of these: GetBrushesInAABB(mins, maxs, CBrushQuery &, mask, cmodelIndex), CBrushQuery being
      // {count, int *brushes, max brush sides, release function, data}; GetBrushInfo(brush, int &contents, BrushSideInfo_t *out, max)
      // returning the side count, or minus it when the array is too small (24-byte sides). The private SDK's forms (CUtlVectors, a
      // bool) had the guest write a plane to address 0.
      13: none,
      14: function () {
        var box = boxArgs(argAt(0), argAt(1)), q = argAt(2), out = scratchInt(), p = worldTrace(5, box, argAt(3), out) >>> 0, n = rt.r32(out) | 0;
        if (!q) return undefined;
        var mem = n ? rt.malloc(n * 4) >>> 0 : 0;
        if (n) rt.u8.copyWithin(mem, p, p + n * 4);
        rt.w32(q, n); rt.w32(q + 4, mem); rt.w32(q + 8, rt.r32(out + 4)); rt.w32(q + 12, n ? releaseBrushQuery() : 0); rt.w32(q + 16, mem);
        if (globalThis.__brushLog) globalThis.__brushLog.push({ op: 'inAABB', mins: box ? vecAt(argAt(0)) : 0, maxs: vecAt(argAt(1)), mask: argAt(3) >>> 0, model: argAt(4) | 0, brushes: Array.from({ length: Math.min(n, 64) }, function (_, k) { return rt.r32(mem + k * 4) | 0; }) }); // tests
        return undefined;
      },
      15: function () { return worldTrace(7, boxArgs(argAt(0), argAt(1)), 0, 0) >>> 0; },
      16: none, 17: none,
      18: function () {
        var out = scratchInt(), p = worldTrace(6, argAt(0), 0, out) >>> 0, dst = argAt(2), n = rt.r32(out + 4) | 0;
        if (!p) return 0;
        if (argAt(1)) rt.w32(argAt(1), rt.r32(out));
        if (globalThis.__brushLog) globalThis.__brushLog.push({ op: 'info', brush: argAt(0) | 0, n: n, contents: rt.r32(out) >>> 0, room: argAt(3) | 0, planes: Array.from({ length: Math.min(n, 12) }, function (_, k) { return [0, 4, 8, 12].map(function (o) { return +rt.dv.getFloat32(p + k * 24 + o, true).toFixed(2); }); }) }); // tests
        if (!dst || (argAt(3) | 0) < n) return -n; // too small an array: minus the sides it needs (the guest sizes its buffer this way)
        rt.u8.copyWithin(dst, p, p + n * 24);
        return n;
      },
      19: function () { return worldTrace(2, argAt(0), 0, 0); },
      20: function () { return worldTrace(3, argAt(0), 0, 0); },
      21: function () { return rt.iface('TraceListData'); }, 22: none, 23: none, 24: none, 25: none,
    });
  }
  // VScript: IScriptVM on open-source Squirrel 3 (recon/squirrel, MIT) through bridge/p2sq.cpp, linked into the page (br_sq_* exports), as
  // the node harness did. Game bindings stay in server.so: a Squirrel call converts arguments to ScriptVariant_t and calls the guest's
  // binding through Module.p2bind. Valve's prelude (printl and friends) is read from the player's own bin/linux32/vscript.so. Squirrel 2.2
  // syntax is rewritten for 3.x (delegate, vargc, vargv). GCC slots from the private SDK's IScriptVM (41, no destructor pair).
  // RandomInt and RandomFloat are vscript.so's own natives (inclusive bounds, as Valve's RandomInt): the elevator video script
  // (videos/video_splitter.nut StartVideo) stopped at its first RandomInt, so no elevator screen ever came on
  var SQ_PRELUDE_HEAD = '\nfunction developer() { return 0; }\n' +
    'function RandomInt(lo, hi) { lo = lo.tointeger(); hi = hi.tointeger(); if (hi <= lo) return lo; return lo + rand() % (hi - lo + 1); }\n' +
    'function RandomFloat(lo, hi) { return lo.tofloat() + (hi.tofloat() - lo.tofloat()) * rand().tofloat() / RAND_MAX; }\n' +
    'class Vector {\n  x = 0.0; y = 0.0; z = 0.0;\n' +
    '  constructor(a = 0.0, b = 0.0, c = 0.0) { x = a.tofloat(); y = b.tofloat(); z = c.tofloat(); }\n' +
    '  function Length() { return sqrt(x * x + y * y + z * z); }\n  function LengthSqr() { return x * x + y * y + z * z; }\n' +
    '  function Length2D() { return sqrt(x * x + y * y); }\n  function Length2DSqr() { return x * x + y * y; }\n' +
    '  function Dot(o) { return x * o.x + y * o.y + z * o.z; }\n' +
    '  function Cross(o) { return Vector(y * o.z - z * o.y, z * o.x - x * o.z, x * o.y - y * o.x); }\n' +
    '  function Norm() { local l = Length(); if (l > 0) { x /= l; y /= l; z /= l; } return l; }\n' +
    '  function ToKVString() { return x + " " + y + " " + z; }\n  function _add(o) { return Vector(x + o.x, y + o.y, z + o.z); }\n' +
    '  function _sub(o) { return Vector(x - o.x, y - o.y, z - o.z); }\n  function _mul(k) { return Vector(x * k, y * k, z * k); }\n' +
    '  function _tostring() { return "(vector : (" + x + ", " + y + ", " + z + "))"; }\n}\n';
  function sqPrelude() {
    var x = new XMLHttpRequest(); x.open('GET', '/p2/bin/linux32/vscript.so', false); x.overrideMimeType('text/plain; charset=x-user-defined'); x.send();
    var t = x.status === 200 ? x.responseText : '', i = t.indexOf('function printl'), body = '';
    if (i >= 0) { var st = t.lastIndexOf('\0', i) + 1, en = t.indexOf('\0', i); body = t.slice(st, en); }
    return SQ_PRELUDE_HEAD + body;
  }
  var sq2to3 = function (t) { return t.replace(/\bdelegate\s+([^:\n;]+?)\s*:\s*([^\n;]+)/g, '($2).setdelegate($1)').replace(/\bvargc\b/g, 'vargv.len()').replace(/\bvargv\s*\(([^)]*)\)/g, 'vargv[$1]').replace(/\(([^()]*?)\.\.\.\s*\)/g, '($1...)'); };
  var sqReady = false, sqKey = 1, sq = { compiled: 0, runs: 0, calls: 0, binds: 0, funcs: 0, classes: 0, errors: 0, printed: 0, log: [] };
  // Native strings for the Squirrel side, in the same memory as the guest's. One byte per character: script text and the prelude are Latin-1.
  function nstr(text) { var p = rt.malloc(text.length + 1); for (var k = 0; k < text.length; k++) rt.u8[p + k] = text.charCodeAt(k) & 255; rt.u8[p + text.length] = 0; return p; }
  function compileSq(src, name) {
    var text = sq2to3(rt.cstr(src)), p = nstr(text), r = Module._br_sq_compile(p, name) >>> 0;
    sq.compiled++; if (!r) { sq.errors++; (sq.failed = sq.failed || []).push(name ? rt.cstr(name) : 'script'); }
    return r;
  }
  function makeScriptVM() {
    server.sq = sq; // tests: compile, run and call counts, failed scripts, printed lines
    Module.p2print = function (t) { sq.printed++; sq.log.push(t); if (sq.log.length > 60) sq.log.shift(); };
    Module.p2bind = function (pfn, fn, ctx, a, n, ret) { sq.binds++; return rt.call(pfn >>> 0, fn >>> 0, ctx >>> 0, a >>> 0, n, ret >>> 0) & 0xff; };
    if (!sqReady) { var text = sq2to3(sqPrelude()); sq.prelude = Module._br_sq_init(31, nstr(text)) ? 'ok' : 'FAILED'; sqReady = true; }
    server.vscript = sq;
    var B = Module, ok = function () { return 1; }, none = function () { return 0; }, nothing = function () { return undefined; };
    return rt.iface('IScriptVM', {
      0: ok, 1: nothing, 2: none, 3: nothing, 4: function () { return 2; }, 5: function () { return rt.strAlloc('squirrel'); }, 6: nothing, 7: ok,
      8: function () { var c = compileSq(argAt(0), 0); if (!c) return -1; var r = B._br_sq_run(c, 0); B._br_sq_release(c); sq.runs++; if (!r) sq.errors++; return r ? 0 : -1; },
      9: function () { return compileSq(argAt(0), argAt(1)); },
      10: function () { B._br_sq_release(argAt(0)); return undefined; },
      11: function () { sq.runs++; var r = B._br_sq_run(argAt(0), argAt(1)); if (!r) sq.errors++; return r ? 0 : -1; },
      12: function () { sq.runs++; var r = B._br_sq_run(argAt(0), 0); if (!r) sq.errors++; return r ? 0 : -1; },
      13: function () { return B._br_sq_scope(argAt(0), argAt(1)) >>> 0; },
      14: function () { B._br_sq_release(argAt(0)); return undefined; },
      15: function () { return B._br_sq_lookup(argAt(0), argAt(1)) >>> 0; },
      16: function () { B._br_sq_release(argAt(0)); return undefined; },
      17: function () { sq.calls++; var r = B._br_sq_call(argAt(0), argAt(4), argAt(1), argAt(2), argAt(3)); if (r) sq.errors++; return r ? -1 : 0; },
      18: function () { sq.funcs++; var bd = argAt(0) >>> 0; (sq.funcTypes = sq.funcTypes || {})[rt.cstr(rt.r32(bd))] = [rt.r32(bd + 12)].concat(Array.from({ length: rt.r32(bd + 28) }, function (x, k) { return rt.r32(rt.r32(bd + 16) + k * 4); })); B._br_sq_regfunc(bd); return undefined; }, // tests: sq.funcTypes = {name: [return type, parameter types]}
      19: function () { sq.classes++; return B._br_sq_regclass(argAt(0)); },
      20: function () { return B._br_sq_instance(argAt(0), argAt(1)) >>> 0; },
      21: nothing,
      22: function () { B._br_sq_clear_instance(argAt(0)); B._br_sq_release(argAt(0)); return undefined; },
      23: function () { return B._br_sq_instance_value(argAt(0), argAt(1)) >>> 0; },
      24: function () { var str = rt.cstr(argAt(0)) + '_' + (sqKey++).toString(16), buf = argAt(1), n = Math.min(str.length, argAt(2) - 1); for (var k = 0; k < n; k++) rt.u8[buf + k] = str.charCodeAt(k); rt.u8[buf + n] = 0; return 1; },
      25: function () { return B._br_sq_exists(argAt(0), argAt(1)); },
      26: function () { B._br_sq_setstring(argAt(0), argAt(1), argAt(2)); return 1; },
      27: function () { B._br_sq_setvalue(argAt(0), argAt(1), argAt(2)); return 1; },
      28: function () { var p = argAt(0), t = B._br_sq_newtable(); rt.w32(p, t); rt.dv.setInt16(p + 4, 33, true); rt.dv.setInt16(p + 6, 0, true); return undefined; },
      29: function () { return B._br_sq_tablecount(argAt(0)); },
      30: function () { return -1; }, // GetKeyValue: no iteration yet
      31: function () { return B._br_sq_getvalue(argAt(0), argAt(1), argAt(2)); },
      32: function () { var p = argAt(0); if (rt.dv.getInt16(p + 4, true) === 33) B._br_sq_release(rt.r32(p)); rt.w32(p, 0); rt.dv.setInt16(p + 4, 0, true); return undefined; },
      33: function () { return B._br_sq_clear(argAt(0), argAt(1)); },
      34: nothing, 35: nothing, 36: nothing, 37: nothing, 38: nothing, 39: nothing,
      40: function () { sq.log.push('RaiseException ' + (argAt(0) ? rt.cstr(argAt(0)) : '')); return undefined; },
    });
  }
  // IScriptManager: IAppSystem 0-7 (Connect 0 and Init 3 succeed), CreateVM 8, DestroyVM 9
  function scriptManager() {
    var vm = 0;
    return rt.iface('VScriptManager009', { 0: function () { return 1; }, 2: function () { return 0; }, 3: function () { return 1; },
      8: function () { if (!vm) vm = makeScriptVM(); return vm; }, 9: function () { return undefined; } });
  }
  // SetCollisionEventHandler has a native stand-in (Module.p2physicsBridge) unless the page asks for the old dropped handler (?nocollisionevents)
  var NO_COLLISION_EVENTS = typeof location !== 'undefined' && /[?&]nocollisionevents\b/.test(location.search);
  var CALLBACK_SLOTS = NO_COLLISION_EVENTS ? /^(SetCollisionEventHandler|SetObjectEventHandler|SetConstraintEventHandler|SetDebugOverlay|TraceRay|SweepCollideable)$/ : /^(SetObjectEventHandler|SetConstraintEventHandler|SetDebugOverlay|TraceRay|SweepCollideable)$/;
  // A lifted wasm-function[k] in a stack trace, as a server.so offset: the lookup table holds k - 5 at each function's start (as fnAt in client_lift.js)
  function serverFnAt(k) { var L = serverLookup; if (!L) return '?'; for (var i = 0; i < L.size; i++) if (rt.r32(L.at + i * 4) === k - 5) return (L.lo + i - L.base).toString(16); return '?'; }
  // The default of 10 frames ends inside the protobuf code; the game code that started it is further out
  if (typeof location !== 'undefined' && /[?&]serverwatch\b/.test(location.search)) Error.stackTraceLimit = 60;
  function serverStack(err) { var out = []; String(err && err.stack || '').replace(/wasm-function\[(\d+)\]/g, function (x, k) { if (out.length < 25 && +k > 5) out.push(serverFnAt(+k)); }); return out.join(' < '); }
  // The guest frames that throw are dropped and counted, as with the client's GameUI frames; 100 in a row stop the lifted server's frames.
  function guestStep(label, fn) {
    var sp = regs.esp.value, ftop = regs.ftop.value, ebx = regs.ebx && regs.ebx.value;
    try { var v = fn(); server.failStreak = 0; return v; }
    catch (err) {
      // Before esp goes back: the last lifted function entered (?serverwatch's entry word) and the return addresses still on the guest stack
      var where = '';
      if ((server.failures || 0) < 3) {
        try {
          var b = server.imageBase, fe = server.entryWord ? (rt.r32(server.entryWord) - b).toString(16) : '?', ra = [], at = regs.esp.value >>> 0;
          for (var q = 0; q < 0x3000 && ra.length < 20; q += 4) { var v = (rt.r32(at + q) - b) >>> 0; if (v >= 0x380000 && v < 0xd00000) ra.push(v.toString(16)); }
          where = ' entered ' + fe + ' stack ' + ra.join(' ');
          // Native frames (the fork's libraries) carry their names in the JS stack
          var named = String(err && err.stack || '').split('\n').filter(function (l) { return /\.so\.|::/.test(l); }).slice(0, 8).map(function (l) { return l.trim().replace(/^at /, '').replace(/ \(wasm:.*$/, ''); });
          if (named.length) where += ' native: ' + named.join(' < ');
        } catch (ignored) {}
      }
      regs.esp.value = sp; regs.ftop.value = ftop;
      server.failStreak = (server.failStreak || 0) + 1; server.failures = (server.failures || 0) + 1;
      if (server.failures <= 3 && Module.ivpMindistPair) server.mindistPair = mindistPair();
      if (server.failures <= 3) (server.frameErrors = server.frameErrors || []).push(label + ' tick ' + (server.ticks || 0) + ': ' + String(err && err.message || err).slice(0, 300) + ' in ' + serverStack(err) + where + ' ring=' + server.ring.slice(-6).join(' | '));
      return 0;
    }
  }
  // The engine's ServerActivate: the lifted server's own edict list, then its frames start.
  // The engine's LevelShutdown (sv_plugin.cpp): IServerGameDLL::LevelShutdown, slot 6 in Portal 2's order. The server deletes its entities and,
  // in CPhysicsHook::LevelShutdownPostEntity, its physics environment. Then the edicts start over as the engine's do for the next level.
  function serverShutdown() {
    if (!rt) return 0; // never started (?game=portal runs the fork's own game)
    if (server.level !== 'done' || !server.levelInit) return;
    server.state = 'shutdown'; watchFrom = performance.now(); server.shutdownCalls = {};
    guestStep('LevelShutdown', function () { rt.method(server.dll, 6); });
    console.log('[server.so] LevelShutdown calls ' + JSON.stringify(server.shutdownCalls));
    watchFrom = 0; server.state = 'done';
    server.activated = false; server.levelInit = 0; server.level = 'shutdown'; server.levels = (server.levels || 0) + 1;
    if (edicts) { rt.u8.fill(0, edicts, edicts + EDICT_SIZE * MAX_EDICTS); rt.u8.fill(0, accessors, accessors + MAX_EDICTS * 4); }
    nextEdict = 2; worldMade = false; server.edicts = 0;
  }
  function serverActivate(clientMax) {
    if (!rt) return 0; // never started (?game=portal runs the fork's own game)
    if (server.level !== 'done' || !server.levelInit || server.activated) return;
    server.state = 'activate'; watchFrom = performance.now();
    guestStep('ServerActivate', function () { rt.method(server.dll, 3, edicts, nextEdict, clientMax); server.activated = true; });
    watchFrom = 0; server.state = 'done';
    syncEdicts();
  }
  // The page's edicts onto the engine's (native 33, lifted_server.cpp), so the engine networks the lifted server's entities
  function syncEdicts() {
    // ?nosync: leave the engine's edicts alone (to compare the lifted server's frames without its entities networked)
    if (!server.classes || !edicts || /[?&]nosync\b/.test(location.search)) return;
    var t = performance.now();
    server.mirrored = Module.wasmTable.get(Module.p2client.natives.syncEdicts)(edicts, server.edicts || 0);
    server.syncMs = (server.syncMs || 0) + performance.now() - t;
  }
  // A guest IServerNetworkable call from the engine's reverse proxy. Failures are counted and answer 0.
  // The pair of physics objects whose mindist the fork's IVP solver was recalculating last (ivp_mindist_minimize.cxx records their
  // CPhysicsObjects): name and game data, with the entity's class from its RTTI
  function mindistPair() {
    var tables = Module.p2tables(), row = function (n) { return tables.IPhysicsObject.filter(function (x) { return x.name === n && x.a.length === 0; })[0]; };
    var call = function (n, p) { return Module.wasmTable.get(Module.p2client.natives.wrappers[row(n).w])(p) >>> 0; };
    return [0, 1].map(function (k) {
      var p = rt.r32((Module.ivpMindistPair >>> 0) + k * 4) >>> 0, out = { obj: p.toString(16) };
      if (!p) return out;
      try { var nm = call('GetName', p); out.name = nm ? rt.cstr(nm) : ''; } catch (e) { out.name = '?' + e; }
      try { var g = call('GetGameData', p); out.entity = g.toString(16); if (g) out.cls = rt.cstr(rt.r32(rt.r32(rt.r32(g) - 4) + 4)); } catch (e) { out.cls = '?' + e; }
      return out;
    });
  }
  // Physics callbacks (motion controllers, the collision solver, collision events) go through the shared bridge below, side 0
  var physics = null;
  function physicsBridge() { return physics || (physics = Module.p2physicsBridge(0, rt, regs, function (c, p) { return server.adapters.proxyFor(c, p); }, server, ''));
  }
  function serverMethod(obj, slot) {
    if (!rt) return 0; // never started (?game=portal runs the fork's own game)
    var sp = regs.esp.value, ftop = regs.ftop.value;
    server.methodCalls = (server.methodCalls || 0) + 1;
    try { return rt.method(obj >>> 0, slot) | 0; }
    catch (err) { regs.esp.value = sp; regs.ftop.value = ftop; server.methodFailures = (server.methodFailures || 0) + 1; if (server.methodFailures <= 3) (server.methodErrors = server.methodErrors || []).push('slot ' + slot + ': ' + String(err && err.message || err).slice(0, 200)); return 0; }
  }
  // GameFrame each server tick, with the fork's time in Portal 2's CGlobalVars: realtime +0, framecount +4, curtime +12, frametime +16,
  // tickcount +24, interval_per_tick +28.
  var noPreClientUpdate = /[?&]nopreclientupdate\b/.test(location.search);
  function serverFrame(simulating, realtime, framecount, curtime, frametime, tickcount, interval) {
    if (!rt) return 0; // never started (?game=portal runs the fork's own game)
    // A LevelInit that waited for the server's startup missed the engine's ServerActivate: activate on the first frame instead, one client
    if (!server.activated && server.level === 'done' && server.levelInit) serverActivate(1);
    if (!server.activated || (server.failStreak || 0) >= 100) return;
    var d = rt.dv, t0 = performance.now();
    d.setFloat32(globals, realtime, true); d.setInt32(globals + 4, framecount, true); d.setFloat32(globals + 12, curtime, true);
    d.setFloat32(globals + 16, frametime, true); d.setInt32(globals + 24, tickcount, true); d.setFloat32(globals + 28, interval, true);
    // ?serverwatch, tick 0 only: the list the physics frame walks after Simulate (server.so 0x8efc68: global 0x12a4114, nodes of {handle, next},
    // handles resolved through the entity list at 0x11b0d9c, 24-byte entries, entity +4, serial +8), with each entity's RTTI class
    if (zeroWatch && !server.ticks) {
      try {
        var lst = rt.r32(lo + 0x12a4114), node = lst ? rt.r32(lst + 4) : 0, ents = rt.r32(lo + 0x11b0d9c), out = [];
        for (var guard = 0; node && guard < 64; guard++, node = rt.r32(node + 4)) {
          var h = rt.r32(node) >>> 0, ent = h === 0xffffffff ? 0 : rt.r32(ents + (h & 0xffff) * 24 + 4), serial = rt.r32(ents + (h & 0xffff) * 24 + 8), cls = '?';
          try { if (ent) cls = rt.cstr(rt.r32(rt.r32(rt.r32(ent) - 4) + 4)); } catch (ignored) {}
          out.push((h & 0xffff) + '/' + (h >>> 16) + (serial === (h >>> 16) ? '' : '(serial ' + serial + ')') + ':' + cls);
        }
        server.tick0List = out;
      } catch (err) { server.tick0List = ['walk failed: ' + err]; }
    }
    server.state = 'gameframe';
    guestStep('GameFrame', function () { rt.method(server.dll, 4, simulating ? 1 : 0); });
    // PreClientUpdate (slot 5), which the engine calls before it sends each frame's snapshots (SV_PreClientUpdate). The fork's engine
    // calls the stand-in DLL's (lifted_server.cpp), which does nothing, so the game systems' PreClientUpdate never ran: CPaintDatabase
    // applies the paint blobs' splats there (server.so 0x9f1a60), and no gel ever stuck to a surface (sp_a4_finale1's white floor).
    // Once per tick here, right after GameFrame. ?nopreclientupdate leaves it out, to compare.
    if (!noPreClientUpdate) guestStep('PreClientUpdate', function () { rt.method(server.dll, 5, simulating ? 1 : 0); });
    server.state = 'done';
    syncEdicts();
    server.ticks = (server.ticks || 0) + 1; server.frameMs = (server.frameMs || 0) + performance.now() - t0;
  }
  // -liftedserver (engine/lifted_server.cpp): the engine's client calls, to the lifted server's ServerGameClients004. slot is the fork's
  // IServerGameClients slot; edicts arrive as indices and become page edicts. Portal 2 inserts ClientFullyConnect (3), ClientVoice (16)
  // and others, so the slots differ: fork -> Portal 2 below. A float result (ProcessUsercmds) is read off the guest's x87 stack.
  var CLIENT_SLOTS = { 0: 0, 1: 1, 2: 2, 3: 4, 4: 5, 5: 6, 6: 7, 7: 8, 8: 9, 9: 10, 11: 12, 12: 13, 13: 14, 15: 17 }; // 11 GetPlayerState
  var CLIENT_EDICT_ARGS = { 1: [0], 2: [0], 3: [0], 4: [0], 5: [0], 7: [0], 8: [0, 1], 9: [0], 11: [0], 12: [0], 13: [0] };
  var gameClients = 0;
  function serverClients(slot, a, b, c, d, e, f, g) {
    if (!rt) return 0; // never started (?game=portal runs the fork's own game)
    if (!(slot in CLIENT_SLOTS) || server.level !== 'done') return 0;
    if (!gameClients) gameClients = rt.call(serverLib.exportsByName.CreateInterface, rt.strAlloc('ServerGameClients004'), 0) >>> 0;
    if (!gameClients) return 0;
    var args = [a, b, c, d, e, f, g];
    edictPool();
    (CLIENT_EDICT_ARGS[slot] || []).forEach(function (k) { args[k] = args[k] < 0 ? 0 : edicts + args[k] * EDICT_SIZE; });
    (server.clientCalls = server.clientCalls || {})[slot] = (server.clientCalls[slot] || 0) + 1;
    // The server's ConCommands live in rt.cvars, not the engine's ICvar, so the engine forwards them (setpos, noclip, ent_fire) as unknown
    // client commands. They are dispatched here as the engine would: ConCommand (vtable
    // 0xe34128, 16 slots) IsCommand 2, Dispatch 15. The fork's CCommand is the same layout (argc 0, argv0 size 4, buffers 8 and 520,
    // argv 1032), so it goes through as it is.
    if (slot === 5 && b) {
      var cmd = rt.cvars.get(rt.cstr(rt.r32(b + 1032)).toLowerCase());
      if (cmd && rt.method(cmd, 2) & 255) {
        // The engine only sets the command client for commands it knows (sv_client.cpp), so it is set here: the client's slot is its edict - 1
        var slotOf = (args[0] - edicts) / EDICT_SIZE - 1;
        // The engine calls a command makes are kept in server.lastCommand (the ring records outside the 'done' state)
        var st = server.state; server.state = 'command'; server.ring = [];
        guestStep('command ' + rt.cstr(rt.r32(b + 1032)), function () {
          rt.method(gameClients, CLIENT_SLOTS[6], slotOf);
          try { rt.method(cmd, 15, b); } finally { rt.method(gameClients, CLIENT_SLOTS[6], -1); server.state = st; }
        });
        server.lastCommand = server.ring.slice();
        server.commands = (server.commands || 0) + 1;
        return 0;
      }
    }
    // ProcessUsercmds: the engine decoded the fork's commands (lifted_server.cpp DecodedCmd, 56 bytes each, newest first); they become
    // Portal 2 CUserCmds (0x60 bytes: vtable 0xd111c0, command_number 4, tick_count 8, viewangles 0xc, forward/side/up 0x18-0x20, buttons
    // 0x24, impulse byte 0x28, weaponselect 0x2c, weaponsubtype 0x30, random_seed 0x34, mousedx/dy 0x38/0x3a, Portal 2's own fields
    // after that left zero) for the player's ProcessUsercmds (CBasePlayer slot 453: cmds, numcmds, totalcmds, dropped, paused), as
    // CServerGameClients::ProcessUsercmds (0x803f50) does after reading. It returns the tick interval.
    if (slot === 9) {
      var playerEnt = args[0] ? rt.r32(args[0] + 12) >>> 0 : 0, src = b >>> 0, num = c | 0, total = d | 0;
      if (!playerEnt || !src || total <= 0 || (f & 255) || /[?&]nousercmds\b/.test(location.search)) return 0; // ?nousercmds: tests
      if (!server.cmdBuf) server.cmdBuf = rt.malloc(64 * 0x60);
      var dst = server.cmdBuf, dv2 = rt.dv;
      rt.u8.fill(0, dst, dst + total * 0x60);
      for (var ci = 0; ci < total; ci++) {
        var s0 = src + ci * 56, d0 = dst + ci * 0x60;
        rt.w32(d0, lo + 0xd111c0);
        for (var w = 0; w < 13; w++) rt.w32(d0 + 4 + w * 4, rt.r32(s0 + w * 4)); // command_number .. random_seed share the order
        rt.u8[d0 + 0x28] = rt.r32(s0 + 36) & 255; // impulse is a byte here
        dv2.setInt16(d0 + 0x38, dv2.getInt16(s0 + 52, true), true); dv2.setInt16(d0 + 0x3a, dv2.getInt16(s0 + 54, true), true);
      }
      // Replay (tools/p2/demo): commands recorded in desktop Portal 2 replace the ones the page made, one for one, newest last; after the
      // batch the player's origin and view angles are logged with the index of the last replayed command, to compare with the demo
      // Each recorded command runs on its own server tick (R.cmds[i].tick, the recording's tick_count, shifted by R.tickShift): the
      // desktop server ran ticks with no command from the player (8 of them right after loading in sp_a1_intro5, while the client
      // finished signing on), and one command per tick put the whole replay that many ticks late. Before the first command's tick the
      // player gets no command either: the arrival elevators start on the player's first command, and with the
      // page's own commands passing they started about 50 ticks before the desktop's, then the recording's idle ticks at the start left
      // the player behind in the shaft. R.lead ticks before it the page's own commands pass (the desktop's player started
      // the ride a little before its first recorded command). On a tick the recording has no command for, the player gets
      // none either (not simulated, as on the desktop); commands for ticks already gone (the page arrived late) are skipped.
      var nowTick = rt.r32(globals + 0x18) | 0, R = Module.p2replay, replayed = 0, idleTick = false;
      var armed = R && R.i < R.cmds.length && (!R.map || R.map === server.map);
      if (armed && R.cmds[0].tick !== undefined) {
        var shift = R.tickShift | 0;
        if (R.i === 0 && nowTick < R.cmds[0].tick + shift) { armed = false; idleTick = nowTick < R.cmds[0].tick + shift - (R.lead | 0); }
        else {
          var from = R.i;
          while (R.i < R.cmds.length - 1 && R.cmds[R.i].tick + shift < nowTick) R.i++;
          if (from === 0) R.skipped = R.i; else R.dropped = (R.dropped || 0) + R.i - from;
          if (R.cmds[R.i].tick + shift > nowTick) { armed = false; idleTick = true; }
        }
      }
      if (armed) { // armed for a map: starts with that map's first commands
        for (var ri = Math.min(num, total) - 1; ri >= 0 && R.i < R.cmds.length; ri--) { // the num new ones (0 is newest); the rest are backups already run
          var rc = R.cmds[R.i++], r0 = dst + ri * 0x60; replayed++;
          for (var rk = 0; rk < 3; rk++) { dv2.setFloat32(r0 + 0xc + rk * 4, rc.angles[rk], true); dv2.setFloat32(r0 + 0x18 + rk * 4, rc.move[rk], true); }
          rt.w32(r0 + 0x24, rc.buttons >>> 0); rt.u8[r0 + 0x28] = rc.impulse & 255; rt.w32(r0 + 0x2c, rc.weapon | 0); rt.w32(r0 + 0x30, rc.subtype | 0);
          dv2.setInt16(r0 + 0x38, rc.mouse[0], true); dv2.setInt16(r0 + 0x3a, rc.mouse[1], true);
          if (rc.tick !== undefined && R.cmds[R.i] && R.cmds[R.i].tick + (R.tickShift | 0) > nowTick) break; // one recorded tick per batch
        }
      }
      if (replayed && R.onCmd) try { R.onCmd(R.i); } catch (e) { R.onCmdError = String(e); } // test probes: called once per replayed batch
      if (idleTick) { R.idleTicks = (R.idleTicks || 0) + 1; return rt.dv.getFloat32(globals + 28, true); }
      // the client's own view follows the replay too (its camera, and anything that reads the client's angles instead of the command's)
      if (replayed && R.cmds[R.i - 1]) { var ra = R.cmds[R.i - 1].angles; resolveGlobalSymbol('LiftedClient_SetViewAngles').sym(ra[0], ra[1], ra[2]); } // cl_main.cpp
      server.usercmds = (server.usercmds || 0) + total;
      var zBefore = R && R.log && replayed ? +dv2.getFloat32(playerEnt + 0x1dc, true).toFixed(2) : 0;
      guestStep('ProcessUsercmds', function () { rt.method(playerEnt, 453, dst, num, total, e | 0, g & 255); });
      if (R && R.log && replayed) {
        var po = function (o) { return +dv2.getFloat32(playerEnt + o, true).toFixed(2); };
        R.log.push([R.i, rt.r32(globals + 0x18) | 0, po(0x1d4), po(0x1d8), po(0x1dc), +dv2.getFloat32(dst + 0xc, true).toFixed(2), +dv2.getFloat32(dst + 0x10, true).toFixed(2), po(372), po(376), po(380), zBefore]); // ..., velocity (m_vecAbsVelocity +372), origin z before the commands ran
      }
      return rt.dv.getFloat32(globals + 28, true);
    }
    var ftop = regs.ftop.value, v = guestStep('client slot ' + slot, function () { return rt.method.apply(null, [gameClients, CLIENT_SLOTS[slot]].concat(args)); });
    if (slot === 9) { // float on the x87 stack, popped here
      var r = regs.ftop.value !== ftop ? rt.dv.getFloat64(server.x87Base + regs.ftop.value * 8, true) : 0;
      regs.ftop.value = ftop;
      return r;
    }
    return v | 0;
  }
  // Each game event the server fires, as {tick, name, keys} (server.gameEventLog, the last 4000), to compare with the events a desktop demo
  // recorded (tools/p2/demo/replay.mjs: player_use / player_drop show what the player held). The events are the fork's native objects:
  // CreateEvent gives one, the Set* calls fill it, FireEvent sends it (FreeEvent drops an unsent one).
  var pendingEvents = new Map();
  function gameEventHook(cls, r, a) {
    if (cls === 'IGameEventManager2' && r.name === 'CreateEvent') { var nm = a[1] ? rt.cstr(a[1] >>> 0) : ''; return { after: function (v) { if (v) pendingEvents.set(v >>> 0, { name: nm, keys: {} }); } }; }
    if (cls === 'IGameEvent' && /^Set(Int|Bool|Float|String)$/.test(r.name)) {
      var ev = pendingEvents.get(a[0] >>> 0);
      if (ev && a[1]) ev.keys[rt.cstr(a[1] >>> 0)] = r.name === 'SetString' ? (a[2] ? rt.cstr(a[2] >>> 0) : '') : r.name === 'SetFloat' ? +(+a[2]).toFixed(3) : a[2] | 0;
    }
    if (cls === 'IGameEventManager2' && (r.name === 'FireEvent' || r.name === 'FreeEvent')) {
      var fired = pendingEvents.get(a[1] >>> 0);
      if (fired && r.name === 'FireEvent') {
        var L = server.gameEventLog = server.gameEventLog || [];
        L.push({ tick: globals ? rt.r32(globals + 0x18) | 0 : 0, name: fired.name, keys: fired.keys });
        if (L.length > 4000) L.shift();
      }
      pendingEvents.delete(a[1] >>> 0);
    }
    return null;
  }
  // Page edicts handed to the fork's IVEngineServer become the fork's edicts of the same index (native 30)
  function forkEdicts(cls, r, a) {
    if (cls !== 'IVEngineServer' || !edicts) return;
    for (var k = 1; k < a.length; k++) {
      var off = (a[k] >>> 0) - edicts;
      if (off >= 0 && off < MAX_EDICTS * EDICT_SIZE && off % EDICT_SIZE === 0) a[k] = Module.wasmTable.get(Module.p2client.natives.edictOf)(off / EDICT_SIZE) >>> 0;
    }
  }
  // Physics object lists come back from the fork's vphysics as native pointers, which the guest would call through their native vtables
  // (the physics frame's GetPosition on an active object faulted at server.so 0x8fae7b): each entry becomes the object's proxy, the same one
  // the guest got when it created the object, so pointer comparisons still hold.
  var objectLists = {};
  // ?serverwatch: physics objects created or moved with a non-finite position or angles, with the object's name and the server.so return
  // addresses on the guest stack (the tick-0 solver fault came from a bone follower at NaN)
  var watchObjHex = typeof location !== 'undefined' && (location.search.match(/[?&]serverwatch=([0-9a-f]+)/) || [])[1];
  function nanTransforms(cls, r, a) {
    if (!zeroWatch || cls.lastIndexOf('IPhysics', 0) !== 0) return; // every check below is ?serverwatch only, on physics calls
    // The door's objects: creation params (objectparams_t: mass 4, inertia 8, damping 12, rotdamping 16, rotInertiaLimit 20, pName 24,
    // volume 32, dragCoefficient 36) and the collide pointer
    if (zeroWatch && cls === 'IPhysicsEnvironment' && /^CreatePolyObject/.test(r.name) && a[5]) {
      var pp = a[5] >>> 0, pn = rt.r32(pp + 24) ? rt.cstr(rt.r32(pp + 24)) : '';
      if (/portal_door/.test(pn) && (server.doorParams = server.doorParams || []).length < 8) {
        var fl = function (o) { return rt.dv.getFloat32(pp + o, true); };
        server.doorParams.push({ call: r.name, name: pn, collide: (a[1] >>> 0).toString(16), mass: fl(4), inertia: fl(8), damping: fl(12), rotdamping: fl(16), rotInertiaLimit: fl(20), volume: fl(32), drag: fl(36), pos: [0, 4, 8].map(function (o) { return rt.dv.getFloat32((a[3] >>> 0) + o, true); }) });
      }
    }
    // ?serverwatch=<hex>: every call on that native physics object (the tick-0 bone follower was 235ddb30 in every run), pointer arguments read
    // as vectors
    var watchObj = watchObjHex;
    if (watchObj && cls === 'IPhysicsObject' && (a[0] >>> 0) === parseInt(watchObj, 16) && (server.objCalls = server.objCalls || []).length < 80) {
      server.objCalls.push((server.ticks || 0) + ' ' + r.name + ' ' + r.a.map(function (t, k) { var v = a[k + 1]; if (t === 'f') return v; if (t === 'i' && (v >>> 0) > 0x100000) { try { return '[' + [0, 4, 8].map(function (o) { return rt.dv.getFloat32((v >>> 0) + o, true).toPrecision(5); }).join(',') + ']'; } catch (e) {} } return String(v >>> 0); }).join(' '));
    }
    // Any non-finite float argument to a physics call
    if (zeroWatch && /^IPhysics/.test(cls) && r.a.some(function (t, k) { return t === 'f' && !isFinite(a[k + 1]); })) {
      server.badFloats = server.badFloats || {};
      var key = cls + '.' + r.name;
      if (!server.badFloats[key]) server.badFloats[key] = { tick: server.ticks || 0, args: a.slice(1).map(function (x) { return typeof x === 'number' && !Number.isInteger(x) ? x : (x >>> 0).toString(16); }), count: 0 };
      server.badFloats[key].count++;
    }
    var at = { CreatePolyObject: [3, 4], CreatePolyObjectStatic: [3, 4], SetPosition: [1, 2], UpdateShadow: [1, 2], Update: [1, 2] }[r.name];
    if (!zeroWatch || !at || !/^IPhysics(Environment|Object|ShadowController)$/.test(cls)) return;
    var bad = at.some(function (k) { var v = a[k] >>> 0; return v && [0, 4, 8].some(function (o) { return !isFinite(rt.dv.getFloat32(v + o, true)); }); });
    if (!bad) return;
    var list = server.nanTransforms = server.nanTransforms || [];
    server.nanCount = (server.nanCount || 0) + 1;
    if (list.length >= 6) return;
    var esp = regs.esp.value >>> 0, rets = [];
    for (var o = 0; o < 0x400 && rets.length < 14; o += 4) { var w = (rt.r32(esp + o) >>> 0) - lo; if (w > 0x100000 && w < 0x1000000) rets.push(w.toString(16)); }
    var vec = function (v) { v >>>= 0; return v ? [0, 4, 8].map(function (o) { return rt.dv.getFloat32(v + o, true); }) : null; };
    var name = '';
    if (cls === 'IPhysicsEnvironment') name = a[5] && rt.r32((a[5] >>> 0) + 24) ? rt.cstr(rt.r32((a[5] >>> 0) + 24)) : '';
    else if (cls === 'IPhysicsObject') { var row = Module.p2tables().IPhysicsObject.filter(function (x) { return x.name === 'GetName'; })[0], nm = Module.wasmTable.get(Module.p2client.natives.wrappers[row.w])(a[0]) >>> 0; name = nm ? rt.cstr(nm) : ''; }
    list.push({ call: cls + '.' + r.name, tick: server.ticks || 0, name: name, pos: vec(a[at[0]]), ang: vec(a[at[1]]), rets: rets.join(' ') });
  }
  function physicsLists(cls, r, a) {
    if (cls !== 'IPhysicsEnvironment' || (r.name !== 'GetActiveObjects' && r.name !== 'GetObjectList')) return;
    server.physEnv = a[0] >>> 0; // tests: the server's native physics environment
    var tables = Module.p2tables(), call = function (name) { var row = tables.IPhysicsEnvironment.filter(function (x) { return x.name === name; })[0]; return Module.wasmTable.get(Module.p2client.natives.wrappers[row.w]); };
    var wrap = function (p) { return server.adapters.proxyFor('IPhysicsObject', p >>> 0); };
    if (r.name === 'GetActiveObjects') {
      var out = a[1] >>> 0;
      return { after: function () { for (var k = call('GetActiveObjectCount')(a[0]) | 0; k-- > 0;) rt.w32(out + k * 4, wrap(rt.r32(out + k * 4))); } };
    }
    // GetObjectList returns its own array: the guest gets a page copy, kept per environment
    var list = call('GetObjectList')(a[0], a[1]) >>> 0, n = a[1] ? rt.r32(a[1] >>> 0) | 0 : 0, mine = objectLists[a[0]];
    if (!mine || mine.size < n) mine = objectLists[a[0]] = { at: rt.malloc(Math.max(n, 64) * 8), size: Math.max(n, 64) * 2 };
    for (var k = 0; k < n; k++) rt.w32(mine.at + k * 4, wrap(rt.r32(list + k * 4)));
    return { skip: true, value: mine.at };
  }
  var paintSlots = null;
  function serverSystems() {
    var natives = Module.p2client.natives, tables = Module.p2tables(), table = Module.wasmTable;
    // The material system as the client has it: real slots with the client's corrections for materialsystem.so's order, and QueryInterface
    // answering its own Portal 2 version name with the proxy (the particle manager checks it). IMaterial and ITexture results cross as proxies.
    var at = function (n) { return rt.r32((regs.esp.value >>> 0) + n); };
    var special = function (cls, r) {
      // A string table's change callback is a guest function the engine would call natively: dropped
      if (cls === 'INetworkStringTable' && r.name === 'SetStringChangedCallback') return function () { var k = cls + '.' + r.name + ' (callback dropped)'; globalThis.softSlots[k] = (globalThis.softSlots[k] || 0) + 1; return undefined; };
      if (cls === 'IMaterialSystem' && r.name === 'QueryInterface') return function () { return rt.cstr(at(8)) === 'VMaterialSystem080' ? at(4) : 0; };
      if (cls === 'IVEngineServer' && edictSlots[r.name]) return edictSlots[r.name];
      // GetTimescale (Portal 2's; the fork has no such call) returns a float on the x87 stack: as a soft stub nothing was pushed, and the
      // player's max speed (scaled by it) read whatever was there, so walking never accelerated. SetTimescale stays soft, so it's 1.
      if (cls === 'IVEngineServer' && r.name === 'GetTimescale') return function () { rt.retF(1); return undefined; };
      // A model the engine can't precache comes back as -1, and the game stops at the next SetModel of it; name it in the log
      if (cls === 'IVEngineServer' && r.name === 'PrecacheModel' && r.w !== undefined) return function () {
        var i = table.get(natives.wrappers[r.w])(natives.engineServer, at(8), at(12)) | 0;
        if (i < 0) console.log('[server.so] PrecacheModel failed: ' + rt.cstr(at(8)));
        return i;
      };
      // Portal 2's solid_t isn't the fork's, so the key parser is the page's (makeKeyParser). Slots 39 and 40 are the two overloads, 41 Destroy.
      if (cls === 'IPhysicsCollision' && r.name === 'VPhysicsKeyParserCreate') return r.slot === 40
        ? function () { var vc = argAt(0); return makeKeyParser(vc ? rt.cstr(rt.r32(vc + 8)) : ''); }
        : function () { return makeKeyParser(argAt(0) ? rt.cstr(argAt(0)) : ''); };
      if (cls === 'IPhysicsCollision' && r.name === 'VPhysicsKeyParserDestroy') return function () { return keyParsers().destroy(argAt(0)); };
      // BuildEntityClusterList(edict, PVSInfo_t *): the fork's reads the bounds through the fork's edict, which has no collideable for the
      // lifted server's entities, so every PVSInfo_t stayed empty and IsInPVS was always false (func_monitor cameras never turned on:
      // Wheatley's monitors were black). The bounds come from the guest's own collideable here (IServerUnknown GetCollideable 4).
      if (cls === 'IVEngineServer' && r.name === 'BuildEntityClusterList') return function () {
        var ed = argAt(0) >>> 0, info = argAt(1) >>> 0, unk = ed ? rt.r32(ed + 12) >>> 0 : 0, coll = unk ? rt.method(unk, 4) >>> 0 : 0;
        if (!info) return undefined;
        if (!coll) { rt.w32(info, 0); rt.w32(info + 4, 0); rt.w32(info + 8, 0); return undefined; }
        if (!traceScratch) traceScratch = rt.malloc(128);
        rt.method(coll, 15, traceScratch, traceScratch + 12);
        resolveGlobalSymbol('LiftedServer_ClusterList').sym(traceScratch, traceScratch + 12, info);
        server.clusterLists = (server.clusterLists || 0) + 1;
        return undefined;
      };
      // World paint: adapters.js Module.p2paint. HasPaintmap reads worldspawn from GetMapEntitiesString (slot 70).
      if (cls === 'IVEngineServer' && /^(HasPaintmap|SpherePaintSurface|SphereTracePaintSurface|RemoveAllPaint|PaintAllSurfaces|RemovePaint)$/.test(r.name)) {
        if (!paintSlots) paintSlots = Module.p2paint(rt, argAt, function () {
          var row = Module.p2tables().IVEngineServer.filter(function (x) { return x.name === 'GetMapEntitiesString'; })[0];
          return table.get(natives.wrappers[row.w])(natives.engineServer);
        });
        return paintSlots[r.name];
      }
      if (cls === 'IVEngineServer' && r.name === 'GetSinglePlayerSharedMemorySpace') return Module.p2spSharedMemory(rt, argAt); // adapters.js
      if (cls === 'IPhysicsCollision' && /^VCollide(Alloc|Free)UserData$/.test(r.name)) return Module.p2vcollideUserData(rt, argAt, r.name === 'VCollideFreeUserData'); // adapters.js
      // GetModelKeyValue(model, CUtlBuffer &): the fork's runs into a native buffer (native 28) and the bytes are appended to the guest's at its
      // put position. CUtlBuffer, from the install's SDK: memory +0, allocation count +4, put +16, max put +28.
      // HasAnimBlockBeenPreloaded(studiohdr, block), Portal 2 only. Answered no, the game posed models from the few frames saved in the .mdl
      // instead of their animation blocks (.ani): Wheatley's hatch in the container ride lay flat under the ceiling instead of hanging open in
      // its hatch, and the ride's other animated parts sat in the wrong poses. The fork's GetAnimBlock loads the block; the answer is whether
      // it is there. ?noanimblocks answers no again, to compare.
      if (cls === 'IVModelInfo' && r.name === 'HasAnimBlockBeenPreloaded' && !/[?&]noanimblocks\b/.test(location.search)) {
        var abRow = tables.IVModelInfo.filter(function (x) { return x.name === 'GetAnimBlock' && x.w !== undefined; })[0];
        return function () { var esp = regs.esp.value >>> 0; return abRow && table.get(natives.wrappers[abRow.w])(rt.r32(rt.r32(esp + 4) + 4), rt.r32(esp + 8), rt.r32(esp + 12)) ? 1 : 0; };
      }
      // GetModelBounds(model, mins, maxs) of a brush model: the fork's loader spreads brush model bounds by a unit on every side (Quake's
      // Mod_LoadSubmodels, modelloader.cpp), Portal 2's doesn't. One unit decided sp_a1_intro7's slanted portal_b_rm4: its edge came
      // within a unit of a func_noportal_volume's top, so on web placement found it "in a no portal volume" (result 7), the portal never
      // got its plane and the player walked over it. Brush bounds go to the game as the map has them.
      if (cls === 'IVModelInfo' && r.name === 'GetModelBounds' && r.w !== undefined) {
        var typeRow = tables.IVModelInfo.filter(function (x) { return x.name === 'GetModelType' && x.w !== undefined; })[0];
        return function () {
          var esp = regs.esp.value >>> 0, self = rt.r32(rt.r32(esp + 4) + 4), model = rt.r32(esp + 8), mins = rt.r32(esp + 12), maxs = rt.r32(esp + 16);
          table.get(natives.wrappers[r.w])(self, model, mins, maxs);
          if (typeRow && model && (table.get(natives.wrappers[typeRow.w])(self, model) | 0) === 1) // mod_brush
            for (var k = 0; k < 3; k++) { rt.dv.setFloat32(mins + k * 4, rt.dv.getFloat32(mins + k * 4, true) + 1, true); rt.dv.setFloat32(maxs + k * 4, rt.dv.getFloat32(maxs + k * 4, true) - 1, true); }
          return undefined;
        };
      }
      // GetModelKeyValues(model) -> KeyValues * (Portal 2 only; the fork has no such call): the model's embedded keyvalues parsed, owned and
      // cached by the engine. As a soft stub every answer was NULL, so ParsePropData (server.so 0xa48510) never found a model's prop_data:
      // props got no health and never broke. sp_a4_finale1's paint bombs (futbol.mdl, "Glass.Small", health 5) stayed DAMAGE_EVENTS_ONLY,
      // so they hit the funnel's floor without bursting, the floor was never painted white and the orange portal had nowhere to go.
      // The text comes from the fork (native modelKeyValue, as GetModelKeyValue below); the KeyValues is the guest's own: operator new
      // 0xb1e170, KeyValues(name) 0xb1c380, LoadFromBuffer(name, text, fs, pathID, proc) 0xb22d30. Kept per model and text.
      if (cls === 'IVModelInfo' && r.name === 'GetModelKeyValues' && !/[?&]nomodelkv\b/.test(location.search)) { // ?nomodelkv: NULL again, to compare
        var kvCache = new Map();
        return function () {
          var self = rt.r32((regs.esp.value >>> 0) + 4), model = argAt(0) >>> 0, size = rt.malloc(4);
          var text = model ? Module.wasmTable.get(Module.p2client.natives.modelKeyValue)(rt.r32(self + 4), model, size) >>> 0 : 0, n = rt.r32(size);
          rt.free(size);
          if (!text || n <= 0) return 0;
          var key = model + ':' + rt.cstr(text).slice(0, n), kv = kvCache.get(key);
          if (kv !== undefined) return kv;
          var buf = rt.malloc(n + 1); rt.u8.copyWithin(buf, text, text + n); rt.u8[buf + n] = 0;
          var name = rt.strAlloc('mdl');
          kv = rt.call(lo + 0xb1e170, 0x24) >>> 0;
          rt.call(lo + 0xb1c380, kv, name);
          if (!(rt.call(lo + 0xb22d30, kv, name, buf, 0, 0, 0) & 0xff)) kv = 0;
          rt.free(buf);
          kvCache.set(key, kv);
          return kv;
        };
      }
      if (cls === 'IVModelInfo' && r.name === 'GetModelKeyValue') return function () {
        var self = rt.r32((regs.esp.value >>> 0) + 4), buf = argAt(1), size = rt.malloc(4);
        var text = Module.wasmTable.get(Module.p2client.natives.modelKeyValue)(rt.r32(self + 4), argAt(0), size) >>> 0, n = rt.r32(size);
        rt.free(size);
        if (!text) return 0;
        var put = rt.r32(buf + 16), mem = rt.malloc(put + n + 1);
        if (put) rt.u8.copyWithin(mem, rt.r32(buf), rt.r32(buf) + put);
        rt.u8.copyWithin(mem + put, text, text + n); rt.u8[mem + put + n] = 0;
        rt.w32(buf, mem); rt.w32(buf + 4, put + n + 1); rt.w32(buf + 16, put + n); rt.w32(buf + 28, put + n);
        return 1;
      };
      // GetDeltaFrameTime (Portal 2's, the time the last Simulate advanced; the fork's has no such call): the simulation timestep. As a soft
      // 0 the player's physics shadow divided by it once its PostThink ran (usercmds), and vphysics reported infinite origins.
      if (cls === 'IPhysicsEnvironment' && r.name === 'GetDeltaFrameTime') {
        var stepRow = tables.IPhysicsEnvironment.filter(function (x) { return x.name === 'GetSimulationTimestep' && x.w !== undefined; })[0];
        return function () { var self = rt.r32((regs.esp.value >>> 0) + 4); var v = +table.get(natives.wrappers[stepRow.w])(rt.r32(self + 4)); rt.retF(v > 0 ? v : 0.015); return undefined; };
      }
      // Native vphysics would call these guest objects through their x86 vtables. Until reverse proxies exist the calls are dropped and
      // counted: no collision, object or constraint events, no debug overlay, and no filtered physics traces. Motion controllers and the
      // collision solver have one (Module.p2physicsBridge).
      if ((/^IPhysics(Environment)?$/.test(cls) && CALLBACK_SLOTS.test(r.name)) || (cls === 'IMDLCache' && r.name === 'SetCacheNotify')) return function () { var k = cls + '.' + r.name + ' (callback dropped)'; globalThis.softSlots[k] = (globalThis.softSlots[k] || 0) + 1; return 0; };
    };
    var ad = server.adapters = Module.p2adapters(rt, regs, natives, tables, { shift: Module.p2client.slotShift, special: special, before: function (cls, r, a) { if (cls === 'IGameEventManager2' && /Listener$/.test(r.name) && a[1]) a[1] = resolveGlobalSymbol('LiftedEventListener').sym(1, a[1]) >>> 0; nanTransforms(cls, r, a); physicsBridge().handle(cls, r, a); return gameEventHook(cls, r, a) || forkEdicts(cls, r, a) || physicsLists(cls, r, a); }, rawClass: 'IMaterialVar', onFile: function (t) { (server.files = server.files || []).push(t); if (server.files.length > 60) server.files.shift(); server.fileCount = (server.fileCount || 0) + 1; } });
    var readRow = tables.IBaseFileSystem.filter(function (x) { return x.name === 'Read'; })[0];
    var fs = rt.iface('VFileSystem017', Object.assign(Module.p2fileSystemSlots(rt, regs), {
      2: function () { return rt.cstr(rt.arg(1)) === 'VFileSystem017' ? rt.arg(0) : 0; },
      72: function () { var sp = regs.esp.value >>> 0; return table.get(natives.wrappers[readRow.w])(natives.fsBase, rt.r32(sp + 8), rt.r32(sp + 16), rt.r32(sp + 20)); },
      85: function () { return 0; },
      86: function () { return rt.malloc(rt.r32((regs.esp.value >>> 0) + 12) + 16); },
      87: function () { return 0; },
      // LoadKeyValues(head, type, file, path), as in the client: straight to the server's own KeyValues::LoadFromFile at 0xb228d0 (it opens and
      // sizes through IBaseFileSystem slots 2 and 6, then asks 85-87, from 0xb2297c), reading through the real base part. This install's build.
      78: function () { var sp = regs.esp.value >>> 0; server.loadKeyValues = (server.loadKeyValues || 0) + 1; return rt.call(lo + 0xb228d0, rt.r32(sp + 8), rt.r32(sp + 4) + 4, rt.r32(sp + 16), rt.r32(sp + 20), 0) & 0xff; },
    }));
    ad.proxyFor('IBaseFileSystem', natives.fsBase);
    rt.w32(fs + 4, ad.vtables.IBaseFileSystem);
    rt.provide('VFileSystem017', fs);
    rt.provide('VMaterialSystem080', ad.proxyFor('IMaterialSystem', natives.materials));
    // The fork's engine server. Its IVEngineServer is older (124 slots), and engine.so's CVEngineServer has the private SDK's 144 in header order,
    // so the generated table's slots are used as they are. Calls with no fork counterpart (paint, split-screen, timescale) count and answer 0.
    rt.provide('VEngineServer022', ad.proxyFor('IVEngineServer', natives.engineServer));
    // The engine's own server string tables (the fork's container, through the generated INetworkStringTableContainer adapter), so the
    // lifted server's tables (VguiScreen, GameRulesCreation, Scenes and the rest) reach the client. They are made in the engine's creation
    // window, through serverTables below. The page's own container (stringTableContainer) stays for runs without the engine's.
    var nTables = rt.strAlloc('VEngineServerStringTable001'), engineTables = Module.wasmTable.get(natives.iface)(nTables) >>> 0;
    rt.free(nTables);
    rt.provide('VEngineServerStringTable001', engineTables ? ad.proxyFor('INetworkStringTableContainer', engineTables) : stringTableContainer());
    server.engineTables = !!engineTables;
    rt.provide('EngineTraceServer004', server.engineTrace = engineTrace()); // server.engineTrace: tests call its slots directly
    // SceneFileCache002 (choreographed scenes) from the fork's scenefilecache, which the engine never loaded for the lifted server:
    // lifted_server.cpp loads it on first use (LiftedServer_SceneCache). IAppSystem slots 0-7 answer as connected and initialized.
    // Without it every scene was "missing", and the map events chained on their completion (sp_a1_intro1's portals) never ran.
    var scene = function (op) { return function () { return resolveGlobalSymbol('LiftedServer_SceneCache').sym(op, argAt(0), argAt(1), argAt(2)) | 0; }; };
    var sceneOk = function () { return 1; }, sceneNone = function () { return 0; };
    rt.provide('VSoundEmitter003', Module.p2soundEmitter(rt, regs)); // adapters.js; it was a stand-in, so no sound script entry existed
    rt.provide('IEngineSoundServer003', Module.p2engineSound(rt, regs, false)); // adapters.js; speech needs EmitSound's guid
    rt.provide('VEngineRandom001', Module.p2engineRandom(rt, regs)); // adapters.js
    rt.provide('SpatialPartition001', spatialPartition());
    rt.provide('VPrecacheSystem001', Module.p2precacheSystem(rt, regs)); // adapters.js
    rt.provide('SceneFileCache002', rt.iface('SceneFileCache002', { 0: sceneOk, 1: sceneNone, 2: sceneNone, 3: sceneOk, 4: sceneNone, 5: sceneNone, 6: sceneNone, 7: sceneNone,
      8: scene(0), 9: scene(1), 10: scene(2), 11: scene(3), 12: scene(4), 13: function () { scene(5)(); return undefined; } }));
    rt.provide('VScriptManager009', scriptManager());
    // The fork's libvphysics, by version name through native 27. Portal 2's IPhysicsEnvironment and IPhysicsCollision keep the private SDK's
    // order in vphysics.so (IsPredicted 73 and GetPredictionCommandNum 75 read the fields they should), with 3 and 1 extra slots past the end.
    // Portal 2-only methods (alternate gravity, prediction, welds, collision hints) have no fork counterpart and answer 0.
    var forkIface = function (name) { var n = rt.strAlloc(name), p = table.get(natives.iface)(n) >>> 0; rt.free(n); return p; };
    // Model info and the model cache: the fork's VModelInfoServer004 and MDLCache004 under Portal 2's names. engine.so's CModelInfoServer has
    // the private SDK's 52 slots; datacache.so's CMDLCache has 61, the header's 54 in order (GetTier returns 3 at 6, SetCacheNotify stores at 8,
    // GetModelName answers "error" for handle 0xffff at 27, the coarse locks at 50 and 51 are empty) and 7 more after.
    [['VPhysics031', 'IPhysics'], ['VPhysicsCollision007', 'IPhysicsCollision'], ['VPhysicsSurfaceProps001', 'IPhysicsSurfaceProps'],
     ['VModelInfoServer002', 'IVModelInfo', 'VModelInfoServer004'], ['MDLCache004', 'IMDLCache'],
     // The fork's game event manager: same name and the private SDK's 14 slots, as engine.so's CGameEventManager. CGameEvent has 16 there (the
     // header's, with Uint64 get and set, which the fork lacks). Listeners are guest objects, so Add/Remove/FindListener are dropped for now:
     // events fire, but no server code hears them. CHLTVDirector::Init failed on the soft one and stopped InitAllSystems (no nav mesh).
     ['GAMEEVENTSMANAGER002', 'IGameEventManager2']].forEach(function (x) {
      var p = forkIface(x[2] || x[0]); (server.physics = server.physics || {})[x[0]] = p ? 'fork' : 'missing';
      if (p) rt.provide(x[0], ad.proxyFor(x[1], p));
    });
  }
  // A guest send proxy called by the engine's encoder (lifted_server.cpp's thunks): the guest's own prop first, then the native arguments.
  // Failures are counted, not thrown into the engine.
  function serverProxy(fn, a, b, c, d, e, f) {
    if (!rt) return 0; // never started (?game=portal runs the fork's own game)
    server.proxyCalls = (server.proxyCalls || 0) + 1;
    var sp = regs.esp.value, ftop = regs.ftop.value;
    try { return rt.call(fn >>> 0, a, b, c, d, e, f) | 0; }
    catch (err) { regs.esp.value = sp; regs.ftop.value = ftop; server.proxyFailures = (server.proxyFailures || 0) + 1; if (server.proxyFailures <= 3) (server.proxyErrors = server.proxyErrors || []).push('fn +' + ((fn >>> 0) - lo).toString(16) + ': ' + String(err && err.message || err).slice(0, 200)); return 0; }
  }
  // The engine's SV_CreateNetworkStringTables, through CLiftedServerGameDLL::CreateNetworkStringTables: the lifted server makes its tables
  // in the engine's container, inside the window the engine allows them in (starting the server now if it's still idle). 0 tells the engine
  // to make the fork game's tables instead.
  function serverTables() {
    if (!rt) return 0; // never started (?game=portal runs the fork's own game)
    if (server.state === 'idle' && Module.p2client && Module.p2client.natives && serverLib) serverStart();
    if (server.state !== 'done' || !server.gameInit || !server.engineTables) return 0;
    var sp = regs.esp.value, ftop = regs.ftop.value;
    try { rt.method(server.dll, 12); server.tablesMade = (server.tablesMade || 0) + 1; return 1; }
    catch (err) { regs.esp.value = sp; regs.ftop.value = ftop; server.tablesError = String(err && err.message || err).slice(0, 300); return 0; }
  }
  function serverStart() {
    // Once only. serverWhenRunning's timer starts it, and so does the engine (serverTables / serverLevel) when it gets there first; the timer
    // then started it a second time. Two DLLInits installed the game systems twice, so every per-frame system ran twice a tick: physics
    // simulated two steps per tick (cubes fell at about 3.6 times desktop gravity and slid twice as far).
    if (server.state !== 'idle') return;
    var sp = regs.esp.value, ftop = regs.ftop.value, before = {}, t0 = performance.now();
    if (!globalThis.softSlots) globalThis.softSlots = {};
    Object.keys(globalThis.softSlots).forEach(function (k) { before[k] = globalThis.softSlots[k]; });
    var askedFrom = rt.asked.length, saved = { trace: rt.r32(lo + G.trace), gamerules: rt.r32(lo + G.gamerules) };
    server.state = 'starting';
    try {
      server.cvarIds = 0;
      rt.provide('VEngineCvar007', cvarInterface());
      serverSystems();
      // The movement code filled unset interface globals with logging stand-ins. DLLInit's own connect skips globals that are already set
      // (the server's ConVars register through 0x12dc4f8, which then stayed a stand-in), so they're cleared for it and refilled after,
      // only where DLLInit left one empty. The trace and game rules stand-ins go back regardless: movement relies on their hand-written slots.

      Object.keys(faked).forEach(function (g) { if (rt.r32(lo + +g) === faked[g]) rt.w32(lo + +g, 0); });
      server.state = 'interface';
      var dll = rt.call(serverLib.exportsByName.CreateInterface, rt.strAlloc('ServerGameDLL005'), 0);
      server.dll = dll;
      if (!dll) throw new Error('no ServerGameDLL005');
      server.state = 'dllinit'; watchFrom = performance.now();
      server.dllInit = rt.method(dll, 0, rt.factory, rt.factory, rt.factory, globals) & 0xff;
      server.cvars = rt.cvars.size;
      // sv_alternateticks defaults to 1 in this build (a console setting): players and entities then simulate only on every other tick, so
      // with no client prediction the player's own movement moved in two-tick steps every other frame. 0 simulates every tick.
      var altTicks = rt.cvars.get('sv_alternateticks');
      if (altTicks) { var zero = rt.strAlloc('0'); rt.method(altTicks + 24, 0, zero); }
      if (server.dllInit) { server.state = 'gameinit'; watchFrom = performance.now(); server.gameInit = rt.method(dll, 1) & 0xff; }
      // PostInit (slot 30), which the engine calls after DLLInit: it sets constants the game reads later, among them the surface flags that
      // block portals (server.so 0x801d60 -> 0x564b10 writes SURF_NOPORTAL to 0x118bd60). Uncalled, that mask stayed 0xffff and every
      // surface was a no-portal surface, so the map's portals never placed.
      if (server.dllInit) { server.state = 'postinit'; rt.method(dll, 30); server.postInit = 1; }
      // -liftedserver: the engine networks the lifted server's classes (GetAllServerClasses, slot 10), copied into its own layout (native 31)
      if (server.dllInit && /[?&]server\b/.test(location.search)) server.classes = Module.wasmTable.get(Module.p2client.natives.useClasses)(rt.method(dll, 10) >>> 0);
      server.state = 'done';
    } catch (err) {
      server.state = 'failed'; server.error = String(err && err.stack || err).slice(0, 1500);
      try { var ra = [], d = rt.dv; for (var a = regs.esp.value >>> 0, n = 0; n < 0x2000 && ra.length < 16; n += 4) { var v = (d.getUint32(a + n, true) - lo) >>> 0; if (v >= 0x380000 && v < 0xf00000) ra.push(v.toString(16)); } server.stack = ra; } catch (ignored) {}
      regs.esp.value = sp; regs.ftop.value = ftop;
    }
    watchFrom = 0;
    server.refilled = 0;
    // Only the globals movement names get their stand-ins back. The sweep of 0x1298200-0x1298300 also filled plain data that happened to be
    // zero, such as the CUtlLinkedList at 0x1298230: its grow size became a pointer and LevelInit's first insert grew it forever (0x809610).
    Object.keys(faked).forEach(function (g) { if ((named[g] || !swept[g]) && !rt.r32(lo + +g)) { rt.w32(lo + +g, faked[g]); server.refilled++; } });
    if (saved.trace) rt.w32(lo + G.trace, saved.trace);
    if (saved.gamerules) rt.w32(lo + G.gamerules, saved.gamerules);
    server.ms = Math.round(performance.now() - t0);
    server.asked = rt.asked.slice(askedFrom);
    server.slots = Object.keys(globalThis.softSlots).filter(function (k) { return globalThis.softSlots[k] !== before[k]; }).sort();
    server.cvars = rt.cvars.size;
    if (pendingLevel) { var queued = pendingLevel; pendingLevel = null; setTimeout(function () { serverLevel.apply(null, queued); }, 0); }
    console.log('[server.so] ' + JSON.stringify({ state: server.state, dllInit: server.dllInit, gameInit: server.gameInit, ms: server.ms, error: server.error && server.error.slice(0, 300) }));
  }

  // A game event for a guest listener (lifted_client.cpp CLiftedEventListener): FireGameEvent, slot 2, with the event proxied
  function eventCall(guest, event, name) {
    if (!rt) return 0; // never started (?game=portal runs the fork's own game)
    if (!server.adapters) return;
    try { server.gameEvents = (server.gameEvents || 0) + 1; guestStep('game event', function () { rt.method(guest, 2, server.adapters.proxyFor('IGameEvent', event)); }); }
    catch (err) { server.eventFailures = (server.eventFailures || 0) + 1; server.eventError = String(err).slice(0, 200); }
  }
  return {
    eventCall: eventCall,
    server: server, serverLevel: serverLevel, serverShutdown: serverShutdown, serverActivate: serverActivate, serverFrame: serverFrame, serverClients: serverClients, serverProxy: serverProxy, serverMethod: serverMethod, userMessageInfo: userMessageInfo,  serverTables: serverTables,
    get rt() { return rt; }, get lo() { return lo; },
    boot: { req: bootReq, workerSrc: src, fetchBytes: fetchBytes },
    // Runs in preRun: the engine waits on the dependency, the page doesn't.
    start: function () {
      if (document.body) this.readout(); else window.addEventListener('DOMContentLoaded', this.readout.bind(this));
      if (/nomove/.test(location.search)) return;
      Module.addRunDependency('p2move');
      var t0 = performance.now();
      Module.p2progress('server.so', 'reading');
      fetchBytes('/p2/portal2/bin/linux32/server.so', function (raw) {
        try {
          var memory = Module.wasmMemory, createRuntime = bootReq('guest_runtime');
          // The engine's malloc isn't up this early, so these live in a fixed region at the top of its 2047 MB, which the heap only reaches past 1.8 GB.
          var regionAt = REGION, region = function (n, align) { align = align || 16; regionAt = (regionAt + align - 1) & ~(align - 1); var p = regionAt; regionAt += n; if (regionAt > REGION_END) throw new Error('movement region full'); return p; };
          var arenaSize = 0x4000000, arena = region(arenaSize), x87Base = region(64);
          server.x87Base = x87Base;
          e = {}; rt = createRuntime({ memory: memory, e: e, STUB_BASE: STUB_BASE, STUB_STEP: STUB_STEP, x87Base: x87Base, arena: arena, arenaSize: arenaSize,
            moreArena: function (n) { return typeof _malloc === 'function' ? _malloc(n) : 0; } /* past the first 64 MB: more arena from the engine heap */ });
          var resolved = {}, mapElf = bootReq('./elf.js').mapElf;
          var d = new DataView(raw.buffer), phoff = d.getUint32(28, true), phn = d.getUint16(44, true), size = 0;
          for (var k = 0; k < phn; k++) { var p = phoff + k * 32; if (d.getUint32(p, true) === 1) size = Math.max(size, d.getUint32(p + 8, true) + d.getUint32(p + 20, true)); }
          var base = region(size + 0x20000, 0x10000); lo = base;
          var lib = mapElf(raw, base, function (n, weak) { var a = rt.resolve(n, weak); resolved[n] = a; return a; });
          rt.u8.set(lib.image, base);
          var lookupBase = region(size * 4 + 64);
          var w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
          w.onerror = function (err) { stop(err.message); Module.removeRunDependency('p2move'); };
          w.onmessage = function (ev) {
            var m = ev.data;
            if (m.progress) { Module.p2progress('server.so', m.progress, m.done, m.total); return; }
            w.terminate();
            serverLookup = { at: lookupBase, lo: m.lo, size: size, base: base };
            if (m.error) { stop(m.error); Module.removeRunDependency('p2move'); return; }
            var Lmath = bootReq('./lifter.js');
            WebAssembly.compile(m.wasm).then(function (compiled) {
              regs = new WebAssembly.Instance(new WebAssembly.Module(Lmath.regsModuleBytes())).exports;
              var env = Object.assign({ memory: memory }, Lmath.hostMath(memory), {
                unimpl: function (id) { throw new Error('unimplemented x86: ' + m.gapNames[id]); },
                unresolved: function (a) {
                  a >>>= 0;
                  var s = a >= STUB_BASE ? rt.stubs[(a - STUB_BASE) / STUB_STEP] : null;
                  // A raw native object's vtable entry (native function indices), as in client_lift.js: IMaterialVars cross unwrapped.
                  if (!s && a && a < 0x100000 && server.adapters) { var self0 = rt.r32((regs.esp.value >>> 0) + 4); if (self0) s = server.adapters.rawCall(rt.r32(self0), a); }
                  if (!s) throw new Error('call to an address that is not a function: 0x' + a.toString(16) + ' from image+0x' + (rt.r32(regs.esp.value) - base).toString(16));
                  if (watchFrom && performance.now() - watchFrom > 120000) { watchFrom = 0; throw new Error('server startup watchdog at ' + s.name); }
                  if (server.state === 'shutdown') { var sc = server.shutdownCalls; sc[s.name] = (sc[s.name] || 0) + 1; } // tests: what LevelShutdown asks of the engine
                  // A blocked page can't be asked anything, so LevelInit reports to the test server's /log every 5 s while it runs.
                  if (server.state === 'levelinit' && performance.now() - lastBeacon > 5000) { lastBeacon = performance.now(); try { var bx = new XMLHttpRequest(); bx.open('POST', '/log', false); bx.send('server levelinit t=' + Math.round((lastBeacon - watchFrom) / 1000) + ' stubs=' + server.stubCalls + ' edicts=' + (server.edicts || 0) + ' last=' + server.ring.slice(-4).join(' | ')); } catch (ignored) {} }
                  // ?serverwatch: Emscripten keeps a cookie at address 0, which a guest write through a null object overwrites. Report the first
                  // stub that sees it changed, with the calls before it (as client_lift.js does).
                  if (zeroWatch && !server.zeroChanged) { var zc = rt.r32(0) + ',' + rt.r32(4) + ',' + rt.r32(8) + ',' + rt.r32(12); if (!zeroWatch.seen) zeroWatch.seen = zc; else if (zc !== zeroWatch.seen) server.zeroChanged = 'address zero ' + zeroWatch.seen + ' -> ' + zc + ' before ' + s.name + ' ret=+' + (rt.r32(regs.esp.value >>> 0) - base).toString(16) + ' state=' + server.state + ' tick=' + (server.ticks || 0) + ' after ' + server.ring.slice(-8).join(' | '); }
                  if (server.state !== 'done' && server.state !== 'idle') { server.stubCalls++; ringName[ringAt & 15] = s.name; ringRet[ringAt & 15] = rt.r32(regs.esp.value >>> 0); ringAt++; }
                  var r = s.fn();
                  if (r !== undefined) regs.eax.value = r;
                  regs.esp.value = (regs.esp.value + 4) | 0;
                },
              });
              // Pure host functions answer in wasm (adapters.js p2fastStubs); ?nofast keeps every call in the handler above
              if (!/[?&]nofast\b/.test(location.search)) env.unresolved = Module.p2fastStubs(rt, memory, regs, STUB_BASE, STUB_STEP, env.unresolved, null).unresolved;
              return WebAssembly.instantiate(compiled, { env: env, regs: regs });
            }).then(function (instance) {
              var inst = instance.exports;
              serverLib = lib;
              e.g_esp = regs.esp; e.g_eax = regs.eax; e.g_ftop = regs.ftop; e.dispatch = inst.dispatch;
              regs.esp.value = region(0x400000) + 0x400000 - 64;
              table = Module.wasmTable;
              lib.init.forEach(function (f) { if (f && f !== 0xffffffff) rt.call(f); });
              mover = rt.call(lib.exportsByName.CreateInterface, rt.strAlloc('GameMovement001'), rt.malloc(4));
              globals = rt.malloc(0x100); rt.u8.fill(0, globals, globals + 0x100); rt.w32(lo + G.globals, globals);
              // Portal 2's CGlobalVarsBase defaults: nTimestampNetworkingBase 0x34 = 100, nTimestampRandomizeWindow 0x38 = 32 (the simulation and
              // animation time send proxies divide by them)
              rt.w32(globals + 0x34, 100); rt.w32(globals + 0x38, 32);
              // ?server: the lifted server owns its globals and entity list, and movement's stand-ins (fake interfaces, world and player
              // entities planted in the entity list at 0x11b0d9c) would corrupt them: ServerActivate called Activate on a planted one. So
              // real movement stays off and the fork's movement runs, until the server's own player can drive it.
              if (/[?&]server\b/.test(location.search)) { say('real movement off: ?server runs the lifted server'); serverWhenRunning(); return; }
              var changes = rt.malloc(0x2000); rt.u8.fill(0, changes, changes + 0x2000); rt.w32(lo + 0x1298018, changes);
              var edicts = rt.malloc(16 * 8); rt.u8.fill(0, edicts, edicts + 16 * 8); rt.w32(globals + 0x58, edicts);
              var views = rt.malloc(0x100); rt.u8.fill(0, views, views + 0x100);
              setV(views, 0, 0, 64); setV(views + 0xc, -16, -16, 0); setV(views + 0x18, 16, 16, 72); setV(views + 0x24, -16, -16, 0); setV(views + 0x30, 16, 16, 36); setV(views + 0x3c, 0, 0, 28);
              rt.w32(lo + G.gamerules, fake('gamerules', 0x100, 200, { 0x7c: function () { return views; } }));
              rt.w32(lo + G.trace, fake('enginetrace', 0x100, 200, { 0: function () { return table.get(nativeContents)(rt.arg(1)); }, 0x14: traceRay }));
              [[0x1298200, 0x1298300]].forEach(function (r) { for (var g = r[0]; g < r[1]; g += 4) if (!rt.r32(lo + g)) rt.w32(lo + g, swept[g] = faked[g] = fake('g' + g.toString(16), 0x400, 400)); });
              // Every global pointer the movement code loads and calls through, from tools/p2/reach_globals.py. Unset ones get a logging stand-in; ones the constructors filled are left alone.
              [0x121cb14, 0x118ab18, 0x121cb10, 0x121b000, 0x12dc4f8, 0x12dc4a8, 0x1298208, 0x12177d8, 0x1298224, 0x121cb20, 0x129d800, 0x129822c, 0x12981f4, 0x1249a1c, 0x1298214, 0x129821c, 0x12dc43c, 0x1298210, 0x1298200, 0x121cb1c, 0x121c80c, 0x121c81c, 0x1227ddc, 0x129820c, 0x12472fc, 0x12c19c8].forEach(function (g) { named[g] = true; if (!rt.r32(lo + g)) rt.w32(lo + g, faked[g] = fake('g' + g.toString(16), 0x400, 400)); });
              world = entity(0, 'world', 0x4000, 800, { 0xc: function () { return world + 0x2e8; } });
              other = entity(3, 'other', 0x4000, 800, { 0xc: function () { return other + 0x2e8; } });
              ready = true;
              say(m.functions + ' functions, ' + (m.wasm.length / 1e6).toFixed(1) + ' MB, ready in ' + Math.round(performance.now() - t0) + ' ms');
            }).catch(function (err) { stop(err); }).finally(function () { Module.p2progress('server.so', null); Module.removeRunDependency('p2move'); });
          };
          // ?serverwatch: each lifted function stores its address and esp at entry here, and a worker posts them to /log every 5 s, so a
          // loop in the lifted server that makes no stub calls can still be located from outside the blocked page.
          var entryWord = /[?&]serverwatch\b/.test(location.search) ? region(32) : 0; // 32: lifter.js storeWatch uses +8 to +23
          server.entryWord = entryWord; server.imageBase = base;
          if (entryWord) {
            var watchSrc = 'onmessage=function(e){var d=e.data,dv=new DataView(d.memory.buffer),r=function(a){return dv.getUint32(a,true)>>>0;};setInterval(function(){var fn=r(d.entryWord),esp=r(d.entryWord+4),ra=[];for(var a=esp;a<esp+0x800&&ra.length<12;a+=4){var v=r(a)-d.base;if(v>0x380000&&v<0xf00000)ra.push(v.toString(16));}var x=new XMLHttpRequest();x.open("POST",d.origin+"/log",false);x.send("server watch fn="+(fn-d.base).toString(16)+" esp="+esp.toString(16)+" stack "+ra.join(" "));},5000);};';
            var watcher = new Worker(URL.createObjectURL(new Blob([watchSrc], { type: 'text/javascript' })));
            watcher.postMessage({ memory: memory, entryWord: entryWord, base: base, origin: P2_BASE });
          }
          w.postMessage({ raw: raw, base: base, resolved: resolved, lookupBase: lookupBase, x87Base: x87Base, memory: memory, origin: P2_BASE, entryWord: entryWord,
            storeWatch: /[?&]serverstorewatch\b/.test(location.search) }); // debug, with ?serverwatch: lifter.js storeWatch
        } catch (err) { stop(err); Module.removeRunDependency('p2move'); }
      });
    },
    ready: function () { return ready; },
    log: log,
    // Local test: a live line on the page, because the console is too big to read.
    readout: function () {
      var el = document.createElement('div');
      el.id = 'p2moveReadout';
      el.style.cssText = 'position:fixed;right:8px;top:8px;z-index:100000;pointer-events:none;background:#000c;color:#fff;font:13px monospace;padding:4px 8px;white-space:pre';
      document.body.appendChild(el);
      var api = this;
      // With ?server (and in Portal) the box shows frame rate, frame time (median and slowest tenth over the last second) and the GPU the browser draws
      // with, for comparing machines and browsers; the fork's movement readout below only applies without it
      if (/[?&]server\b/.test(location.search) || P2_GAME === 'portal') {
        // Times between frames the engine drew (a draw call since the last browser frame), not between browser frames: the browser keeps
        // calling at 60 a second while the engine draws fewer, and the box said 60 then
        var times = [], last = 0, gpu = '', draws = 0, hooked = null;
        var tick = function (now) {
          if (typeof GLctx !== 'undefined' && GLctx && hooked !== GLctx) {
            hooked = GLctx;
            ['drawElements', 'drawArrays', 'drawRangeElements'].forEach(function (n) { var f = GLctx[n]; if (f) GLctx[n] = function () { draws++; return f.apply(this, arguments); }; });
          }
          if (draws) { if (last) times.push(now - last); last = now; draws = 0; if (times.length > 240) times.shift(); }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        setInterval(function () {
          // The engine's own context only (Emscripten's GLctx, once it exists): asking the canvas for one first would create a default
          // context (alpha, no stencil) that the engine then draws into wrongly, and the page stayed black
          if (!gpu && typeof GLctx !== 'undefined' && GLctx) { try { var x = GLctx.getExtension('WEBGL_debug_renderer_info'); gpu = x ? String(GLctx.getParameter(x.UNMASKED_RENDERER_WEBGL)).replace(/^ANGLE \((.*)\)$/, '$1').slice(0, 60) : '?'; } catch (err) { gpu = '?'; } }
          var t = times.slice(-60).sort(function (a, b) { return a - b; });
          if (!t.length) return;
          var med = t[t.length >> 1], slow = t[Math.floor(t.length * 0.9)];
          el.textContent = 'fps ' + Math.round(1000 / med) + '  frame ' + med.toFixed(1) + ' ms (slow ' + slow.toFixed(1) + ')\n' + gpu;
        }, 500);
        return;
      }
      setInterval(function () {
        if (failed) { el.textContent = 'real movement: OFF (failed)\n' + String(log[log.length - 1]).slice(0, 160); el.style.color = '#f88'; return; }
        if (!ready) { el.textContent = /nomove/.test(location.search) ? 'real movement: OFF (?nomove)' : 'real movement: loading'; return; }
        var a = api.state()[0];
        if (!a) { el.textContent = 'real movement: ready, no ticks yet'; return; }
        el.style.color = '#8f8';
        el.textContent = 'real movement: ON  ticks ' + a.ticks + '\nspeed ' + Math.round(Math.hypot(a.vel[0], a.vel[1])) + '  z ' + a.origin[2].toFixed(0) + '  vel z ' + a.vel[2].toFixed(0) + '  eye ' + a.view[2].toFixed(0) + '\nmouse ' + (Module.p2mouse || 'not locked') + '\npitch ' + a.angles[0].toFixed(0) + '  yaw ' + a.angles[1].toFixed(0) + '  up ' + a.up + '  buttons ' + a.buttons + '  old ' + a.old + '  ground ' + a.groundIn + '  flags ' + a.flags + '  move ' + a.fwd + ' ' + a.side;
      }, 100);
    },
    // Test readout: last result per side (0 server, 1 client).
    // Test aid: floats in guest memory. peek(side, offset, count) reads the stand-in player; peekAbs(address, count) reads an image address.
    peek: function (side, off, n) { var r = []; for (var i = 0; i < n; i++) r.push(rt.dv.getFloat32(players[side].p + off + i * 4, true)); return r; },
    peekAbs: function (at, n) { var r = []; for (var i = 0; i < n; i++) r.push(rt.dv.getFloat32(lo + at + i * 4, true)); return r; },
    state: function () { var o = {}; Object.keys(players).forEach(function (k) { var P = players[k], d = rt.dv, v = function (at) { return [d.getFloat32(at, true), d.getFloat32(at + 4, true), d.getFloat32(at + 8, true)].map(function (x) { return +x.toFixed(2); }); }; o[k] = { ticks: P.ticks, origin: v(P.mv + 0x9c), vel: v(P.mv + 0x40), flags: d.getInt32(P.p + 0xd4, true), ground: d.getInt32(P.p + 0x160, true), view: v(P.p + VIEW), fwd: P.inFwd, side: P.inSide, up: P.inUp, buttons: P.inButtons, old: P.inOld, groundIn: P.inGround, angles: v(P.mv + 0xc), up: P.inUp, viewLog: P.viewLog }; }); return o; },
    serverFnAt: function (k) { return serverFnAt(k); }, // a lifted wasm-function[k] as a server.so image offset
    // io is 32-bit fields, see P2MoveIO in portal_gamemovement.cpp. Returns 0 if the native side should run its own movement.
    traceRayForTests: function (ray, mask, tr, skipEnt) { traceSkip = skipEnt >>> 0; try { traceRay(ray, mask, 0, tr); } finally { traceSkip = 0; } }, // tests (skipEnt: an entity to leave out, as a filter would)
    entityBoxesForTests: function () { return entityBoxes(); }, // tests
    testAid: function (angles, cmd, size) {
      if (!ready) return 0;
      var r = 0, api = Module.p2move;
      if (api.snap) { for (var c = 0; c < 3; c++) rt.dv.setFloat32(angles + c * 4, api.snap[c], true); api.snap = null; r |= 1; }
      if (api.cmd) { var t = api.cmd.slice(0, size - 2) + '\n'; for (c = 0; c < t.length; c++) rt.u8[cmd + c] = t.charCodeAt(c); rt.u8[cmd + t.length] = 0; api.cmd = null; r |= 2; }
      return r;
    },
    process: function (io, trace, contents) {
      if (!ready) return 0;
      nativeTrace = trace; nativeContents = contents;
      var dv = rt.dv, f = function (n) { return dv.getFloat32(io + n * 4, true); }, sf = function (n, v) { dv.setFloat32(io + n * 4, v, true); }, i = function (n) { return dv.getInt32(io + n * 4, true); }, si = function (n, v) { dv.setInt32(io + n * 4, v, true); };
      var side = i(0), P = players[side] || makePlayer(side), p = P.p, mv = P.mv, c;
      var sp = regs.esp.value, ftop = regs.ftop.value;
      try {
        dv.setFloat32(globals + 0x10, f(1), true);
        for (c = 0; c < 3; c++) {
          dv.setFloat32(p + L_PLAYER.origin + c * 4, f(2 + c), true); dv.setFloat32(p + L_PLAYER.vel + c * 4, f(5 + c), true);
          dv.setFloat32(mv + 0xc + c * 4, f(8 + c), true); dv.setFloat32(mv + 0x18 + c * 4, f(8 + c), true);
        }
        if (Module.p2move.pitch != null) { dv.setFloat32(mv + 0xc, Module.p2move.pitch, true); dv.setFloat32(mv + 0x18, Module.p2move.pitch, true); }
        dv.setInt32(mv + 0x24, i(11), true); dv.setInt32(mv + 0x28, i(12), true);
        dv.setFloat32(mv + 0x2c, f(13), true); dv.setFloat32(mv + 0x30, f(14), true); dv.setFloat32(mv + 0x34, f(15), true);
        dv.setFloat32(p + L_PLAYER.maxspeed, f(16), true);
        dv.setFloat32(mv + 0x3c, f(17), true);
        dv.setInt32(p + L_PLAYER.flags, i(18), true);
        rt.u8[p + L_PLAYER.movetype] = i(19) & 255;
        dv.setInt32(p + L_PLAYER.health, i(20), true);
        rt.u8[p + L_PLAYER.water] = i(21) & 255;
        dv.setInt32(p + L_PLAYER.ground, i(22) === 0 ? -1 : i(22) === 1 ? 0 : 3, true);
        P.ticks = (P.ticks || 0) + 1; P.inFwd = f(13); P.inButtons = i(11); P.inSide = f(14); P.inUp = f(15); P.inOld = i(12); P.inGround = i(22);
        // The game clears the contents cache every command. Row = slot - 1, three water levels, -9999 for empty.
        for (c = 0; c < 3; c++) dv.setInt32(mover + 0x3c + ((P.slot - 1) * 3 + c) * 4, -9999, true);
        rt.method(mover, 2, p, mv);
        for (c = 0; c < 3; c++) { sf(2 + c, dv.getFloat32(mv + 0x9c + c * 4, true)); sf(5 + c, dv.getFloat32(mv + 0x40 + c * 4, true)); sf(23 + c, dv.getFloat32(mv + 0x68 + c * 4, true)); sf(26 + c, dv.getFloat32(p + VIEW + c * 4, true)); }
        sf(29, dv.getFloat32(mv + 0x64, true));
        si(11, dv.getInt32(mv + 0x24, true)); si(12, dv.getInt32(mv + 0x28, true));
        si(18, dv.getInt32(p + L_PLAYER.flags, true));
        var g = dv.getInt32(p + L_PLAYER.ground, true); si(22, g === -1 ? 0 : g === 0 ? 1 : 2);
        return 1;
      } catch (err) { regs.esp.value = sp; regs.ftop.value = ftop; stop(err); return 0; }
    },
  };
})();
