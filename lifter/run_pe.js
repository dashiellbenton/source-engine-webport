// Load a game DLL into wasm memory, lift it, and run its entry point and CreateInterface. Imports are host stubs: a
// call to one reaches the `unresolved` import, the stub does its work and pops its own return address, as a real
// callee would. Anything without a stub aborts naming the import or the interface and slot.
//   node --max-old-space-size=12000 run_pe.js <file.dll> <census.json> [InterfaceName ...]
'use strict';
const fs = require('fs');
const { Module, G, X87_BASE, hostMath, regsModuleBytes } = require('./lifter.js');
const { discover, relocatePE } = require('./discover.js');
const B = global.__bridge; // the native engine side, when run through run_bridge.js
const [dll, censusPath, ...ifaceNames] = process.argv.slice(2);
const raw = fs.readFileSync(dll), imageSizeRaw = raw.readUInt32LE(raw.readUInt32LE(0x3c) + 24 + 56);
const b = B ? Buffer.from(relocatePE(raw, B._br_alloc(imageSizeRaw, 65536))) : raw;
const pe = b.readUInt32LE(0x3c), nsec = b.readUInt16LE(pe + 6), optSize = b.readUInt16LE(pe + 20), oh = pe + 24;
const base = b.readUInt32LE(oh + 28), imageSize = b.readUInt32LE(oh + 56), entry = base + b.readUInt32LE(oh + 16);
const dir = (n) => ({ rva: b.readUInt32LE(oh + 96 + n * 8), size: b.readUInt32LE(oh + 100 + n * 8) });
const secs = [];
for (let n = 0; n < nsec; n++) { const h = oh + optSize + n * 40; secs.push({ va: base + b.readUInt32LE(h + 12), vsz: b.readUInt32LE(h + 8), off: b.readUInt32LE(h + 20), rsz: b.readUInt32LE(h + 16) }); }
const fileAt = (a, n = 1) => { const s = secs.find((x) => a >= x.va && a + n <= x.va + Math.min(x.vsz, x.rsz)); return s ? s.off + a - s.va : -1; };
const image = {
  read(a, n) { const o = fileAt(a); return new Uint8Array(b.subarray(o, o + n)); },
  u32(a) { const o = fileAt(a, 4); return o < 0 ? undefined : b.readUInt32LE(o); },
};

// ---- address map. Stub addresses are never dereferenced, only compared in `unresolved`.
const STUB_BASE = 0x00100000, STUB_STEP = 16;
const STACK_TOP = B ? B._br_alloc(0x1000000, 4096) + 0x1000000 - 64 : 0x0f000000, TEB = B ? B._br_alloc(4096, 4096) : 0x0e800000, HEAP_BASE = 0x11000000;
const x87Base = B ? B._br_alloc(64, 16) : X87_BASE;
const memory = B ? B.wasmMemory : new WebAssembly.Memory({ initial: 16384 });
let u8 = new Uint8Array(memory.buffer), dv = new DataView(memory.buffer);
for (const s of secs) u8.set(b.subarray(s.off, s.off + Math.min(s.rsz, s.vsz)), s.va);
u8.set(b.subarray(0, b.readUInt32LE(oh + 60)), base);
const r32 = (a) => dv.getUint32(a, true), w32 = (a, v) => dv.setUint32(a, v >>> 0, true), w16 = (a, v) => dv.setUint16(a, v, true);
const cstr = (a) => { if (!a) return '(null)'; let e = a; while (u8[e] && e - a < 4096) e++; return Buffer.from(u8.subarray(a, e)).toString('latin1'); };
const wstr = (a) => { if (!a) return null; let s = ''; for (; dv.getUint16(a, true); a += 2) s += String.fromCharCode(dv.getUint16(a, true)); return s; };

let heapTop = HEAP_BASE;
function malloc(n, align = 16) { // header keeps the size for realloc; nothing is ever reused without the bridge
  if (B) { const q = B._br_alloc(n + 16, 16) + 16; w32(q - 4, n); return q; }
  const p = ((heapTop + 16 + align - 1) & ~(align - 1)) >>> 0;
  heapTop = p + n;
  if (heapTop >= memory.buffer.byteLength) throw new Error('guest heap exhausted');
  w32(p - 4, n);
  return p;
}
const strAlloc = (s) => { const p = malloc(s.length + 1); for (let k = 0; k < s.length; k++) u8[p + k] = s.charCodeAt(k); u8[p + s.length] = 0; return p; };

let e = null; // instance exports, once running
const stubs = [];
const arg = (n) => r32(e.g_esp.value + 4 + n * 4);
const stats = new Map();
// conv: 'c' caller pops; a number: callee pops that many argument slots (stdcall and thiscall)
function stub(name, conv, fn) {
  const addr = STUB_BASE + stubs.length * STUB_STEP;
  stubs.push({ name, conv, fn });
  return addr;
}
function retF(v) { // x87 return value
  e.g_ftop.value = (e.g_ftop.value + 7) & 7;
  dv.setFloat64(x87Base + e.g_ftop.value * 8, v, true);
}
// Debug: read the instructions before a stub's return address and count pushes since the previous call. More pushes than the
// signature pops means the stack will drift, which shows up later as a corrupted saved register.
const { Decoder, DecoderOptions, Mnemonic } = require('iced-x86');
const checked = new Set();
function checkPops(s) {
  const ret = r32(e.g_esp.value), key = s.name + '@' + ret;
  if (checked.has(key) || typeof s.conv !== 'number') return;
  checked.add(key);
  for (let back = 40; back >= 4; back--) {
    const dec = new Decoder(32, u8.slice(ret - back, ret), DecoderOptions.None); dec.ip = BigInt(ret - back);
    const seq = []; let pos = ret - back;
    while (dec.canDecode) { const i = dec.decode(); pos = Number(i.ip) + i.length; seq.push(i.mnemonic); i.free(); }
    if (pos !== ret || seq[seq.length - 1] !== Mnemonic.Call) continue;
    if (seq.includes(Mnemonic.INVALID)) continue;
    let n = 0;
    for (let k = seq.length - 2; k >= 0 && seq[k] !== Mnemonic.Call; k--) if (seq[k] === Mnemonic.Push) n++;
    if (n > s.conv) console.log('  POP MISMATCH', s.name.slice(0, 90), 'pops', s.conv, 'site pushes at least', n, 'ret', (ret - base + 0x10000000).toString(16));
    return;
  }
}
const savedSeen = new Set(), recentStubs = []; let lastStub = '';
function runStub(s) {
  lastStub = s.name;
  if (process.env.CHECKSAVED && !/Critical|LastError|TlsGet|IMemAlloc|Pointer|LockFor/.test(s.name)) { recentStubs.push(s.name); if (recentStubs.length > 40) recentStubs.shift(); }
  if (process.env.CHECKPOPS) checkPops(s);
  stats.set(s.name, (stats.get(s.name) || 0) + 1);
  const v = s.fn();
  if (v !== undefined) e.g_eax.value = v;
  e.g_esp.value = e.g_esp.value + 4 + (s.conv === 'c' ? 0 : s.conv * 4);
}
class Stop extends Error {}
// A vtable of stubs. Slots in impl take [argSlots, fn]; every other slot aborts with interface name and index.
// Names and argument counts come from recon/slots when present (private, generated from reference headers). With LENIENT
// set, an unimplemented slot with a known signature logs once and returns zero instead of aborting: a way to list what's needed.
const LENIENT = !!process.env.LENIENT, needed = new Map();
const TRACE = process.env.TRACE ? new RegExp(process.env.TRACE) : null;
function traceCall(label, n) {
  const vals = [...Array(Math.max(n, 4)).keys()].map((k) => { const v = arg(k), inMem = v > 0x1000 && v < memory.buffer.byteLength; const str = inMem && u8[v] >= 32 && u8[v] < 127 ? ' "' + cstr(v).slice(0, 40) + '"' : ''; return v.toString(16) + str; });
  console.log('  call', label.slice(0, 60), 'ret', (r32(e.g_esp.value) - base + 0x10000000).toString(16), vals.join(', '));
}
function slotTable(name) { try { return JSON.parse(fs.readFileSync(require('path').join(__dirname, '..', 'recon', 'slots', name + '.json'))); } catch (err) { return null; } }
function iface(name, nslots, impl = {}) {
  const table = slotTable(name);
  if (table) nslots = Math.max(nslots, table.length + 8);
  const obj = malloc(16), vt = malloc(nslots * 4);
  w32(obj, vt);
  for (let k = 0; k < nslots; k++) {
    const t = table && table[k], m = impl[k] || (t && impl[t.name + '/' + t.argc]) || (t && impl[t.name]);
    const label = t ? `${name}[${k}] ${t.ret} ${t.name}(${t.args})` : `${name}[${k}]`;
    if (m) { w32(vt + k * 4, stub(label, m[0], m[1])); continue; }
    if (LENIENT && t && t.argc !== null) {
      const fl = /^(float|double)$/.test(t.ret); // and variadic methods are cdecl, this included, so the caller cleans up
      w32(vt + k * 4, stub(label, /\.\.\./.test(t.args) ? 'c' : t.argc, () => { needed.set(label, (needed.get(label) || 0) + 1); if (TRACE && TRACE.test(label)) traceCall(label, t.argc); if (fl) retF(0); return 0; }));
    } else w32(vt + k * 4, stub(label, 0, () => { throw new Stop('unimplemented slot: ' + label); }));
  }
  return obj;
}

