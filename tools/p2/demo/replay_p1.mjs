// Replays an original Portal demo's user commands in the headless web page (?game=portal) and compares where the player ends up.
//   node tools/p2/demo/demo.mjs file.dem logs/demo/p1_x.json                      (parse once; demo protocol 3)
//   node tools/p2/headless.mjs 'http://localhost:8766/hl2_launcher.html?game=portal&map=<any map>'
//   node tools/p2/demo/replay_p1.mjs logs/demo/p1_x.json [tolerance units, default 8] [tick shift, default 0]
// The fork's own Portal server (game/server/gameinterface.cpp, PortalReplayCmds) runs each recorded command on its recorded server tick
// and logs the player's origin before each batch. Rows are matched with the demo's view sample one tick before each command's tick; the demo's view is the
// player's origin too. Writes <demo>.replay.json.
import fs from 'node:fs';

const API = 'http://127.0.0.1:' + (process.env.HEADLESS_PORT || 8799); // HEADLESS_PORT: another headless instance (video_parallel.mjs)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function evaluate(code) { const r = await fetch(API + '/eval', { method: 'POST', body: code }); return JSON.parse(await r.text()); }
const run = (c) => evaluate(`(()=>{const f=resolveGlobalSymbol('p2_cmd').sym,p=stringToNewUTF8(${JSON.stringify(c)});f(p);_free(p);return 1})()`);

const [file, tolArg, shiftArg, again] = process.argv.slice(2); // 4th argument "compare": only redo the comparison from <demo>.rawlog.json
// REPLAY_FOLLOW=24: follow mode (for videos): further than that many units from the recording, the player is put back on it
if (!file) { console.log('usage: node tools/p2/demo/replay_p1.mjs demo.json [tolerance] [tick shift]'); process.exit(2); }
const demo = JSON.parse(fs.readFileSync(file, 'utf8')), tol = +tolArg || 8, shift = +shiftArg || 0;
const follow = +process.env.REPLAY_FOLLOW || 0;
const cmds = demo.cmds.map((c) => ({ tick: c.tickCount, demoTick: c.tick, angles: c.angles, move: c.move, buttons: c.buttons, impulse: c.impulse, weapon: c.weapon, subtype: c.subtype, mouse: c.mouse }));

let log;
if (again === 'compare') log = JSON.parse(fs.readFileSync(file.replace(/\.json$/, '') + '.rawlog.json', 'utf8'));
else {
// The map restarts with the replay armed, so the server's ticks count from the same map start as the desktop's
// The player starts where the recording does (it may continue from the previous map, arriving by elevator)
const v0 = demo.views.find((v) => v.tick >= 0 && (v.origin[0] || v.origin[1] || v.origin[2]));
await evaluate(`(Module.p2replay = { cmds: ${JSON.stringify(cmds)}, i: 0, log: [], tickShift: ${shift}, start: ${JSON.stringify(v0.origin.concat(v0.angles))}, follow: ${follow}, views: ${follow ? JSON.stringify(demo.views.filter((v) => v.tick >= 0).map((v) => [v.tick, v.origin[0], v.origin[1], v.origin[2]])) : 'null'} }, 1)`);
await run('host_framerate ' + (1 / 60));
await run('cl_predict 0'); // the client would predict a player standing still and keep snapping to the replayed one
await run('map ' + demo.map);
console.log(`replaying ${cmds.length} commands of ${demo.map}, first on server tick ${cmds[0].tick}`);
let done = 0, stuck = 0;
while (true) {
  await sleep(2000);
  const i = await evaluate('Module.p2replay.i');
  if (i >= cmds.length - 1) break; // the last command's tick can lie past the recording's end; waiting for it only cost minutes
  stuck = i === done ? stuck + 2 : 0; done = i;
  if (stuck >= 120) { console.log(`replay stopped advancing at command ${i}`); break; }
}
log = JSON.parse(await evaluate('JSON.stringify(Module.p2replay.log)'));
if (follow) { const fixes = JSON.parse(await evaluate('JSON.stringify(Module.p2replay.fixes || [])')); fs.writeFileSync(file.replace(/\.json$/, '') + '.fixes.json', JSON.stringify(fixes)); console.log(`follow mode: ${fixes.length} corrections` + (fixes.length ? `, first at command ${fixes[0][0]} (${fixes[0][2]} units)` : '')); }
fs.writeFileSync(file.replace(/\.json$/, '') + '.rawlog.json', JSON.stringify(log)); // [next command, web tick, origin xyz, pitch, yaw]
console.log('idle ticks ' + (await evaluate('Module.p2replay.idleTicks || 0')) + ', started ' + (await evaluate('Module.p2replay.lateBy || 0')) + ' ticks later than recorded');
await evaluate('(Module.p2replay = null, 1)');
await run('host_framerate 0'); await run('cl_predict 1');
}

// Rows are matched by command, not by the web's tick number (its count at map start differs from the desktop's): a row logged before
// command i ran is compared with the desktop view one tick before that command's tick.
const views = demo.views;
let vi = 0;
const viewAt = (tick) => { while (vi < views.length - 1 && views[vi + 1].tick <= tick) vi++; return views[vi]; };
const rows = [];
let eye = null, first = null, worst = { d: 0 };
for (const [i, webTick, x, y, z, pitch, yaw] of log) {
  if (i < 1 || i >= demo.cmds.length) continue;
  const v = viewAt(demo.cmds[i].tick - 1);
  if (!v) continue;
  if (!eye) eye = [0, 0, 0]; // the demo's view origin is the player's origin here (CmdInfo), as in the Portal 2 replay
  const w = [x + eye[0], y + eye[1], z + eye[2]];
  const d = Math.hypot(v.origin[0] - w[0], v.origin[1] - w[1], v.origin[2] - w[2]);
  const yawDiff = Math.abs(((v.angles[1] - yaw) % 360 + 540) % 360 - 180);
  const row = { i, demoTick: v.tick, webTick, web: w.map((n) => +n.toFixed(2)), demo: v.origin.map((n) => +n.toFixed(2)), d: +d.toFixed(2), yawDiff: +yawDiff.toFixed(2) };
  rows.push(row);
  if (d > worst.d) worst = row;
  if (!first && (d > tol || yawDiff > 2)) first = row;
}
fs.writeFileSync(file.replace(/\.json$/, '') + '.replay.json', JSON.stringify({ eye, tol, rows }));
console.log(`compared ${rows.length} samples; eye offset ${eye && eye.map((n) => n.toFixed(1)).join(' ')}`);
console.log(first ? `FIRST DRIFT at command ${first.i} (demo tick ${first.demoTick}): web ${first.web.join(' ')} vs desktop ${first.demo.join(' ')}, ${first.d} units, yaw off ${first.yawDiff}` : `no drift over ${tol} units`);
console.log(`largest gap ${worst.d} units at command ${worst.i}`);
