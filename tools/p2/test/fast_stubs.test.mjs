// Unit tests for webtest/fast_stubs.wat: each op against what the C library / the page's JavaScript stub returns, through the same calling
// convention (return address at esp, arguments above it, eax and esp after the call). Needs wat2wasm.
//   node tools/p2/test/fast_stubs.test.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../../../', import.meta.url).pathname;
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-')), 'fast_stubs.wasm');
execFileSync('wat2wasm', ['--enable-threads', ROOT + 'webtest/fast_stubs.wat', '-o', out]);
const memory = new WebAssembly.Memory({ initial: 4, maximum: 4, shared: true });
const esp = new WebAssembly.Global({ value: 'i32', mutable: true }, 0), eax = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
let slowCalls = [];
const { instance: { exports: fx } } = await WebAssembly.instantiate(fs.readFileSync(out), { env: { memory, slow: (a) => { slowCalls.push(a >>> 0); esp.value += 4; } }, regs: { esp, eax } });
const dv = new DataView(memory.buffer), u8 = new Uint8Array(memory.buffer);
const BASE = 0x40000, STEP = 16, OPS = 0x1000, VALUES = 0x2000, STACK = 0x8000;
const NAMES = ['js', 'memcpy', 'memset', 'strlen', 'strcmp', 'strcasecmp', 'const', 'cell', 'cas64', 'toupper', 'tolower'];
NAMES.forEach((n, k) => (u8[OPS + k] = k));
fx.setup(BASE, STEP, NAMES.length, OPS, VALUES);
const str = (at, s) => { for (let k = 0; k < s.length; k++) u8[at + k] = s.charCodeAt(k); u8[at + s.length] = 0; return at; };
const call = (op, ...args) => { esp.value = STACK; dv.setUint32(STACK, 0xdead, true); args.forEach((a, k) => dv.setInt32(STACK + 4 + k * 4, a, true)); eax.value = 0x5555; fx.unresolved(BASE + NAMES.indexOf(op) * STEP); if (esp.value !== STACK + 4) throw new Error(op + ': esp ' + esp.value); return eax.value; };
let failed = 0;
const check = (name, got, want) => { if (got !== want) { failed++; console.log('FAIL', name, 'got', got, 'want', want); } else console.log('PASS', name); };
const sign = (x) => (x < 0 ? -1 : x > 0 ? 1 : 0);

// memcpy, including overlap (memmove maps to the same op)
str(0x3000, 'hello world'); check('memcpy returns dst', call('memcpy', 0x3100, 0x3000, 12), 0x3100);
check('memcpy copies', String.fromCharCode(...u8.slice(0x3100, 0x310b)), 'hello world');
call('memcpy', 0x3002, 0x3000, 5); check('memcpy overlapping forward', String.fromCharCode(...u8.slice(0x3000, 0x3007)), 'hehello');
check('memcpy zero length', call('memcpy', 0x3200, 0x3000, 0), 0x3200);
// memset uses the low byte
check('memset returns dst', call('memset', 0x3300, 0x1241, 4), 0x3300);
check('memset fills', [...u8.slice(0x3300, 0x3305)].join(), '65,65,65,65,0');
// strlen
check('strlen', call('strlen', str(0x3400, 'abcdef')), 6);
check('strlen empty', call('strlen', str(0x3410, '')), 0);
// strcmp / strcasecmp against JS ordering of the same bytes, including bytes above 127
const pairs = [['abc', 'abc'], ['abc', 'abd'], ['abd', 'abc'], ['ab', 'abc'], ['abc', 'ab'], ['', ''], ['A', 'a'], ['\xe9', 'e'], ['Hello', 'hELLO'], ['models/a', 'Models/B']];
for (const [a, b] of pairs) {
  check(`strcmp "${a}" "${b}"`, call('strcmp', str(0x3500, a), str(0x3600, b)), sign(a < b ? -1 : a > b ? 1 : 0));
  const la = a.toLowerCase(), lb = b.toLowerCase();
  check(`strcasecmp "${a}" "${b}"`, call('strcasecmp', str(0x3500, a), str(0x3600, b)), sign(la < lb ? -1 : la > lb ? 1 : 0));
}
// const and cell read the per-stub word
dv.setInt32(VALUES + 6 * 4, -7, true); check('const', call('const'), -7);
dv.setUint32(VALUES + 7 * 4, 0x3700, true); dv.setInt32(0x3700, 3, true); check('cell', call('cell'), 3);
dv.setInt32(0x3700, 0, true); check('cell follows the value', call('cell'), 0);
// 64-bit compare and swap
dv.setUint32(0x3800, 1, true); dv.setUint32(0x3804, 2, true);
check('cas64 mismatch', call('cas64', 0x3800, 9, 9, 1, 3), 0); check('cas64 mismatch keeps', dv.getUint32(0x3800, true), 1);
check('cas64 match', call('cas64', 0x3800, 9, 8, 1, 2), 1); check('cas64 stores', [dv.getUint32(0x3800, true), dv.getUint32(0x3804, true)].join(), '9,8');
// toupper / tolower on ASCII only
for (const c of [97, 122, 65, 90, 48, 0xe9, 64, 91, 96, 123]) {
  check('toupper ' + c, call('toupper', c), c >= 97 && c <= 122 ? c - 32 : c);
  check('tolower ' + c, call('tolower', c), c >= 65 && c <= 90 ? c + 32 : c);
}
// op 0 and anything outside the marked range go to JavaScript, untouched
slowCalls = []; call('js'); esp.value = STACK; fx.unresolved(BASE - 16); esp.value = STACK; fx.unresolved(BASE + NAMES.length * STEP);
check('slow path', slowCalls.join(), [BASE, BASE - 16, BASE + NAMES.length * STEP].join());
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