// ---- imports
const noop = () => 0, one = () => 1;
const K = { // KERNEL32: [argument slots, fn]
  GetTickCount: [0, () => Math.floor(performance.now())],
  QueryPerformanceCounter: [1, () => { dv.setBigInt64(arg(0), BigInt(Math.floor(performance.now() * 1000)), true); return 1; }],
  GetEnvironmentStringsW: [0, () => { const p = malloc(4); w32(p, 0); return p; }],
  FreeEnvironmentStringsW: [1, one],
  GetModuleFileNameA: [3, () => { const s = 'server.dll'; for (let k = 0; k < s.length; k++) u8[arg(1) + k] = s.charCodeAt(k); u8[arg(1) + s.length] = 0; return s.length; }],
  GetModuleFileNameW: [3, () => { const s = 'server.dll'; for (let k = 0; k < s.length; k++) w16(arg(1) + k * 2, s.charCodeAt(k)); w16(arg(1) + s.length * 2, 0); return s.length; }],
  GetStartupInfoW: [1, () => { u8.fill(0, arg(0), arg(0) + 68); w32(arg(0), 68); }],
  GetFileType: [1, () => 2],
  GetStdHandle: [1, () => 7],
  InitializeCriticalSectionAndSpinCount: [2, one], InitializeCriticalSection: [1, noop], EnterCriticalSection: [1, noop], LeaveCriticalSection: [1, noop], DeleteCriticalSection: [1, noop],
  SetHandleCount: [1, one], IsValidCodePage: [1, one], GetACP: [0, () => 1252], GetOEMCP: [0, () => 437],
  GetCPInfo: [2, () => { u8.fill(0, arg(1), arg(1) + 20); w32(arg(1), 1); u8[arg(1) + 4] = 63; return 1; }],
  SetLastError: [1, () => { K.err = arg(0); }], GetLastError: [0, () => K.err || 0],
  GetModuleHandleW: [1, () => (arg(0) ? (/kernel32/i.test(wstr(arg(0))) ? 0x70000000 : 0) : base)],
  GetProcAddress: [2, () => { console.log('  GetProcAddress', cstr(arg(1)), '-> 0'); return 0; }],
  EncodePointer: [1, () => arg(0)], DecodePointer: [1, () => arg(0)],
  InterlockedIncrement: [1, () => { const v = (r32(arg(0)) + 1) | 0; w32(arg(0), v); return v; }],
  InterlockedDecrement: [1, () => { const v = (r32(arg(0)) - 1) | 0; w32(arg(0), v); return v; }],
  GetCurrentThreadId: [0, one], GetCurrentProcessId: [0, one], GetCurrentProcess: [0, () => -1 >>> 0], IsDebuggerPresent: [0, noop],
  SetUnhandledExceptionFilter: [1, noop],
  IsProcessorFeaturePresent: [1, () => (arg(0) === 6 || arg(0) === 10 ? 1 : 0)],
  GetSystemInfo: [1, () => { u8.fill(0, arg(0), arg(0) + 36); w32(arg(0) + 4, 4096); w32(arg(0) + 20, 1); w32(arg(0) + 28, 65536); }],
  VirtualAlloc: [4, () => { const n = arg(1), p = malloc(n, 65536); u8.fill(0, p, p + n); return p; }],
  VirtualFree: [3, one],
  GetSystemTimeAsFileTime: [1, () => { dv.setBigInt64(arg(0), BigInt(Date.now()) * 10000n + 116444736000000000n, true); }],
  GetCommandLineA: [0, () => (K.cmd = K.cmd || strAlloc('portal2.exe'))],
  ExitProcess: [1, () => { throw new Stop('ExitProcess ' + arg(0)); }],
  TerminateProcess: [2, () => { throw new Stop('TerminateProcess ' + arg(1)); }],
  RaiseException: [4, () => { throw new Stop('RaiseException 0x' + arg(0).toString(16) + ' (no SEH or C++ unwinding yet)'); }],
};
// Text conversion is Latin-1 only for now. Locale is en-US: decimal point, thousands separator, grouping.
const LOCALE = { 0xe: '.', 0xf: ',', 0x10: '3;0' };
const wlen = (p, n) => { if (n !== 0xffffffff) return n; let k = 0; while (dv.getUint16(p + k * 2, true)) k++; return k + 1; };
const alen = (p, n) => { if (n !== 0xffffffff) return n; let k = 0; while (u8[p + k]) k++; return k + 1; };
Object.assign(K, {
  WideCharToMultiByte: [8, () => { const src = arg(2), n = wlen(src, arg(3)), dst = arg(4), cap = arg(5); if (!cap) return n; for (let k = 0; k < Math.min(n, cap); k++) { const c = dv.getUint16(src + k * 2, true); u8[dst + k] = c < 256 ? c : 63; } return Math.min(n, cap); }],
  MultiByteToWideChar: [6, () => { const src = arg(2), n = alen(src, arg(3)), dst = arg(4), cap = arg(5); if (!cap) return n; for (let k = 0; k < Math.min(n, cap); k++) w16(dst + k * 2, u8[src + k]); return Math.min(n, cap); }],
  LCMapStringW: [6, () => {
    const fl = arg(1), src = arg(2), n = wlen(src, arg(3)), dst = arg(4), cap = arg(5);
    if (!cap) return n;
    for (let k = 0; k < Math.min(n, cap); k++) { let c = dv.getUint16(src + k * 2, true); if (fl & 0x100 && c >= 65 && c <= 90) c += 32; if (fl & 0x200 && c >= 97 && c <= 122) c -= 32; w16(dst + k * 2, c); }
    return Math.min(n, cap);
  }],
  GetStringTypeW: [4, () => {
    const src = arg(1), n = wlen(src, arg(2)), out = arg(3);
    for (let k = 0; k < n; k++) { const c = dv.getUint16(src + k * 2, true); let t = 0; if (c >= 65 && c <= 90) t = 0x101; else if (c >= 97 && c <= 122) t = 0x102; else if (c >= 48 && c <= 57) t = 0x84; else if (c === 32 || (c >= 9 && c <= 13)) t = 0x8; else if (c < 32) t = 0x20; else if (c < 127) t = 0x10; w16(out + k * 2, t); }
    return 1;
  }],
  GetUserDefaultLCID: [0, () => 0x409],
  GetLocaleInfoW: [4, () => { const t = LOCALE[arg(1) & 0xffff] || ''; if (!arg(3)) return t.length + 1; for (let k = 0; k < t.length; k++) w16(arg(2) + k * 2, t.charCodeAt(k)); w16(arg(2) + t.length * 2, 0); return t.length + 1; }],
  GetLocaleInfoA: [4, () => { const t = LOCALE[arg(1) & 0xffff] || ''; if (!arg(3)) return t.length + 1; for (let k = 0; k < t.length; k++) u8[arg(2) + k] = t.charCodeAt(k); u8[arg(2) + t.length] = 0; return t.length + 1; }],
  IsValidLocale: [2, one],
  CompareStringW: [6, () => { const a = wstr(arg(2)).slice(0, arg(3) === 0xffffffff ? undefined : arg(3)), c = wstr(arg(4)).slice(0, arg(5) === 0xffffffff ? undefined : arg(5)); return a < c ? 1 : a > c ? 3 : 2; }],
  GetTimeZoneInformation: [1, () => { u8.fill(0, arg(0), arg(0) + 172); return 0; }], // TIME_ZONE_ID_UNKNOWN: UTC
});
const tls = [];
Object.assign(K, {
  TlsAlloc: [0, () => { tls.push(0); return tls.length - 1; }], TlsFree: [1, one],
  TlsSetValue: [2, () => { tls[arg(0)] = arg(1); return 1; }], TlsGetValue: [1, () => tls[arg(0)] || 0],
});
const print = (tag) => () => { if (process.env.VERBOSE) process.stdout.write(`  [${tag}] ${cstr(arg(0))}`); return 0; };
const dataVar = (n, init) => { const p = malloc(n); u8.fill(0, p, p + n); if (init) init(p); return p; };
const realloc = () => { const old = arg(0), n = arg(1); if (!old) return malloc(n); const p = malloc(n); u8.copyWithin(p, old, old + Math.min(n, r32(old - 4))); return p; };
// Slots 1 and 5 read from call sites in server.dll; 0, 2, 3, 4 inferred from the debug/release overload pairing.
const memAlloc = iface('IMemAlloc', 128, {
  0: [3, () => malloc(arg(0))], 1: [1, () => malloc(arg(0))],
  2: [4, realloc], 3: [2, realloc],
  4: [3, noop], 5: [1, noop],
  8: [1, () => (arg(0) ? r32(arg(0) - 4) : 0)], // GetSize, after two retired Expand slots in the public header
  43: [0, noop], // no arguments, caller null-checks the result; meaning unknown
});
const cmdImpl = {};
for (const t of slotTable('ICommandLine') || []) {
  if (t.name === 'ParmValue') cmdImpl[t.slot] = /float/.test(t.args) ? [2, () => retF(dv.getFloat32(e.g_esp.value + 8, true))] : [2, () => arg(1)]; // no parameters are ever set: the default comes back
  else if (t.name === 'CheckParm') cmdImpl[t.slot] = [t.argc, () => { if (arg(1)) w32(arg(1), 0); return 0; }];
  else if (t.name === 'GetCmdLine') cmdImpl[t.slot] = [0, () => (K.cmd = K.cmd || strAlloc('portal2.exe'))];
}
const cmdLine = iface('ICommandLine', 128, cmdImpl);
const tier0Data = {
  g_pMemAlloc: () => dataVar(4, (p) => w32(p, memAlloc)),
  g_VProfSignalSpike: () => dataVar(4),
  '?g_nThreadID@@3V?$CThreadLocalInt@H@GenericThreadLocals@@A': () => dataVar(16),
  g_VProfCurrentProfile: () => dataVar(0x10000),
  g_ClockSpeed: () => dataVar(8, (p) => dv.setBigUint64(p, 1000000000n, true)),
  g_dwClockSpeed: () => dataVar(4, (p) => w32(p, 1000000000)),
  g_ClockSpeedSecondsMultiplier: () => dataVar(8, (p) => dv.setFloat64(p, 1e-9, true)),
  g_ClockSpeedMillisecondsMultiplier: () => dataVar(8, (p) => dv.setFloat64(p, 1e-6, true)),
};
let nextChannel = 1;
const ctor = (slots) => [slots, () => e.g_ecx.value];
const T = { // tier0
  LoggingSystem_RegisterLoggingChannel: ['c', () => nextChannel++],
  LoggingSystem_AddTagToCurrentChannel: ['c', noop],
  LoggingSystem_IsChannelEnabled: ['c', noop],
  LoggingSystem_Log: ['c', noop],
  '?LoggingSystem_Log@@YA?AW4LoggingResponse_t@@HW4LoggingSeverity_t@@VColor@@PBDZZ': ['c', noop],
  LoggingSystem_LogAssert: ['c', noop],
  Msg: ['c', print('Msg')], DevMsg: ['c', noop], Warning: ['c', print('Warning')], DevWarning: ['c', noop],
  '?DevMsg@@YAXPBDZZ': ['c', noop], '?DevWarning@@YAXPBDZZ': ['c', noop], '?ConMsg@@YAXPBDZZ': ['c', print('ConMsg')],
  Error: ['c', () => { throw new Stop('tier0 Error: ' + cstr(arg(0))); }],
  Plat_FloatTime: ['c', () => retF(performance.now() / 1000)],
  Plat_MSTime: ['c', () => Math.floor(performance.now())],
  Plat_IsInBenchmarkMode: ['c', noop], Plat_IsInDebugSession: ['c', noop], ShouldUseNewAssertDialog: ['c', noop],
  StackToolsNotify_LoadedLibrary: ['c', noop], COM_TimestampedLog: ['c', () => { if (process.env.TLOG) console.log('  tlog', cstr(arg(0))); return 0; }], ThreadSleep: ['c', noop],
  GetCPUInformation: ['c', () => (T.cpu = T.cpu || dataVar(256, (p) => { w32(p, 256); u8[p + 4] = 0x19; }))], // flag bits at +4 read from a call site: bit 3 SSE, bit 4 SSE2; bit 0 taken as RDTSC
  CommandLine: ['c', () => cmdLine],
  CommandLine_Tier0: ['c', () => cmdLine],
  '??0CThreadMutex@@QAE@XZ': ctor(0), '??1CThreadMutex@@QAE@XZ': ctor(0), '?Lock@CThreadMutex@@QAEXXZ': [0, noop], '?Unlock@CThreadMutex@@QAEXXZ': [0, noop], '?TryLock@CThreadMutex@@QAE_NXZ': [0, one],
  '?Lock@CThreadFastMutex@@ACEXII@Z': [2, noop],
  '??0CThreadSpinRWLock@@QAE@XZ': ctor(0), '?SpinLockForWrite@CThreadSpinRWLock@@QAEXXZ': [0, noop], '?SpinLockForRead@CThreadSpinRWLock@@QAEXXZ': [0, noop], '?LockForRead@CThreadSpinRWLock@@QBEXXZ': [0, noop],
  '??0CThreadEvent@@QAE@_N@Z': ctor(1), '??1CThreadEvent@@QAE@XZ': ctor(0), '?Set@CThreadEvent@@QAE_NXZ': [0, one],
  '??0CThreadLocalBase@GenericThreadLocals@@QAE@XZ': [0, () => { const t = e.g_ecx.value; w32(t, 0); return t; }],
  '??1CThreadLocalBase@GenericThreadLocals@@QAE@XZ': ctor(0),
  '?Get@CThreadLocalBase@GenericThreadLocals@@QBEPAXXZ': [0, () => r32(e.g_ecx.value)],
  '?Set@CThreadLocalBase@GenericThreadLocals@@QAEXPAX@Z': [1, () => { w32(e.g_ecx.value, arg(0)); }],
  '?FindOrCreateCounter@CVProfile@@QAEPAHPBDW4CounterGroup_t@@@Z': [2, () => dataVar(4)],
  '?BudgetGroupNameToBudgetGroupID@CVProfile@@QAEHPBD@Z': [1, noop],
  '?EnterScope@CVProfile@@QAEXPBDH0_NH@Z': [5, noop], '?ExitScope@CVProfile@@QAEXXZ': [0, noop],
  '?IsEnabled@CVProfile@@QBE_NXZ': [0, noop],
  ThreadInterlockedAssignIf64: ['c', () => { const d = arg(0); if (r32(d) === arg(3) && r32(d + 4) === arg(4)) { w32(d, arg(1)); w32(d + 4, arg(2)); return 1; } return 0; }],
  Plat_GetLocalTime: ['c', () => { const d = new Date(), t = arg(0), f = [d.getSeconds(), d.getMinutes(), d.getHours(), d.getDate(), d.getMonth(), d.getFullYear() - 1900, d.getDay(), 0, 0]; f.forEach((v, k) => w32(t + k * 4, v)); }],
  ThreadInMainThread: ['c', one], ConDMsg: ['c', noop], ETWBegin: ['c', noop], ETWEnd: ['c', noop], '?ConDMsg@@YAXPBDZZ': ['c', noop], '??1CThreadSyncObject@@QAE@XZ': ctor(0),
  MemAllocScratch: ['c', () => malloc(arg(0))], MemFreeScratch: ['c', noop],
};
const kvSyms = new Map(), kvNames = [];
const V = { // vstdlib
  RandomInt: ['c', () => { const lo = arg(0) | 0, hi = arg(1) | 0; return B ? B._br_random_int(lo, hi) : lo + Math.floor(Math.random() * (hi - lo + 1)); }],
  RandomFloat: ['c', () => { const lo = dv.getFloat32(e.g_esp.value + 4, true), hi = dv.getFloat32(e.g_esp.value + 8, true); retF(B ? B._br_random_float(lo, hi) : lo + Math.random() * (hi - lo)); }],
  RandomSeed: ['c', () => { if (B) B._br_random_seed(arg(0)); }],
  KeyValuesSystem: ['c', () => (V.kvs = V.kvs || iface('IKeyValuesSystem', 128, { // public header order, 3 and 4 checked at a call site
    0: [1, noop],
    1: [1, () => malloc(arg(0))],
    2: [1, noop],
    3: [2, () => { if (B) return B._br_kv_symbol(arg(0), arg(1)); const n = cstr(arg(0)).toLowerCase(); let v = kvSyms.get(n); if (v === undefined) { if (!arg(1)) return -1 >>> 0; v = kvNames.length; kvSyms.set(n, v); kvNames.push(strAlloc(cstr(arg(0)))); } return v; }],
    4: [1, () => (B ? B._br_kv_string(arg(0)) : kvNames[arg(0)] || 0)],
    9: [3, () => { if (B) { const v = B._br_kv_symbol(arg(1), arg(2)); if (arg(0)) w32(arg(0), v); return v; } const n = cstr(arg(1)).toLowerCase(); let v = kvSyms.get(n); if (v === undefined) { if (!arg(2)) return -1 >>> 0; v = kvNames.length; kvSyms.set(n, v); kvNames.push(strAlloc(cstr(arg(1)))); } if (arg(0)) w32(arg(0), v); return v; }], // GetSymbolForStringCaseSensitive; case isn't kept apart yet
  }))],
  '??0CUniformRandomStream@@QAE@XZ': [0, () => { // not the real generator: seeded sequences won't match the game's yet
    const t = e.g_ecx.value;
    V.rs = V.rs || r32(iface('CUniformRandomStream', 4, {
      0: [1, noop],
      1: [2, () => { const lo = dv.getFloat32(e.g_esp.value + 4, true), hi = dv.getFloat32(e.g_esp.value + 8, true); retF(lo + Math.random() * (hi - lo)); }],
      2: [2, () => { const lo = arg(0) | 0, hi = arg(1) | 0; return lo + Math.floor(Math.random() * (hi - lo + 1)); }],
    }));
    w32(t, V.rs);
    return t;
  }],
};
Object.assign(V, {
  '??0CGaussianRandomStream@@QAE@PAVIUniformRandomStream@@@Z': [1, () => { const t = e.g_ecx.value; w32(t, arg(0)); return t; }],
  '?RandomFloat@CGaussianRandomStream@@QAEMMM@Z': [2, () => { const m = dv.getFloat32(e.g_esp.value + 4, true), sd = dv.getFloat32(e.g_esp.value + 8, true), u = 1 - Math.random(), w = Math.random(); retF(m + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * w)); }],
  '?SetSeed@CUniformRandomStream@@UAEXH@Z': [1, noop],
  '?RandomFloat@CUniformRandomStream@@UAEMMM@Z': [2, () => { const lo = dv.getFloat32(e.g_esp.value + 4, true), hi = dv.getFloat32(e.g_esp.value + 8, true); retF(lo + Math.random() * (hi - lo)); }],
  '?RandomInt@CUniformRandomStream@@UAEHHH@Z': [2, () => { const lo = arg(0) | 0, hi = arg(1) | 0; return lo + Math.floor(Math.random() * (hi - lo + 1)); }],
  V_UTF8ToUnicode: ['c', () => { const s0 = cstr(arg(0)), d = arg(1), n = arg(2) / 2 | 0; const m = Math.min(s0.length, n - 1); for (let k = 0; k < m; k++) w16(d + k * 2, s0.charCodeAt(k)); w16(d + m * 2, 0); return (m + 1) * 2; }],
  V_UnicodeToUTF8: ['c', () => { const s0 = wstr(arg(0)) || '', d = arg(1), n = arg(2); const m = Math.min(s0.length, n - 1); for (let k = 0; k < m; k++) u8[d + k] = s0.charCodeAt(k) & 0xff; u8[d + m] = 0; return m + 1; }],
});
const vstdData = { g_pThreadPool: () => dataVar(4, (p) => w32(p, iface('IThreadPool', 128))) };
const S = { SteamAPI_SetTryCatchCallbacks: ['c', noop], SteamAPI_GetHSteamPipe: ['c', noop], SteamInternal_ContextInit: ['c', () => { const c = arg(0); if (!r32(c + 4)) { w32(c + 4, 1); callGuest(r32(c), c + 8); } return c + 8; }], SteamAPI_InitSafe: ['c', noop], SteamAPI_RestartAppIfNecessary: ['c', noop], SteamAPI_GetHSteamUser: ['c', noop], SteamGameServer_GetHSteamUser: ['c', noop], SteamGameServer_GetHSteamPipe: ['c', noop], SteamInternal_CreateInterface: ['c', noop], SteamInternal_FindOrCreateUserInterface: ['c', noop], SteamInternal_FindOrCreateGameServerInterface: ['c', noop], SteamAPI_RegisterCallback: ['c', noop], SteamAPI_UnregisterCallback: ['c', noop], SteamAPI_RegisterCallResult: ['c', noop], SteamAPI_UnregisterCallResult: ['c', noop] }; // no Steam: callbacks never fire
const RPC = { UuidCreate: [1, () => { for (let k = 0; k < 16; k++) u8[arg(0) + k] = Math.floor(Math.random() * 256); return 0; }], UuidFromStringA: [2, () => { u8.fill(0, arg(1), arg(1) + 16); return 0; }] };
const tables = { 'RPCRT4.dll': RPC, 'KERNEL32.dll': K, 'tier0.dll': T, 'vstdlib.dll': V, 'steam_api.dll': S };
const datas = { 'tier0.dll': tier0Data, 'vstdlib.dll': vstdData };

