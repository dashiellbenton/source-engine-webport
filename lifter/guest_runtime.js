// The C library, engine imports and C++ runtime pieces a lifted i386 Source library needs, shared by the node harness
// (run_elf.js) and the browser (webtest/server_move.js). Everything that differs between them comes in through ctx.
'use strict';
class Stop extends Error {}
module.exports = function createRuntime(ctx) {
const { memory, e, STUB_BASE, STUB_STEP } = ctx;
const u8 = new Uint8Array(memory.buffer), dv = new DataView(memory.buffer);
const r32 = (a) => dv.getUint32(a, true), w32 = (a, v) => dv.setUint32(a, v >>> 0, true);
const cstr = (a) => { let s = ''; while (u8[a]) s += String.fromCharCode(u8[a++]); return s; };
let brk = (ctx.arena + 15) & ~15, arenaEnd = ctx.arena + ctx.arenaSize;
// When the arena is full and ctx.moreArena(bytes) is given (the page's engine malloc, once it is up), the arena continues in a new chunk.
// Freed blocks of any chunk are reused by size class as before. chunks: [start, end) of every chunk, the first one included.
const chunks = [[ctx.arena, arenaEnd]];
let usedBefore = 0; // bytes taken in the chunks before the current one
const inArena = (p) => { for (const c of chunks) if (p >= c[0] + 16 && p < c[1]) return p < brk || c[1] !== arenaEnd; return false; };
// Blocks are powers of two from 32 bytes, 16 of them header: p-4 holds the asked size (GetSize and realloc read it), p-8 the
// size class. Freed blocks go on a list per class, linked through their first word.
let overTrap = null;
const bigAllocs = [], freeLists = new Uint32Array(32), allocCounts = new Uint32Array(32), freeCounts = new Uint32Array(32); // counts per class, for leak hunts
const malloc = (n) => {
  let c = 5; while ((1 << c) < n + 16) c++;
  allocCounts[c]++;
  if (!overTrap && usedBefore + brk - chunks[chunks.length - 1][0] > 45 * 1048576) overTrap = new Error('arena past 45 MB').stack; // leak hunts: who allocates once it is near full
  if (c >= 17) { const sp = e.g_esp.value >>> 0, w = []; for (let k = 0; k < 160; k++) w.push(r32(sp + k * 4)); bigAllocs.push([n, w]); if (bigAllocs.length > 12) bigAllocs.shift(); }
  let p = freeLists[c];
  if (p) freeLists[c] = r32(p);
  else {
    if (brk + (1 << c) > arenaEnd) {
      const size = Math.max(64 * 1048576, (1 << c) + 32), more = ctx.moreArena ? ctx.moreArena(size) >>> 0 : 0;
      if (!more) throw new Stop('guest arena full');
      usedBefore += brk - chunks[chunks.length - 1][0];
      brk = (more + 15) & ~15; arenaEnd = more + size; chunks.push([more, arenaEnd]);
    }
    p = brk + 16; brk += 1 << c;
  }
  w32(p - 8, c); w32(p - 4, n);
  // ctx.heapCheck (debug): the block's unused tail is filled with 0xa5 and the guest caller kept, so heapScan() can name a block whose
  // owner wrote past what it asked for
  if (ctx.heapCheck) { u8.fill(0xa5, p + n, p - 16 + (1 << c)); blockCaller.set(p, e.g_esp ? r32(e.g_esp.value >>> 0) : 0); }
  return p;
};
const blockCaller = new Map();
// Blocks whose tail canary changed: [block, asked size, first changed offset, guest caller of the allocation]
const heapScan = () => {
  const out = [];
  for (const [p, from] of blockCaller) {
    const c = r32(p - 8), n = r32(p - 4); if (c < 5 || c > 31) { out.push([p, n, 'header ' + c, from]); continue; }
    for (let k = p + n; k < p - 16 + (1 << c); k++) if (u8[k] !== 0xa5) { out.push([p, n, k - p, from]); break; }
  }
  return out;
};
// A block is ours when it lies in the arena and its header holds a size class and an asked size that fits it. Anything else
// (a pointer from another allocator, or a header something wrote over) is reported once per caller, not trusted: realloc trusting a
// garbage class (1 << 0x7f8 is 16 MB) answered "fits in place", and the caller wrote past the real block into its neighbours.
const badBlocks = new Map();
const ownBlock = (p, what) => {
  const c = inArena(p) ? r32(p - 8) : 0, n = c ? r32(p - 4) : 0;
  if (c >= 5 && c <= 31 && n + 16 <= (1 << c)) return true;
  const from = e.g_esp ? r32(e.g_esp.value >>> 0) : 0, k = what + ' ' + from.toString(16);
  if (!badBlocks.has(k)) { badBlocks.set(k, 1); console.log('guest ' + what + ' of a block that is not the arena\'s: 0x' + (p >>> 0).toString(16) + ' (class ' + c + ', size ' + n + '), called from 0x' + from.toString(16)); }
  return false;
};
const free = (p) => { if (!p || !ownBlock(p, 'free')) return; if (ctx.heapCheck) blockCaller.delete(p); const c = r32(p - 8); freeCounts[c]++; w32(p, freeLists[c]); freeLists[c] = p; };
const realloc = (o, n) => {
  if (!o) return malloc(n);
  if (!ownBlock(o, 'realloc')) { const p = malloc(n); copy(p, o, n); return p; } // old size unknown: copy what was asked for
  if (n + 16 <= (1 << r32(o - 8))) { if (ctx.heapCheck && n < r32(o - 4)) u8.fill(0xa5, o + n, o + r32(o - 4)); w32(o - 4, n); return o; }
  const p = malloc(n); copy(p, o, Math.min(n, r32(o - 4))); free(o); return p;
};
function strAlloc(s) { const p = malloc(s.length + 1); for (let k = 0; k < s.length; k++) u8[p + k] = s.charCodeAt(k); u8[p + s.length] = 0; return p; }
const tempRing = malloc(4096); let tempAt = 0;
const tempAlloc = (n) => { if (tempAt + n > 4096) tempAt = 0; const p = tempRing + tempAt; tempAt += (n + 15) & ~15; u8.fill(0, p, p + n); return p; }; // dynamic_cast scratch, per tick in movement
function call(addr, ...args) {
  const save = e.g_esp.value, sp = save - 4 * (args.length + 1);
  w32(sp, 0x7ffffff0); args.forEach((v, n) => w32(sp + 4 + n * 4, v));
  e.g_esp.value = sp;
  // A guest call that throws skips its epilogue. The caller may be guest code below a native frame that catches the
  // error, so put back its stack and callee-saved registers before passing the error on.
  const kept = e.g_ebx ? [e.g_ebx.value, e.g_ebp.value, e.g_esi.value, e.g_edi.value, e.g_ftop.value] : null;
  try { e.dispatch(addr); } catch (err) {
    e.g_esp.value = save;
    if (kept) { e.g_ebx.value = kept[0]; e.g_ebp.value = kept[1]; e.g_esi.value = kept[2]; e.g_edi.value = kept[3]; e.g_ftop.value = kept[4]; }
    throw err;
  }
  e.g_esp.value = save;
  return e.g_eax.value >>> 0;
}
const method = (obj, slot, ...args) => call(r32(r32(obj) + slot * 4), obj, ...args);
const stubs = [];
const stub = (name, fn) => { stubs.push({ name, fn }); return STUB_BASE + (stubs.length - 1) * STUB_STEP; };
const arg = (n) => r32(e.g_esp.value + 4 + n * 4);
const copy = (d, s, n) => { u8.copyWithin(d, s, s + n); return d; };
const LIBC = {
  malloc: () => malloc(arg(0)), free: () => { free(arg(0)); return 0; }, realloc: () => realloc(arg(0), arg(1)),
  memcpy: () => copy(arg(0), arg(1), arg(2)), memmove: () => copy(arg(0), arg(1), arg(2)), memset: () => { u8.fill(arg(1), arg(0), arg(0) + arg(2)); return arg(0); },
  strlen: () => cstr(arg(0)).length, strcmp: () => { const a = cstr(arg(0)), b = cstr(arg(1)); return a < b ? -1 : a > b ? 1 : 0; },
  stpcpy: () => { const s = cstr(arg(1)), d = arg(0); for (let k = 0; k <= s.length; k++) u8[d + k] = s.charCodeAt(k) || 0; return d + s.length; },
  strcpy: () => { const s = cstr(arg(1)); for (let k = 0; k <= s.length; k++) u8[arg(0) + k] = s.charCodeAt(k) || 0; return arg(0); },
  getenv: () => 0, __cxa_atexit: () => 0, abort: () => { throw new Stop('guest abort()'); }, ThreadGetCurrentId: () => 1,
  Msg: () => { console.log('  [Msg]', format(cstr(arg(0)), e.g_esp.value + 4 + 4).trimEnd()); return 0; }, Warning: () => { console.log('  [Warning]', format(cstr(arg(0)), e.g_esp.value + 4 + 4).trimEnd()); return 0; }, // printf-style, like LIBC.sprintf
  Error: () => { Error.lastEsp = e.g_esp.value >>> 0; throw new Stop('guest Error(): ' + format(cstr(arg(0)), e.g_esp.value + 4 + 4).trimEnd()); }, // formatted, so the message names what failed; Error.lastEsp keeps the guest stack pointer to read the dead frames
  GetCPUInformation: () => { if (!cpuInfo) { cpuInfo = malloc(256); w32(cpuInfo, 256); u8[cpuInfo + 4] = 0x5f; u8[cpuInfo + 5] = 1; u8[cpuInfo + 6] = 1; /* bitfield: RDTSC CMOV FCMOV SSE SSE2 MMX; then processor counts */ } return cpuInfo; },
  CommandLine: () => { cmdLine = cmdLine || iface('ICommandLine'); return cmdLine; },
};
let cpuInfo = 0, cmdLine = 0;
// Enough for client.so's static constructors. No threads here, so locks and guards are simple.
let steamContext = 0;
const noop = () => 0; // eax must not keep a stale value: callers of absent imports read the result
const logNoop = () => 0;
Object.assign(LIBC, {
  __cxa_guard_acquire: () => (u8[arg(0)] ? 0 : 1), __cxa_guard_release: () => { u8[arg(0)] = 1; return 0; }, __cxa_guard_abort: noop,
  __cxa_finalize: noop, __gmon_start__: noop, calloc: () => { const n = arg(0) * arg(1), p = malloc(n); u8.fill(0, p, p + n); return p; },
  memcmp: () => { for (let k = 0; k < arg(2); k++) { const d = u8[arg(0) + k] - u8[arg(1) + k]; if (d) return d; } return 0; },
  memchr: () => { for (let k = 0; k < arg(2); k++) if (u8[arg(0) + k] === (arg(1) & 255)) return arg(0) + k; return 0; },
  strchr: () => { let p = arg(0); const c = arg(1) & 255; for (;; p++) { if (u8[p] === c) return p; if (!u8[p]) return 0; } },
  strrchr: () => { let p = arg(0), r = 0; const c = arg(1) & 255; for (;; p++) { if (u8[p] === c) r = p; if (!u8[p]) return r; } },
  strstr: () => { const i = cstr(arg(0)).indexOf(cstr(arg(1))); return i < 0 ? 0 : arg(0) + i; },
  strcasecmp: () => { const a = cstr(arg(0)).toLowerCase(), b = cstr(arg(1)).toLowerCase(); return a < b ? -1 : a > b ? 1 : 0; },
  strdup: () => { const t = cstr(arg(0)), p = malloc(t.length + 1); for (let k = 0; k <= t.length; k++) u8[p + k] = t.charCodeAt(k) || 0; return p; },
  strncpy: () => { const d = arg(0), n = arg(2); let k = 0, z = false; for (; k < n; k++) { const c = z ? 0 : u8[arg(1) + k]; if (!c) z = true; u8[d + k] = c; } return d; },
  tolower: () => { const c = arg(0); return c >= 65 && c <= 90 ? c + 32 : c; }, toupper: () => { const c = arg(0); return c >= 97 && c <= 122 ? c - 32 : c; },
  pthread_mutex_init: noop, pthread_mutex_lock: noop, pthread_mutex_unlock: noop, pthread_mutex_destroy: noop, pthread_mutexattr_init: noop, pthread_mutexattr_settype: noop,
  pthread_once: () => { const ctl = arg(0), fn = arg(1); if (!r32(ctl)) { w32(ctl, 1); call(fn); } return 0; }, __pthread_key_create: () => { w32(arg(0), nextKey++); return 0; },
  pthread_getspecific: () => tlsKeys.get(arg(0)) || 0, pthread_setspecific: () => { tlsKeys.set(arg(0), arg(1)); return 0; }, pthread_cancel: noop,
  // libstdc++ is linked in statically and sets up its locale tables at load; one fake C locale object answers it.
  __newlocale: () => fakeLocale(), __duplocale: () => fakeLocale(), __freelocale: noop, __uselocale: () => fakeLocale(), setlocale: () => cLocaleName(),
  __ctype_get_mb_cur_max: () => 1, __nl_langinfo_l: () => cLocaleName(), bindtextdomain: noop, bind_textdomain_codeset: noop, dgettext: () => arg(1), gettext: () => arg(0), btowc: () => arg(0), wctob: () => arg(0),
  __ctype_b_loc: () => ctypeTable('b'), __ctype_tolower_loc: () => ctypeTable('l'), __ctype_toupper_loc: () => ctypeTable('u'),
  __errno_location: () => { errnoCell = errnoCell || malloc(4); return errnoCell; },
  __cxa_get_globals: () => { ehGlobals = ehGlobals || malloc(16); return ehGlobals; }, __cxa_get_globals_fast: () => { ehGlobals = ehGlobals || malloc(16); return ehGlobals; },
  ThreadInMainThread: () => 1, ThreadSleep: noop, COM_TimestampedLog: noop, DevMsg: () => { if ((globalThis.__devMsg | 0) >= arg(0)) console.log('  [DevMsg' + arg(0) + ']', format(cstr(arg(1)), e.g_esp.value + 4 + 8).trimEnd()); return 0; }, DevWarning: logNoop, ConDMsg: logNoop, // tests: DevMsg(level, ...) prints up to globalThis.__devMsg
  _Z6DevMsgPKcz: () => { if (globalThis.__devMsg) console.log('  [DevMsg]', format(cstr(arg(0)), e.g_esp.value + 4 + 4).trimEnd()); return 0; }, // tests: globalThis.__devMsg prints them
  _Z10DevWarningPKcz: logNoop, _Z6ConMsgPKcz: () => { if (globalThis.__devMsg) console.log('  [ConMsg]', format(cstr(arg(0)), e.g_esp.value + 4 + 4).trimEnd()); return 0; }, _Z11ConColorMsgRK5ColorPKcz: () => { if (globalThis.__devMsg) console.log('  [ConMsg]', format(cstr(arg(1)), e.g_esp.value + 4 + 8).trimEnd()); return 0; }, // tests: globalThis.__devMsg prints them
  LoggingSystem_AddTagToCurrentChannel: noop, LoggingSystem_IsChannelEnabled: noop, LoggingSystem_Log: noop, LoggingSystem_LogAssert: noop, _Z17LoggingSystem_Logi17LoggingSeverity_t5ColorPKcz: noop,
  // Seconds since start, as tier0's own (a monotonic clock from its first call). Wall-clock seconds (about 1.8e9) lose all precision
  // in the floats the game keeps them in: CGameMovement::CheckStuck stores the time of its last unstick try as a float, and at 1.8e9 a
  // float steps by 128 s, so a player stuck in the floor (sp_a4_finale3's arrival teleport) was nudged once every two minutes.
  Plat_FloatTime: () => { retF(performance.now() / 1000); }, Plat_MSTime: () => Date.now() & 0x7fffffff, time: () => (Date.now() / 1000) | 0,
  SteamAPI_RegisterCallback: noop, SteamAPI_UnregisterCallback: noop, SteamAPI_RegisterCallResult: noop, SteamAPI_UnregisterCallResult: noop, SteamInternal_ContextInit: () => { if (!steamContext) { steamContext = malloc(512); u8.fill(0, steamContext, steamContext + 512); } return steamContext; }, // every interface null: no Steam, SteamInternal_CreateInterface: noop, SteamInternal_FindOrCreateUserInterface: noop, SteamAPI_GetHSteamPipe: noop, SteamAPI_GetHSteamUser: noop, SteamAPI_InitSafe: noop, SteamAPI_SetTryCatchCallbacks: noop,
  KeyValuesSystem: () => { // public header order; arg(0) is this
    if (!kvs) {
      const symbol = (name, create) => { const n = cstr(name).toLowerCase(); let v = kvSyms.get(n); if (v === undefined) { if (!create) return -1 >>> 0; v = kvNames.length; kvSyms.set(n, v); kvNames.push(strAlloc(cstr(name))); } return v; };
      kvs = iface('IKeyValuesSystem', {
        0: noop, 1: () => { const n = arg(1), p = malloc(n); u8.fill(0, p, p + n); return p; }, 2: () => { free(arg(1)); return 0; }, // Free: as a no-op every
        // deleted KeyValues leaked, and the server's arena filled up after two level changes
        3: () => symbol(arg(1), arg(2) & 255), 4: () => kvNames[arg(1)] || 0, 5: noop, 6: noop,
        7: () => { kvExpr.set(cstr(arg(1)).toLowerCase(), arg(2) & 255); return 0; }, 8: () => kvExpr.get(cstr(arg(1)).toLowerCase()) || 0,
        9: () => { const v = symbol(arg(2), arg(3) & 255); if (arg(1)) w32(arg(1), v); return v; },
      });
    }
    return kvs;
  },
  _ZN20CUniformRandomStreamC1Ev: noop, _ZN20CUniformRandomStream7SetSeedEi: noop, _ZN21CGaussianRandomStreamC1EP20IUniformRandomStream: noop, _ZN12CThreadEventC1Eb: noop, _ZN17CThreadSyncObjectD2Ev: noop, _ZN13CThreadRWLockC1Ev: noop, _ZN17CThreadSpinRWLockC1Ev: noop,
});
// printf family: i386 varargs are consecutive stack slots, so a va_list is a plain pointer.
function format(fmt, ap) {
  return fmt.replace(/%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d+))?(hh|h|ll|l|z|t|j|L|I64)?([a-zA-Z%])/g, (m, flags, w, p, len, c) => {
    if (c === '%') return '%';
    const next = () => { const v = r32(ap); ap += 4; return v; };
    if (w === '*') w = next() | 0;
    if (p === '*') p = next() | 0;
    let out;
    const wide = len === 'll' || len === 'I64';
    switch (c) {
      case 'd': case 'i': if (wide) { const lo = next(), hi = next(); out = String((BigInt(hi | 0) << 32n) | BigInt(lo)); } else out = String(next() | 0); break;
      case 'u': if (wide) { const lo = next(), hi = next(); out = String((BigInt(hi) << 32n) | BigInt(lo)); } else out = String(next()); break;
      case 'x': case 'X': if (wide) { const lo = next(), hi = next(); out = ((BigInt(hi) << 32n) | BigInt(lo)).toString(16); } else out = next().toString(16); if (c === 'X') out = out.toUpperCase(); break;
      case 'o': out = next().toString(8); break;
      case 'c': out = String.fromCharCode(next() & 255); break;
      case 'p': out = '0x' + next().toString(16); break;
      case 's': { const a = next(); out = a ? cstr(a) : '(null)'; if (p !== undefined) out = out.slice(0, +p); break; }
      case 'f': case 'F': case 'e': case 'E': case 'g': case 'G': {
        const v = dv.getFloat64(ap, true); ap += 8;
        const prec = p === undefined ? 6 : +p;
        out = c === 'f' || c === 'F' ? v.toFixed(prec) : c === 'e' || c === 'E' ? v.toExponential(prec) : String(Number(v.toPrecision(prec || 1)));
        break;
      }
      default: throw new Stop('printf format ' + m);
    }
    // integer precision is a minimum digit count: Portal 2's point_template name fixup writes "&%.4d" and expects 5 characters
    if (p !== undefined && 'diuxXo'.includes(c)) { const neg = out[0] === '-'; let digits = neg ? out.slice(1) : out; if (digits.length < +p) digits = digits.padStart(+p, '0'); out = (neg ? '-' : '') + digits; }
    if (flags.includes('+') && 'dif'.includes(c) && out[0] !== '-') out = '+' + out;
    w = +w || 0;
    if (out.length < w) out = flags.includes('-') ? out.padEnd(w) : flags.includes('0') ? out.padStart(w, '0') : out.padStart(w);
    return out;
  });
}
const writeStr = (d, cap, t) => { const n = Math.min(t.length, cap - 1); if (cap > 0) { for (let k = 0; k < n; k++) u8[d + k] = t.charCodeAt(k); u8[d + n] = 0; } return t.length; };
LIBC.vsnprintf = () => writeStr(arg(0), arg(1), format(cstr(arg(2)), arg(3)));
LIBC.snprintf = () => writeStr(arg(0), arg(1), format(cstr(arg(2)), e.g_esp.value + 4 + 3 * 4));
LIBC.sprintf = () => writeStr(arg(0), 0x7fffffff, format(cstr(arg(1)), e.g_esp.value + 4 + 2 * 4));
// struct tm: sec min hour mday mon year wday yday isdst, then gmtoff and zone on glibc. Time zone is UTC here.
const readTm = (p) => Date.UTC(1900 + (r32(p + 20) | 0), r32(p + 16) | 0, r32(p + 12) | 0, r32(p + 8) | 0, r32(p + 4) | 0, r32(p) | 0) / 1000;
let tmCell = 0;
const writeTm = (t) => {
  tmCell = tmCell || malloc(64);
  const d = new Date(t * 1000), y0 = Date.UTC(d.getUTCFullYear(), 0, 1) / 1000;
  [d.getUTCSeconds(), d.getUTCMinutes(), d.getUTCHours(), d.getUTCDate(), d.getUTCMonth(), d.getUTCFullYear() - 1900, d.getUTCDay(), Math.floor((t - y0) / 86400), 0, 0, 0].forEach((v, k) => w32(tmCell + k * 4, v));
  return tmCell;
};
LIBC.mktime = () => readTm(arg(0)) | 0;
LIBC.gmtime = () => writeTm(r32(arg(0)) | 0);
LIBC.localtime = () => writeTm(r32(arg(0)) | 0);
// Not the real generator: seeded sequences won't match the game's yet. Floats arrive on the stack, results in st(0).
LIBC.RandomInt = () => { const lo = arg(0) | 0, hi = arg(1) | 0; return lo + Math.floor(Math.random() * (hi - lo + 1)); };
LIBC.RandomFloat = () => { const lo = F32(0), hi = F32(1); retF(lo + Math.random() * (hi - lo)); };
LIBC.RandomSeed = () => 0;
// Wide-character locale calls from libstdc++'s tables, for the C locale only. wctype descriptors are small ids.
const WCTYPES = ['', 'upper', 'lower', 'alpha', 'digit', 'xdigit', 'space', 'print', 'graph', 'blank', 'cntrl', 'punct', 'alnum'];
const wcTest = (c, id) => {
  const up = c >= 65 && c <= 90, lo = c >= 97 && c <= 122, dg = c >= 48 && c <= 57, gr = c > 32 && c < 127;
  switch (WCTYPES[id]) {
    case 'upper': return up; case 'lower': return lo; case 'alpha': return up || lo; case 'digit': return dg;
    case 'xdigit': return dg || (c >= 65 && c <= 70) || (c >= 97 && c <= 102); case 'space': return c === 32 || (c >= 9 && c <= 13);
    case 'print': return c >= 32 && c < 127; case 'graph': return gr; case 'blank': return c === 32 || c === 9;
    case 'cntrl': return (c >= 0 && c < 32) || c === 127; case 'punct': return gr && !(up || lo || dg); case 'alnum': return up || lo || dg;
  }
  return false;
};
LIBC.__wctype_l = () => Math.max(WCTYPES.indexOf(cstr(arg(0))), 0);
LIBC.__iswctype_l = () => (wcTest(arg(0), arg(1)) ? 1 : 0);
LIBC.__towlower_l = LIBC.towlower = () => { const c = arg(0); return c >= 65 && c <= 90 ? c + 32 : c; };
LIBC.__towupper_l = LIBC.towupper = () => { const c = arg(0); return c >= 97 && c <= 122 ? c - 32 : c; };
for (const [n, t] of Object.entries({ iswalnum: 'alnum', iswalpha: 'alpha', iswcntrl: 'cntrl', iswdigit: 'digit', iswspace: 'space' })) LIBC[n] = () => (wcTest(arg(0), WCTYPES.indexOf(t)) ? 1 : 0);
for (const [n, t] of Object.entries({ isalnum: 'alnum', iscntrl: 'cntrl', ispunct: 'punct', isupper: 'upper' })) LIBC[n] = () => (wcTest(arg(0), WCTYPES.indexOf(t)) ? 1 : 0);
LIBC.wcslen = () => { let n = 0; while (r32(arg(0) + n * 4)) n++; return n; };
LIBC.wmemset = () => { for (let k = 0; k < arg(2); k++) w32(arg(0) + k * 4, arg(1)); return arg(0); };
LIBC.wmemcpy = LIBC.wmemmove = () => { u8.copyWithin(arg(0), arg(1), arg(1) + arg(2) * 4); return arg(0); };
LIBC.wmemcmp = () => { for (let k = 0; k < arg(2); k++) { const d = (r32(arg(0) + k * 4) | 0) - (r32(arg(1) + k * 4) | 0); if (d) return d; } return 0; };
LIBC.wmemchr = () => { for (let k = 0; k < arg(2); k++) if (r32(arg(0) + k * 4) === arg(1)) return arg(0) + k * 4; return 0; };
let nextChannel = 1, kvs = 0;
const kvSyms = new Map(), kvNames = [0], kvExpr = new Map();
let nextKey = 1, errnoCell = 0, ehGlobals = 0, localeObj = 0, cName = 0;
const tlsKeys = new Map(), ctypes = {};
const fakeLocale = () => { localeObj = localeObj || malloc(256); return localeObj; };
const cLocaleName = () => { cName = cName || strAlloc('C'); return cName; };
// glibc's ctype tables: pointer to a pointer into an array indexed from -128. Bits as in <ctype.h> on little endian.
const ctypeTable = (kind) => {
  if (ctypes[kind]) return ctypes[kind];
  const cell = malloc(4), step = kind === 'b' ? 2 : 4, t = malloc(384 * step), zero = t + 128 * step;
  for (let c = -128; c < 256; c++) {
    const p = zero + c * step;
    if (kind === 'b') {
      const up = c >= 65 && c <= 90, lo = c >= 97 && c <= 122, dg = c >= 48 && c <= 57, sp = c === 32 || (c >= 9 && c <= 13), pr = c >= 32 && c < 127, gr = c > 32 && c < 127, cn = (c >= 0 && c < 32) || c === 127, al = up || lo;
      const pu = gr && !al && !dg, xd = dg || (c >= 65 && c <= 70) || (c >= 97 && c <= 102), bl = c === 32 || c === 9;
      let v = 0;
      if (up) v |= 1 << 8; if (lo) v |= 1 << 9; if (al) v |= 1 << 10; if (dg) v |= 1 << 11; if (xd) v |= 1 << 12; if (sp) v |= 1 << 13; if (pr) v |= 1 << 14; if (gr) v |= 1 << 15;
      if (bl) v |= 1 << 0; if (cn) v |= 1 << 1; if (pu) v |= 1 << 2; if (al || dg) v |= 1 << 3;
      dv.setUint16(p, v, true);
    } else {
      w32(p, kind === 'l' ? (c >= 65 && c <= 90 ? c + 32 : c) : (c >= 97 && c <= 122 ? c - 32 : c));
    }
  }
  w32(cell, zero);
  ctypes[kind] = cell;
  return cell;
};
LIBC.LoggingSystem_RegisterLoggingChannel = () => nextChannel++;
LIBC.__isoc99_sscanf = () => { // Width, * and h/l sizes, with d i u x f e g s c n and [ sets. Anything else stops with its name.
  const text = cstr(arg(0)), fmt = cstr(arg(1)); let at = 0, n = 0, slot = 2;
  const skipSpace = () => { while (at < text.length && /\s/.test(text[at])) at++; };
  for (let k = 0; k < fmt.length; k++) {
    const c = fmt[k];
    if (/\s/.test(c)) { skipSpace(); continue; }
    if (c !== '%') { if (text[at] !== c) return n; at++; continue; }
    if (fmt[k + 1] === '%') { k++; skipSpace(); if (text[at] !== '%') return n; at++; continue; }
    const spec = /^%(\*?)(\d*)(hh|h|ll|l|L|z|j|t)?([a-zA-Z[])/.exec(fmt.slice(k));
    if (!spec) throw new Stop('sscanf format ' + fmt.slice(k, k + 6));
    k += spec[0].length - 1;
    const skip = !!spec[1], width = spec[2] ? +spec[2] : Infinity, size = spec[3] || '', conv = spec[4];
    if (conv === 'n') { if (!skip) w32(arg(slot++), at); continue; }
    if (conv !== 'c' && conv !== '[') skipSpace();
    if (at >= text.length) return n === 0 ? -1 : n;
    const room = text.slice(at, width === Infinity ? undefined : at + width);
    let m;
    if (conv === 'd' || conv === 'i' || conv === 'u') m = /^[-+]?\d+/.exec(room);
    else if (conv === 'x' || conv === 'X') m = /^[-+]?(0[xX])?[0-9a-fA-F]+/.exec(room);
    else if (/^[fFeEgGaA]$/.test(conv)) m = /^[-+]?(\d+\.?\d*([eE][-+]?\d+)?|\.\d+([eE][-+]?\d+)?)/.exec(room);
    else if (conv === 's') m = /^\S+/.exec(room);
    else if (conv === 'c') { const len = spec[2] ? +spec[2] : 1; m = room.length >= len ? [room.slice(0, len)] : null; }
    else if (conv === '[') {
      let e = k + 1; if (fmt[e] === '^') e++; if (fmt[e] === ']') e++; while (e < fmt.length && fmt[e] !== ']') e++;
      if (e >= fmt.length) throw new Stop('sscanf format ' + fmt.slice(k));
      const body = fmt.slice(k + 1, e), negate = body[0] === '^', set = negate ? body.slice(1) : body;
      const has = (ch) => { for (let q = 0; q < set.length; q++) { if (set[q + 1] === '-' && q + 2 < set.length) { if (ch >= set[q] && ch <= set[q + 2]) return true; q += 2; } else if (set[q] === ch) return true; } return false; };
      let len = 0; while (len < room.length && has(room[len]) !== negate) len++;
      k = e; m = len ? [room.slice(0, len)] : null;
    } else throw new Stop('sscanf format %' + conv);
    if (!m) return n;
    at += m[0].length;
    if (skip) continue;
    const out = arg(slot++);
    if (conv === 's' || conv === '[') { for (let q = 0; q < m[0].length; q++) u8[out + q] = m[0].charCodeAt(q); u8[out + m[0].length] = 0; }
    else if (conv === 'c') { for (let q = 0; q < m[0].length; q++) u8[out + q] = m[0].charCodeAt(q); }
    else if (/^[fFeEgGaA]$/.test(conv)) { if (size === 'l' || size === 'L') dv.setFloat64(out, parseFloat(m[0]), true); else dv.setFloat32(out, parseFloat(m[0]), true); }
    else {
      const v = conv === 'x' || conv === 'X' ? parseInt(m[0], 16) : parseInt(m[0], 10);
      if (size === 'hh') u8[out] = v & 255; else if (size === 'h') dv.setInt16(out, v, true); else if (size === 'll') { dv.setInt32(out, v | 0, true); dv.setInt32(out + 4, v < 0 ? -1 : 0, true); } else w32(out, v);
    }
    n++;
  }
  return n;
};
const numPrefix = (a, re) => { const t = cstr(a), m = t.match(re), lead = t.length - t.trimStart().length; return m ? [m[1], lead + m[0].length - (m[0].length - m[0].trimStart().length) ] : ['', 0]; };
LIBC.strtod = () => { const [v, n] = numPrefix(arg(0), /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/); if (arg(1)) w32(arg(1), arg(0) + n); retF(n ? parseFloat(v) : 0); };
LIBC.strtol = () => { const [v, n] = numPrefix(arg(0), /^\s*([-+]?\d+)/); if (arg(1)) w32(arg(1), arg(0) + n); return n ? parseInt(v, arg(2) || 10) : 0; };
// libm: doubles and floats arrive on the stack, results go back in st(0).
const retF = (v) => { e.g_ftop.value = (e.g_ftop.value + 7) & 7; dv.setFloat64(ctx.x87Base + e.g_ftop.value * 8, v, true); };
const F64 = (n) => dv.getFloat64(e.g_esp.value + 4 + n * 8, true), F32 = (n) => dv.getFloat32(e.g_esp.value + 4 + n * 4, true);
for (const [n, f] of Object.entries({ sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp })) LIBC[n] = () => { retF(f(F64(0))); };
// vstdlib's thread pools: the port has no worker threads. A stand-in pool whose Start (IThreadPool slot 23) succeeds; every other slot
// answers 0. Portal 2's paint blob renderer (client Blobulator) makes one per level and calls Start on it unconditionally (it was a null
// pool, so every frame with paint threw); with r_paintblob_max_number_of_threads 1 (webtest/client_lift.js) it never queues a job on it.
LIBC.CreateNewThreadPool = () => iface('IThreadPool', { 23: () => 1 });
LIBC.DestroyThreadPool = () => 0;
LIBC.pow = () => { retF(Math.pow(F64(0), F64(1))); };
for (const [n, f] of Object.entries({ sinf: Math.sin, cosf: Math.cos, tanf: Math.tan, asinf: Math.asin, acosf: Math.acos, atanf: Math.atan, expf: Math.exp, logf: Math.log, floorf: Math.floor, cbrtf: Math.cbrt })) LIBC[n] = () => { retF(f(F32(0))); };
LIBC.powf = () => { retF(Math.pow(F32(0), F32(1))); };
LIBC.atan2f = () => { retF(Math.atan2(F32(0), F32(1))); };
// The comparator is guest code taking pointers, so elements are sorted through a copy that stays put while it runs.
LIBC.qsort = () => {
  const start = arg(0), n = arg(1) >>> 0, size = arg(2) >>> 0, cmp = arg(3) >>> 0;
  if (n < 2 || !size) return 0;
  const copy = malloc(n * size);
  u8.copyWithin(copy, start, start + n * size);
  const order = [];
  for (let k = 0; k < n; k++) order.push(k);
  order.sort((a, b) => call(cmp, copy + a * size, copy + b * size) | 0);
  order.forEach((from, to) => u8.copyWithin(start + to * size, copy + from * size, copy + (from + 1) * size));
  return 0;
};
LIBC.bsearch = () => {
  const key = arg(0), start = arg(1), size = arg(3) >>> 0, cmp = arg(4) >>> 0;
  let lo = 0, hi = (arg(2) >>> 0) - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1, at = start + mid * size, c = call(cmp, key, at) | 0;
    if (c === 0) return at;
    if (c < 0) hi = mid - 1; else lo = mid + 1;
  }
  return 0;
};
LIBC.strncat = () => { const d = arg(0), src = arg(1), n = arg(2) >>> 0; let e = d; while (u8[e]) e++; let k = 0; for (; k < n && u8[src + k]; k++) u8[e + k] = u8[src + k]; u8[e + k] = 0; return d; };
// The page's file system cwd (the engine's game root); Portal 2's GameUI builds its platform directory from it.
LIBC.getcwd = () => { const buf = arg(0), size = arg(1) >>> 0, cwd = (typeof Module !== 'undefined' && Module.FS) ? Module.FS.cwd() : '/'; if (cwd.length + 1 > size) return 0; for (let k = 0; k < cwd.length; k++) u8[buf + k] = cwd.charCodeAt(k); u8[buf + cwd.length] = 0; return buf; };
let strtokAt = 0;
LIBC.strtok = () => { const delims = cstr(arg(1)); let p = arg(0) || strtokAt; if (!p) return 0; while (u8[p] && delims.includes(String.fromCharCode(u8[p]))) p++; if (!u8[p]) { strtokAt = 0; return 0; } const start = p; while (u8[p] && !delims.includes(String.fromCharCode(u8[p]))) p++; if (u8[p]) { u8[p] = 0; strtokAt = p + 1; } else strtokAt = 0; return start; };
// wchar_t is 4 bytes in both the library's Linux ABI and here
LIBC.wcscpy = () => { const d = arg(0), src = arg(1); let k = 0; for (;; k += 4) { const c = r32(src + k); w32(d + k, c); if (!c) break; } return d; };
LIBC.wcsncpy = () => { const d = arg(0), src = arg(1), n = arg(2) >>> 0; let k = 0, ended = false; for (; k < n; k++) { const c = ended ? 0 : r32(src + k * 4); w32(d + k * 4, c); if (!c) ended = true; } return d; };
// More of the wide string set. The client's close captions compare tags with wcsncmp and build their lines with wcscat: missing, wcscat
// answered 0 and the line was never assembled.
const wcsEnd = (p) => { while (r32(p)) p += 4; return p; };
const wcsCmp = (a, b, n) => { for (let k = 0; k < n; k++) { const x = r32(a + k * 4) | 0, y = r32(b + k * 4) | 0; if (x !== y) return x < y ? -1 : 1; if (!x) return 0; } return 0; };
LIBC.wcscmp = () => wcsCmp(arg(0), arg(1), Infinity);
LIBC.wcsncmp = () => wcsCmp(arg(0), arg(1), arg(2) >>> 0);
LIBC.wcscat = () => { const d = arg(0); let e = wcsEnd(d), src = arg(1); for (;; e += 4, src += 4) { const c = r32(src); w32(e, c); if (!c) break; } return d; };
LIBC.wcsncat = () => { const d = arg(0), n = arg(2) >>> 0; let e = wcsEnd(d), src = arg(1), k = 0; for (; k < n && r32(src); k++, e += 4, src += 4) w32(e, r32(src)); w32(e, 0); return d; };
LIBC.wcschr = () => { const c = arg(1) >>> 0; for (let p = arg(0); ; p += 4) { const x = r32(p) >>> 0; if (x === c) return p; if (!x) return 0; } };
LIBC.wcsrchr = () => { const c = arg(1) >>> 0; let found = 0; for (let p = arg(0); ; p += 4) { const x = r32(p) >>> 0; if (x === c) found = p; if (!x) return found; } };
LIBC.wcsstr = () => { const h = arg(0), nd = arg(1); let n = 0; while (r32(nd + n * 4)) n++; if (!n) return h; for (let p = h; r32(p); p += 4) if (!wcsCmp(p, nd, n)) return p; return 0; };
// strtoull/strtoll: 64-bit results in edx:eax
const ret64 = (v) => { if (e.g_edx) e.g_edx.value = Number(BigInt.asIntN(32, v >> 32n)); return Number(BigInt.asIntN(32, v)); };
const strto64 = (signed) => () => { const [v, n] = numPrefix(arg(0), arg(2) === 16 ? /^\s*([-+]?(?:0[xX])?[0-9a-fA-F]+)/ : /^\s*([-+]?\d+)/); if (arg(1)) w32(arg(1), arg(0) + n); if (!n) return ret64(0n); let b = 0n; try { b = BigInt(v.replace(/^\+/, '').replace(/^(-?)0[xX]/, '$10x')); } catch (err) { b = 0n; } return ret64(signed ? BigInt.asIntN(64, b) : BigInt.asUintN(64, b)); };
LIBC.strtoull = LIBC.strtoul64 = strto64(false);
LIBC.strtoll = strto64(true);
LIBC.uuid_generate = () => { for (let k = 0; k < 16; k++) u8[arg(0) + k] = (Math.random() * 256) | 0; return 0; };
LIBC.Plat_IsInDebugSession = () => 0;
LIBC.Plat_GetLocalTime = () => { const t = new Date(), p = arg(0); [t.getSeconds(), t.getMinutes(), t.getHours(), t.getDate(), t.getMonth(), t.getFullYear() - 1900, t.getDay(), 0, 0].forEach((v, k) => w32(p + k * 4, v)); return 0; };
LIBC.V_UTF8_strncpy = () => { const d = arg(0), src = arg(1), n = arg(2) | 0; if (n <= 0) return 0; let k = 0; for (; k < n - 1 && u8[src + k]; k++) u8[d + k] = u8[src + k]; u8[d + k] = 0; return 0; };
LIBC._ZN13CThreadRWLock12LockForWriteEv = LIBC._ZN13CThreadRWLock11UnlockWriteEv = () => 0;
LIBC._ZN13CThreadRWLock11LockForReadEv = LIBC._ZN13CThreadRWLock10UnlockReadEv = () => 0;
// tier1's random streams: (this, low, high). Answering 0 put every particle and random choice at its low end.
LIBC._ZN20CUniformRandomStream11RandomFloatEff = () => { const lo = F32(1), hi = F32(2); retF(lo + Math.random() * (hi - lo)); };
LIBC._ZN20CUniformRandomStream9RandomIntEii = () => { const lo = arg(1) | 0, hi = arg(2) | 0; return globalThis.__randomInt && hi > lo ? lo + Math.floor(Math.random() * (hi - lo + 1)) : lo; };
LIBC._ZN20CUniformRandomStream14RandomFloatExpEfff = () => { const lo = F32(1), hi = F32(2), ex = F32(3); retF(lo + Math.pow(Math.random(), ex) * (hi - lo)); };
LIBC._ZN21CGaussianRandomStream14AttachToStreamEP20IUniformRandomStream = () => 0;
// iconv between UTF-8, UTF-16LE and 4-byte wchar_t (tier1's V_UTF8ToUnicode and V_UnicodeToUTF8 use it on Linux; the close captions'
// text goes through it). A handle is an index into this list; (iconv_t)-1 for a pair it doesn't know.
const iconvPairs = [null];
const iconvKind = (n) => { n = n.toUpperCase().replace(/\/\/.*$/, ''); if (/^UTF-?8$/.test(n)) return 'utf8'; if (/^(WCHAR_T|UTF-?32(LE)?|UCS-?4(LE)?)$/.test(n)) return 'u32'; if (/^(UTF-?16(LE)?|UCS-?2(LE)?)$/.test(n)) return 'u16'; return null; };
LIBC.iconv_open = () => { const to = iconvKind(cstr(arg(0))), from = iconvKind(cstr(arg(1))); if (!to || !from) return -1; iconvPairs.push([from, to]); return iconvPairs.length - 1; };
LIBC.iconv_close = () => 0;
LIBC.iconv = () => {
  const pair = iconvPairs[arg(0)], inp = arg(1), inLeft = arg(2), outp = arg(3), outLeft = arg(4);
  if (!pair || !inp || !r32(inp)) return 0;
  let src = r32(inp), n = r32(inLeft), dst = r32(outp), room = r32(outLeft);
  const [from, to] = pair;
  while (n > 0) {
    let c, used;
    if (from === 'u32') { if (n < 4) break; c = r32(src); used = 4; }
    else if (from === 'u16') { if (n < 2) break; c = u8[src] | (u8[src + 1] << 8); used = 2; if (c >= 0xd800 && c < 0xdc00 && n >= 4) { const lo = u8[src + 2] | (u8[src + 3] << 8); c = 0x10000 + ((c - 0xd800) << 10) + (lo - 0xdc00); used = 4; } }
    else { const b = u8[src]; const len = b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1; if (n < len) break; c = len === 1 ? b : b & (0xff >> (len + 1)); for (let k = 1; k < len; k++) c = (c << 6) | (u8[src + k] & 0x3f); used = len; }
    let bytes;
    if (to === 'u32') bytes = [c & 255, (c >> 8) & 255, (c >> 16) & 255, (c >>> 24) & 255];
    else if (to === 'u16') bytes = c >= 0x10000 ? (() => { const v = c - 0x10000, h = 0xd800 + (v >> 10), l = 0xdc00 + (v & 0x3ff); return [h & 255, h >> 8, l & 255, l >> 8]; })() : [c & 255, (c >> 8) & 255];
    else bytes = c < 0x80 ? [c] : c < 0x800 ? [0xc0 | (c >> 6), 0x80 | (c & 63)] : c < 0x10000 ? [0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)] : [0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)];
    if (bytes.length > room) break;
    for (let k = 0; k < bytes.length; k++) u8[dst + k] = bytes[k];
    dst += bytes.length; room -= bytes.length; src += used; n -= used;
  }
  w32(inp, src); w32(inLeft, n); w32(outp, dst); w32(outLeft, room);
  return n > 0 ? -1 : 0;
};
// swscanf for the forms the libraries use (%d %i %u %x %f, literals, whitespace): close captions read their <clr:r,g,b> tags with it.
const wstr = (p) => { let t = ''; for (let c; (c = r32(p)); p += 4) t += String.fromCodePoint(c >>> 0); return t; };
const scanInto = (text, fmt, outAt) => {
  let ti = 0, n = 0, out = 0;
  for (let fi = 0; fi < fmt.length; fi++) {
    const f = fmt[fi];
    if (/\s/.test(f)) { while (ti < text.length && /\s/.test(text[ti])) ti++; continue; }
    if (f !== '%') { if (text[ti] !== f) return n; ti++; continue; }
    let conv = fmt[++fi]; while (/[0-9lhL]/.test(conv)) conv = fmt[++fi];
    if (conv === '%') { if (text[ti] !== '%') return n; ti++; continue; }
    while (ti < text.length && /\s/.test(text[ti])) ti++;
    const rest = text.slice(ti), m = (conv === 'f' || conv === 'g' || conv === 'e' ? /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/ : conv === 'x' ? /^[-+]?(0[xX])?[0-9a-fA-F]+/ : /^[-+]?\d+/).exec(rest);
    if (!m) return n;
    ti += m[0].length;
    const dst = outAt(out++);
    if (conv === 'f' || conv === 'g' || conv === 'e') dv.setFloat32(dst, parseFloat(m[0]), true); else w32(dst, parseInt(m[0], conv === 'x' ? 16 : 10));
    n++;
  }
  return n;
};
LIBC.__isoc99_swscanf = LIBC.swscanf = () => scanInto(wstr(arg(0)), wstr(arg(1)), (k) => arg(2 + k));
LIBC.log10 = () => { retF(Math.log10(F64(0))); };
LIBC.log = LIBC.log || (() => { retF(Math.log(F64(0))); });
// tier0's 64-bit compare-and-swap (CTSList push and pop spin on it): (p, value lo, value hi, comparand lo, comparand hi). Guest code runs
// on one thread, so a plain compare and store is atomic. Answering 0 made every push retry forever.
// tier0's CVProfile::FindOrCreateCounter(name, group) returns an int * the guest increments. Answering 0 had it count up the Emscripten
// cookie at address 0, and the engine aborted with "corrupted its heap memory area (address zero)". One zeroed cell per name, never read.
const vprofCounters = new Map();
LIBC._ZN9CVProfile19FindOrCreateCounterEPKc14CounterGroup_t = () => { const n = cstr(arg(1)); if (!vprofCounters.has(n)) { const p = malloc(4); w32(p, 0); vprofCounters.set(n, p); } return vprofCounters.get(n); };
LIBC.ThreadInterlockedAssignIf64 = () => { const p = arg(0); if (r32(p) !== (arg(3) >>> 0) || r32(p + 4) !== (arg(4) >>> 0)) return 0; w32(p, arg(1)); w32(p + 4, arg(2)); return 1; };
LIBC.fmodf = () => { retF(F32(0) % F32(1)); };
LIBC.sincosf = () => { const x = F32(0); dv.setFloat32(arg(1), Math.sin(x), true); dv.setFloat32(arg(2), Math.cos(x), true); };
// Interfaces: an object whose vtable names each slot when an unimplemented one is called. GCC order, `this` on the stack.
const SLOTS = 400;
// Soft stub mode only. Slots of absent systems that hand back an object: `Name[slot]` to the name of a stand-in, made on first use.
// IScriptManager::CreateVM (the server keeps the result in g_pScriptVM at 0x1249a1c and calls it without a null check; a stand-in VM
// runs no scripts); GetMatchExtensions (the server registers its extension interfaces on it in LevelInit); GetEventsSubscription; GetMatchSystem, its player manager and local player 0 (with no local player the main menu loads
// MainMenuStub.res, the "no Steam" menu)
const SOFT_CHILDREN = { 'VScriptManager009[8]': 'ScriptVM', 'MATCHFRAMEWORK_001[9]': 'MatchExtensions', 'MATCHFRAMEWORK_001[10]': 'MatchEventsSubscription', 'MATCHFRAMEWORK_001[14]': 'MatchSystem', 'MatchSystem[0]': 'MatchPlayerManager', 'MatchPlayerManager[1]': 'MatchPlayerLocal' };
// Slots whose 0 would read as failure: system Connect and Init calls.
const SOFT_TRUE = new Set(['VSoundEmitter003[0]']);
// Slots whose 0 would read as success. IBik::CreateMaterial: 0 is a valid handle, BIKMATERIAL_INVALID is 0xffff. With it the menu
// draws its still background instead of binding the missing movie's NULL material every frame.
const SOFT_VALUES = { 'VBik001[8]': 0xffff };
const softObjects = new Map();
function softChild(key) { const child = SOFT_CHILDREN[key]; if (!softObjects.has(child)) softObjects.set(child, iface(child)); return softObjects.get(child); }
function iface(name, impl = {}) {
  const obj = malloc(8), vt = malloc(SLOTS * 4);
  w32(obj, vt);
  // Multiple inheritance: IFileSystem's IBaseFileSystem part sits at +4 with its own vtable. Stand-ins get one so that cast lands somewhere named.
  if (globalThis.softSlots && !name.endsWith('+4')) w32(obj + 4, r32(iface(name + '+4')));
  for (let k = 0; k < SLOTS; k++) w32(vt + k * 4, stub(`${name}[${k}]`, impl[k] || (() => { if (globalThis.softSlots) { globalThis.softSlots[`${name}[${k}]`] = (globalThis.softSlots[`${name}[${k}]`] || 0) + 1; if (SOFT_TRUE.has(`${name}[${k}]`)) return 1; if (`${name}[${k}]` in SOFT_VALUES) return SOFT_VALUES[`${name}[${k}]`]; return SOFT_CHILDREN[`${name}[${k}]`] ? softChild(`${name}[${k}]`) : 0; } throw new Stop(`unimplemented interface slot ${name}[${k}]`); })));
  return obj;
}
const asked = [];
const askedObjs = new Map();
// With a list, anything outside it answers null, as a real engine does for interfaces it lacks. Shaders get no list.
const known = ctx.known || null;
// Console variables a lifted library registers. Slots from the install's ICvar order (IAppSystem takes 0-7). Guest ConCommandBase: name at +12, per the SDK layout.
const cvars = new Map();
let cvarId = 0;
const nameOf = (base) => cstr(r32(base + 12)).toLowerCase();
// A name the guest hasn't registered goes to the page's fallback when it has one (the engine's own variables, mirrored: adapters.js)
let cvarFallback = null;
const findVar = (n) => cvars.get(n.toLowerCase()) || (cvarFallback ? cvarFallback(n) : 0);
const cvarImpl = {
  8: () => ++cvarId,
  9: () => { const b = arg(1); cvars.set(nameOf(b), b); w32(b + 8, r32(b + 8) | 1); return 0; }, // RegisterConCommand; +8 holds m_bRegistered
  10: () => { cvars.delete(nameOf(arg(1))); return 0; },
  11: () => 0,
  12: () => 0,
  13: () => findVar(cstr(arg(1))), 14: () => findVar(cstr(arg(1))), // FindCommandBase
  15: () => findVar(cstr(arg(1))), 16: () => findVar(cstr(arg(1))), // FindVar
  17: () => cvars.get(cstr(arg(1)).toLowerCase()) || 0, 18: () => cvars.get(cstr(arg(1)).toLowerCase()) || 0, // FindCommand
};
// Slot 2 is IAppSystem::QueryInterface. Asked for its own version, a stand-in answers with itself, as the real systems do; the particle manager checks the material system that way and skips its setup otherwise.
const queryInterfaceFor = (n) => () => {
  const asked = cstr(arg(1));
  if (asked === n) return arg(0);
  if (globalThis.softSlots) { const k = `${n}[2]`; globalThis.softSlots[k] = (globalThis.softSlots[k] || 0) + 1; return 0; }
  throw new Stop(`unimplemented interface slot ${n}[2]`);
};
const factory = stub('factory', () => { const n = cstr(arg(0)); asked.push(n); if (arg(1)) w32(arg(1), 0); if (known && !known.has(n)) return 0; if (!askedObjs.has(n)) askedObjs.set(n, iface(n, Object.assign({ 2: queryInterfaceFor(n) }, /^VEngineCvar/.test(n) && globalThis.softSlots ? cvarImpl : {}))); return askedObjs.get(n); });

