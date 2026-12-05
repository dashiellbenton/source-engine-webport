// Page side of the lifted shader library (local test; the release reads the same file from the player's picked folder).
// Lifts bin/linux32/stdshader_dx9.so into the engine's own memory and joins its calls to native code using the generated
// tables. Guest objects keep GCC layout, `this` on the stack. Native objects reach the guest as {vtable, native*} proxies,
// except IMaterialVar: the guest reads its fields inline, so it gets the real object and its vtable entries (wasm table
// indices) are recognised in `unresolved`. Anything without an adapter aborts by name.
Module.p2lifted = (function () {
  var STUB_BASE = 0x7f000000, STUB_STEP = 16;
  // ?game=portal lifts the original Portal's library instead. Its interfaces are Source SDK 2013's, nearly the fork's own, so it
  // has its own tables (lifted_shaders_p1.json) and none of the Portal 2 translation below (fixTablesP1, and the P1 paths in call).
  var P1 = typeof location !== 'undefined' && /[?&]game=portal\b/.test(location.search), LIB = P1 ? '/p1/bin/stdshader_dx9.so' : '/p2/bin/linux32/stdshader_dx9.so';
  var HEAPU8_, dv, e, regs, x87Base, table, nativeIface, wrappers = [], tables, stubs = [], proxies = new Map(), varIdx = new Map(), varsMapped = false;
  var watch = typeof location !== 'undefined' && /[?&]watch\b/.test(location.search); // only ?watch: "serverwatch" has its own tracing
  function beacon() { var x = new XMLHttpRequest(), st = window.__s || {}; x.open('POST', '/log', false); x.send(JSON.stringify({ t: Math.round(performance.now() / 1000), calls: ringAt, draws: st.draws, frames: st.frames, stubs: stubCalls, stub: lastStub, ret: (r32(esp()) - lo).toString(16), cmds: cmdSeen, recent: ring.length ? [1, 2].map(function (k) { return ringText(ring[(ringAt - k) & 63]); }) : [] })); }
  function ringText(e) { return e ? e[0] + '.' + e[1] + ' @' + ((e[2] - lo) >>> 0).toString(16) + ' ' + e.slice(3).map(function (x) { return (x >>> 0).toString(16); }).join(' ') : ''; }
  var fineFrom = watch ? +(/fine=(\d+)/.exec(location.search) || [0, 0])[1] : 0;
  var enableSeen = {}, bindSeen = {}, dxSeen = {}, byShader = {}, lastParams = 0, lastShader = 0, pcLog = [], pcSites = {}, stubCalls = 0, lastStub = '', lastBeacon = 0, fine = 0;
  var traceName = null, traceOn = false, trace = [], blendOne = false; // tests: Module.p2lifted.traceShader(name) records the API calls one shader's draws make
  var constWatch = null; // tests: Module.p2lifted.watchConstants() counts shader constant writes by register and count
  var ring = [], ringAt = 0, last = '', lib, dll, lo = 0, hi = 0, memory, imageEnd = 0;
  function Stop(m) { var er = new Error('[lifted shaders] ' + m); console.error(er.message); return er; }
  var r32 = function (a) { return dv.getUint32(a, true); }, w32 = function (a, v) { dv.setUint32(a, v >>> 0, true); };
  function cstr(a) { var s = ''; while (HEAPU8_[a]) s += String.fromCharCode(HEAPU8_[a++]); return s; }
  function cstrAlloc(s) { var p = nativeFn('malloc')(s.length + 1); for (var k = 0; k < s.length; k++) HEAPU8_[p + k] = s.charCodeAt(k); HEAPU8_[p + s.length] = 0; return p; }
  var esp = function () { return regs.esp.value >>> 0; }, arg = function (n) { return r32(esp() + 4 + n * 4); };
  function stub(name, fn) { stubs.push({ name: name, fn: fn }); return STUB_BASE + (stubs.length - 1) * STUB_STEP; }
  function retF(v) { regs.ftop.value = (regs.ftop.value + 7) & 7; dv.setFloat64(x87Base + regs.ftop.value * 8, v, true); }
  var F64 = function (n) { return dv.getFloat64(esp() + 4 + n * 8, true); }, F32 = function (n) { return dv.getFloat32(esp() + 4 + n * 4, true); };

  // Hand-written answers for Portal 2 methods the fork doesn't have, by Class.method. Each is noted in PORT_STATE.
  var MISSING = {
    // Past the end of the SDK's header, so the shipped interface is longer. No arguments, compared with 2 at all 25 sites. Meaning unverified; 0 assumed.
    'IMaterialSystem[148]': function () { return 0; },
  };

  // The SDK headers are older than the shipped libraries. These corrections come from the vtables in the player's own
  // shaderapidx9.so and from how stdshader_dx9.so uses each result; see PORT_STATE.
  // Portal 2's StandardTextureId_t to the fork's. Stand-ins for textures the fork lacks: 6 black-alpha-zero, 10 ssbump-flat, 25 local env cubemap, 26 subdivision patches, 27 SSAO noise, 28 paint.
  var STD_TEX = [0, 1, 2, 3, 4, 5, 5, 6, 7, 8, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 5, 5, 4, 5];
  function fixTables() {
    var byName = function (rows, n) { return rows.filter(function (r) { return r.name === n; })[0]; };
    var hw = tables.IMaterialSystemHardwareConfig, fixedHw = [];
    var hdrRow = byName(hw, 'GetHDRType');
    [[17, 'GetDXSupportLevel'], [34, 'GetHDRType'], [46, 'GetHDREnabled']].forEach(function (x) { fixedHw.push(Object.assign({}, byName(hw, x[1]), { slot: x[0] })); });
    tables.IMaterialSystemHardwareConfig = fixedHw;
    [3, 16, 40, 42, 43, 48].forEach(function (k) { MISSING['IMaterialSystemHardwareConfig[' + k + ']'] = function () { return 0; }; }); // unidentified: 0 assumed
    // 30 (shaderapidx9.so 0x28050) forwards to slot 9 of a global object, 0 without one. Reached by entity materials inside View_Render;
    // unanswered it threw out of every frame, skipping the client's cleanup, and each view leaked a 96 KB render list until the arena ran out.
    MISSING['IMaterialSystemHardwareConfig[30]'] = function () { return 0; };
    var dxRow = byName(hw, 'GetDXSupportLevel'), dxForce = /dx=(\d+)/.exec(location.search);
    MISSING['IMaterialSystemHardwareConfig.GetDXSupportLevel'] = function () { var v = table.get(wrappers[dxRow.w])(r32(r32(esp() + 4) + 4)); dxSeen[v] = (dxSeen[v] || 0) + 1; return dxForce ? +dxForce[1] : Math.max(v, 92); }; // ps20b; the fork's GL caps report 90, and 95 selects SM3 shaders its translator rejects

    // Shadow depth textures, as client_lift.js answers the client: the fork's GL caps have them (NV_DST16 = 30, NV_NULL = 36 in the fork's
    // ImageFormat). Answered 0, the flashlight shaders never asked for shadow filtering on sampler 7, so the depth map's compare mode
    // stayed off and the sampler2DShadow lookups read as fully shadowed.
    if (!/[?&]noshadowdepth\b/.test(location.search)) {
      MISSING['IMaterialSystemHardwareConfig.SupportsShadowDepthTextures'] = function () { return 1; };
      MISSING['IMaterialSystemHardwareConfig.GetShadowDepthTextureFormat'] = function () { return 30; };
      MISSING['IMaterialSystemHardwareConfig.GetNullTextureFormat'] = function () { return 36; };
      MISSING['IMaterialSystemHardwareConfig.GetShadowDepthBias'] = function () { retF(0.0001); };
      MISSING['IMaterialSystemHardwareConfig.GetShadowSlopeScaleDepthBias'] = function () { retF(2); };
      var sdfRow = byName(tables.IShaderShadow, 'SetShadowDepthFiltering');
      MISSING['IShaderShadow.SetShadowDepthFiltering'] = function () { Module.p2lifted.shadowFilterCalls = (Module.p2lifted.shadowFilterCalls || 0) + 1; table.get(wrappers[sdfRow.w])(r32(r32(esp() + 4) + 4), arg(1)); }; // tests: count
    }
    var hw3 = /hw3=(\d)/.exec(location.search); MISSING['IMaterialSystemHardwareConfig[3]'] = function () { return hw3 ? +hw3[1] : 1; }; // negated at 25 sites, and 0 selects ps20 shaders with mismatched constants; 1 under test
    var sh = tables.IShaderShadow, fixedSh = [];
    sh.forEach(function (r) {
      if (r.slot === 25) return; // absent from the shipped vtable
      fixedSh.push(Object.assign({}, r, { slot: r.slot >= 8 && r.slot < 25 ? r.slot + 1 : r.slot }));
    });
    tables.IShaderShadow = fixedSh;
    // Fork has no such methods. Off is right for tessellation and single-pass flashlight here. The two setters feed
    // constants for depth-feathered and screen-position effects, so skipping them can make those effects look wrong.
    MISSING['IShaderDynamicAPI.GetSubDHeight'] = function () { retF(0); }; // read with fstps at its call sites, so it returns on the x87 stack
    MISSING['IShaderDynamicAPI[55]'] = function () { return 0; }; // Portal 2's own: a no-argument bool, bit 2 of a state byte at +0x2af8 (shaderapidx9.so 0x39bd0); reached by brush materials. Off assumed.
    MISSING['IShaderDynamicAPI[63]'] = function () { return 0; }; // past the header; a bool that only gates an optional constant write. Off assumed.
    var viaNative = function (which, n) { return function () { var a = [r32(r32(esp() + 4) + 4)]; for (var k = 0; k < n; k++) a.push(arg(k + 1)); table.get(table.get(nativeIface)(which)).apply(null, a); }; };
    MISSING['IShaderDynamicAPI.GetCurrentViewport'] = viaNative(3, 4);
    MISSING['IShaderDynamicAPI.GetCurrentRenderTargetDimensions'] = viaNative(4, 2);
    ['GetTessellationMode', 'SinglePassFlashlightModeEnabled'].forEach(function (n) { MISSING['IShaderDynamicAPI.' + n] = function () { return 0; }; });
    ['SetScreenSizeForVPOS', 'SetVSNearAndFarZ', 'SetTextureFilterMode'].forEach(function (n) { MISSING['IShaderDynamicAPI.' + n] = function () { return undefined; }; });
    var ecbRow = byName(tables.IShaderDynamicAPI, 'ExecuteCommandBuffer');
    eyeRow = byName(tables.IShaderDynamicAPI, 'GetWorldSpaceCameraPosition');
    bindStdRow = byName(tables.IShaderDynamicAPI, 'BindStandardTexture');
    MISSING['IShaderDynamicAPI.ExecuteCommandBuffer'] = function () {
      var self = r32(esp() + 4), buf = r32(esp() + 8), n = 0;
      cmdNative = r32(self + 4);
      n = translateCommands(buf, n, 0);
      w32(cmdBuf + n, 0); // CBCMD_END
      table.get(wrappers[ecbRow.w])(r32(self + 4), cmdBuf);
    };
    // Portal 2's BindTexture takes bind flags before the texture; the fork has no such argument, so the slot is skipped.
    tables.IShaderSystem = tables.IShaderSystem.map(function (r) {
      if (r.name !== 'BindTexture') return r;
      var at = r.a.indexOf('P:ITexture'), a2 = r.a.slice();
      a2.splice(at, 0, 'x');
      return Object.assign({}, r, { a: a2 });
    });
    tables.IShaderDynamicAPI = tables.IShaderDynamicAPI.map(function (r) { return r.name === 'BindStandardTexture' ? Object.assign({}, r, { a: ['i', 'x', 'T'] }) : r.name === 'BindStandardVertexTexture' ? Object.assign({}, r, { a: ['i', 'T'] }) : r.name === 'GetStandardTextureDimensions' ? Object.assign({}, r, { a: ['i', 'i', 'T'] }) : r; }); // bind flags again; T is a Portal 2 texture id
    // From CTexture's vtable in materialsystem.so: slots 24 and up move one. Real 24 is a new bool, bit 20 of the flags, read here through GetFlags.
    var texFlags = byName(tables.ITexture, 'GetFlags');
    MISSING['ITexture[24]'] = function () { return (table.get(wrappers[texFlags.w])(r32(r32(esp() + 4) + 4)) >>> 20) & 1; };
    tables.ITexture = tables.ITexture.map(function (r) { return Object.assign({}, r, { slot: r.slot >= 24 ? r.slot + 1 : r.slot }); });
    instEcb = ecbRow;
    var drawRow = byName(tables.IShaderSystem, 'DrawSnapshot');
    MISSING['IShaderSystem.DrawSnapshot'] = function () {
      // Portal 2 adds an instance command buffer pointer as the first argument; the draw flag comes second.
      if (arg(2) & 255) drawInstance();
      table.get(wrappers[drawRow.w])(r32(r32(esp() + 4) + 4), arg(2) & 255);
    };
    var enRow = byName(tables.IShaderShadow, 'EnableTexture');
    if (enRow && watch) { var enWrap = null; MISSING['IShaderShadow.EnableTexture'] = function () { var k = 's' + arg(1) + '=' + (arg(2) & 255); enableSeen[k] = (enableSeen[k] || 0) + 1; if (!enWrap) enWrap = table.get(wrappers[enRow.w]); enWrap(r32(r32(esp() + 4) + 4), arg(1), arg(2) & 255); }; }
    var moved = { 14: 15, 15: 16, 16: 17, 17: 18, 18: 19, 19: 20, 20: 21, 21: 22, 22: 23, 23: 24, 55: 56, 56: 57, 57: 58, 58: 59, 59: 60, 60: 61 };
    // GetFlashlightShaderInfo(bool *pShadowsEnabled, bool *pUberLight): shadows when the current light wants them and has a depth map
    // (the fork's GetFlashlightStateEx: m_bEnableShadows at +80, the depth texture through its out pointer); uberlight off
    var flTmp = 0;
    MISSING['IShaderDynamicAPI.GetFlashlightShaderInfo'] = function () {
      if (!flTmp) flTmp = nativeFn('malloc')(80);
      var self = r32(r32(esp() + 4) + 4); w32(flTmp + 64, 0);
      var f = table.get(wrappers[byName(tables.IShaderDynamicAPI, 'GetFlashlightStateEx').w])(self, flTmp, flTmp + 64);
      HEAPU8_[arg(1)] = f && HEAPU8_[f + 80] && r32(flTmp + 64) && !window.__noShadowDepth && !/[?&]noshadowdepth\b/.test(location.search) ? 1 : 0; // tests: window.__noShadowDepth HEAPU8_[arg(2)] = 0; Module.p2lifted.lastShadowInfo = [!!f, f ? HEAPU8_[f + 80] : -1, r32(flTmp + 64)]; // tests
    };
    MISSING['IShaderDynamicAPI.GetFlashlightAmbientOcclusion'] = function () { retF(1); };
    // Portal 2's shaders read FlashlightState_t with Portal 2's layout (offsets in engine/lifted_shadow_mgr.cpp); the fork's comes back
    // converted into a guest copy. Read as the fork's, the constant attenuation was the texture pointer and the light added nothing.
    var flRow = byName(tables.IShaderDynamicAPI, 'GetFlashlightState'), flExRow = byName(tables.IShaderDynamicAPI, 'GetFlashlightStateEx'), flBuf = 0;
    var guestFlashlight = function (f) {
      if (!flBuf) flBuf = nativeFn('malloc')(400);
      HEAPU8_.fill(0, flBuf, flBuf + 400);
      if (!f) return flBuf;
      var cp = function (to, from) { w32(flBuf + to, r32(f + from)); }, setF = function (to, v) { dv.setFloat32(flBuf + to, v, true); };
      for (var o = 0; o < 44; o += 4) cp(o, o); // origin, orientation, near, far, FOVs
      [48, 52, 56, 60].forEach(function (o, k) { setF(o, k & 1 ? 1 : -1); }); // ortho bounds (m_bOrtho off)
      cp(64, 44); cp(68, 48); cp(72, 52); cp(76, 32); // quadratic, linear, constant attenuation; m_FarZAtten from the far plane
      for (var c = 0; c < 16; c += 4) cp(80 + c, 56 + c); // colour
      setF(96, 1); // brightness scale (lifted_shadow_mgr.cpp folds it into the colour)
      w32(flBuf + 100, wrap('ITexture', r32(f + 72))); cp(108, 76); // spotlight texture and frame
      HEAPU8_[flBuf + 112] = HEAPU8_[f + 80]; HEAPU8_[flBuf + 113] = HEAPU8_[f + 81]; // m_bEnableShadows, m_bDrawShadowFrustum
      for (var sh = 0; sh < 24; sh += 4) cp(116 + sh, 84 + sh); // shadow map resolution, filter size, slope bias, depth bias, jitter, attenuation
      cp(144, 108); // shadow quality
      return flBuf;
    };
    MISSING['IShaderDynamicAPI.GetFlashlightState'] = function () { return guestFlashlight(table.get(wrappers[flRow.w])(r32(r32(esp() + 4) + 4), arg(1))); };
    MISSING['IShaderDynamicAPI.GetFlashlightStateEx'] = function () {
      var f = table.get(wrappers[flExRow.w])(r32(r32(esp() + 4) + 4), arg(1), arg(2));
      if (arg(2) && r32(arg(2))) w32(arg(2), wrap('ITexture', r32(arg(2))));
      return guestFlashlight(f);
    };
    tables.IShaderDynamicAPI = tables.IShaderDynamicAPI.filter(function (r) { return r.name !== 'SetAmbientLightColor'; }).map(function (r) { return Object.assign({}, r, { slot: moved[r.slot] !== undefined ? moved[r.slot] : r.slot }); });
    // The fork has no such method. Integer-HDR lightmaps are stored at 1/16, which is what the fork's own light scale constant (16) undoes.
    MISSING['IShaderShadow.GetLightMapScaleFactor'] = function () { retF(table.get(wrappers[hdrRow.w])(table.get(nativeIface)(0)) === 1 ? 16 : 1); };
    tables.IMaterialVar = tables.IMaterialVar.map(function (r) { return Object.assign({}, r, { slot: r.slot >= 1 ? r.slot + 1 : r.slot }); }); // the fork's header carries a matching slot 1
  }
  // The original Portal's library against the fork: the few SDK 2013 differences.
  function fixTablesP1() {
    var byName = function (rows, n) { return rows.filter(function (r) { return r.name === n; })[0]; };
    MISSING['IShaderDynamicAPI.GetPixelFogCombo1'] = function () { return table.get(table.get(nativeIface)(7))(r32(r32(esp() + 4) + 4), arg(1)); }; // lifted_shaders.cpp, helper 7
    // LightState_t: SDK 2013 has m_bStaticLightVertex before m_bStaticLightTexel, the fork the other way round
    var lsRow = byName(tables.IShaderDynamicAPI, 'GetDX9LightState');
    MISSING['IShaderDynamicAPI.GetDX9LightState'] = function () { var p = arg(1), t; table.get(wrappers[lsRow.w])(r32(r32(esp() + 4) + 4), p); t = HEAPU8_[p + 5]; HEAPU8_[p + 5] = HEAPU8_[p + 6]; HEAPU8_[p + 6] = t; };
    // Portal's VMaterialSystem080 isn't the SDK's: slot 126, the only one the library calls, is GetRenderBackend (IsOpenGL() in
    // the headers compares it with RENDER_BACKEND_TOGL). The fork renders through ToGL. Slots from 126 on aren't trusted.
    tables.IMaterialSystem = tables.IMaterialSystem.filter(function (r) { return r.slot < 126; });
    MISSING['IMaterialSystem[126]'] = function () { return 2; };
    var dlRow = byName(tables.ITexture, 'Download');
    MISSING['ITexture.BDownload'] = function () { table.get(wrappers[dlRow.w])(r32(r32(esp() + 4) + 4), arg(1), arg(2)); return 1; };
  }
  // Portal 2's command buffers number their opcodes 0 to 16, read from the interpreter in shaderapidx9.so; the fork's are
  // 0, 1, 2, 256 and up. Same layout of ints, so copy into a flat fork-numbered buffer. Unknown opcodes are skipped by size and counted.
  var eyeRow, bindStdRow, cmdNative = 0, cmdBuf = 0, CMD_SIZE = { 5: 8, 13: 8, 14: 48, 15: 28, 16: 8 }, CMD_MAP = { 3: 256, 4: 257, 6: 259, 8: 264, 9: 512, 10: 513, 11: 1024, 12: 1025 }, eyeTmp = 0, cmdSeen = {};
  // The top bit of Portal 2's bind flags asks for an sRGB read; the fork only sets that per snapshot, so it goes through the native side.
  function bindSRGB(sampler, flags) { if (bindFlagsSeen) bindFlagsSeen[sampler + ':' + (flags >>> 0).toString(16)] = 1; table.get(table.get(nativeIface)(5))(sampler, flags | 0); } // lifted_shaders.cpp reads the sRGB and shadow-depth bits
  var bindFlagsSeen = null; // tests: Module.p2lifted.bindFlags() records sampler:top-byte pairs
  // Portal 2's TEXTURE_LOCAL_ENV_CUBEMAP: the render context's local cubemap, bound natively (lifted_shaders.cpp, helper 6)
  var LOCAL_CUBE = 25;
  function bindLocalCube(sampler) { table.get(table.get(nativeIface)(6))(sampler); }
  function translateCommands(p, n, depth) {
    if (!cmdBuf) cmdBuf = nativeFn('malloc')(0x40000);
    if (depth > 20) throw Stop('command buffer nesting too deep');
    for (;;) {
      var op = r32(p), size;
      cmdSeen[op] = (cmdSeen[op] || 0) + 1;
      if (op === 0) return n;
      if (op === 1) { p = r32(p + 4); continue; }
      if (op === 2) { n = translateCommands(r32(p + 4), n, depth + 1); p += 8; continue; }
      if (watch && op === 3 && r32(p + 4) <= 12 && r32(p + 4) + r32(p + 8) > 12) { var off3 = (12 - r32(p + 4)) * 16, k3 = 'reg' + r32(p + 4) + ' n' + r32(p + 8) + ' ' + [12, 16, 20, 24].map(function (o) { return +dv.getFloat32(p + o + off3, true).toPrecision(4); }).join(','); pcSites[k3] = (pcSites[k3] || 0) + 1; }
      // Standard textures bind straight away: the native path knows the current lightmap page, the fork's command uses a cached handle table.
      if (traceOn && (op === 9 || op === 10) && trace.length < 400) trace.push('cmd bind' + op + ' s' + (r32(p + 4) & 15) + ' ' + (r32(p + 8) >>> 0).toString(16));
      if (op === 9) {
        if (watch) { var bk9 = 'cmd s' + (r32(p + 4) & 15) + ' id' + r32(p + 8); bindSeen[bk9] = (bindSeen[bk9] || 0) + 1; }
        bindSRGB(r32(p + 4) & 15, r32(p + 4));
        if (r32(p + 8) === LOCAL_CUBE) bindLocalCube(r32(p + 4) & 15); else table.get(wrappers[bindStdRow.w])(cmdNative, r32(p + 4) & 15, STD_TEX[r32(p + 8)]);
        p += 12;
        continue;
      }
      if (op === 3 || op === 4) { size = 12 + r32(p + 8) * 16; if (traceOn && trace.length < 400) { var tc = []; for (var ti = 0; ti < Math.min(r32(p + 8), 6) * 4; ti++) tc.push(+dv.getFloat32(p + 12 + ti * 4, true).toFixed(3)); trace.push('cmd ' + (op === 4 ? 'v' : 'p') + 'c' + r32(p + 4) + 'x' + r32(p + 8) + ' ' + tc.join('/')); } if (constWatch) { var ck = 'cmd ' + (op === 4 ? 'v' : 'p') + r32(p + 4) + 'x' + r32(p + 8); constWatch[ck] = (constWatch[ck] || 0) + 1; } }
      else if (op === 8 || op === 9 || op === 10) size = 12;
      else if (op === 6 || op === 11 || op === 12) size = 8;
      else if (op === 7) { // eye position in a pixel constant, with the caller's w
        if (!eyeTmp) eyeTmp = nativeFn('malloc')(16);
        table.get(wrappers[eyeRow.w])(cmdNative, eyeTmp);
        w32(cmdBuf + n, 256); w32(cmdBuf + n + 4, r32(p + 4)); w32(cmdBuf + n + 8, 1);
        HEAPU8_.copyWithin(cmdBuf + n + 12, eyeTmp, eyeTmp + 12);
        w32(cmdBuf + n + 24, r32(p + 8));
        n += 28; p += 12;
        continue;
      }
      else if (CMD_SIZE[op]) { p += CMD_SIZE[op]; continue; }
      else throw Stop('unknown command opcode ' + op);
      if (n + size + 8 > 0x40000) throw Stop('command buffer too long');
      HEAPU8_.copyWithin(cmdBuf + n, p, p + size);
      w32(cmdBuf + n, CMD_MAP[op]);
      if (watch && op === 10) { var bk10 = 'op10 s' + (r32(p + 4) & 15) + ' h' + r32(p + 8); if ((r32(p + 4) & 15) === 1) bindSeen[bk10] = (bindSeen[bk10] || 0) + 1; }
      if (op === 10) { bindSRGB(r32(p + 4) & 15, r32(p + 4)); w32(cmdBuf + n + 4, r32(p + 4) & 15); } // the fork's command takes no bind flags
      n += size; p += size;
    }
  }
  // Instance commands: what the real shader API runs per draw. Numbers come from the SDK's enum and match the library's writers.
  // Modulation becomes plain constants; lighting goes to the fork's own commands. 3, 4, 8, 9, 10 aren't handled yet and are counted.
  var instArrays = new Map(), lastColorVar = 0, lastAlphaVar = 0, instSeen = {}, BASE_INST = 0x146644, BASE_PASS = 0x146648;
  var INST_SIZE = { 3: 4, 4: 4, 5: 8, 6: 4, 7: 8, 8: 8, 9: 8, 10: 8, 11: 20, 12: 28, 13: 24, 14: 28, 15: 24, 16: 20, 17: 8, 18: 24 }; // sizes from the writers in the library
  function emitConst(n, op, reg, x, y, z, w) {
    w32(cmdBuf + n, op); w32(cmdBuf + n + 4, reg); w32(cmdBuf + n + 8, 1);
    dv.setFloat32(cmdBuf + n + 12, x, true); dv.setFloat32(cmdBuf + n + 16, y, true); dv.setFloat32(cmdBuf + n + 20, z, true); dv.setFloat32(cmdBuf + n + 24, w, true);
    return n + 28;
  }
  function runInstanceCommands(p, n, depth) {
    if (depth > 8) throw Stop('instance command nesting too deep');
    var alpha = lastAlphaVar ? dv.getFloat32(lastAlphaVar + 12, true) : 1;
    for (;;) {
      var op = r32(p);
      instSeen[op] = (instSeen[op] || 0) + 1;
      if (op === 0) return n;
      if (op === 1) { p = r32(p + 4); continue; }
      if (op === 2) { n = runInstanceCommands(r32(p + 4), n, depth + 1); p += 8; continue; }
      if (!INST_SIZE[op]) throw Stop('unknown instance command ' + op);
      var reg = r32(p + 4), x = op >= 11 && op !== 17 ? dv.getFloat32(p + 8, true) : 1, y = op >= 11 && op !== 17 ? dv.getFloat32(p + 12, true) : 1, z = op >= 11 && op !== 17 ? dv.getFloat32(p + 16, true) : 1, scale = op === 12 || op === 13 || op === 14 || op === 15 || op === 18 ? dv.getFloat32(p + 20, true) : 1, extra = op === 12 || op === 14 ? dv.getFloat32(p + 24, true) : alpha;
      if (op === 5) { w32(cmdBuf + n, 261); w32(cmdBuf + n + 4, reg); n += 8; }
      else if (op === 7) { w32(cmdBuf + n, 262); w32(cmdBuf + n + 4, reg); n += 8; }
      else if (op === 6) { w32(cmdBuf + n, 263); n += 4; }
      else if (op === 11 || op === 17) n = emitConst(n, 256, reg, x, y, z, alpha);
      else if (op === 13) n = emitConst(n, 256, reg, x, y, z, scale);
      else if (op === 12 || op === 14) n = emitConst(n, 256, reg, x * scale, y * scale, z * scale, extra);
      else if (op === 15) n = emitConst(n, 256, reg, x * scale, y * scale, z * scale, scale); // LINEARSCALE_SCALEINW
      else if (op === 16) n = emitConst(n, 257, reg, x, y, z, alpha);
      else if (op === 18) n = emitConst(n, 257, reg, x * scale, y * scale, z * scale, alpha);
      p += INST_SIZE[op];
    }
  }
  function drawInstance() {
    var arr = r32(lo + BASE_INST), pass = r32(lo + BASE_PASS), inst = arr ? r32(arr + pass * 4) : 0, buf = inst ? r32(inst + 4) : 0;
    if (!buf) return;
    if (!cmdBuf) cmdBuf = nativeFn('malloc')(0x40000);
    var n = runInstanceCommands(buf, 0, 0);
    w32(cmdBuf + n, 0);
    table.get(wrappers[instEcb.w])(instApi, cmdBuf);
  }
  var instEcb, instApi = 0;
  function vtableFor(cls) {
    var rows = tables[cls];
    if (!rows) throw Stop('no table for ' + cls);
    if (rows.vt) return rows.vt;
    var total = 256, vt = nativeFn('malloc')(total * 4);
    for (var k = 0; k < total; k++) w32(vt + k * 4, stub(cls + '[' + k + ']', MISSING[cls + '[' + k + ']'] || (function (k2) { return function () { throw Stop('unknown interface slot ' + cls + '[' + k2 + ']'); }; })(k)));
    rows.forEach(function (r) { w32(vt + r.slot * 4, stub(cls + '.' + r.name, makeSlot(cls, r, false))); });
    rows.vt = vt;
    return vt;
  }
  function wrap(cls, p) {
    p >>>= 0;
    if (!p) return 0;
    var key = cls + ':' + p, g = proxies.get(key);
    if (!g) { g = nativeFn('malloc')(8); w32(g, vtableFor(cls)); w32(g + 4, p); proxies.set(key, g); }
    return g;
  }
  function makeSlot(cls, r, direct) {
    var hand = MISSING[cls + '.' + r.name];
    if (hand) return hand;
    if (r.w === undefined) return function () { throw Stop('unimplemented interface slot ' + cls + '.' + r.name + ' [' + r.slot + ']'); };
    var f = table.get(wrappers[r.w]), kinds = r.a, rk = r.r;
    return function () {
      var cubeOnly = false, s0 = esp(), sret = rk === 'S', sp = s0 + (sret ? 12 : 8), self = r32(s0 + (sret ? 8 : 4)), a = [direct ? self : r32(self + 4)], out = sret ? r32(s0 + 4) : 0;
      if (sret) a.push(out);
      // recent calls, for crash reports: raw values, formatted only when read (building the string here took about 7% of a frame)
      var rec = ring[ringAt++ & 63] || (ring[(ringAt - 1) & 63] = new Array(9)); rec[0] = cls; rec[1] = r.name; rec[2] = r32(s0); for (var rn = 0; rn < 6; rn++) rec[3 + rn] = r32(sp + rn * 4);
      for (var k = 0; k < kinds.length; k++) {
        var t = kinds[k];
        if (t === 'x') { if (a.length > 1) bindSRGB(a[1], r32(sp)); sp += 4; continue; } // Portal 2's bind flags
        if (t === 'T') { var id = r32(sp); sp += 4; if (id >= STD_TEX.length) throw Stop('standard texture id ' + id); if (id === LOCAL_CUBE && r.name === 'BindStandardTexture') cubeOnly = true; if (watch) { var bk = 'direct s' + a[1] + ' id' + id; bindSeen[bk] = (bindSeen[bk] || 0) + 1; } a.push(STD_TEX[id]); continue; }
        if (t === 'f') { a.push(dv.getFloat32(sp, true)); sp += 4; }
        else if (t === 'd') { a.push(dv.getFloat64(sp, true)); sp += 8; }
        else if (t === 'i') { a.push(dv.getInt32(sp, true)); sp += 4; }
        else { var g = r32(sp); sp += 4; a.push(g && t === 'P:IMaterialVar' ? g : g ? r32(g + 4) : 0); }
      }
      if (watch && r.name === 'SetPixelShaderConstant' && a[1] <= 12 && a[1] + a[3] > 12) { var site = (r32(esp()) - lo).toString(16), off = (12 - a[1]) * 16, e0 = pcSites[site] || (pcSites[site] = { n: 0, reg: a[1], count: a[3] }); e0.n++; e0.last = [0, 4, 8, 12].map(function (k) { return +dv.getFloat32(a[2] + off + k, true).toPrecision(4); }).join(','); e0.bits = r32(a[2] + off).toString(16); }
      if (traceOn && blendOne && cls === 'IShaderShadow' && r.name === 'BlendFunc') a[1] = 1; // tests: Module.p2lifted.blendOne(), additive without source alpha
      if (traceOn && trace.length < 400) {
        var tv = a.slice(1).map(function (x) { return typeof x === 'number' ? x : String(x); });
        if (/ShaderConstant/.test(r.name) && a[2]) { var cv = []; for (var ci = 0; ci < Math.min(a[3] | 0, 8) * 4; ci++) cv.push(+dv.getFloat32(a[2] + ci * 4, true).toFixed(3)); tv.push(cv.join('/')); }
        trace.push(cls + '.' + r.name + '(' + tv.join(',') + ')');
      }
      if (constWatch && /ShaderConstant/.test(r.name)) {
        var ck2 = r.name + ' ' + a[1] + 'x' + a[3]; constWatch[ck2] = (constWatch[ck2] || 0) + 1;
        if (/Vertex/.test(r.name) && a[1] === 48 && a[2]) constWatch['last ' + ck2] = [0, 4, 8, 12].map(function (o) { return +dv.getFloat32(a[2] + o, true).toFixed(4); }).join('/') + ' @' + ((r32(s0) - lo) >>> 0).toString(16);
      }
      if (cubeOnly) { bindLocalCube(a[1]); return undefined; }
      var v = f.apply(null, a);
      if (sret) { regs.esp.value = (regs.esp.value + 4) | 0; return out; } // the callee pops the hidden pointer
      if (rk === 'v') return undefined;
      if (rk === 'f' || rk === 'd') { retF(v); return undefined; }
      if (rk === 'i') return v;
      return rk === 'P:IMaterialVar' ? v : wrap(rk.slice(2), v);
    };
  }
  function mapVars(params) {
    if (varsMapped || !params) return;
    var v = r32(params);
    if (!v) return;
    var vt = r32(v);
    tables.IMaterialVar.forEach(function (r) { varIdx.set(r32(vt + r.slot * 4), makeSlot('IMaterialVar', r, true)); });
    varsMapped = true;
    if (P1) return; // the fork's slot 1 is Portal 2's; the original Portal's slots are the SDK's, so position k is row k
    var isEnv = table.get(r32(vt + 4)); // slot 1, added to the fork's header
    varIdx.set(r32(vt + 4), function () { return isEnv(r32(esp() + 4)) & 1; });
  }

  // Libc goes to the engine's own, called with the same integer arguments.
  var NATIVE = { strlen: 1, strcmp: 2, strcpy: 2, strchr: 2, strstr: 2, strncpy: 3, strncat: 3, strcasecmp: 2, memcmp: 3, tolower: 1, toupper: 1, strdup: 1, strpbrk: 2, vsnprintf: 4, malloc: 1, free: 1, realloc: 2, strtol: 3, getenv: 1, strcasestr: 2, wcslen: 1, towlower: 1, towupper: 1 };
  function nativeFn(n) { var f = Module['_' + n] || (typeof wasmExports !== 'undefined' && wasmExports[n]); if (!f) throw Stop('engine has no ' + n); return f; }
  var LIBC = {
    memcpy: function () { HEAPU8_.copyWithin(arg(0), arg(1), arg(1) + arg(2)); return arg(0); }, memmove: function () { HEAPU8_.copyWithin(arg(0), arg(1), arg(1) + arg(2)); return arg(0); },
    memset: function () { HEAPU8_.fill(arg(1) & 255, arg(0), arg(0) + arg(2)); return arg(0); },
    __cxa_atexit: function () { return 0; }, abort: function () { throw Stop('guest abort()'); }, ThreadGetCurrentId: function () { return 1; },
    Msg: function () { console.log('[lifted] ' + cstr(arg(0))); return 0; }, Warning: function () { console.warn('[lifted] ' + cstr(arg(0))); return 0; }, _Z6ConMsgPKcz: function () { return 0; }, _Z10DevWarningPKcz: function () { return 0; },
    Error: function () { throw Stop('guest Error(): ' + cstr(arg(0))); },
    GetCPUInformation: function () { if (!LIBC.cpu) { var c = nativeFn('malloc')(256); HEAPU8_.fill(0, c, c + 256); w32(c, 256); HEAPU8_[c + 4] = 0x5f; HEAPU8_[c + 5] = 1; HEAPU8_[c + 6] = 1; LIBC.cpu = c; } return LIBC.cpu; },
    sprintf: function () { return nativeFn('vsnprintf')(arg(0), 0x100000, arg(1), esp() + 12); },
    __isoc99_sscanf: function () {
      var toks = cstr(arg(0)).trim().split(/\s+/), fmts = cstr(arg(1)).match(/%[a-z]+/g) || [], n = 0;
      for (var i = 0; i < fmts.length; i++) {
        var f = fmts[i], t = toks[n], v = f === '%f' ? parseFloat(t) : parseInt(t, 10);
        if (t === undefined || isNaN(v)) break;
        if (f === '%f') dv.setFloat32(arg(2 + n), v, true); else if (f === '%i' || f === '%d') w32(arg(2 + n), v); else throw Stop('sscanf format ' + f);
        n++;
      }
      return n;
    },
    strtod: function () { var t = cstr(arg(0)), m = t.match(/^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/); if (arg(1)) w32(arg(1), arg(0) + (m ? m[0].length : 0)); retF(m ? parseFloat(m[0]) : 0); },
    sincosf: function () { var x = F32(0); dv.setFloat32(arg(1), Math.sin(x), true); dv.setFloat32(arg(2), Math.cos(x), true); },
    pow: function () { retF(Math.pow(F64(0), F64(1))); }, powf: function () { retF(Math.pow(F32(0), F32(1))); }, atan2f: function () { retF(Math.atan2(F32(0), F32(1))); }, fmodf: function () { retF(F32(0) % F32(1)); },
  };
  [['sin', Math.sin], ['cos', Math.cos], ['tan', Math.tan], ['exp', Math.exp]].forEach(function (x) { LIBC[x[0]] = function () { retF(x[1](F64(0))); }; });
  [['sinf', Math.sin], ['cosf', Math.cos], ['tanf', Math.tan], ['asinf', Math.asin], ['acosf', Math.acos], ['atanf', Math.atan], ['expf', Math.exp], ['logf', Math.log], ['floorf', Math.floor], ['cbrtf', Math.cbrt]].forEach(function (x) { LIBC[x[0]] = function () { retF(x[1](F32(0))); }; });

  function memAlloc() {
    var obj = nativeFn('malloc')(4), vt = nativeFn('malloc')(16 * 4), mk = function (f) { return stub('IMemAlloc', f); };
    w32(obj, vt);
    for (var k = 0; k < 16; k++) w32(vt + k * 4, stub('IMemAlloc[' + k + ']', (function (k2) { return function () { throw Stop('unimplemented interface slot IMemAlloc[' + k2 + ']'); }; })(k)));
    var alloc = mk(function () { return nativeFn('malloc')(arg(1)); }), re = mk(function () { return nativeFn('realloc')(arg(1), arg(2)); }), fr = mk(function () { nativeFn('free')(arg(1)); return 0; });
    w32(vt, alloc); w32(vt + 4, re); w32(vt + 8, fr); w32(vt + 16, alloc); w32(vt + 20, re); w32(vt + 24, fr);
    return obj;
  }
  // ICommandLine: the library only asks whether developer flags are set (CheckParm, FindParm), and the page never sets them.
  LIBC.CommandLine = function () {
    if (!LIBC.cmd) {
      var obj = nativeFn('malloc')(4), vt = nativeFn('malloc')(32 * 4);
      w32(obj, vt);
      for (var k = 0; k < 32; k++) w32(vt + k * 4, stub('ICommandLine[' + k + ']', k === 3 || k === 10 ? function () { return 0; } : (function (k2) { return function () { throw Stop('unknown interface slot ICommandLine[' + k2 + ']'); }; })(k)));
      LIBC.cmd = obj;
    }
    return LIBC.cmd;
  };
  LIBC.CommandLine_Tier0 = LIBC.CommandLine; // the original Portal's tier0 name; it only calls CheckParm
  var cells = new Map(), tls = 0, afterMemory = [], dataAt = 0x60002000;
  // The library's code has text relocations, so what an import resolves to is part of the code and has to be known before memory is usable.
  function regionData(n) { var p = dataAt; dataAt += (n + 15) & ~15; if (dataAt > 0x60040000) throw Stop('import data area full'); return p; }
  function zeroed(n) { var p = nativeFn('malloc')(n); HEAPU8_.fill(0, p, p + n); return p; }
  function resolve(name, weak) {
    if (cells.has(name)) return cells.get(name);
    var a;
    if (name === 'g_pMemAlloc') { a = regionData(4); afterMemory.push(function () { w32(a, memAlloc()); }); }
    else if (name === 'g_VProfCurrentProfile') a = regionData(0x4000);
    else if (name === 'stderr') a = regionData(4);
    else if (/^_ZTV/.test(name)) a = regionData(64); // type_info vtables: only RTTI reads them
    else if (weak) a = 0;
    else if (name === '___tls_get_addr') a = stub(name, function () { return tls + r32(regs.eax.value + 4); });
    else if (NATIVE[name]) { (function (n, c) { a = stub(n, function () { var v = []; for (var k = 0; k < c; k++) v.push(arg(k)); return nativeFn(n).apply(null, v); }); })(name, NATIVE[name]); }
    else a = stub(name, LIBC[name] || function () { throw Stop('unimplemented import: ' + name); });
    cells.set(name, a);
    return a;
  }

  // The lifter is node-style source; a tiny require runs it here, as the browser lifter test does.
  function bin(u) { var x = new XMLHttpRequest(); x.open('GET', u, false); x.overrideMimeType('text/plain; charset=x-user-defined'); x.send(); if (x.status !== 200) throw Stop(u + ' ' + x.status); var t = x.responseText, a = new Uint8Array(t.length); for (var k = 0; k < t.length; k++) a[k] = t.charCodeAt(k) & 255; return a; }
  function text(u) { var x = new XMLHttpRequest(); x.open('GET', u, false); x.send(); if (x.status !== 200) throw Stop(u + ' ' + x.status); return x.responseText; }
  var sources = { 'iced-x86': '/lifter/node_modules/iced-x86/iced_x86.js', './lifter.js': '/lifter/lifter.js', './discover.js': '/lifter/discover.js', './elf.js': '/lifter/elf.js' }, modCache = {};
  function req(name) {
    if (name === 'util') return { TextDecoder: TextDecoder, TextEncoder: TextEncoder };
    if (name === 'path') return { join: function () { return Array.prototype.join.call(arguments, '/'); } };
    if (name === 'fs') return { readFileSync: function (p) { return bin(p); } };
    if (modCache[name]) return modCache[name].exports;
    var m = modCache[name] = { exports: {} };
    new Function('require', 'module', 'exports', '__dirname', 'process', text(sources[name]))(req, m, m.exports, '/lifter/node_modules/iced-x86', { argv: [] });
    return m.exports;
  }

  function call(addr) {
    var save = regs.esp.value, n = arguments.length - 1, sp = (save >>> 0) - 4 * (n + 1);
    w32(sp, 0x7ffffff0);
    for (var k = 0; k < n; k++) w32(sp + 4 + k * 4, arguments[k + 1]);
    regs.esp.value = sp;
    e.dispatch(addr);
    regs.esp.value = save;
    return regs.eax.value >>> 0;
  }
  var method = function (obj, slot) { var a = [r32(r32(obj) + slot * 4), obj]; for (var k = 2; k < arguments.length; k++) a.push(arguments[k]); return call.apply(null, a); };

  // Compiling the library blocks for tens of seconds if done when the engine asks for it, so it happens in the background before main starts.
  // That needs its addresses known without malloc: it gets a fixed region of the engine's memory, as the client library does.
  var REGION = 0x60000000, REGION_END = 0x64000000, X87_AT = REGION, TLS_AT = REGION + 0x1000, LOOKUP_AT = REGION + 0x40000;
  function layout(raw) {
    var size = 0, phoff = new DataView(raw.buffer).getUint32(28, true), phn = new DataView(raw.buffer).getUint16(44, true);
    for (var k = 0; k < phn; k++) { var d = new DataView(raw.buffer), p = phoff + k * 32; if (d.getUint32(p, true) === 1) size = Math.max(size, d.getUint32(p + 8, true) + d.getUint32(p + 20, true)); }
    return (REGION_END - size - 0x10000) & ~0xffff;
  }
  function buildLifted(mapped, L) {
    var functions = req('./discover.js').discover(mapped.image, mapped.pe).functions;
    var image = { read: function (a, c) { var o = mapped.pe.fileAt(a); return mapped.image.slice(o, o + c); }, u32: mapped.pe.u32, gotBase: mapped.pe.gotBase };
    var mod = new L.Module(image, functions, { lookupBase: LOOKUP_AT, x87Base: X87_AT, shared: true, sharedRegs: true });
    var built = mod.build();
    return { functions: functions, mod: mod, built: built };
  }
  var prepared = null;
  function prepare(done) {
    var name = LIB.split('/').pop(), steps = [
      ['reading', function (o) { o.L = req('./lifter.js'); o.raw = bin(LIB); o.base = layout(o.raw); }],
      ['loading', function (o) { o.mapped = req('./elf.js').mapElf(o.raw, o.base, resolve); }],
      ['translating', function (o) { o.result = buildLifted(o.mapped, o.L); }],
    ], o = {};
    // each step runs after the status line showing it is painted
    (function next(i) {
      if (i < steps.length) { Module.p2progress(name, steps[i][0]); setTimeout(function () {
        try { steps[i][1](o); } catch (err) { console.warn('[lifted shaders] background compile failed, compiling on demand: ' + err); Module.p2progress(name, null); done(); return; }
        next(i + 1);
      }, 30); return; }
      Module.p2progress(name, 'compiling');
      WebAssembly.compile(o.result.built.wasm).then(function (compiled) { o.compiled = compiled; prepared = o; Module.p2progress(name, null); done(); }, function (err) { Module.p2progress(name, null); done(err); });
    })(0);
  }
  if (typeof location !== 'undefined' && !(P1 && /[?&]nativeshaders\b/.test(location.search))) { // ?game=portal&nativeshaders uses the fork's own shaders
    Module.preRun = [].concat(Module.preRun || []);
    Module.preRun.push(function () {
      addRunDependency('p2lifted');
      try { prepare(function () { removeRunDependency('p2lifted'); }); }
      catch (err) { console.warn('[lifted shaders] background compile failed, compiling on demand: ' + err); removeRunDependency('p2lifted'); }
    });
  }

  function lift() {
    memory = Module.wasmMemory; HEAPU8_ = new Uint8Array(memory.buffer); dv = new DataView(memory.buffer); table = Module.wasmTable;
    var t0 = performance.now(), L = prepared ? prepared.L : req('./lifter.js'), raw = prepared ? prepared.raw : bin(LIB);
    x87Base = X87_AT; tls = TLS_AT;
    HEAPU8_.fill(0, REGION, LOOKUP_AT);
    afterMemory.splice(0).forEach(function (f) { f(); });
    regs = new WebAssembly.Instance(new WebAssembly.Module(L.regsModuleBytes())).exports;
    var base = prepared ? prepared.base : layout(raw);
    lib = req('./elf.js').mapElf(raw, base, resolve);
    HEAPU8_.set(lib.image, base); lo = base; imageEnd = base + lib.imageSize;
    var result = prepared ? prepared.result : buildLifted(lib, L), functions = result.functions, mod = result.mod, built = result.built;
    if (LOOKUP_AT + mod.span * 4 > base) throw Stop('lookup table overlaps the image');
    if (/liftcheck/.test(location.search)) {
      var again = buildLifted(req('./elf.js').mapElf(raw, base, resolve), L).built.wasm, same = again.length === built.wasm.length;
      for (var c = 0; same && c < again.length; c++) same = again[c] === built.wasm[c];
      console.log('[lifted shaders] background build matches real imports: ' + same);
    }
    HEAPU8_.fill(0, mod.lookupBase, mod.lookupBase + mod.span * 4);
    mod.fillLookup(memory);
    var env = Object.assign({ memory: memory }, L.hostMath(memory), {
      unimpl: function (id) { throw Stop('unimplemented x86: ' + built.gapNames[id]); },
      unresolved: function (a) {
        a >>>= 0;
        var f = a >= STUB_BASE ? (stubs[(a - STUB_BASE) / STUB_STEP] || {}).fn : varIdx.get(a);
        if (!f) throw Stop('call to an address that is not a function: 0x' + a.toString(16) + (a >= lo && a < imageEnd ? ' image+0x' + (a - lo).toString(16) : ' outside image') + ' last=' + last + ' ret=image+0x' + (r32(esp()) - lo).toString(16) + ' arg0=0x' + r32(esp() + 4).toString(16));
        stubCalls++;
        if (watch) {
          lastStub = a >= STUB_BASE ? stubs[(a - STUB_BASE) / STUB_STEP].name : 'var:' + a;
          var now = performance.now();
          if (now - lastBeacon > 2000 || (fineFrom && stubCalls >= fineFrom && fine++ < 60000)) { lastBeacon = now; beacon(); }
        }
        var r = f();
        if (r !== undefined) regs.eax.value = r;
        regs.esp.value = (regs.esp.value + 4) | 0;
      },
    });
    e = new WebAssembly.Instance(prepared ? prepared.compiled : new WebAssembly.Module(built.wasm), { env: env, regs: regs }).exports;
    regs.esp.value = nativeFn('malloc')(0x400000) + 0x400000 - 64;
    console.log('[lifted shaders] ' + functions.length + ' functions, ' + (built.wasm.length / 1e6).toFixed(2) + ' MB, ' + Math.round(performance.now() - t0) + ' ms');
    lib.init.forEach(function (f) { if (f && f !== 0xffffffff) call(f); });
    dll = call(lib.exportsByName.CreateInterface, cstrAlloc('ShaderDLL004'), 0);
  }

  var SLOT_MAP = { 0: 0, 1: 1, 2: 2, 3: 4, 4: 5, 5: 6, 10: 7, 11: 8, 12: 9, 13: 10, 15: 11 }, PARAM_FIELD = { 6: 0, 7: 4, 8: 8, 9: 12, 14: 16 }; // ShaderParamInfo_t: name, help, type, default, flags
  // Modulation flags. Fork: color 1, alpha 2, flashlight 4, baked lighting 8, editor 0x10. Portal 2, from ComputeModulationFlags:
  // flashlight 2, editor 8, 0x10 and 0x20 from a render parameter, 4 gated on config bytes. It has no color or alpha flags: those are instance commands.
  // Baked lighting as 0x10 is a best guess; 4 and 0x20 have no fork twin and are dropped.
  function modToGuest(m) { return (m & 4 ? 2 : 0) | (m & 0x10 ? 8 : 0) | (m & 8 ? 0x10 : 0); }
  function modToNative(m) { return (m & 2 ? 4 : 0) | (m & 8 ? 0x10 : 0) | (m & 0x10 ? 8 : 0); }
  var cfg = 0, nativeFactory = 0;
  var guestFactory = function () { return stub('factory', function () {
    var n = cstr(arg(0)), rc = arg(1);
    if (rc) w32(rc, 0);
    var nf = table.get(nativeIface);
    if (/MaterialSystemHardwareConfig/.test(n)) return wrap('IMaterialSystemHardwareConfig', nf(0));
    if (/ShaderSystem/.test(n)) return wrap('IShaderSystem', nf(1));
    if (P1 && /VMaterialSystemConfig/.test(n)) return table.get(nativeFactory)(arg(0), 0); // SDK 2013's MaterialSystem_Config_t is the fork's
    if (/VMaterialSystemConfig/.test(n)) { if (!cfg) { cfg = zeroed(1024); dv.setFloat32(cfg + 0x10, 2.2, true); [0x49, 0x4a, 0x4c, 0x4d].forEach(function (o) { HEAPU8_[cfg + o] = 1; }); if (!/[?&]noshadowdepth\b/.test(location.search)) HEAPU8_[cfg + 0x5c] = 1; } return cfg; } // Portal 2's layout, by how the library uses it: flags dword at 0x34 stays 0 (nothing disabled), the show/enable bools are on, 0x5c m_bShadowDepthTexture on (flashlight shadow maps; private SDK order: window size limits 0x50, AA quality 0x58, then the bools), 0x5f and 0x60 (paint, it seems) off
    if (/VMaterialSystem/.test(n)) return wrap('IMaterialSystem', nf(2));
    console.warn('[lifted shaders] factory has no ' + n);
    return 0;
  }); };

  return {
    init: function (w, n, native) {
      HEAPU8_ = new Uint8Array(Module.wasmMemory.buffer); dv = new DataView(Module.wasmMemory.buffer);
      for (var k = 0; k < n; k++) wrappers.push(r32(w + k * 4));
      nativeIface = native;
      tables = JSON.parse(text(P1 ? '/lifted_shaders_p1.json' : '/lifted_shaders.json'));
      if (P1) fixTablesP1(); else fixTables();
    },
    connect: function (factory, isMS) { nativeFactory = factory; if (!e) lift(); return method(dll, 0, guestFactory(), isMS) & 0xff; },
    count: function () { return method(dll, 2); },
    shader: function (i) { return method(dll, 3, i); },
    call: function (s, slot, a, n) {
      var v = [s, slot];
      last = 'shader ' + s.toString(16) + ' slot ' + slot;
      for (var k = 0; k < n; k++) v.push(r32(a + k * 4));
      if (P1) { // the guest's IShader is the fork's: same slots, same arguments
        if (slot === 1 || slot === 3 || slot === 4 || slot === 5 || slot === 10 || slot === 11 || slot === 12 || slot === 13) mapVars(v[2]);
        if (slot === 4) v[3] = wrap('IShaderInit', v[3]);
        if (slot === 5) { lastParams = v[2]; lastShader = s; v[4] = wrap('IShaderShadow', v[4]); v[5] = wrap('IShaderDynamicAPI', v[5]); }
        if (slot === 10) v[3] = wrap('IShaderDynamicAPI', v[3]);
        return method.apply(null, v) | 0;
      }
      if (slot === 5) { lastParams = v[2]; lastShader = s; if (watch && v[3] !== undefined && !byShader[s]) byShader[s] = v[2]; }
      if (slot === 1 || slot === 3 || slot === 4 || slot === 5 || slot === 10 || slot === 11 || slot === 12 || slot === 13) mapVars(v[2]);
      if (slot === 4) v[3] = wrap('IShaderInit', v[3]);
      if (slot === 5 && v[5]) instApi = v[5];
      if (slot === 5) { v[4] = wrap('IShaderShadow', v[4]); v[5] = wrap('IShaderDynamicAPI', v[5]); }
      if (slot === 5) { // Portal 2's DrawElements also takes per-pass instance data; one array per snapshot, found by its context pointer
        var inst = instArrays.get(v[7]);
        if (!inst) { inst = zeroed(64 * 4); instArrays.set(v[7], inst); }
        v.push(inst);
        lastColorVar = r32(v[2] + 4 * 4); lastAlphaVar = r32(v[2] + 5 * 4);
      }
      if (slot === 10) v[3] = wrap('IShaderDynamicAPI', v[3]);
      // Native slots follow the fork's IShader. Portal 2's has GetParamCount and GetParamInfo instead of per-field getters.
      var info = PARAM_FIELD[slot];
      if (info !== undefined) return r32(method(s, 3, v[2]) + info) | 0;
      if (slot === 5) v[3] = modToGuest(v[3]);
      v[1] = SLOT_MAP[slot];
      if (slot === 5 && traceName && cstr(method(s, 0)).toLowerCase().indexOf(traceName) === 0) traceOn = true; // tests: traceShader
      var res;
      try { res = method.apply(null, v) | 0; } finally { traceOn = false; }
      return slot === 10 ? modToNative(res) : res;
    },
    owns: function (p) { var vt = r32(p); return vt >= lo && vt < imageEnd ? 1 : 0; },
    calls: function () { return ringAt; },
    commands: function () { return cmdSeen; },
    instanceCommands: function () { return instSeen; },
    pcLog: function () { return pcLog; },
    pcSites: function () { return pcSites; },
    dxSeen: function () { return dxSeen; },
    bindSeen: function () { return bindSeen; },
    enableSeen: function () { return enableSeen; },
    dumpShader: function (name) {
      for (var s in byShader) if (cstr(method(+s, 0)).toLowerCase().indexOf(name) === 0) { lastShader = +s; lastParams = byShader[s]; return this.dumpVars(); }
      return null;
    },
    lastShaderName: function () { return lastShader ? cstr(method(lastShader, 0)) : ''; }, // the shader of the last DrawElements (crash reports)
    shaderNames: function () { return Object.keys(byShader).map(function (s) { return cstr(method(+s, 0)); }); },
    dumpVars: function () {
      var out = { shader: cstr(method(lastShader, 0)), count: method(lastShader, 2), rows: [] }, gl = tables.IMaterialVar;
      for (var k = 0; k < out.count && k < 80; k++) {
        var info = method(lastShader, 3, k), v = r32(lastParams + k * 4);
        out.rows.push([k, cstr(r32(info)), 'ptype' + r32(info + 8), 'def=' + (r32(info + 12) ? cstr(r32(info + 12)) : ''), 'type' + (HEAPU8_[v + 0x1c] & 15), 'int' + r32(v + 8), [12, 16, 20, 24].map(function (o) { return +dv.getFloat32(v + o, true).toPrecision(3); }).join(','), 'str=' + (r32(v + 4) ? cstr(r32(v + 4)).slice(0, 30) : '')].join(' '));
      }
      return out;
    },
    watchConstants: function () { var w = constWatch; constWatch = {}; return w; },
    blendOne: function (on) { blendOne = !!on; return blendOne; },
    tracing: function () { return traceOn; },
    bindFlags: function () { var b = bindFlagsSeen; bindFlagsSeen = {}; return b; },
    traceShader: function (name) { var t = trace; trace = []; traceName = name ? name.toLowerCase() : null; return t; },
    recent: function () { var o = []; for (var k = Math.max(0, ringAt - 64); k < ringAt; k++) o.push(ringText(ring[k & 63])); return o; },
    destroy: function (p) { method(p, 1); }, // GCC's deleting destructor is the second destructor slot
  };
})();
