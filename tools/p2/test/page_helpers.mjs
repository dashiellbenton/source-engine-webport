// Prints the test suite's page helpers (globalThis.__t, the T.* functions in run.mjs) as one expression, to install in a page driven by
// hand through tools/p2/headless.mjs:  node tools/p2/test/page_helpers.mjs > /tmp/h.js; curl -s --data-binary @/tmp/h.js 127.0.0.1:8799/eval
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ROOT = new URL('../../../', import.meta.url).pathname;
const src = fs.readFileSync(ROOT + 'tools/p2/test/run.mjs', 'utf8');
const body = src.slice(src.indexOf('const helpers = `') + 'const helpers = `'.length, src.indexOf('})()`;') + 4);
const serverMaps = Object.fromEntries(require(ROOT + 'recon/server_meta.json').datamaps.map((d) => [d.class, d.addr]));
const clientMaps = Object.fromEntries(require(ROOT + 'recon/client_meta.json').datamaps.map((d) => [d.class, d.addr]));
process.stdout.write(new Function('serverMaps', 'clientMaps', 'return `' + body + '`;')(serverMaps, clientMaps));