// g_pMemAlloc is IMemAlloc with a virtual destructor pair absent; slots are in tier0/memalloc.h declaration order.
const memAlloc = () => iface('IMemAlloc', {
  0: () => malloc(arg(1)), // Alloc( size )
  1: () => realloc(arg(1), arg(2)), // Realloc
  2: () => { free(arg(1)); return 0; }, // Free
  3: () => 0, // real body returns 0
  4: () => malloc(arg(1)), // debug Alloc( size, file, line )
  5: () => realloc(arg(1), arg(2)), // debug Realloc
  6: () => { free(arg(1)); return 0; }, // debug Free
  7: () => 0, 8: () => (arg(1) ? r32(arg(1) - 4) : 0), // GetSize
  9: () => 0, 10: () => 0, // dbg info push and pop
  // Bodies in the install's libtier0.so are empty or return 0 for these.
  40: () => 0, 42: () => 0, 44: () => 0, 45: () => 0, 46: () => 0, 47: () => 0,
});
// g_VProfCurrentProfile is zeroed: the server reads +0x100c (profiling on) every physics frame and took the profiler path on leftover bytes.
const DATA = { g_pMemAlloc: () => { const c = malloc(4); w32(c, memAlloc()); return c; }, g_VProfCurrentProfile: () => { const p = malloc(0x4000); u8.fill(0, p, p + 0x4000); return p; }, stderr: () => malloc(4) };

