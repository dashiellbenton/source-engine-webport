// Browser check: load the node-style lifter with a tiny require, then lift and compile. Local test only.
'use strict';
const sources = { 'iced-x86': '/node_modules/iced-x86/iced_x86.js', '../lifter.js': '/lifter.js', './lifter.js': '/lifter.js', './discover.js': '/discover.js', '/bench': '/test/bench.js' };
const cache = {};
const text = (u) => { const x = new XMLHttpRequest(); x.open('GET', u, false); x.send(); if (x.status !== 200) throw new Error(u + ' ' + x.status); return x.responseText; };
const bin = (u) => { const x = new XMLHttpRequest(); x.open('GET', u, false); x.responseType = 'arraybuffer'; x.send(); if (x.status !== 200) throw new Error(u + ' ' + x.status); return new Uint8Array(x.response); };
function requireShim(name) {
  if (name === 'util') return { TextDecoder, TextEncoder };
  if (name === 'path') return { join: (...p) => p.join('/') };
  if (name === 'fs') return { readFileSync: (p) => bin(p) };
  if (cache[name]) return cache[name].exports;
  const m = cache[name] = { exports: {} };
  new Function('require', 'module', 'exports', '__dirname', 'process', text(sources[name]))(requireShim, m, m.exports, '/node_modules/iced-x86', { argv: [] });
  return m.exports;
}
const log = (s) => postMessage(String(s));
(async () => {
  try {
    const { runBench } = requireShim('/bench');
    log('bench');
    await runBench(bin('/test/out/bench.elf'), log);
    const { discover } = requireShim('./discover.js'), { Module } = requireShim('./lifter.js');
    const dll = bin('/dll/server.dll');
    let t = performance.now();
    const { functions, pe } = discover(dll);
    log(`discover ${functions.length} functions ${(performance.now() - t).toFixed(0)} ms`);
    t = performance.now();
    const image = { read: (a, n) => { const o = pe.fileAt(a); return dll.slice(o, o + n); }, u32: pe.u32 };
    const { wasm, stats } = new Module(image, functions).build();
    log(`lift ${stats.instructions} instructions ${(performance.now() - t).toFixed(0)} ms, ${(wasm.length / 1e6).toFixed(1)} MB`);
    t = performance.now();
    await WebAssembly.compile(wasm);
    log(`compile ${(performance.now() - t).toFixed(0)} ms`);
    log('DONE');
  } catch (err) { log('FAILED ' + (err.stack || err)); }
})();