// ---- walk the import directory and fill the IAT
const importStubs = new Map(), dataImports = new Map();
function fillImports(modBase, rva) {
  const nImp = {};
  for (let d = modBase + rva; r32(d + 16); d += 20) {
    const name = cstr(modBase + r32(d + 12)), lookup = modBase + (r32(d) || r32(d + 16)), iat = modBase + r32(d + 16);
    for (let k = 0; ; k++) {
      const t = r32(lookup + k * 4);
      if (!t) break;
      const sym = t >>> 31 ? '#' + (t & 0xffff) : cstr(modBase + t + 2), full = `${name}!${sym}`;
      if (datas[name] && datas[name][sym]) { if (!dataImports.has(full)) dataImports.set(full, datas[name][sym]()); w32(iat + k * 4, dataImports.get(full)); continue; }
      nImp[name] = (nImp[name] || 0) + 1;
      if (!importStubs.has(full)) {
        const h = tables[name] && tables[name][sym];
        importStubs.set(full, h ? stub(full, h[0], h[1]) : stub(full, 0, () => { throw new Stop('unimplemented import: ' + full); }));
      }
      w32(iat + k * 4, importStubs.get(full));
    }
  }
  console.log('imports', nImp, 'stubs', stubs.length);
}
fillImports(base, dir(1).rva);

// ---- lift
let t0 = Date.now();
const cacheDir = require('path').join(__dirname, '..', 'recon', 'lift_cache'), stamp = ['lifter.js', 'discover.js'].map((f) => fs.statSync(require('path').join(__dirname, f)).mtimeMs).join('-') + '-' + b.length + '-' + base + '-' + x87Base + '-' + (process.env.TRACE_FN || '') + (process.env.CHECKSAVED || '');
let cached = null;
try { const c = JSON.parse(fs.readFileSync(cacheDir + '/meta.json')); if (c.stamp === stamp) cached = c; } catch (err) { /* no cache yet */ }
let funcs, mod, wasm, gapNames;
let lookupBase;
const modOpts = () => { const lo = funcs.reduce((m, f) => Math.min(m, f[0]), Infinity), hi = funcs.reduce((m, f) => Math.max(m, f[0]), 0); if (B) lookupBase = B._br_alloc((hi - lo + 1) * 4, 16); const traceFns = process.env.TRACE_FN ? new Set(process.env.TRACE_FN.split(',').map((x) => parseInt(x, 16) - 0x10000000 + base)) : null; const checkSaved = !!process.env.CHECKSAVED; return B ? { lookupBase, x87Base, shared: true, traceFns, checkSaved, sharedRegs: true } : { traceFns, checkSaved }; };
if (cached) {
  funcs = cached.funcs; gapNames = cached.gapNames; wasm = fs.readFileSync(cacheDir + '/out.wasm');
  mod = new Module(image, funcs, modOpts());
  console.log('using cached lift of', funcs.length, 'functions');
} else {
  ({ functions: funcs } = discover(b));
  console.log('discovered', funcs.length, 'functions,', funcs.decoded, 'instructions,', funcs.rounds, 'rounds, in', Date.now() - t0, 'ms');
  t0 = Date.now();
  mod = new Module(image, funcs, modOpts());
  const built = mod.build();
  wasm = built.wasm; gapNames = built.gapNames;
  console.log('lifted', built.stats.functions, 'functions in', Date.now() - t0, 'ms');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cacheDir + '/out.wasm', wasm);
  fs.writeFileSync(cacheDir + '/meta.json', JSON.stringify({ stamp, funcs, gapNames }));
}
if (B) new Uint8Array(memory.buffer).fill(0, lookupBase, lookupBase + mod.span * 4);
mod.fillLookup(memory);

const unresolvedSeen = new Map();
// Registers shared by every lifted module, owned here.
const regs = B ? new WebAssembly.Instance(new WebAssembly.Module(regsModuleBytes())).exports : {};
const loadedModules = [];
// A further DLL in the same process: its own lift and table, same memory and registers. Calls between DLLs go through `unresolved`.
function loadExtraDll(path, name) {
  const rawX = fs.readFileSync(path), sizeX = rawX.readUInt32LE(rawX.readUInt32LE(0x3c) + 24 + 56);
  const bx = Buffer.from(relocatePE(rawX, B._br_alloc(sizeX, 65536)));
  const pex = bx.readUInt32LE(0x3c), n = bx.readUInt16LE(pex + 6), opt = bx.readUInt16LE(pex + 20), ohx = pex + 24;
  const bas = bx.readUInt32LE(ohx + 28), secsX = [], entryX = bas + bx.readUInt32LE(ohx + 16);
  for (let k = 0; k < n; k++) { const h = ohx + opt + k * 40; secsX.push({ va: bas + bx.readUInt32LE(h + 12), vsz: bx.readUInt32LE(h + 8), off: bx.readUInt32LE(h + 20), rsz: bx.readUInt32LE(h + 16) }); }
  u8.fill(0, bas, bas + sizeX);
  for (const x of secsX) u8.set(bx.subarray(x.off, x.off + Math.min(x.rsz, x.vsz)), x.va);
  u8.set(bx.subarray(0, bx.readUInt32LE(ohx + 60)), bas);
  const at = (a, c = 1) => { const x = secsX.find((q) => a >= q.va && a + c <= q.va + Math.min(q.vsz, q.rsz)); return x ? x.off + a - x.va : -1; };
  const img = { read(a, c) { const o = at(a); return new Uint8Array(bx.subarray(o, o + c)); }, u32(a) { const o = at(a, 4); return o < 0 ? undefined : bx.readUInt32LE(o); } };
  fillImports(bas, bx.readUInt32LE(ohx + 96 + 8));
  const dirX = require('path').join(cacheDir, name), stampX = ['lifter.js', 'discover.js'].map((f) => fs.statSync(require('path').join(__dirname, f)).mtimeMs).join('-') + '-' + bx.length + '-' + bas + '-' + x87Base;
  let c = null;
  try { const m = JSON.parse(fs.readFileSync(dirX + '/meta.json')); if (m.stamp === stampX) c = m; } catch (err) { /* no cache yet */ }
  let fx, wasmX, gaps;
  const optsFor = (list) => { const lo = list.reduce((m, f) => Math.min(m, f[0]), Infinity), hi = list.reduce((m, f) => Math.max(m, f[0]), 0); return { lookupBase: B._br_alloc((hi - lo + 1) * 4, 16), x87Base, shared: true, sharedRegs: true }; };
  let mx;
  if (c) { fx = c.funcs; gaps = c.gapNames; wasmX = fs.readFileSync(dirX + '/out.wasm'); mx = new Module(img, fx, optsFor(fx)); }
  else {
    const t = Date.now(); ({ functions: fx } = discover(bx)); mx = new Module(img, fx, optsFor(fx));
    const built = mx.build(); wasmX = built.wasm; gaps = built.gapNames;
    console.log(name, 'discovered and lifted', fx.length, 'functions in', Date.now() - t, 'ms,', (wasmX.length / 1e6).toFixed(1), 'MB');
    fs.mkdirSync(dirX, { recursive: true }); fs.writeFileSync(dirX + '/out.wasm', wasmX); fs.writeFileSync(dirX + '/meta.json', JSON.stringify({ stamp: stampX, funcs: fx, gapNames: gaps }));
  }
  new Uint8Array(memory.buffer).fill(0, mx.lookupBase, mx.lookupBase + mx.span * 4);
  mx.fillLookup(memory);
  const inst = new WebAssembly.Instance(new WebAssembly.Module(wasmX), { env: { ...imports.env, unimpl(id) { throw new Stop(name + ' unimplemented x86: ' + gaps[id]); } }, regs });
  const rec = { name, base: bas, lo: mx.lo, hi: mx.lo + mx.span, exports: inst.exports, entry: entryX, dir0: bx.readUInt32LE(ohx + 96) };
  loadedModules.push(rec);
  return rec;
}
function exportOf(m, want) {
  const ex = m.base + m.dir0, nNames = r32(ex + 24), funcsT = m.base + r32(ex + 28), names = m.base + r32(ex + 32), ords = m.base + r32(ex + 36);
  for (let k = 0; k < nNames; k++) if (cstr(m.base + r32(names + k * 4)) === want) return m.base + r32(funcsT + dv.getUint16(ords + k * 2, true) * 4);
  return 0;
}
const imports = { env: {
  memory, ...hostMath(memory),
  math: ((m) => (op, x, y) => { if (op === 1001) { const ip = (x - base + 0x10000000) >>> 0; if (!savedSeen.has(ip)) { savedSeen.add(ip); console.log('  CALLEE-SAVED CHANGED after call at', ip.toString(16), 'reg', y, 'recent stubs:', recentStubs.slice(-12).map((n) => n.slice(0, 60)).join(' ; ')); } return 0; } if (op === 1000 && process.env.MVDUMP) { const mv = process.env.MVDUMP === 'this' ? r32(e.g_ecx.value + 8) : r32(e.g_esp.value + 8); console.log('  mv fwd', dv.getFloat32(mv + 44, true).toFixed(1), 'side', dv.getFloat32(mv + 48, true).toFixed(1), 'max', dv.getFloat32(mv + 56, true).toFixed(1), 'vel', readVec(mv + 72).map((v) => v.toFixed(1)).join(','), 'ang', readVec(mv + 12).map((v) => v.toFixed(0)).join(','), 'btn', r32(mv + 36).toString(16)); return 0; } if (op === 1000) { let cls = ''; try { const o = e.g_ecx.value >>> 0; cls = cstr(r32(r32(r32(o) - 4) + 12) + 8); } catch (z) { /* not an object */ } console.log('  enter', (x - base + 0x10000000).toString(16), 'ecx', (e.g_ecx.value >>> 0).toString(16), cls.slice(0, 50), 'arg0', r32(e.g_esp.value + 4).toString(16), (() => { try { return cstr(r32(r32(r32(r32(e.g_esp.value + 4)) - 4) + 12) + 8); } catch (z) { return ''; } })()); return 0; } return m(op, x, y); })(hostMath(memory).math),
  unimpl(id) { throw new Stop('unimplemented x86: ' + gapNames[id]); },
  unresolved(a) {
    a >>>= 0;
    if (a >= STUB_BASE && a < STUB_BASE + stubs.length * STUB_STEP) return runStub(stubs[(a - STUB_BASE) / STUB_STEP]);
    for (const m of loadedModules) if (a >= m.lo && a < m.hi) { m.exports.dispatch(a); return undefined; }
    throw new Stop('jump or call to an address that is not a function start: 0x' + a.toString(16) + (a < 0x10000 ? ' (null-ish pointer)' : ''));
  },
} };

