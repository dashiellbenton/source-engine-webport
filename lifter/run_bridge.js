// Runs a DLL with the fork's real libraries behind the adapter, sharing one wasm memory.
//   node --max-old-space-size=12000 run_bridge.js <file.dll> - [InterfaceName ...]
'use strict';
const path = require('path');
const out = path.join(__dirname, '..', 'bridge', 'out');
process.chdir(out);
require(path.join(out, 'p2bridge.js'))().then((M0) => {
  let M = M0;
  // The bridge's functions live in a side module; reach them by name, and keep Module's own fields.
  M = new Proxy(M0, { get: (t, k) => { if (typeof k === 'string' && k.startsWith('_br_') && !(k in t)) { const a = t.stringToNewUTF8(k.slice(1)), i = t._p2_sym(a); if (!i) throw new Error('bridge has no ' + k); const f = t.wasmTable.get(i); t[k] = f; return f; } return t[k]; }, set: (t, k, v) => { t[k] = v; return true; } });
  if (!M._br_init()) throw new Error('bridge init failed');
  console.log('fork libraries up; ICvar entries', M._br_cvar_count());
  try { M.hasSq = !!M._br_sq_init; } catch (err) { M.hasSq = false; }
  global.__bridge = M;
  require('./run_pe.js');
}).catch((err) => { console.error(err); process.exit(2); });
