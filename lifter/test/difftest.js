// Differential test: lift run_all() from a gcc -m32 static build of cases.c, run it in wasm, compare with native.
//   node test/difftest.js <elf> <native-result>
'use strict';
const fs = require('fs');
const { Module, G, hostMath } = require('../lifter.js');
const [elfPath, expected] = process.argv.slice(2);
const b = fs.readFileSync(elfPath);
const u16 = (o) => b.readUInt16LE(o), u32 = (o) => b.readUInt32LE(o);
const segs = [];
for (let n = 0, ph = u32(28); n < u16(44); n++, ph += u16(42)) if (u32(ph) === 1) segs.push({ va: u32(ph + 8), off: u32(ph + 4), fsz: u32(ph + 16), msz: u32(ph + 20) });
let syms = [], shOff = u32(32), shNum = u16(48), shEnt = u16(46);
for (let n = 0; n < shNum; n++) {
  const h = shOff + n * shEnt;
  if (u32(h + 4) !== 2) continue;
  const off = u32(h + 16), size = u32(h + 20), str = shOff + u32(h + 24) * shEnt, strOff = u32(str + 16);
  for (let s = off; s < off + size; s += 16) {
    const nameO = strOff + u32(s), e = b.indexOf(0, nameO);
    syms.push({ name: b.toString('latin1', nameO, e), value: u32(s + 4), size: u32(s + 8), type: b[s + 12] & 15 });
  }
}
const image = {
  read(a, n) { const s = segs.find((x) => a >= x.va && a < x.va + x.fsz); return new Uint8Array(b.subarray(s.off + a - s.va, s.off + a - s.va + n)); },
  u32(a) { const s = segs.find((x) => a >= x.va && a + 4 <= x.va + x.fsz); return s ? b.readUInt32LE(s.off + a - s.va) : undefined; },
};
const funcs = syms.filter((s) => s.type === 2 && s.size).map((s) => [s.value, s.size]);
const mod = new Module(image, funcs);
const { wasm, stats, gapNames, gaps } = mod.build();
console.log('lifted', stats.functions, 'functions,', stats.instructions, 'instructions,', wasm.length, 'bytes; failed', stats.failed.length, stats.failed.slice(0, 5));
if (gaps.size) console.log('gaps', [...gaps]);
const memory = new WebAssembly.Memory({ initial: 8192 });
const heap = new Uint8Array(memory.buffer);
for (const s of segs) heap.set(b.subarray(s.off, s.off + s.fsz), s.va);
mod.fillLookup(memory);
const imports = { env: {
  memory,
  unimpl(id) { throw new Error('unimplemented x86: ' + gapNames[id]); },
  unresolved(a) { throw new Error('unresolved call target 0x' + (a >>> 0).toString(16)); },
  ...hostMath(memory),
} };
WebAssembly.instantiate(wasm, imports).then(({ instance }) => {
  const e = instance.exports;
  e.g_esp.value = 0x0f000000;
  e.g_ftop.value = 0;
  e.g_fcw.value = 0x27f;
  e.g_mxcsr.value = 0x1f80;
  const run = syms.find((s) => s.name === 'run_all');
  if (process.env.PROBE) {
    const call = (name, ...args) => {
      const sp = 0x0e000000 - 4 * (args.length + 1), v = new Int32Array(memory.buffer, sp, args.length + 1);
      v[0] = 0x7ffffff0; args.forEach((a, n) => { v[n + 1] = a; });
      e.g_esp.value = sp; e.g_cf.value = 0;
      e.dispatch(syms.find((x) => x.name === name).value);
      return { eax: e.g_eax.value, edx: e.g_edx.value, cf: e.g_cf.value, esp: e.g_esp.value - sp };
    };
    console.log('t_sub64(1, 1<<32)', call('t_sub64', 1, 0, 0, 1));
    console.log('t_add64', call('t_add64', 1, 0, 0, 1));
    console.log('t_sub_flags(0,1)', call('t_sub_flags', 0, 1));
    console.log('t_add(-1,0)', call('t_add', -1, 0));
    process.exit(0);
  }
  const t = Date.now();
  e.dispatch(run.value);
  const got = e.g_eax.value >>> 0;
  const sym = (n) => syms.find((x) => x.name === n).value;
  const n = new Int32Array(memory.buffer, sym('g_n'), 1)[0];
  const lifted = new Int32Array(memory.buffer, sym('g_out'), n);
  const native = new Int32Array(new Uint8Array(fs.readFileSync('test/out/native.log')).buffer);
  console.log('values native', native.length, 'lifted', n);
  for (let k = 0; k < Math.min(n, native.length); k++) if (lifted[k] !== native[k]) { console.log('first diff at', k, 'native', native[k], 'lifted', lifted[k], 'prev', Array.from(native.slice(Math.max(0, k - 4), k))); break; }
  console.log('native', expected, 'lifted', got, 'in', Date.now() - t, 'ms', String(got) === expected ? 'MATCH' : 'MISMATCH');
  process.exit(String(got) === expected ? 0 : 1);
}).catch((err) => { console.error(String(err.stack || err).slice(0, 800)); process.exit(2); });
