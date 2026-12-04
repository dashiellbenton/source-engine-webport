// Run a lifted i386 ELF library in node on stubs. So far this answers one question: does Portal 2's stdshader_dx9.so
// start, connect, and list its shaders? Every interface slot and import without a stub aborts by name.
//   node run_elf.js <install>/bin/linux32/stdshader_dx9.so
'use strict';
const fs = require('fs');
const { Module, hostMath, X87_BASE } = require('./lifter.js');
const { discover } = require('./discover.js');
const { mapElf } = require('./elf.js');

const BASE = 0x02000000, LOOKUP = 0x08000000, HEAP = 0x09000000, STACK_TOP = 0x0f000000, STUB_BASE = 0x00100000, STUB_STEP = 16;
const memory = new WebAssembly.Memory({ initial: 4096 });
const e = {}; // lifted module exports
const rt = require('./guest_runtime.js')({ memory, e, STUB_BASE, STUB_STEP, x87Base: X87_BASE, arena: HEAP, arenaSize: 0x05000000, known: process.env.KNOWN_IFACES ? new Set(process.env.KNOWN_IFACES.split(',')) : null });
const { Stop, u8, dv, r32, w32, cstr, malloc, stubs, stub, arg, call, method, resolve, iface, factory, asked, retF } = rt;
const lib = mapElf(fs.readFileSync(process.argv[2]), BASE, resolve);
u8.set(lib.image, BASE);
// The vmi class inherits catch and two-argument upcast from the runtime already in the library.
if (rt.vmiVt && lib.exportsByName._ZTIN10__cxxabiv120__si_class_type_infoE) { const si = r32(r32(lib.exportsByName._ZTIN10__cxxabiv120__si_class_type_infoE)); w32(rt.vmiVt + 8 + 4 * 4, r32(si + 4 * 4)); w32(rt.vmiVt + 8 + 5 * 4, r32(si + 5 * 4)); }
const t0 = Date.now();
const { functions } = discover(Buffer.from(lib.image), lib.pe);
const image = { read(a, c) { const o = lib.pe.fileAt(a); return lib.image.slice(o, o + c); }, u32: lib.pe.u32 };
const mod = new Module(image, functions, { lookupBase: LOOKUP });
const { wasm, gapNames } = mod.build();
mod.fillLookup(memory);
console.log('lifted', functions.length, 'functions,', (wasm.length / 1e6).toFixed(2), 'MB in', Date.now() - t0, 'ms');

const imports = { env: { memory, ...hostMath(memory),
  unimpl(id) { throw new Stop('unimplemented x86: ' + gapNames[id]); },
  unresolved(a) {
    a >>>= 0;
    if (a < STUB_BASE || a >= STUB_BASE + stubs.length * STUB_STEP) throw new Stop('call to an address that is not a function: 0x' + a.toString(16));
    const r = stubs[(a - STUB_BASE) / STUB_STEP].fn();
    if (r !== undefined) e.g_eax.value = r;
    e.g_esp.value += 4; // pop the return address; cdecl and GCC methods leave arguments to the caller
  },
} };


