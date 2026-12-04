// bytick.js <demo.json> [from] [to] [step]: the web replay's player origin (from <demo>.rawlog.json) against the desktop's at the same
// server tick (demo tick + the recording's tick_count offset), raw, no eye offset. A web row is logged as the tick's commands arrive, before
// that tick runs, so it is compared with the desktop sample one tick earlier (lag 1).
const [file, from = 0, to = 1e9, step = 10, lag = 1] = process.argv.slice(2);
const d = require(require('path').resolve(file)), L = require(require('path').resolve(file.replace(/\.json$/, '') + '.rawlog.json'));
const off = d.cmds[0].tickCount - d.cmds[0].tick, V = d.views;
let vi = 0; const at = (t) => { while (vi < V.length - 1 && V[vi + 1].tick <= t) vi++; return V[vi]; };
for (const r of L) {
  if (r[1] < +from || r[1] > +to || r[1] % +step) continue;
  const v = at(r[1] - off - +lag), dd = Math.hypot(r[2] - v.origin[0], r[3] - v.origin[1], r[4] - v.origin[2]);
  console.log('tick', r[1], 'cmd', r[0], 'web', [r[2], r[3], r[4]].map((x) => x.toFixed(1)).join(' '), '| desk', v.origin.map((x) => x.toFixed(1)).join(' '), '| d', dd.toFixed(2));
}
