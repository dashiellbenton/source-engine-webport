// Runs the lifted bench image and prints one line per workload; numbers compare with `out/bench_native`.
//   node test/bench.js <elf>
// runBench also works in a browser worker: give it the ELF bytes and a log function.
'use strict';
const { Module, hostMath } = require('../lifter.js');
const WORK = [['w_vector', 2000], ['w_sort', 20], ['w_virtual', 100], ['w_calls', 200], ['w_string', 20000], ['w_x87', 20]];
async function runBench(bytes, log) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), u16 = (o) => dv.getUint16(o, true), u32 = (o) => dv.getUint32(o, true);
  const segs = [], syms = [], shOff = u32(32), shEnt = u16(46), name = (o) => { let e = o; while (bytes[e]) e++; return String.fromCharCode(...bytes.subarray(o, e)); };
  for (let n = 0, ph = u32(28); n < u16(44); n++, ph += u16(42)) if (u32(ph) === 1) segs.push({ va: u32(ph + 8), off: u32(ph + 4), fsz: u32(ph + 16) });
  for (let n = 0; n < u16(48); n++) {
    const h = shOff + n * shEnt;
    if (u32(h + 4) !== 2) continue;
    const off = u32(h + 16), size = u32(h + 20), strOff = u32(shOff + u32(h + 24) * shEnt + 16);
    for (let s = off; s < off + size; s += 16) syms.push({ name: name(strOff + u32(s)), value: u32(s + 4), size: u32(s + 8), type: bytes[s + 12] & 15 });
  }
  const image = {
    read(a, n) { const s = segs.find((x) => a >= x.va && a < x.va + x.fsz); return bytes.slice(s.off + a - s.va, s.off + a - s.va + n); },
    u32(a) { const s = segs.find((x) => a >= x.va && a + 4 <= x.va + x.fsz); return s ? u32(s.off + a - s.va) : undefined; },
  };
  const mod = new Module(image, syms.filter((s) => s.type === 2 && s.size).map((s) => [s.value, s.size]));
  const { wasm, gapNames } = mod.build();
  const memory = new WebAssembly.Memory({ initial: 8192 }), heap = new Uint8Array(memory.buffer);
  for (const s of segs) heap.set(bytes.subarray(s.off, s.off + s.fsz), s.va);
  mod.fillLookup(memory);
  const { instance } = await WebAssembly.instantiate(wasm, { env: { memory, ...hostMath(memory), unimpl(id) { throw new Error('unimplemented x86: ' + gapNames[id]); }, unresolved(a) { throw new Error('unresolved 0x' + (a >>> 0).toString(16)); } } });
  const e = instance.exports, sym = (n) => syms.find((x) => x.name === n).value;
  e.g_fcw.value = 0x27f; e.g_mxcsr.value = 0x1f80;
  const call = (f, ...args) => {
    const sp = 0x0e000000 - 4 * (args.length + 1), v = new Int32Array(memory.buffer, sp, args.length + 1);
    v[0] = 0x7ffffff0; args.forEach((a, n) => { v[n + 1] = a; });
    e.g_esp.value = sp; e.dispatch(sym(f));
  };
  call('setup');
  const out = {};
  for (let pass = 0; pass < 2; pass++) for (const [f, n] of WORK) { const t = performance.now(); call(f, n); out[f] = performance.now() - t; } // second pass is after tier-up
  for (const [f] of WORK) log(f + ' ' + out[f].toFixed(1));
  return out;
}
if (typeof module !== 'undefined' && require.main === module) {
  const b = require('fs').readFileSync(process.argv[2]);
  runBench(new Uint8Array(b), console.log).catch((err) => { console.error(err); process.exit(1); });
}
if (typeof module !== 'undefined') module.exports = { runBench };