WebAssembly.instantiate(wasm, imports).then(({ instance }) => {
  Object.assign(e, instance.exports);
  e.g_esp.value = STACK_TOP;
  try {
    for (const f of lib.init) if (f && f !== 0xffffffff) call(f);
    console.log('init_array:', lib.init.length, 'constructors ran');
    if (process.argv[3]) { // any library: just create the named interface and report it
      const obj = call(lib.exportsByName.CreateInterface, strAlloc(process.argv[3]), malloc(4));
      console.log('CreateInterface', process.argv[3], '->', obj.toString(16));
      if (process.argv[3] === 'GameMovement001') {
        // Real ProcessMovement on a fake player: its virtuals log and return 0, so one run lists what movement needs.
        const seen = new Map(), order = [];
        const fake = (label, size, slots = 800, ret = {}) => { const v = malloc(4 * slots), o = malloc(size); for (let k = 0; k < slots; k++) { const off = k * 4, name = label + '+0x' + off.toString(16); w32(v + k * 4, stub(name, () => { const ra = (r32(e.g_esp.value) - BASE).toString(16); if (!seen.has(name)) order.push(name + ' from ' + ra + ' mvz ' + (typeof mvWatch === 'number' ? dv.getFloat32(mvWatch + 0xa4, true).toFixed(1) : '?')); seen.set(name, (seen.get(name) || 0) + 1); return ret[off] ? ret[off]() : 0; })); } w32(o, v); return o; };
        var mvWatch;
        let player = 0;
        player = fake('player', 0x4000, 800, { 0xc: () => player + 0x2e8 }); const mv = malloc(0x400); mvWatch = mv;
        // Entity list slot 1 holds the player: entries are 24 bytes, +4 entity, +8 serial. Handle 1 is index 1, serial 0.
        w32(r32(player) - 8, 0); w32(r32(player) - 4, BASE + 0xde23e8); // CPortal_Player's typeinfo, for the game's dynamic_casts
        const entTable = r32(BASE + 0x11b0d9c); console.log('entity table', entTable.toString(16), 'slot 1 serial', r32(entTable + 24 + 8)); w32(entTable + 24 + 4, player); w32(entTable + 24 + 8, 0); w32(player + 0x2e8, 1); w32(mv + 4, 1);
        w32(player + 0x13cc, 0xffffffff);
        const views = malloc(0x100);
        w32(BASE + 0x12177d8, fake('gamerules', 0x100, 200, { 0x7c: () => views }));
        const gv = malloc(0x100); dv.setFloat32(gv + 0x10, 1 / 60, true); w32(BASE + 0x129801c, gv);
        dv.setFloat32(player + 0xf60, 1, true);
        const f = (a) => dv.getFloat32(a, true), sf = (a, v) => dv.setFloat32(a, v, true);
        // A flat floor at z=0 stands in for the engine's TraceRay(ray, mask, filter, trace).
        let traces = 0; const world = fake('world', 0x4000, 800, { 0xc: () => world + 0x2e8 }); w32(r32(world) - 4, BASE + 0xde23e8); w32(entTable + 4, world); w32(entTable + 8, 0); w32(world + 0x2e8, 0);
        const traceRay = () => { traces++; const ray = arg(1), tr = arg(4), sz = f(ray + 8), dz = f(ray + 24); if (traces <= 3) console.log('trace', traces, 'from', (r32(e.g_esp.value) - BASE).toString(16), 'start', [0, 4, 8].map((o) => f(ray + o).toFixed(1)).join(' '), 'delta', [16, 20, 24].map((o) => f(ray + o).toFixed(1)).join(' '), 'extents', [48, 52, 56].map((o) => f(ray + o).toFixed(1)).join(' '), 'offset', [32, 36, 40].map((o) => f(ray + o).toFixed(1)).join(' '), 'mask', r32(e.g_esp.value + 8).toString(16), 'mvz', f(mv + 0xa4).toFixed(1)); for (let n = 0; n < 0x60; n += 4) w32(tr + n, 0);
          let frac = 1; if (dz < 0 && sz + dz < 0) frac = Math.max(0, sz / -dz);
          for (let c = 0; c < 3; c++) { sf(tr + c * 4, f(ray + c * 4)); sf(tr + 12 + c * 4, f(ray + c * 4) + f(ray + 16 + c * 4) * frac); }
          sf(tr + 44, frac); if (frac < 1) { sf(tr + 32, 1); w32(tr + 0x4c, world); } return 0; };
        w32(BASE + 0x1298208, fake('enginetrace', 0x100, 200, { 0x14: traceRay }));
        for (let g = 0x1298200; g < 0x1298300; g += 4) if (!r32(BASE + g)) w32(BASE + g, fake('g' + g.toString(16), 0x400, 400)); // the block of engine interface pointers
        for (const g of [0x129822c, 0x121cb20, 0x121cb14, 0x129820c, 0x129d800, 0x121cb1c, 0x118ab18, 0x12dc43c, 0x121cb10, 0x129821c, 0x1298264, 0x121b000, 0x12dc4f8, 0x12dc4a8]) if (!r32(BASE + g)) w32(BASE + g, fake('g' + g.toString(16), 0x400, 400));
        u8[player + 0xe2] = 2; // MOVETYPE_WALK
        sf(player + 0xe90, 320); sf(player + 0x1dc, 64); sf(mv + 0x2c, 175); // max speed, origin z, forward
        sf(player + 0x13dc + 0xa0 + 8, 1); sf(player + 0x13dc + 0xc4 + 8, 1); // up and gravity directions: wall-walking gel changes these
        w32(player + 0x8a8, r32(fake('localdata', 16, 40))); // CPlayerLocalData is embedded and has its own vtable
        w32(player + 0x218, 100); // health: at 0 the game counts the player as dead and clears input
        w32(player + 0x1594, fake('animstate', 0x100, 60)); // jump animation events go here
        w32(player + 0x160, 0xffffffff); w32(player + 0x1564, 0xffffffff); // no ground entity, none attached
        const setV = (at, x, y, z) => { sf(at, x); sf(at + 4, y); sf(at + 8, z); };
        setV(views, 0, 0, 64); setV(views + 0xc, -16, -16, 0); setV(views + 0x18, 16, 16, 72); setV(views + 0x24, -16, -16, 0); setV(views + 0x30, 16, 16, 36); setV(views + 0x3c, 0, 0, 28);
        try { for (let t = 0; t < 90; t++) { sf(mv + 0x2c, t < 45 ? 175 : 0); w32(mv + 0x24, 0); /* IN_JUMP on tick 60 */ method(obj, 2, player, mv); w32(mv + 0x28, r32(mv + 0x24)); for (let c = 0; c < 12; c += 4) { sf(player + 0x174 + c, f(mv + 0x40 + c)); sf(player + 0x1d4 + c, f(mv + 0x9c + c)); } /* what FinishMove does */ if (t % 3 === 0 && t >= 42 && t <= 66) console.log('tick', t, 'ground', r32(player + 0x160).toString(16), 'flags', r32(player + 0xd0).toString(16), 'origin', [0, 4, 8].map((o) => f(mv + 0x9c + o).toFixed(2)).join(' '), 'vel', [0, 4, 8].map((o) => f(mv + 0x40 + o).toFixed(2)).join(' '), 'traces', traces); } console.log('ProcessMovement returned'); const fl = (b, n) => { const o = []; for (let c = 0; c < n; c += 4) o.push(f(b + c).toFixed(2)); return o.join(' '); }; console.log('this+0x760..0x7a8', fl(obj + 0x760, 0x48)); console.log('mv+0..0x3c', fl(mv, 0x40)); console.log('fwd/side/up', f(mv + 0x2c), f(mv + 0x30), f(mv + 0x34), 'max', f(mv + 0x38), f(mv + 0x3c), 'outwish', fl(mv + 0x68, 12)); } finally { console.log('virtuals in first-use order:\n  ' + order.join('\n  ')); }
      }
      if (process.argv[3] === 'VClient016') {
        // SOFT_SLOTS=1: unknown interface slots return 0 and are counted, to list what a stage reaches. Local census only.
        if (process.env.SOFT_SLOTS) { globalThis.softSlots = {}; process.on('exit', () => { const k = Object.keys(globalThis.softSlots); console.log('slots reached', k.length); const by = {}; k.forEach((n) => { const i = n.split('[')[0]; by[i] = (by[i] || 0) + 1; }); console.log(JSON.stringify(by)); console.log(k.join(' ')); }); }
        const gv = malloc(0x100); dv.setFloat32(gv + 28, 1 / 60, true); w32(gv + 20, 1);
        try { console.log('Connect ->', method(obj, 0, factory, gv), 'asked for', asked.join(', ')); } finally { console.log('asked so far:', asked.join(', ')); }
        asked.length = 0;
        const initSlot = +process.env.INIT_SLOT || 1;
        try { console.log('Init ->', method(obj, initSlot, factory, gv)); } finally { console.log('asked so far:', asked.join(', ')); }
        { const n = [...rt.cvars.keys()]; console.log('registered', n.length, n.slice(0, 12).join(' ')); console.log('has cl_drawhud', rt.cvars.has('cl_drawhud'), 'zoom_toggle', rt.cvars.has('zoom_toggle'), '+zoom', rt.cvars.has('+zoom')); }
      }
      return;
    }
    const rc = malloc(4), dll = call(lib.exportsByName.CreateInterface, strAlloc('ShaderDLL004'), rc);
    console.log('CreateInterface ShaderDLL004 ->', dll.toString(16));
    console.log('Connect ->', method(dll, 0, factory, 1) & 0xff, 'asked for', asked.join(', '));
    const n = method(dll, 2);
    console.log('ShaderCount ->', n);
    const names = [];
    for (let k = 0; k < n; k++) names.push(cstr(method(method(dll, 3, k), 0)));
    console.log(names.join(' '));
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    console.log('STOP:', err.message);
    { const ra = []; for (let sp = e.g_esp.value; sp < Math.min(STACK_TOP, e.g_esp.value + 0x4000) && ra.length < 14; sp += 4) { const v = r32(sp) - BASE; if (v >= 0x380000 && v < 0xcf0000) ra.push(v.toString(16)); } console.log('stack code addresses', ra.join(' ')); }
    console.log('return address (library offset) 0x' + (r32(e.g_esp.value) - BASE).toString(16), 'args', [1, 2, 3].map((k) => r32(e.g_esp.value + k * 4).toString(16)).join(' '));
    process.exitCode = 1;
  }
});
function strAlloc(s) { const p = malloc(s.length + 1); for (let k = 0; k < s.length; k++) u8[p + k] = s.charCodeAt(k); u8[p + s.length] = 0; return p; }