// ---- run
function callGuest(addr, ...args) {
  const save = e.g_esp.value, sp = save - 4 * (args.length + 1);
  w32(sp, 0x7ffffff0); args.forEach((v, n) => w32(sp + 4 + n * 4, v));
  e.g_esp.value = sp;
  e.dispatch(addr);
  const ret = e.g_eax.value >>> 0;
  e.g_esp.value = save;
  return ret;
}
function exportAddr(want) {
  const ex = base + dir(0).rva, nNames = r32(ex + 24), funcsT = base + r32(ex + 28), names = base + r32(ex + 32), ords = base + r32(ex + 36);
  for (let k = 0; k < nNames; k++) if (cstr(base + r32(names + k * 4)) === want) return base + r32(funcsT + dv.getUint16(ords + k * 2, true) * 4);
  return 0;
}
// Engine side of the factories: every interface asked for gets an adapter whose slots abort by name until implemented.
// Stand-in server engine: a small real implementation of what a headless level load needs. It answers from the same state
// the fork's engine will own later, and exists to show what the game asks for. Layouts are from the reference headers.
const EDICT_SIZE = 16, MAX_EDICTS = 2048; // m_fStateFlags, serial, m_pNetworkable, m_pUnk
let edicts = 0, globals = 0, nextEdict = 2, worldMade = 0; // edict 0 is the world, 1 is reserved for the one player
const edictsReady = () => { if (!edicts) { edicts = dataVar(EDICT_SIZE * MAX_EDICTS); } return edicts; };
const precache = new Map(), precached = () => { const n = cstr(arg(0)).toLowerCase(); if (!precache.has(n)) precache.set(n, precache.size + 1); return precache.get(n); };
// Models: index, handle and model_t pointer all lead to one record. The game treats model_t as opaque, so it's only a key here.
const models = [null], modelByName = new Map(), modelByPtr = new Map();
let bspModels = null;
function modelFor(name) {
  const n = name.toLowerCase().replace(/\\/g, '/');
  let m = modelByName.get(n);
  if (!m) { m = { name, index: models.length, ptr: dataVar(64), hdr: 0, nameAddr: strAlloc(name) }; models.push(m); modelByName.set(n, m); modelByPtr.set(m.ptr, m); }
  return m;
}
const modelType = (m) => (m.name[0] === '*' || /\.bsp$/i.test(m.name) ? 1 : /\.(vmt|spr)$/i.test(m.name) ? 2 : 3);
function studioHdr(m) {
  if (!m.hdr && modelType(m) === 3) {
    const d = fsys().load(m.name);
    noteFile(m.name, !!d);
    if (d) { m.hdr = malloc(d.length); u8.set(d, m.hdr); }
  }
  return m.hdr;
}
function modelBounds(m, mins, maxs) {
  const put = (src, off, dst) => { for (let k = 0; k < 3; k++) dv.setFloat32(dst + k * 4, src ? src(off + k * 4) : 0, true); };
  if (modelType(m) === 1 && bspModels) {
    const i = m.name[0] === '*' ? parseInt(m.name.slice(1), 10) : 0, at = i * 48;
    if (at + 24 <= bspModels.length) { put((o) => bspModels.readFloatLE(o), at, mins); put((o) => bspModels.readFloatLE(o), at + 12, maxs); return; }
  }
  const h = studioHdr(m);
  put(h ? (o) => dv.getFloat32(h + o, true) : null, 104, mins); put(h ? (o) => dv.getFloat32(h + o, true) : null, 116, maxs); // hull_min, hull_max
}
const modelInfo = {
  GetModel: [1, () => { const m = models[arg(0)]; return m ? m.ptr : 0; }],
  GetModelIndex: [1, () => { const m = modelByName.get(cstr(arg(0)).toLowerCase().replace(/\\/g, '/')); return m ? m.index : -1 >>> 0; }],
  GetModelName: [1, () => { const m = modelByPtr.get(arg(0)); return m ? m.nameAddr : 0; }],
  GetModelBounds: [3, () => { const m = modelByPtr.get(arg(0)); if (m) modelBounds(m, arg(1), arg(2)); }],
  GetModelRenderBounds: [3, () => { const m = modelByPtr.get(arg(0)); if (m) modelBounds(m, arg(1), arg(2)); }],
  GetModelType: [1, () => { const m = modelByPtr.get(arg(0)); return m ? modelType(m) : 0; }],
  GetStudiomodel: [1, () => { const m = modelByPtr.get(arg(0)); return m ? studioHdr(m) : 0; }],
  'FindModel/1': [1, () => modelFor(cstr(arg(0))).ptr],
  FindOrLoadModel: [1, () => modelFor(cstr(arg(0))).ptr],
  GetCacheHandle: [1, () => { const m = modelByPtr.get(arg(0)); return m ? m.index : 0xffff; }],
};
const frameCounter = () => (modelInfo.fc = modelInfo.fc || dataVar(4));
const mdlCache = {
  FindMDL: [1, () => modelFor(cstr(arg(0))).index],
  GetStudioHdr: [1, () => { const m = models[arg(0) & 0xffff]; return m ? studioHdr(m) : 0; }],
  GetModelName: [1, () => { const m = models[arg(0) & 0xffff]; return m ? m.nameAddr : 0; }],
  LockStudioHdr: [1, noop], UnlockStudioHdr: [1, noop], AddRef: [1, one], Release: [1, noop], GetRef: [1, one],
  GetFrameUnlockCounterPtrOLD: [0, frameCounter], GetFrameUnlockCounterPtr: [1, frameCounter],
};
// Network string tables: plain lists, nothing goes over a network here.
const stringTables = new Map(), tableList = [];
function makeStringTable(name, maxStrings) {
  const t = { name, strings: [], index: new Map(), user: [] };
  t.obj = iface('INetworkStringTable', 16, {
    GetTableName: [0, () => (t.nameAddr = t.nameAddr || strAlloc(name))],
    GetTableId: [0, () => tableList.indexOf(t)],
    GetNumStrings: [0, () => t.strings.length],
    GetMaxStrings: [0, () => maxStrings],
    GetEntryBits: [0, () => Math.ceil(Math.log2(maxStrings))],
    SetTick: [1, noop], ChangedSinceTick: [1, noop],
    AddString: [4, () => {
      const v = cstr(arg(1)); let i = t.index.get(v.toLowerCase());
      if (i === undefined) { i = t.strings.length; t.strings.push(strAlloc(v)); t.index.set(v.toLowerCase(), i); t.user.push([0, 0]); }
      if (arg(3)) { const p = malloc(arg(2)); u8.copyWithin(p, arg(3), arg(3) + arg(2)); t.user[i] = [p, arg(2)]; }
      return i;
    }],
    GetString: [1, () => t.strings[arg(0)] || 0],
    SetStringUserData: [3, () => { const p = malloc(arg(1)); u8.copyWithin(p, arg(2), arg(2) + arg(1)); t.user[arg(0)] = [p, arg(1)]; }],
    GetStringUserData: [2, () => { const u = t.user[arg(0)] || [0, 0]; if (arg(1)) w32(arg(1), u[1]); return u[0]; }],
    FindStringIndex: [1, () => { const i = t.index.get(cstr(arg(0)).toLowerCase()); return i === undefined ? 65535 : i; }],
    SetStringChangedCallback: [2, noop],
  });
  stringTables.set(name.toLowerCase(), t); tableList.push(t);
  return t;
}
const stringTableContainer = {
  CreateStringTable: [5, () => makeStringTable(cstr(arg(0)), arg(1)).obj],
  FindTable: [1, () => { const t = stringTables.get(cstr(arg(0)).toLowerCase()); return t ? t.obj : 0; }],
  GetTable: [1, () => (tableList[arg(0)] ? tableList[arg(0)].obj : 0)],
  GetNumTables: [0, () => tableList.length],
  RemoveAllTables: [0, noop], SetAllowClientSideAddString: [2, noop],
};
const changeInfo = () => (serverEngine.ci = serverEngine.ci || dataVar(0x2000, (p) => w16(p, 1)));
const accessors = () => (serverEngine.ac = serverEngine.ac || dataVar(MAX_EDICTS * 4));
// bf_write in the reference header's layout: data, bytes, bits, cur bit, overflow, assert, name
let bf = 0, bfData = 0;
const bfReset = () => { if (!bf) { bf = dataVar(32); bfData = dataVar(4096); } w32(bf, bfData); w32(bf + 4, 4096); w32(bf + 8, 4096 * 8); w32(bf + 12, 0); u8[bf + 16] = 0; u8[bf + 17] = 0; w32(bf + 20, 0); return bf; };
const serverEngine = {
  IsDedicatedServer: [0, noop],
  IsMapValid: [1, one],
  PrecacheModel: [2, () => modelFor(cstr(arg(0))).index], PrecacheSentenceFile: [2, precached], PrecacheDecal: [2, precached], PrecacheGeneric: [2, precached],
  CreateEdict: [1, () => { edictsReady(); const f = arg(0) | 0; const i = f > 0 ? f : (f === 0 && !worldMade ? (worldMade = 1, 0) : nextEdict++); if (i >= MAX_EDICTS) throw new Stop('out of edicts'); const p = edicts + i * EDICT_SIZE; u8.fill(0, p, p + EDICT_SIZE); return p; }],
  RemoveEdict: [1, () => { u8.fill(0, arg(0), arg(0) + EDICT_SIZE); w32(arg(0), 2); }], // FL_EDICT_FREE
  IndexOfEdict: [1, () => (arg(0) ? (arg(0) - edictsReady()) / EDICT_SIZE : 0)],
  PEntityOfEntIndex: [1, () => { const i = arg(0) | 0; return i >= 0 && i < MAX_EDICTS ? edictsReady() + i * EDICT_SIZE : 0; }],
  PvAllocEntPrivateData: [1, () => { const n = arg(0), p = malloc(n); u8.fill(0, p, p + n); return p; }],
  FreeEntPrivateData: [1, noop],
  SaveAllocMemory: [2, () => { const n = arg(0) * arg(1), p = malloc(n); u8.fill(0, p, p + n); return p; }],
  SaveFreeMemory: [1, noop],
  SolidMoved: [4, () => { touchFrom(arg(0), arg(1), 2); }], TriggerMoved: [2, () => { touchFrom(arg(0), 0, 1); }],
  CheckOriginInPVS: [3, one], CheckBoxInPVS: [4, one], // no visibility data yet: everything counts as visible
  GetSharedEdictChangeInfo: [0, changeInfo],
  UserMessageBegin: [3, () => bfReset()], EntityMessageBegin: [3, () => bfReset()], MessageEnd: [0, noop], // written and thrown away until a client exists
  ParseFile: [3, () => { // the engine's token parser: whitespace, // comments, quoted strings, single-char {}() and :
    let p = arg(0); const tok = arg(1), max = arg(2);
    let n = 0; u8[tok] = 0;
    if (!p) return 0;
    for (;;) {
      while (u8[p] && u8[p] <= 32) p++;
      if (!u8[p]) return 0;
      if (u8[p] === 47 && u8[p + 1] === 47) { while (u8[p] && u8[p] !== 10) p++; continue; }
      break;
    }
    const brk = (c) => c === 123 || c === 125 || c === 40 || c === 41 || c === 39 || c === 58;
    if (u8[p] === 34) {
      p++;
      while (u8[p] && u8[p] !== 34) { if (n < max - 1) u8[tok + n++] = u8[p]; p++; }
      if (u8[p] === 34) p++;
    } else if (brk(u8[p])) { u8[tok + n++] = u8[p++]; }
    else { while (u8[p] > 32 && !brk(u8[p])) { if (n < max - 1) u8[tok + n++] = u8[p]; p++; } }
    u8[tok + n] = 0;
    return p;
  }],
  GetChangeAccessor: [1, () => accessors() + ((arg(0) - edictsReady()) / EDICT_SIZE) * 4],
  NotifyEdictFlagsChange: [1, noop],
};
const cvars = new Map();
let nMirrored = 0, nCommands = 0;
const findBase = () => { const n = cstr(arg(0)).toLowerCase(); if (!cvars.has(n)) missingCvars.add(n); if (!cvars.has(n)) cvars.set(n, fakeCvar(n)); return cvars.get(n); }, missingCvars = new Set();
// Engine-owned ConVars don't exist without the engine. A zeroed stand-in has the fields code reads directly (value 0, no callbacks) and aborts on virtual calls.
const fakeCvar = (n) => { console.log('  engine cvar', n); const o = iface('ConVar:' + n, 32), m = malloc(0x60); u8.fill(0, m, m + 0x60); w32(m, r32(o)); w32(m + 12, strAlloc(n)); w32(m + 0x1c, m); w32(m + 24, r32(iface('IConVar', 16))); w32(m + 32, strAlloc('')); w32(m + 36, r32(m + 32)); return m; }; // default and string at +32, +36
// Files come from the real install through hostfs.js. Writes aren't supported.
const { HostFS } = require('./hostfs.js');
const installRoot = require('path').join(require('path').dirname(dll), '..', '..');
let hfs = null;
const fsys = () => (hfs = hfs || new HostFS(installRoot, ['update', 'portal2_dlc2', 'portal2_dlc1', 'portal2', 'platform']));
const fileLog = new Map();
const noteFile = (n, ok) => { if (process.env.FILELOG) console.log('  file', ok ? 'ok  ' : 'miss', n); fileLog.set(ok ? 'ok' : 'miss', (fileLog.get(ok ? 'ok' : 'miss') || 0) + 1); };
const baseFs = {
  Read: [3, () => { const n = arg(1), tmp = Buffer.alloc(n), got = fsys().read(arg(2), tmp, n); u8.set(tmp.subarray(0, got), arg(0)); return got; }],
  Open: [3, () => { const n = cstr(arg(0)), h = fsys().open(n); noteFile(n, !!h); return h; }],
  Close: [1, () => { fsys().close(arg(0)); }],
  Seek: [3, () => { fsys().seek(arg(0), arg(1) | 0, arg(2)); }],
  Tell: [1, () => fsys().tell(arg(0))],
  'Size/1': [1, () => fsys().size(arg(0))],
  'Size/2': [2, () => { const d = fsys().resolve(cstr(arg(0))); return d ? (d.abs ? fs.statSync(d.abs).size : d.len + (d.preload ? d.preload.length : 0)) : 0; }],
  FileExists: [2, () => { const n = cstr(arg(0)), ok = fsys().exists(n); noteFile(n, ok); return ok ? 1 : 0; }],
  Flush: [1, noop],
  ReadFile: [6, () => { // fills the guest CUtlBuffer's fields directly; layout from the reference header
    const n = cstr(arg(0)), data = fsys().load(n), buf = arg(2);
    noteFile(n, !!data);
    if (!data) return 0;
    const p = malloc(data.length + 1);
    u8.set(data, p); u8[p + data.length] = 0;
    w32(buf, p); w32(buf + 4, data.length + 1); w32(buf + 12, 0); w32(buf + 16, data.length); u8[buf + 20] = 0; w32(buf + 28, data.length);
    return 1;
  }],
};
const fullFs = {
  ReadEx: [4, () => { const n = Math.min(arg(1), arg(2)), tmp = Buffer.alloc(n), got = fsys().read(arg(3), tmp, n); u8.set(tmp.subarray(0, got), arg(0)); return got; }],
  // The real one runs the engine's KeyValues; the game DLL has its own copy, so call that. Address is this build's KeyValues::LoadFromFile.
  LoadKeyValues: [4, () => { const head = arg(0), name = arg(2), pathId = arg(3), n = cstr(name), fsObj = engineIfaces.get('VFileSystem017'); noteFile(n, fsys().exists(n)); e.g_ecx.value = head; return callGuest(base + 0x4c5400, fsObj + 4, name, pathId) & 0xff; }],
  GetOptimalIOConstraints: [4, () => { for (const k of [1, 2, 3]) if (arg(k)) w32(arg(k), 1); }],
  AllocOptimalReadBuffer: [3, () => malloc(arg(1))],
  FreeOptimalReadBuffer: [1, noop],
};
// Stand-in physics: objects exist and remember their game data, nothing moves or collides.
let physObjVt = 0;
function physObject(gameData) {
  if (!physObjVt) physObjVt = r32(iface('IPhysicsObject', 8, {
    SetGameData: [1, () => { w32(e.g_ecx.value + 4, arg(0)); }], GetGameData: [0, () => r32(e.g_ecx.value + 4)],
    SetGameFlags: [1, () => { w16(e.g_ecx.value + 8, arg(0)); }], GetGameFlags: [0, () => dv.getUint16(e.g_ecx.value + 8, true)],
    SetGameIndex: [1, () => { w16(e.g_ecx.value + 10, arg(0)); }], GetGameIndex: [0, () => dv.getUint16(e.g_ecx.value + 10, true)],
    IsStatic: [0, () => u8[e.g_ecx.value + 12]],
    GetShadowController: [0, () => r32(e.g_ecx.value + 16)],
    CreateFrictionSnapshot: [0, () => (physObject.fs = physObject.fs || iface('IPhysicsFrictionSnapshot', 8))],
    GetPosition: [2, () => { for (const k of [0, 1]) if (arg(k)) u8.fill(0, arg(k), arg(k) + 12); }],
    GetVelocity: [2, () => { for (const k of [0, 1]) if (arg(k)) u8.fill(0, arg(k), arg(k) + 12); }],
    GetVelocityAtPoint: [2, () => { u8.fill(0, arg(1), arg(1) + 12); }],
    GetImplicitVelocity: [2, () => { for (const k of [0, 1]) if (arg(k)) u8.fill(0, arg(k), arg(k) + 12); }],
    SetShadow: [4, () => { w32(e.g_ecx.value + 16, iface('IPhysicsShadowController', 8)); }],
  }));
  const o = dataVar(32); w32(o, physObjVt); w32(o + 4, gameData);
  return o;
}
const paramGameData = (p) => (p ? r32(p + 0x1c) : 0); // objectparams_t::pGameData, reference header layout
const physEnv = {
  CreatePolyObject: [5, () => physObject(paramGameData(arg(4)))],
  CreatePolyObjectStatic: [5, () => { const o = physObject(paramGameData(arg(4))); u8[o + 12] = 1; return o; }],
  CreatePlayerController: [1, () => iface('IPhysicsPlayerController', 8, { 17: [1, noop] })],
  CreateShadowController: [3, () => { const c = iface('IPhysicsShadowController', 8); w32(arg(0) + 16, c); return c; }],
  CreateMotionController: [1, () => iface('IPhysicsMotionController', 8)],
  CreateSphereObject: [6, () => physObject(paramGameData(arg(4)))],
};
// Stand-in collision: a vcollide with one fake solid and no key blocks, so world physics objects can be made.
const fakeVcollide = () => (modelInfo.vc = modelInfo.vc || (() => { const v = dataVar(16), solids = dataVar(4), kv = strAlloc(''); w16(v, 1); w32(v + 4, solids); w32(solids, dataVar(16)); w32(v + 8, kv); return v; })());
const vcollideOf = () => { const a0 = arg(0), m = a0 < models.length ? models[a0] : modelByPtr.get(a0); if (proxyDesc) return m ? realVcollide(m) : 0; return m && modelType(m) === 1 ? fakeVcollide() : 0; };
modelInfo.GetVCollide = [1, vcollideOf];
modelInfo[50] = [1, noop]; // beyond the reference header; takes one model at its call site; meaning unknown
let kvSolid = 0;
const keyParser = () => { // one solid block with index 0, then finished
  let done = false;
  return iface('IVPhysicsKeyParser', 8, {
    Finished: [0, () => (done ? 1 : 0)],
    GetCurrentBlockName: [0, () => (kvSolid = kvSolid || strAlloc('solid'))],
    ParseSolid: [2, () => { w32(arg(0), 0); done = true; }],
    SkipBlock: [0, () => { done = true; }],
  });
};
// Stand-in traces: nothing is ever hit. trace_t and Ray_t offsets from the reference headers.
// Spatial partition: a flat list. Linear scans are fine for a few hundred entities; a tree can come when numbers say so.
const partition = new Map(); let nextPartition = 1;
const readVec = (p) => [dv.getFloat32(p, true), dv.getFloat32(p + 4, true), dv.getFloat32(p + 8, true)];
const boxOverlap = (a0, a1, b0, b1) => a0[0] <= b1[0] && a1[0] >= b0[0] && a0[1] <= b1[1] && a1[1] >= b0[1] && a0[2] <= b1[2] && a1[2] >= b0[2];
function sweepBox(start, delta, ext, mins, maxs) { // slab test of a swept box; returns [fraction, axis, sign, startInside] or null
  let t0 = -1, t1 = 1, axis = -1, sign = 0;
  for (let k = 0; k < 3; k++) {
    const lo = mins[k] - ext[k], hi = maxs[k] + ext[k], s0 = start[k], d = delta[k];
    if (Math.abs(d) < 1e-7) { if (s0 < lo || s0 > hi) return null; continue; }
    let a = (lo - s0) / d, b = (hi - s0) / d, sg = -1;
    if (a > b) { const t = a; a = b; b = t; sg = 1; }
    if (a > t0) { t0 = a; axis = k; sign = sg; }
    if (b < t1) t1 = b;
    if (t0 > t1) return null;
  }
  if (t1 < 0 || t0 > 1) return null;
  return t0 < 0 ? [0, axis, sign, true] : [t0, axis, sign, false];
}
// Portal 2's server keeps no handles here, so the list is rebuilt from edicts, once per tick.
let itemsTick = -1, itemsCache = [];
function partitionItems() {
  const tick = globals ? r32(globals + 24) : 0;
  if (tick === itemsTick && itemsCache.length) return itemsCache;
  itemsTick = tick; itemsCache = [];
  const a = trBox(), b = a + 12;
  for (let k = 1; k < nextEdict; k++) {
    const un = r32(edicts + k * EDICT_SIZE + 12);
    if (!un) continue;
    const coll = callThis(un, 3);
    if (!coll) continue;
    const flags = callThis(coll, 12), solid = callThis(coll, 11);
    let mask = 0;
    if (flags & 8) mask |= 2; // FSOLID_TRIGGER
    if (solid !== 0 && !(flags & 4)) mask |= 1 | 16;
    if (!mask) continue;
    callThis(coll, 15, a, b);
    itemsCache.push({ ent: un, edict: edicts + k * EDICT_SIZE, coll, mask, mins: readVec(a), maxs: readVec(b) });
  }
  return itemsCache;
}
// The engine tells the game what touches what; the game keeps track of when touching ends.
let gameEnts = 0;
function touchFrom(edict, coll0, otherMask) {
  if (!edict) return;
  const un = r32(edict + 12); if (!un) return;
  const coll = coll0 || callThis(un, 3); if (!coll) return;
  const a = trBox(), b = a + 12; callThis(coll, 15, a, b);
  const lo = readVec(a), hi = readVec(b);
  if (!gameEnts) { const rc = malloc(4); gameEnts = callGuest(exportAddr('CreateInterface'), strAlloc('ServerGameEnts001'), rc); }
  const mark = slotTable('ServerGameEnts001').findIndex((x) => x.name === 'MarkEntitiesAsTouching');
  for (const it of partitionItems()) {
    if (!(it.mask & otherMask) || it.ent === un || !boxOverlap(lo, hi, it.mins, it.maxs)) continue;
    callThis(gameEnts, mark, edict, it.edict); touchCount++;
  }
}
let touchCount = 0;
let trBoxAddr = 0; const trBox = () => (trBoxAddr = trBoxAddr || dataVar(32));
const eachIn = (mask, test, en) => {
  for (const it of partitionItems()) {
    if (!(it.mask & mask) || it.hidden || !test(it)) continue;
    if (callThis(en, 0, it.ent) === 1) return; // ITERATION_STOP
  }
};
const spatial = {
  'CreateHandle/4': [4, () => { const h = nextPartition++; partition.set(h, { ent: arg(0), mask: arg(1), mins: readVec(arg(2)), maxs: readVec(arg(3)) }); return h; }],
  'CreateHandle/1': [1, () => { const h = nextPartition++; partition.set(h, { ent: arg(0), mask: 0, mins: [0, 0, 0], maxs: [0, 0, 0] }); return h; }],
  DestroyHandle: [1, () => { partition.delete(arg(0)); }],
  Insert: [2, () => { const it = partition.get(arg(1)); if (it) it.mask |= arg(0); }],
  'Remove/1': [1, () => { const it = partition.get(arg(0)); if (it) it.mask = 0; }],
  'Remove/2': [2, () => { const it = partition.get(arg(1)); if (it) it.mask &= ~arg(0); }],
  RemoveAndInsert: [3, () => { const it = partition.get(arg(2)); if (it) it.mask = (it.mask & ~arg(0)) | arg(1); }],
  ElementMoved: [3, () => { const it = partition.get(arg(0)); if (it) { it.mins = readVec(arg(1)); it.maxs = readVec(arg(2)); } }],
  HideElement: [1, () => { const it = partition.get(arg(0)); if (it) it.hidden = true; return it ? it.mask : 0; }],
  UnhideElement: [2, () => { const it = partition.get(arg(0)); if (it) it.hidden = false; }],
  EnumerateElementsInBox: [5, () => { const a = readVec(arg(1)), b = readVec(arg(2)); eachIn(arg(0), (it) => boxOverlap(it.mins, it.maxs, a, b), arg(4)); }],
  EnumerateElementsInSphere: [5, () => { const c = readVec(arg(1)), r = dv.getFloat32(e.g_esp.value + 12, true), a = c.map((x) => x - r), b = c.map((x) => x + r); eachIn(arg(0), (it) => boxOverlap(it.mins, it.maxs, a, b), arg(4)); }],
  EnumerateElementsAlongRay: [4, () => { const R = rayOf(arg(1)); eachIn(arg(0), (it) => sweepBox(R.start, R.delta, R.ext, it.mins, it.maxs), arg(3)); }],
  EnumerateElementsAtPoint: [4, () => { const q = readVec(arg(1)); eachIn(arg(0), (it) => boxOverlap(it.mins, it.maxs, q, q), arg(3)); }],
  GetSuppressedLists: [0, noop],
};
const rayOf = (ray) => ({ start: readVec(ray), delta: readVec(ray + 16), ext: readVec(ray + 48) }); // Ray_t: m_Start, m_Delta, m_StartOffset, m_Extents
const PARTITION_SOLID = 1; // PARTITION_ENGINE_SOLID_EDICTS
function setHit(ray, tr, frac, ent, normal, startInside) {
  const R = rayOf(ray);
  for (let k = 0; k < 3; k++) { dv.setFloat32(tr + 12 + k * 4, R.start[k] + R.delta[k] * frac, true); dv.setFloat32(tr + 24 + k * 4, normal[k], true); }
  dv.setFloat32(tr + 44, frac, true); w32(tr + 48, 1); u8[tr + 55] = startInside ? 1 : 0; u8[tr + 54] = startInside ? 1 : 0;
  w32(tr + 76, ent);
}
let trTemp = 0;
function clipCollideable(ray, coll, ent, tr, best) { // tests one solid against the ray and writes tr when it's the nearest hit so far
  const solid = callThis(coll, 11), flags = callThis(coll, 12);
  if (solid === 0 || (flags & 4)) return best; // SOLID_NONE, FSOLID_NOT_SOLID
  const R = rayOf(ray), org = callThis(coll, 8), origin = readVec(org);
  if (solid === 1 || solid === 6) { // real collision model when there is one
    const model = modelByPtr.get(callThis(coll, 7));
    const vc = model && proxyDesc ? realVcollide(model) : 0;
    if (vc) {
      if (!trTemp) trTemp = dataVar(128);
      clearTrace(ray, trTemp);
      B[traceFn](collisionNative(), ray, r32(r32(vc + 4)), org, callThis(coll, 9), trTemp);
      const f = dv.getFloat32(trTemp + 44, true), si = u8[trTemp + 55];
      if ((f < best || si) && (f < 1 || si)) { u8.copyWithin(tr, trTemp, trTemp + 56); w32(tr + 48, 1); w32(tr + 76, ent); return f; }
      return best;
    }
  }
  const mins = readVec(callThis(coll, 1)).map((x, k) => x + origin[k]), maxs = readVec(callThis(coll, 2)).map((x, k) => x + origin[k]);
  const h = sweepBox(R.start, R.delta, R.ext, mins, maxs);
  if (!h || h[0] >= best) return best;
  const n = [0, 0, 0]; if (h[1] >= 0) n[h[1]] = h[2];
  setHit(ray, tr, h[0], ent, n, h[3]);
  return h[0];
}
// With fork physics up, world traces go against the map's real collision model (solid 0), and entities against the partition.
function traceWorld(ray, mask, tr, filter) {
  clearTrace(ray, tr);
  const traceType = filter ? callThis(filter, 1) : 0;
  const m = modelByName.get('maps/' + mapName + '.bsp');
  if (!proxyDesc || !m || !(mask & 33570819)) return;
  const vc = realVcollide(m);
  if (!vc) return;
  if (!traceFn) { for (const row of Object.values(proxyDesc.forward.VPhysicsCollision007.table)) if (row.name === 'TraceBox' && row.args.length === 5) traceFn = row.fn; traceZero = dataVar(24); }
  B[traceFn](collisionNative(), ray, r32(r32(vc + 4)), traceZero, traceZero, tr);
  if (dv.getFloat32(tr + 44, true) < 1 || u8[tr + 55]) {
    const world = r32(edicts + 12);
    if (world) w32(tr + 76, callThis(world, 5)); // m_pEnt: IServerUnknown::GetBaseEntity
    w32(tr + 48, 1); // CONTENTS_SOLID
    traceHits++;
  }
  if (traceType === 1) return; // TRACE_WORLD_ONLY
  const R = rayOf(ray); let best = dv.getFloat32(tr + 44, true);
  for (const it of partitionItems()) {
    if (!(it.mask & PARTITION_SOLID) || it.hidden || !sweepBox(R.start, R.delta, R.ext, it.mins, it.maxs)) continue;
    if (filter && !(callThis(filter, 0, it.ent, mask) & 0xff)) continue;
    best = clipCollideable(ray, it.coll, it.ent, tr, best);
    entTests++;
  }
}
let entTests = 0;
let sweepRayAddr = 0; const sweepRay = () => (sweepRayAddr = sweepRayAddr || dataVar(96));
// Contents at a point: which of the world's solids contain it. Each solid's contents come from the model's key text.
let worldSolids = null;
function pointContents(q) {
  const m = modelByName.get('maps/' + mapName + '.bsp');
  if (!proxyDesc || !m) return 0;
  const vc = realVcollide(m);
  if (!vc) return 0;
  if (!traceFn) { for (const row of Object.values(proxyDesc.forward.VPhysicsCollision007.table)) if (row.name === 'TraceBox' && row.args.length === 5) traceFn = row.fn; traceZero = dataVar(24); }
  if (!worldSolids) { worldSolids = []; const re = /index"\s*"(\d+)"\s*"contents"\s*"(\d+)"/g; let mt; const t = cstr2(r32(vc + 8)); while ((mt = re.exec(t))) worldSolids.push([+mt[1], +mt[2]]); if (!trTemp) trTemp = dataVar(128); }
  const ray = sweepRay(); u8.fill(0, ray, ray + 80);
  q.forEach((v, k) => dv.setFloat32(ray + k * 4, v, true)); u8[ray + 68] = 1;
  let out = 0; const solids = r32(vc + 4);
  for (const [i, c] of worldSolids) { clearTrace(ray, trTemp); B[traceFn](collisionNative(), ray, r32(solids + i * 4), traceZero, traceZero, trTemp); if (u8[trTemp + 55]) out |= c; }
  return out;
}
let traceFn = null, traceZero = 0, mapName = '', traceHits = 0;
function clearTrace(ray, tr) {
  u8.fill(0, tr, tr + 84);
  for (let k = 0; k < 3; k++) { const s = dv.getFloat32(ray + k * 4, true), d = dv.getFloat32(ray + 16 + k * 4, true); dv.setFloat32(tr + k * 4, s, true); dv.setFloat32(tr + 12 + k * 4, s + d, true); }
  dv.setFloat32(tr + 44, 1, true);
}
const engineTrace = {
  TraceRay: [4, () => { const ray = arg(0), mask = arg(1), f = arg(2), tr = arg(3); traceWorld(ray, mask, tr, f); }],
  ClipRayToEntity: [4, () => { const ray = arg(0), ent = arg(2), tr = arg(3); clearTrace(ray, tr); const coll = callThis(ent, 3); if (coll && traceFn) clipCollideable(ray, coll, ent, tr, 1); }],
  GetCollideable: [1, () => (arg(0) ? callThis(arg(0), 3) : 0)], // IServerUnknown::GetCollideable, a guest call
  ClipRayToCollideable: [4, () => { const ray = arg(0), coll = arg(2), tr = arg(3); clearTrace(ray, tr); if (coll && traceFn) clipCollideable(ray, coll, callThis(coll, 0), tr, 1); }],
  TraceRayAgainstLeafAndEntityList: [5, () => { const ray = arg(0), mask = arg(2), f = arg(3), tr = arg(4); traceWorld(ray, mask, tr, f); }],
  SweepCollideable: [7, () => { // the swept collideable's box as a ray
    const c = arg(0), st = readVec(arg(1)), en = readVec(arg(2)), mask = arg(4), f = arg(5), tr = arg(6);
    const mi = readVec(callThis(c, 1)), ma = readVec(callThis(c, 2)), ray = sweepRay();
    u8.fill(0, ray, ray + 80);
    for (let k = 0; k < 3; k++) { const ext = (ma[k] - mi[k]) / 2, off = (ma[k] + mi[k]) / 2; dv.setFloat32(ray + k * 4, st[k] + off, true); dv.setFloat32(ray + 16 + k * 4, en[k] - st[k], true); dv.setFloat32(ray + 32 + k * 4, -off, true); dv.setFloat32(ray + 48 + k * 4, ext, true); }
    u8[ray + 68] = 0; u8[ray + 69] = 1;
    traceWorld(ray, mask, tr, f);
  }],
  GetPointContents: [3, () => { if (arg(2)) w32(arg(2), 0); return pointContents(readVec(arg(0))); }],
  GetPointContents_WorldOnly: [2, () => pointContents(readVec(arg(0)))],
};
// ---- Generated proxies to a fork library (bridge/out/gen_<lib>.json, built by tools/p2/gen_proxy.py)
const proxyDesc = (() => { if (!B) return null; try { return JSON.parse(fs.readFileSync(require('path').join(__dirname, '..', 'bridge', 'out', 'gen_vphysics.json'))); } catch (err) { return null; } })();
const classOf = {}; if (proxyDesc) for (const [v, d] of Object.entries(proxyDesc.forward)) classOf[d.cls] = v;
const proxyVt = new Map(), proxyObj = new Map(), revObj = new Map();
function toNativeArg(kind, v) {
  if (kind.startsWith('P:')) return v ? r32(v + 4) : 0; // guest proxy to native
  if (kind.startsWith('R:')) { if (!v) return 0; let n = revObj.get(v); if (n === undefined) { n = B['_br_new_Rev_' + kind.slice(2)](v); revObj.set(v, n); } return n; } // guest object to a native wrapper
  return v;
}
let physLogN = 0;
function proxyVtable(ver) {
  if (proxyVt.has(ver)) return proxyVt.get(ver);
  const d = proxyDesc.forward[ver], impl = {};
  for (const [slot, m] of Object.entries(d.table)) {
    const words = m.args.reduce((n, k) => n + (k === 'd' ? 2 : 1), 0);
    impl[slot] = [words, () => {
      const self = r32(e.g_ecx.value + 4), a = [self]; let w = 0;
      if (process.env.PHYSLOG && /Create/.test(m.name)) console.log('  native', m.name, arg(0).toString(16), arg(1).toString(16));
      for (const k of m.args) {
        if (k === 'f') a.push(dv.getFloat32(e.g_esp.value + 4 + w * 4, true));
        else if (k === 'd') { a.push(dv.getFloat64(e.g_esp.value + 4 + w * 4, true)); w++; }
        else a.push(toNativeArg(k, arg(w)));
        w++;
      }
      if (process.env.PHYSLOG2 && /Shadow|Simulate|SetPosition|SetVelocity|Set.*Time/.test(m.name) && physLogN++ < 60) {
        const fl = (p) => [0, 4, 8].map((o) => dv.getFloat32(p + o, true).toFixed(2)).join(',');
        console.log('  phys', ver, m.name, m.args.join(' '), a.slice(1).map((v, k) => (m.args[k] === 'i' && v > 0x100000 && v < 0x7fff0000 ? '[' + fl(v) + ']' : (+v).toFixed ? (+v).toFixed(3) : v)).join(' '));
      }
      const r = B[m.fn](...a);
      if (m.name === 'GetActiveObjects') { // the output list holds native pointers; the guest needs its proxies
        const list = arg(0), n = B[fwd('IPhysicsEnvironment', 'GetActiveObjectCount')](self);
        for (let k = 0; k < n; k++) w32(list + k * 4, wrapNative('IPhysicsObject', r32(list + k * 4)));
      }
      if (m.ret === 'v') return undefined;
      if (m.ret === 'f' || m.ret === 'd') { retF(r); return undefined; }
      if (m.ret === 'b') return r & 1;
      if (m.ret.startsWith('P:')) return wrapNative(m.ret.slice(2), r >>> 0);
      return r >>> 0;
    }];
  }
  Object.assign(impl, proxyOverrides[ver] || {});
  const vt = r32(iface(ver, 8, impl));
  proxyVt.set(ver, vt);
  return vt;
}
function wrapNative(cls, native) {
  if (!native) return 0;
  let o = proxyObj.get(native);
  if (!o) { const ver = classOf[cls]; if (!ver) throw new Stop('no proxy for ' + cls); o = malloc(16); w32(o, proxyVtable(ver)); w32(o + 4, native); proxyObj.set(native, o); }
  return o;
}
const collisionNative = () => r32(engineIfaces.get('VPhysicsCollision007') + 4);
const fwd = (ver, name) => { const d = proxyDesc.forward[ver]; for (const [slot, m] of Object.entries(d.table)) if (m.name === name) return m.fn; throw new Stop('no forward ' + ver + ' ' + name); };
const surfaceCopies = new Map();
const proxyOverrides = {
  VPhysicsCollision007: {}, // filled below where the Portal 2 signature differs
  // Portal 2's surfacedata_t is larger than the fork's and has game props at +80 (read from CheckParameters; the rest of the gap is unknown), so the guest gets its own copy.
  VPhysicsSurfaceProps001: { 5: [1, () => {
    const idx = arg(0) | 0; let g = surfaceCopies.get(idx);
    if (g) return g;
    const n = B[fwd('VPhysicsSurfaceProps001', 'GetSurfaceData')](r32(e.g_ecx.value + 4), idx) >>> 0;
    if (!n) return 0;
    g = dataVar(160);
    u8.copyWithin(g, n, n + 44); // physics and audio
    u8.copyWithin(g + 80, n + 64, n + 76); // game props
    surfaceCopies.set(idx, g);
    return g;
  }] },
  IPhysicsPlayerController: { 17: [1, noop] }, // beyond the reference header; one int at its call site, meaning unknown
};
// IVPhysicsKeyParser, in the host: Portal 2's solid_t moved index and contents and added a field, so the fork's parser would
// write the wrong offsets. Handlers are guest objects and get guest-layout pointers. Ragdoll and vehicle blocks are skipped for now.
const cstr2 = (a) => { let n = a; while (u8[n]) n++; return Buffer.from(u8.subarray(a, n)).toString('latin1'); };
function makeKeyParser(text) {
  const toks = []; const re = /"([^"]*)"|([{}])|([^\s{}"]+)/g; let mt;
  while ((mt = re.exec(text))) toks.push(mt[1] !== undefined ? mt[1] : (mt[2] || mt[3]));
  let i = 0, nameAddr = 0;
  const pairs = () => { // the current block's key/value pairs; nested blocks are stepped over
    const out = []; i++;
    if (toks[i] !== '{') return out;
    i++; let depth = 1;
    while (i < toks.length && depth) {
      const t = toks[i];
      if (t === '{') { depth++; i++; } else if (t === '}') { depth--; i++; } else if (depth === 1 && toks[i + 1] !== '{') { out.push([t, toks[i + 1] || '']); i += 2; } else i++;
    }
    return out;
  };
  const putStr = (p, v, n) => { const b = Buffer.from(v, 'latin1').subarray(0, n - 1); u8.set(b, p); u8[p + b.length] = 0; };
  const handlerCall = (h, slot, ...a) => { const sv = [e.g_eax.value, e.g_ecx.value, e.g_edx.value]; callThis(h, slot, ...a); e.g_eax.value = sv[0]; e.g_ecx.value = sv[1]; e.g_edx.value = sv[2]; };
  return iface('IVPhysicsKeyParser', 8, {
    GetCurrentBlockName: [0, () => { nameAddr = strAlloc(toks[i] || ''); return nameAddr; }],
    Finished: [0, () => (i >= toks.length ? 1 : 0)],
    SkipBlock: [0, () => { pairs(); }],
    ParseFluid: [2, () => { pairs(); }], ParseRagdollConstraint: [2, () => { pairs(); }], ParseSurfaceTable: [2, () => { pairs(); }], ParseVehicle: [2, () => { pairs(); }], ParseCollisionRules: [2, () => { pairs(); }], ParseRagdollAnimatedFriction: [2, () => { pairs(); }],
    ParseCustom: [2, () => {
      const data = arg(0), h = arg(1), kv = pairs();
      if (!h) return;
      handlerCall(h, 1, data);
      for (const [k, v] of kv) handlerCall(h, 0, data, strAlloc(k), strAlloc(v));
    }],
    ParseSolid: [2, () => {
      const p = arg(0), h = arg(1), kv = pairs(), P = p + 1556; // offsets from the Portal 2 reference header
      if (h) handlerCall(h, 1, p); else u8.fill(0, p, p + 1604);
      u8[P + 40] = 0;
      for (const [k, v] of kv) {
        switch (k.toLowerCase()) {
          case 'index': w32(p + 1548, parseInt(v, 10) || 0); break;
          case 'contents': w32(p + 1552, parseInt(v, 10) || 0); break;
          case 'name': putStr(p, v, 512); break;
          case 'parent': putStr(p + 512, v, 512); break;
          case 'surfaceprop': putStr(p + 1024, v, 512); break;
          case 'mass': dv.setFloat32(P + 4, parseFloat(v) || 0, true); break;
          case 'inertia': dv.setFloat32(P + 8, parseFloat(v) || 0, true); break;
          case 'damping': dv.setFloat32(P + 12, parseFloat(v) || 0, true); break;
          case 'rotdamping': dv.setFloat32(P + 16, parseFloat(v) || 0, true); break;
          case 'volume': dv.setFloat32(P + 32, parseFloat(v) || 0, true); break;
          case 'drag': dv.setFloat32(P + 36, parseFloat(v) || 0, true); break;
          case 'masscenteroverride': v.split(/\s+/).slice(0, 3).forEach((x, n) => dv.setFloat32(p + 1536 + n * 4, parseFloat(x) || 0, true)); w32(P, p + 1536); break;
          case 'rollingdrag': break;
          default: if (h) handlerCall(h, 0, p, strAlloc(k), strAlloc(v));
        }
      }
    }],
  });
}
function installCollisionOverrides() {
  const table = slotTable('VPhysicsCollision007');
  for (const t of table) if (t.name === 'VPhysicsKeyParserDestroy') proxyOverrides.VPhysicsCollision007[t.slot] = [1, noop];
  for (const t of table) if (t.name === 'VPhysicsKeyParserCreate') {
    const isVc = /vcollide_t/.test(t.args);
    proxyOverrides.VPhysicsCollision007[t.slot] = [1, () => makeKeyParser(cstr2(isVc ? r32(arg(0) + 8) : arg(0)))];
  }
}
// Native code calling back into guest objects.
const revStats = new Map();
function reverseCall(guest, ifaceName, slot, aPtr, n) {
  const rows = proxyDesc.reverse[ifaceName], m = rows[slot], vals = [];
  { const k = ifaceName + '.' + m.name; revStats.set(k, (revStats.get(k) || 0) + 1); }
  const saved = [e.g_eax.value, e.g_ecx.value, e.g_edx.value, e.g_esp.value];
  for (let k = 0; k < n; k++) vals.push(dv.getFloat64(aPtr + k * 8, true));
  const words = [];
  const fix = []; // vcollisionevent_t holds native pointers: show the guest its proxies for the length of the call
  m.args.forEach((kind, k) => {
    const v = vals[k];
    if (kind === 'f') { const t = new DataView(new ArrayBuffer(4)); t.setFloat32(0, v, true); words.push(t.getUint32(0, true)); }
    else if (kind.startsWith('P:')) words.push(wrapNative(kind.slice(2), v >>> 0));
    else words.push(v >>> 0);
    if ((m.name === 'PreCollision' || m.name === 'PostCollision') && k === 0) {
      const p = v >>> 0;
      for (const off of [0, 4]) fix.push([p + off, r32(p + off)]);
      fix.push([p + 28, r32(p + 28)]);
      w32(p, wrapNative('IPhysicsObject', r32(p))); w32(p + 4, wrapNative('IPhysicsObject', r32(p + 4))); w32(p + 28, wrapNative('IPhysicsCollisionData', r32(p + 28)));
    }
  });
  e.g_ecx.value = guest;
  const ret = callGuest(r32(r32(guest) + slot * 4), ...words);
  for (const [a, v] of fix) w32(a, v);
  let out = ret;
  if (m.ret === 'f' || m.ret === 'd') { out = dv.getFloat64(x87Base + e.g_ftop.value * 8, true); e.g_ftop.value = (e.g_ftop.value + 1) & 7; }
  else if (m.ret === 'b') out = ret & 0xff;
  else if (m.ret.startsWith('P:')) out = ret ? r32(ret + 4) : 0;
  e.g_eax.value = saved[0]; e.g_ecx.value = saved[1]; e.g_edx.value = saved[2]; e.g_esp.value = saved[3];
  return out;
}
if (B) B.p2rev = reverseCall;
// Real collision data: the BSP's physics lump and each model's .phy, loaded by the fork.
const vcollideCache = new Map();
function realVcollide(m) {
  if (vcollideCache.has(m)) return vcollideCache.get(m);
  let vc = 0;
  const load = (solids, data) => {
    const p = malloc(data.length); u8.set(data, p); vc = dataVar(16);
    B[fwd('VPhysicsCollision007', 'VCollideLoad')](collisionNative(), vc, solids, p, data.length, 0);
    physLog.solids += solids;
    if (process.env.PHYSLOG) console.log('  vcollide', m.name, 'solids', solids, 'count', dv.getUint16(vc, true), 'first', r32(r32(vc + 4)).toString(16), 'vt', r32(r32(r32(vc + 4))).toString(16));
  };
  if (modelType(m) === 1 && bspPhys) {
    const want = m.name[0] === '*' ? parseInt(m.name.slice(1), 10) : 0;
    for (let o = 0; o + 16 <= bspPhys.length;) {
      const mi = bspPhys.readInt32LE(o), ds = bspPhys.readInt32LE(o + 4), ks = bspPhys.readInt32LE(o + 8), sc = bspPhys.readInt32LE(o + 12);
      if (mi === -1) break;
      if (mi === want) { load(sc, bspPhys.subarray(o + 16, o + 16 + ds + ks)); break; }
      o += 16 + ds + ks;
    }
  } else if (modelType(m) === 3) {
    const d = fsys().load(m.name.replace(/\.mdl$/i, '.phy'));
    if (d && d.length > 16) load(d.readInt32LE(8), d.subarray(d.readInt32LE(0)));
  }
  vcollideCache.set(m, vc);
  return vc;
}
const physLog = { solids: 0 };
let bspPhys = null;
// IScriptVM on Squirrel in the bridge (bridge/p2sq.cpp). The prelude Valve ships comes from the player's own vscript library.
const SQ_PRELUDE_HEAD = `
function developer() { return 0; }
class Vector {
  x = 0.0; y = 0.0; z = 0.0;
  constructor(a = 0.0, b = 0.0, c = 0.0) { x = a.tofloat(); y = b.tofloat(); z = c.tofloat(); }
  function Length() { return sqrt(x * x + y * y + z * z); }
  function LengthSqr() { return x * x + y * y + z * z; }
  function Length2D() { return sqrt(x * x + y * y); }
  function Length2DSqr() { return x * x + y * y; }
  function Dot(o) { return x * o.x + y * o.y + z * o.z; }
  function Cross(o) { return Vector(y * o.z - z * o.y, z * o.x - x * o.z, x * o.y - y * o.x); }
  function Norm() { local l = Length(); if (l > 0) { x /= l; y /= l; z /= l; } return l; }
  function ToKVString() { return x + " " + y + " " + z; }
  function _add(o) { return Vector(x + o.x, y + o.y, z + o.z); }
  function _sub(o) { return Vector(x - o.x, y - o.y, z - o.z); }
  function _mul(k) { return Vector(x * k, y * k, z * k); }
  function _tostring() { return "(vector : (" + x + ", " + y + ", " + z + "))"; }
}
`;
function preludeText() {
  const lib = require('path').join(require('path').dirname(dll), '..', '..', 'bin', 'linux32', 'vscript.so');
  let body = '';
  try { const b = fs.readFileSync(lib), i = b.indexOf('function printl'), st = b.lastIndexOf(0, i) + 1, en = b.indexOf(0, i); body = b.toString('latin1', st, en); } catch (err) { /* below */ }
  return SQ_PRELUDE_HEAD + body;
}
let sqReady = false;
// Squirrel 2.2 syntax to 3.x: `delegate a : b` became setdelegate, and vargc/vargv became vargv.len()/vargv[i].
const sq2to3 = (t) => t.replace(/\bdelegate\s+([^:\n;]+?)\s*:\s*([^\n;]+)/g, '($2).setdelegate($1)').replace(/\bvargc\b/g, 'vargv.len()').replace(/\bvargv\s*\(([^)]*)\)/g, 'vargv[$1]').replace(/\(([^()]*?)\.\.\.\s*\)/g, '($1...)');
const compileSq = (src, name) => { const text = sq2to3(cstr2(src)), r = B._br_sq_compile(strAlloc(text), name) >>> 0; if (!r && process.env.SQLOG) console.log('  [src] ' + (name ? cstr(name) : 'script') + ': ' + text.split('\n').slice(0, 60).map((l, k) => (k + 1) + ' ' + l).join('\n  [src] ').slice(0, 6000)); return r; };
function makeScriptVM() {
  B.p2print = (t) => { sqStats.printed++; if (process.env.SQLOG) process.stdout.write('  [sq] ' + t + (t.endsWith('\n') ? '' : '\n')); };
  B.p2bind = (pfn, fn, ctx, a, n, ret) => {
    const sv = [e.g_eax.value, e.g_ecx.value, e.g_edx.value, e.g_esp.value];
    sqStats.binds++;
    const r = callGuest(pfn >>> 0, fn >>> 0, ctx >>> 0, a >>> 0, n, ret >>> 0);
    e.g_eax.value = sv[0]; e.g_ecx.value = sv[1]; e.g_edx.value = sv[2]; e.g_esp.value = sv[3];
    return r & 0xff;
  };
  if (!sqReady) { const ok = B._br_sq_init(31, strAlloc(sq2to3(preludeText()))); console.log('squirrel: up, prelude', ok ? 'ok' : 'FAILED'); sqReady = true; }
  const impl = { Init: [0, one], Frame: [1, one], GetLanguage: [0, () => 2], SetInstanceUniqeId: [2, noop], AddSearchPath: [1, noop], ReleaseScript: [1, () => B._br_sq_release(arg(0))], ReleaseScope: [1, () => B._br_sq_release(arg(0))], ReleaseFunction: [1, () => B._br_sq_release(arg(0))],
    CompileScript: [2, () => { sqStats.compiled++; const r = compileSq(arg(0), arg(1)); if (!r) sqStats.errors++; return r; }],
    CreateScope: [2, () => B._br_sq_scope(arg(0), arg(1)) >>> 0], LookupFunction: [2, () => B._br_sq_lookup(arg(0), arg(1)) >>> 0],
    ExecuteFunction: [6, () => { sqStats.calls++; const r = B._br_sq_call(arg(0), arg(4), arg(1), arg(2), arg(3)); if (r) sqStats.errors++; return r ? -1 >>> 0 : 0; }],
    RegisterFunction: [1, () => { sqStats.funcs++; B._br_sq_regfunc(arg(0)); }], RegisterClass: [1, () => { sqStats.classes++; return B._br_sq_regclass(arg(0)); }],
    RegisterInstance: [2, () => B._br_sq_instance(arg(0), arg(1)) >>> 0], GetInstanceValue: [2, () => B._br_sq_instance_value(arg(0), arg(1)) >>> 0],
    RemoveInstance: [1, () => { B._br_sq_clear_instance(arg(0)); B._br_sq_release(arg(0)); }],
    GenerateUniqueKey: [3, () => { const s = cstr(arg(0)) + '_' + (sqKey++).toString(16); const n = Math.min(s.length, arg(2) - 1); for (let k = 0; k < n; k++) u8[arg(1) + k] = s.charCodeAt(k); u8[arg(1) + n] = 0; return 1; }],
    ValueExists: [2, () => B._br_sq_exists(arg(0), arg(1))], GetValue: [3, () => B._br_sq_getvalue(arg(0), arg(1), arg(2))],
    ReleaseValue: [1, () => { const p = arg(0); if (dv.getInt16(p + 4, true) === 33) B._br_sq_release(r32(p)); w32(p, 0); w16(p + 4, 0); }],
    ClearValue: [2, () => B._br_sq_clear(arg(0), arg(1))], CreateTable: [1, () => { const p = arg(0), t = B._br_sq_newtable(); w32(p, t); w16(p + 4, 33); w16(p + 6, 0); }], GetNumTableEntries: [1, () => B._br_sq_tablecount(arg(0))],
  };
  for (const t of slotTable('IScriptVM')) {
    if (t.name === 'Run') {
      if (t.argc === 2 && /char/.test(t.args)) impl[t.slot] = [2, () => { const c = compileSq(arg(0), 0); if (!c) { sqStats.errors++; return -1 >>> 0; } const r = B._br_sq_run(c, 0); B._br_sq_release(c); sqStats.runs++; if (!r) sqStats.errors++; return r ? 0 : -1 >>> 0; }];
      else if (t.argc === 3) impl[t.slot] = [3, () => { sqStats.runs++; const r = B._br_sq_run(arg(0), arg(1)); if (!r) sqStats.errors++; return r ? 0 : -1 >>> 0; }];
      else impl[t.slot] = [2, () => { sqStats.runs++; const r = B._br_sq_run(arg(0), 0); if (!r) sqStats.errors++; return r ? 0 : -1 >>> 0; }];
    }
    if (t.name === 'SetValue') impl[t.slot] = /char/.test(t.args.split(',')[2] || '') ? [3, () => { B._br_sq_setstring(arg(0), arg(1), arg(2)); return 1; }] : [3, () => { B._br_sq_setvalue(arg(0), arg(1), arg(2)); return 1; }];
  }
  return iface('IScriptVM', 8, impl);
}
const sqStats = { compiled: 0, runs: 0, calls: 0, binds: 0, funcs: 0, classes: 0, errors: 0, printed: 0 }; let sqKey = 1;
let matchEv = 0, matchExt = 0; const matchReg = new Map();
let physLibAddr = 0; const physLib = () => (physLibAddr = physLibAddr || strAlloc('libvphysics.so'));
const engineIfaces = new Map(), engineImpl = {
  SpatialPartition001: spatial,
  VPhysicsCollision007: {
    VPhysicsKeyParserCreate: [1, keyParser],
    CollideGetAABB: [5, () => { u8.fill(0, arg(0), arg(0) + 12); u8.fill(0, arg(1), arg(1) + 12); }],
    BBoxToCollide: [2, () => dataVar(16)],
  },
  EngineTraceServer004: engineTrace,
  VPhysics031: { // no physics yet: the environment exists and every call on it answers zero
    CreateEnvironment: [0, () => iface('IPhysicsEnvironment', 8, physEnv)],
    CreateObjectPairHash: [0, () => iface('IPhysicsObjectPairHash', 8)],
    FindOrCreateCollisionSet: [2, () => iface('IPhysicsCollisionSet', 8)],
    FindCollisionSet: [1, () => iface('IPhysicsCollisionSet', 8)],
    Init: [0, noop], Connect: [1, one],
  },
  VEngineVGui001: { GetPanel: [1, one] }, // DLLInit needs this interface and a non-null panel
  VScriptManager009: { CreateVM: [1, () => (B && B.hasSq ? makeScriptVM() : iface('IScriptVM', 8, { Init: [0, one] }))], Connect: [1, one] },
  VModelInfoServer002: modelInfo,
  MDLCache004: mdlCache,
  VEngineServerStringTable001: stringTableContainer,
  VFileSystem017: fullFs,
  VEngineServer022: serverEngine,
  VSoundEmitter003: { 0: [1, one] }, // Connect
  GAMEEVENTSMANAGER002: { LoadEventsFromFile: [1, one], AddListener: [3, one], FindListener: [2, noop], RemoveListener: [1, noop] }, // listeners never fire yet
  VSERVERENGINETOOLS001: { GetEntityData: [1, () => arg(0)] },
  VEngineCvar007: {
    8: [0, one], // AllocateDLLIdentifier
    9: [1, () => { // RegisterConCommand; fields from the public header's layout
      const p = arg(0), n = cstr(r32(p + 12));
      cvars.set(n.toLowerCase(), p);
      if (B) {
        const saved = [e.g_eax.value, e.g_ecx.value, e.g_edx.value, e.g_esp.value];
        const isCommand = callThis(p, 1) & 0xff; // ConCommandBase::IsCommand, a real guest call
        e.g_eax.value = saved[0]; e.g_ecx.value = saved[1]; e.g_edx.value = saved[2]; e.g_esp.value = saved[3];
        if (isCommand) nCommands++;
        else if (B._br_cvar_register(r32(p + 12), r32(p + 32), r32(p + 16), r32(p + 20))) nMirrored++;
      }
    }],
    12: [1, noop], // GetCommandLineValue
    31: [0, noop], 40: [0, noop], // no pushes at the ConVar_Register site; meaning unknown
    21: [3, noop], // CallGlobalChangeCallbacks
    13: [1, findBase], 14: [1, findBase], 15: [1, findBase], 16: [1, findBase], 17: [1, findBase], 18: [1, findBase], // FindCommandBase, FindVar, FindCommand
  },
  MATCHFRAMEWORK_001: { 10: [0, () => (matchEv = matchEv || iface('IMatchEventsSubscription', 8))], 9: [0, () => (matchExt = matchExt || iface('IMatchExtensions', 8, { // register, unregister, get
    0: [2, () => { matchReg.set(cstr(arg(0)), arg(1)); }], 1: [2, () => { matchReg.delete(cstr(arg(0))); }], 2: [1, () => matchReg.get(cstr(arg(0))) || 0],
  }))] }, // GetMatchExtensions by its use at the DLLInit site; null skips registration // no args at the DLLInit call site; result goes to a tier0 check, meaning unknown
};
// Tier-library names asked for in bulk at connect time that a dedicated server path doesn't need; null is a legal answer.
const absentIfaces = /^(VMaterialSystem|EventSystem|VProcessUtils|Physics2|VNewAsync|ResourceSystem|InputS|NetworkSystem|RenderDevice|MaterialSystemHardware|SoundSystem|DebugTexture|VBAlloc|COLORCORRECTION|VP4|VMDLLIB|VResourceAccess|VStudioRender|MatSystemSurface|VAvi|VBik|VDme|MeshSystem|RenderHardware|SceneSystem|WorldRenderer|RenderSystem|GameUISystem)/;
function engineFactory() {
  const n = cstr(arg(0));
  if (absentIfaces.test(n)) { if (arg(1)) w32(arg(1), 1); return 0; }
  if (proxyDesc && !engineIfaces.has(n) && /^VPhysics(031|Collision007|SurfaceProps001)$/.test(n)) {
    const native = B._br_factory(physLib(), strAlloc(n)) >>> 0;
    if (!native) throw new Stop('fork physics has no ' + n);
    if (n === 'VPhysics031' && !B._br_appsystem_init(native)) throw new Stop('fork physics init failed');
    if (n === 'VPhysicsCollision007') installCollisionOverrides();
    engineIfaces.set(n, wrapNative(proxyDesc.forward[n].cls, native));
    console.log('  factory gave fork', n);
  }
  if (!engineIfaces.has(n)) { const o = iface(n, 512, engineImpl[n] || {}); engineIfaces.set(n, o); if (n === 'VFileSystem017') w32(o + 4, r32(iface('IBaseFileSystem', 16, baseFs))); console.log('  factory asked for', n); }
  if (arg(1)) w32(arg(1), 0);
  return engineIfaces.get(n);
}
function callThis(obj, slot, ...args) { e.g_ecx.value = obj; return callGuest(r32(r32(obj) + slot * 4), ...args); }
let facAddr = 0;
const fac0 = () => facAddr;
function clientInit(fac) {
  console.log('--- client.dll');
  t0 = Date.now();
  const cm = loadExtraDll(require('path').join(require('path').dirname(dll), 'client.dll'), 'client');
  console.log('client: mapped at', cm.base.toString(16), 'lift ready in', Date.now() - t0, 'ms');
  t0 = Date.now();
  console.log('client: DllMain returned', callGuest(cm.entry, cm.base, 1, 0), 'in', Date.now() - t0, 'ms');
  const rc = malloc(4), cl = callGuest(exportOf(cm, 'CreateInterface'), strAlloc('VClient016'), rc);
  const vt = r32(cl), col = r32(vt - 4);
  console.log('client: VClient016 ->', cl.toString(16), 'class', cstr(r32(col + 12) + 8));
  const gv = dataVar(0x100); dv.setFloat32(gv + 28, 1 / 60, true); w32(gv + 20, 1);
  const table = slotTable('VClient016');
  for (const step of ['Connect', 'Init']) { t0 = Date.now(); console.log('client:', step, 'returned', callThis(cl, table.findIndex((x) => x.name === step), fac, gv), 'in', Date.now() - t0, 'ms'); }
  callThis(cl, table.findIndex((x) => x.name === 'PostInit'));
  console.log('client: PostInit done');
}
function serverInit(sg) {
  const fac = stub('engineFactory', 'c', engineFactory); facAddr = fac;
  globals = dataVar(0x100); // CGlobalVars offsets from the reference header
  dv.setFloat32(globals + 28, 1 / 60, true); w32(globals + 20, 1); w32(globals + 80, MAX_EDICTS); w32(globals + 88, edictsReady());
  t0 = Date.now();
  const r = callThis(sg, 0, fac, fac, fac, globals);
  console.log('registered ConVars and ConCommands', cvars.size);
  if (process.env.LISTSYS) { // game systems: list at 107477d4, count at 107477e0 in this build
    const rel = (x) => x - 0x10000000 + base, list = r32(rel(0x107477d4)), n = r32(rel(0x107477e0));
    const inits = [];
    for (let k = 0; k < n; k++) { const o = r32(list + k * 4), vt = r32(o); e.g_ecx.value = o; const nm = callGuest(r32(vt)); inits.push((r32(vt + 4) - base + 0x10000000).toString(16) + ':' + cstr(nm)); }
    console.log('systems', n, inits.join(' '));
  }
  console.log('DLLInit returned', r, 'in', Date.now() - t0, 'ms; heap used', heapTop - HEAP_BASE);
  const table = slotTable('ServerGameDLL005');
  if (r & 0xff && table) {
    const g = table.findIndex((x) => x.name === 'GameInit');
    t0 = Date.now();
    console.log('GameInit slot', g, 'returned', callThis(sg, g) & 0xff, 'in', Date.now() - t0, 'ms');
    callThis(sg, table.findIndex((x) => x.name === 'PostInit')); console.log('PostInit done');
    if (process.env.CLIENT) clientInit(fac0());
    const map = process.env.MAP;
    if (map) { // what the engine does to start a map, in its order
      const slot = (n) => table.findIndex((x) => x.name === n);
      const bsp = fs.readFileSync(require('path').join(require('path').dirname(dll), '..', 'maps', map + '.bsp'));
      const lump = (n) => bsp.subarray(bsp.readUInt32LE(8 + n * 16), bsp.readUInt32LE(8 + n * 16) + bsp.readUInt32LE(12 + n * 16));
      bspModels = lump(14);
      bspPhys = lump(29);
      mapName = map;
      modelFor('maps/' + map + '.bsp');
      for (let k = 1; k < bspModels.length / 48; k++) modelFor('*' + k);
      const ents = lump(0).toString('latin1').replace(/\0.*$/s, '');
      console.log('entity lump', ents.length, 'bytes;', bspModels.length / 48, 'brush models');
      w32(globals + 60, strAlloc(map));
      callThis(sg, slot('CreateNetworkStringTables'));
      console.log('string tables', tableList.length);
      t0 = Date.now();
      console.log('LevelInit returned', callThis(sg, slot('LevelInit'), strAlloc(map), strAlloc(ents), 0, 0, 0, 0) & 0xff, 'in', Date.now() - t0, 'ms; edicts used', nextEdict);
      callThis(sg, slot('ServerActivate'), edicts, nextEdict, 1);
      console.log('ServerActivate done');
      // the local player joins, in the engine's order
      const rc = malloc(4), sc = callGuest(exportAddr('CreateInterface'), strAlloc('ServerGameClients004'), rc), ct = slotTable('ServerGameClients004'), cs = (n) => ct.findIndex((x) => x.name === n);
      const playerClients = sc;
      const ped = edicts + EDICT_SIZE; const pname = strAlloc('Player'), addr = strAlloc('127.0.0.1'), rej = malloc(256);
      console.log('ClientConnect', callThis(sc, cs('ClientConnect'), ped, pname, addr, rej, 256) & 0xff);
      callThis(sc, cs('ClientPutInServer'), ped, pname);
      console.log('ClientPutInServer done');
      callThis(sc, cs('ClientActive'), ped, 0);
      console.log('ClientActive done');
      const ticks = +(process.env.TICKS || 60), dt = 1 / 60; let lastMark = 0;
      // Do physics objects really move? Compare positions through the fork's own GetPosition.
      const physPositions = () => { const out = new Map(), p = malloc(24); if (!proxyDesc) return out; const get = fwd('IPhysicsObject', 'GetPosition'), st = fwd('IPhysicsObject', 'IsStatic'); for (const [n, o] of proxyObj) { if (r32(o) !== proxyVt.get('IPhysicsObject')) continue; if (B[st](n) & 1) continue; B[get](n, p, 0); out.set(n, [dv.getFloat32(p, true), dv.getFloat32(p + 4, true), dv.getFloat32(p + 8, true)]); } return out; };
      const before = physPositions();
      // Feed the player movement commands the way the engine would: a delta-encoded usercmd stream through ProcessUsercmds.
      const pos = () => { const un = r32(edicts + EDICT_SIZE + 12); if (!un) return null; const c = callThis(un, 3); return c ? readVec(callThis(c, 8)) : null; };
      const moveCmd = (num, tick, fwd_) => {
        const bytes = 256, data = dataVar(bytes); let bit = 0;
        const put = (v, n) => { for (let k = 0; k < n; k++, bit++) if ((v >>> k) & 1) u8[data + (bit >> 3)] |= 1 << (bit & 7); };
        const f = new DataView(new ArrayBuffer(4));
        put(1, 1); put(num, 32); put(1, 1); put(tick, 32); // command_number, tick_count
        put(0, 3); // view angles unchanged
        put(1, 1); f.setFloat32(0, fwd_, true); put(f.getUint32(0, true), 32); // forwardmove; every field after this stays 0 bits, which means unchanged
        put(0, 2 + (+process.env.JUMPSKIP || 0)); put(1, 1); put(process.env.JUMP ? 2 : 0, 32); // sidemove, upmove unchanged; buttons: IN_JUMP
        const rd = dataVar(64); // CBitRead: debug name, overflow, bits, bytes, cached word, bits left, next, end, data
        w32(rd + 8, bytes * 8); w32(rd + 12, bytes); w32(rd + 16, r32(data)); w32(rd + 20, 32); w32(rd + 24, data + 4); w32(rd + 28, data + bytes); w32(rd + 32, data);
        return rd;
      };
      t0 = Date.now();
      const moveFrom = +(process.env.MOVE_FROM || 300), startPos = [];
      for (let k = 0; k < ticks; k++) {
        if (k === moveFrom) startPos.push(pos());
        if (process.env.MOVE && k >= moveFrom) callThis(playerClients, cs('ProcessUsercmds'), edicts + EDICT_SIZE, moveCmd(k + 1, k + 1, +process.env.MOVE), 1, 1, 0, 0, 0);
        w32(globals + 36, 1); w32(globals + 24, k + 1); dv.setFloat32(globals + 12, (k + 1) * dt, true); dv.setFloat32(globals + 16, dt, true); dv.setFloat32(globals, (k + 1) * dt, true); w32(globals + 4, k + 1);
        callThis(sg, slot('GameFrame'), 1);
        if (process.env.MOVE && k >= moveFrom && (k - moveFrom) % (+process.env.PATHEVERY || 30) === 0) console.log('real collision: path', k - moveFrom, pos().map((x) => x.toFixed(1)).join(','));
        if ((k + 1) % 600 === 0) console.log('  tick', k + 1, 'last 600 in', Date.now() - t0 - lastMark, 'ms'), lastMark = Date.now() - t0;
      }
      console.log(ticks, 'GameFrame ticks in', Date.now() - t0, 'ms');
      let live = 0; for (let k = 0; k < MAX_EDICTS; k++) if (r32(edicts + k * EDICT_SIZE + 12)) live++;
      { const after = physPositions(); let moved = 0, most = 0; for (const [n, q] of before) { const r = after.get(n); if (!r) continue; const d = Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]); if (d > 0.01) moved++; most = Math.max(most, d); } console.log('real collision: non-static objects', before.size, 'moved', moved, 'largest move', most.toFixed(1)); }
      { const gd = fwd('IPhysicsObject', 'GetGameData'), en = fwd('IPhysicsObject', 'IsCollisionEnabled'), mv = fwd('IPhysicsObject', 'IsMotionEnabled'), as = fwd('IPhysicsObject', 'IsAsleep'), gr = fwd('IPhysicsObject', 'IsGravityEnabled'), af = physPositions(); let shown = 0;
        for (const [n, q] of before) { const r = af.get(n); if (!r) continue; const d = Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]); if (d < 0.01 || shown++ > 8) continue; let cls = '?'; try { cls = cstr(r32(r32(r32(B[gd](n) >>> 0) - 4) + 12) + 8); } catch (z) { /* none */ } console.log('real collision: moved', cls.slice(4, 40), 'from', q.map((x) => x.toFixed(0)).join(','), 'to', r.map((x) => x.toFixed(0)).join(','), 'coll', B[en](n) & 1, 'motion', B[mv](n) & 1, 'grav', B[gr](n) & 1, 'asleep', B[as](n) & 1); } }
      console.log('real collision: reverse calls', JSON.stringify([...revStats]));
      if (startPos[0]) console.log('real collision: player from', startPos[0].map((x) => x.toFixed(1)).join(','), 'to', pos().map((x) => x.toFixed(1)).join(','), 'partition', itemsCache.length, 'entity trace tests', entTests, 'touches', touchCount);
      console.log('real collision: partition calls', [...stats].filter(([k]) => /SpatialPartition/.test(k)).map(([k, n]) => k.replace(/^.*\] \S+ /, '').slice(0, 26) + ':' + n).join(' '));
      for (const n of ['sv_maxspeed', 'sv_gravity', 'sv_accelerate', 'sv_friction', 'sv_stopspeed', 'sv_stepsize']) { const p = cvars.get(n); if (p) console.log('real collision: cvar', n, 'str', cstr(r32(p + 36)), 'def', cstr(r32(p + 32)), 'f', dv.getFloat32(p + 44, true), 'i', r32(p + 48) | 0); else console.log('real collision: cvar', n, 'missing'); }
      console.log('squirrel:', JSON.stringify(sqStats));
      console.log('real collision solids loaded', physLog.solids, 'proxied objects', proxyObj.size, 'world trace hits', traceHits);
      console.log('edicts with entities', live, '; curtime', dv.getFloat32(globals + 12, true).toFixed(2));
    }
  }
}
function bridgeReport() {
  if (needed.size) { console.log('slots answered with zero (' + needed.size + '):'); for (const [k, n] of needed) console.log('  ' + n + ' ' + k); }
  if (!B) return;
  console.log('fork ICvar now holds', B._br_cvar_count(), 'entries; mirrored', nMirrored, 'guest ConVars; guest commands not mirrored', nCommands);
  for (const n of ['sv_gravity', 'portal_place_ping_noise', 'sv_cheats', 'developer']) { const q = strAlloc(n), v = B._br_cvar_string(q); console.log('  fork FindVar', n, '=', v ? JSON.stringify(cstr(v)) : 'not found'); }
  console.log('  fork KeyValues symbol round trip:', cstr(B._br_kv_string(B._br_kv_symbol(strAlloc('hello_bridge'), 1))));
}
function report(err) {
  const frames = [...String(err.stack).matchAll(/wasm-function\[(\d+)\]/g)].map((m) => { const f = funcs[+m[1] - 6]; return f ? (f[0] - base + 0x10000000).toString(16) : 'd'; }).filter((x) => x !== 'd');
  console.log(err instanceof Stop ? 'STOP: ' + err.message : 'CRASH: ' + err.message);
  console.log('  frames', frames.join(' '));
  if (process.env.STACK) console.log(String(err.stack).split('\n').slice(0, 14).join('\n'));
  console.log('  regs', ['eax', 'ecx', 'edx', 'ebx', 'esi', 'edi', 'ebp'].map((r) => r + '=' + (e['g_' + r].value >>> 0).toString(16)).join(' '), 'base', base.toString(16));
  if (process.env.PEEK) for (const x of process.env.PEEK.split(',')) { const a = parseInt(x, 16) - 0x10000000 + base; console.log('  peek', x, r32(a).toString(16)); }
  for (const r of ['esi', 'edi', 'ebx', 'ecx']) { try { const o = e['g_' + r].value >>> 0, vt = r32(o), col = r32(vt - 4); console.log('  ' + r, 'class', cstr(r32(col + 12) + 8).slice(0, 50)); } catch (x) { /* not an object */ } }
  if (process.env.FLOATS) { const o = e['g_' + process.env.FLOATS].value >>> 0; console.log('  floats', [...Array(8).keys()].map((k) => dv.getFloat32(o - 16 + k * 4, true).toFixed(3)).join(' ')); }
  console.log('  esp', (e.g_esp.value >>> 0).toString(16), 'eax', (e.g_eax.value >>> 0).toString(16), 'ecx', (e.g_ecx.value >>> 0).toString(16));
  console.log('  stack return addresses:', [...Array(40).keys()].map((k) => r32(e.g_esp.value + k * 4)).filter((v) => v >= base + 0x1000 && v < base + imageSize && funcs.length).slice(0, 12).map((v) => v.toString(16)).join(' '));
  const top = [...stats].sort((x, y) => y[1] - x[1]).slice(0, 12);
  console.log('  stub calls:', top.map(([k, n]) => k.replace(/^[^!]*!/, '') + ':' + n).join(' '));
}
WebAssembly.instantiate(wasm, B ? { ...imports, regs } : imports).then(({ instance }) => {
  e = instance.exports;
  e.g_esp.value = STACK_TOP; e.g_fcw.value = 0x27f; e.g_mxcsr.value = 0x1f80; e.g_fsbase.value = TEB;
  w32(TEB, 0xffffffff); w32(TEB + 4, STACK_TOP); w32(TEB + 8, STACK_TOP - 0x1000000); w32(TEB + 0x18, TEB);
  t0 = Date.now();
  try {
    const r = callGuest(entry, base, 1, 0);
    console.log('DllMain(PROCESS_ATTACH) returned', r, 'in', Date.now() - t0, 'ms; heap used', heapTop - HEAP_BASE, 'bytes; stub kinds called', stats.size);
    const ci = exportAddr('CreateInterface');
    for (const n of ifaceNames) {
      const rc = malloc(4), p = strAlloc(n);
      const got = callGuest(ci, p, rc);
      const vt = got ? r32(got) : 0, col = vt ? r32(vt - 4) : 0; // MSVC RTTI: vtable[-1] -> locator, +12 -> type descriptor, +8 -> name
      console.log('CreateInterface', n, '->', got.toString(16), 'vtable', vt.toString(16), 'class', col ? cstr(r32(col + 12) + 8) : '-');
      if (n.startsWith('ServerGameDLL')) serverInit(got);
    }
  } catch (err) { report(err); bridgeReport(); process.exit(1); }
  bridgeReport();
  process.exit(0);
}).catch((err) => { console.error(String(err.stack || err).slice(0, 800)); process.exit(2); });
