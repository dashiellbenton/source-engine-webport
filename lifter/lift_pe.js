// Lift every function of a PE to one wasm module and report coverage, size and timing. The wasm is compiled to check
// validity and thrown away unless a path is given: lifted output derives from the game binary and must stay private.
//   node --max-old-space-size=12000 lift_pe.js <file.dll> <census.json | -> [out.wasm]   (- finds functions from the file)
'use strict';
const fs = require('fs');
const { Module } = require('./lifter.js');
const [dll, censusPath, outPath] = process.argv.slice(2);
const b = fs.readFileSync(dll);
const pe = b.readUInt32LE(0x3c), nsec = b.readUInt16LE(pe + 6), opt = b.readUInt16LE(pe + 20), base = b.readUInt32LE(pe + 24 + 28);
const secs = [];
for (let n = 0; n < nsec; n++) {
  const h = pe + 24 + opt + n * 40;
  secs.push({ name: b.toString('latin1', h, h + 8).replace(/\0.*/, ''), va: base + b.readUInt32LE(h + 12), vsz: b.readUInt32LE(h + 8), off: b.readUInt32LE(h + 20), rsz: b.readUInt32LE(h + 16) });
}
const find = (a, n = 1) => secs.find((s) => a >= s.va && a + n <= s.va + Math.min(s.vsz, s.rsz));
const image = {
  read(a, n) { const s = find(a); return new Uint8Array(b.subarray(s.off + a - s.va, s.off + a - s.va + n)); },
  u32(a) { const s = find(a, 4); return s ? b.readUInt32LE(s.off + a - s.va) : undefined; },
};
const funcs = censusPath === '-' ? require('./discover.js').discover(b).functions : JSON.parse(fs.readFileSync(censusPath)).functions.filter(([a, n]) => n > 0 && find(a)).sort((x, y) => x[0] - y[0]);
console.log('image base', base.toString(16), 'sections', secs.map((s) => s.name).join(' '), 'functions', funcs.length);
let t = Date.now();
const mod = new Module(image, funcs);
const { wasm, stats, gaps } = mod.build();
console.log('lift', Date.now() - t, 'ms;', stats.functions, 'functions,', stats.instructions, 'instructions,', (wasm.length / 1e6).toFixed(1), 'MB wasm; failed', stats.failed.length, stats.failed.slice(0, 5));
const g = [...gaps].sort((x, y) => y[1] - x[1]);
const total = g.reduce((a, x) => a + x[1], 0);
console.log('gap instructions', total, '(' + (100 * total / stats.instructions).toFixed(3) + '%), kinds', g.length);
console.log(g.map(([k, n]) => k + ':' + n).join(' '));
t = Date.now();
try { new WebAssembly.Module(wasm); console.log('compiled OK in', Date.now() - t, 'ms'); }
catch (e) { console.log('INVALID:', String(e.message).slice(0, 400)); }
if (outPath) fs.writeFileSync(outPath, wasm);