// client.so has the C++ runtime for single inheritance but imports the multiple-inheritance type_info vtable. Port's own
// version of the same ABI contract: layout [vtable, name, flags, count, {base, offset_flags}...]. Slots from client.so's
// si_class_type_info vtable: 0 1 destructors, 2 3 pointer and function tests, 4 catch, 5 6 upcast, 7 dyncast, 8 find source.
const PUBLIC = 6, NOT_CONTAINED = 1, VIRTUAL_MASK = 1, PUBLIC_MASK = 2;
const sameType = (a, b) => a === b || (u8[r32(a + 4)] !== 42 && cstr(r32(a + 4)) === cstr(r32(b + 4)));
const basesOf = (t, obj) => {
  const out = [], n = r32(t + 12);
  for (let k = 0; k < n; k++) {
    const type = r32(t + 16 + k * 8), of = r32(t + 20 + k * 8);
    let off = of >> 8;
    const virt = (of & 1) !== 0;
    if (virt && obj) off = r32(r32(obj) + off) | 0;
    out.push({ type, ptr: obj ? (obj + off) >>> 0 : 0, virt, pub: (of & 2) !== 0 });
  }
  return out;
};
let vmiVt = 0;
function makeVmiVtable() {
  vmiVt = malloc(64);
  const slot = (k, fn) => w32(vmiVt + 8 + k * 4, stub('__vmi_class_type_info[' + k + ']', fn));
  slot(0, noop); slot(1, noop); slot(2, () => 0); slot(3, () => 0);
  slot(6, () => { // __do_upcast( dst, obj, result ): result is dst_ptr, part2dst, src_details, base_type
    const t = arg(0), dst = arg(1), obj = arg(2), res = arg(3);
    if (sameType(t, dst)) { w32(res, obj); w32(res + 4, PUBLIC); return 0; }
    for (const b of basesOf(t, obj)) {
      const r = tempAlloc(16);
      w32(r + 12, 0);
      if (!b.pub) continue;
      if (method(b.type, 6, dst, b.ptr, r) & 255 ? true : r32(r)) {
        if (r32(res) && r32(res) !== r32(r)) { w32(res, 0); w32(res + 4, 2); return 1; }
        w32(res, r32(r)); w32(res + 4, r32(r + 4));
      }
    }
    return r32(res) ? 1 : 0;
  });
  slot(7, () => { // __do_dyncast( src2dst, access, dst_type, obj, src_type, src, result ): result is dst_ptr, whole2dst, whole2src, dst2src, details
    const t = arg(0), s2d = arg(1) | 0, access = arg(2), dstT = arg(3), obj = arg(4), srcT = arg(5), src = arg(6), res = arg(7);
    if (obj === src && sameType(t, srcT)) { w32(res + 8, access); return 0; }
    if (sameType(t, dstT)) {
      w32(res, obj); w32(res + 4, access);
      if (s2d >= 0) w32(res + 12, ((obj + s2d) >>> 0) === src ? PUBLIC : NOT_CONTAINED);
      else if (s2d === -2) w32(res + 12, NOT_CONTAINED);
      return 0;
    }
    const bases = basesOf(t, obj).reverse();
    for (const b of bases) {
      const r = tempAlloc(20), acc = (access & ~(b.pub ? 0 : PUBLIC_MASK)) | (b.virt ? VIRTUAL_MASK : 0);
      method(b.type, 7, s2d, acc, dstT, b.ptr, srcT, src, r);
      if (r32(r + 8)) w32(res + 8, r32(r + 8));
      if (r32(r + 12)) w32(res + 12, r32(r + 12));
      if (r32(r)) {
        if (r32(res) && r32(res) !== r32(r)) { w32(res, 0); w32(res + 4, 2); return 1; } // ambiguous
        w32(res, r32(r)); w32(res + 4, r32(r + 4));
      }
    }
    return 0;
  });
  slot(8, () => { // __do_find_public_src( src2dst, obj, src_type, src )
    const t = arg(0), s2d = arg(1) | 0, obj = arg(2), srcT = arg(3), src = arg(4);
    if (obj === src && sameType(t, srcT)) return PUBLIC;
    for (const b of basesOf(t, obj)) {
      if (!b.pub) continue;
      const k = method(b.type, 8, s2d, b.ptr, srcT, src);
      if (k > NOT_CONTAINED) return b.virt ? k | VIRTUAL_MASK : k;
    }
    return NOT_CONTAINED;
  });
  return vmiVt;
}
const cells = new Map();
function resolve(name, weak) {
  if (cells.has(name)) return cells.get(name);
  let a;
  if (DATA[name]) a = DATA[name]();
  else if (name === '_ZTVN10__cxxabiv121__vmi_class_type_infoE') a = makeVmiVtable();
  else if (/^_ZTV/.test(name)) a = malloc(64); // type_info vtables: only RTTI reads them
  else if (weak) a = 0;
  else if (/^Steam(API|Internal|GameServer|Client)/.test(name) && !LIBC[name]) a = stub(name, noop); // the port has no Steam: init reports failure and interfaces are null
  else a = stub(name, LIBC[name] || (() => { if (globalThis.softSlots) { const k = 'import ' + name; globalThis.softSlots[k] = (globalThis.softSlots[k] || 0) + 1; return 0; } throw new Stop('unimplemented import: ' + name); }));
  cells.set(name, a);
  return a;
}

const tls = malloc(64);
cells.set('___tls_get_addr', stub('___tls_get_addr', () => tls + r32(e.g_eax.value + 4)));
// KeyValues names, for copying trees across: the guest's keys hold an index into this table.
const kvName = (i) => kvNames[i] || 0;
const kvSymbol = (text) => { const n = text.toLowerCase(); let v = kvSyms.get(n); if (v === undefined) { v = kvNames.length; kvSyms.set(n, v); kvNames.push(strAlloc(text)); } return v; };
return { heapScan, get esp() { return e.g_esp.value >>> 0; }, get arenaUsed() { return usedBefore + brk - chunks[chunks.length - 1][0]; }, get arenaChunks() { return chunks.length; }, allocCounts, freeCounts, bigAllocs, get overTrap() { return overTrap; }, set cvarFallback(f) { cvarFallback = f; }, provide: (name, obj) => askedObjs.set(name, obj), kvName, kvSymbol, cvars, strAlloc, Stop, u8, dv, r32, w32, cstr, malloc, free, realloc, stubs, stub, arg, call, method, resolve, iface, factory, asked, retF, get vmiVt() { return vmiVt; } };
};
