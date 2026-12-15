// Replays a desktop Portal 2 demo's user commands in the headless web page and compares where the player ends up.
//   node tools/p2/demo/demo.mjs p2web.dem logs/demo/p2web.json      (parse once)
//   tools/p2/drive/start.sh <any map>                               (the replay changes level into the demo's map)
//   node tools/p2/demo/replay.mjs logs/demo/p2web.json [tolerance units, default 8] [idle commands before the recording, default 0]
// The page (server_move.js, ProcessUsercmds) swaps each command it would send for the next recorded one and logs the player's origin
// after each batch. Here each log entry is matched with the demo's view sample at the tick of the last command replayed; the demo's
// view is the eye, so the web origin is compared with the offset between the two at the start (normally 64 units up) taken off.
// Reports the first command where the positions drift apart by more than the tolerance, or where the view angles differ, and writes
// the whole comparison to <demo>.replay.json.
import fs from 'node:fs';

const API = 'http://127.0.0.1:' + (process.env.HEADLESS_PORT || 8799); // HEADLESS_PORT: another headless instance (video_parallel.mjs)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function evaluate(code) { const r = await fetch(API + '/eval', { method: 'POST', body: code }); return JSON.parse(await r.text()); }

const [file, tolArg, padArg, leadArg] = process.argv.slice(2);
const pad = padArg === undefined ? 1 : +padArg; // server ticks to run every recorded command later by (1 lines up best: see HANDOFF)
// Ticks before the first recorded command when the page's own commands start: the player gets none before that, as on the desktop while
// its client signed on (the arrival elevators start on the player's first command; the desktop's player sent one a little before the
// recording's first)
const lead = leadArg === undefined ? +(process.env.REPLAY_LEAD || 20) : +leadArg;
if (!file) { console.log('usage: node tools/p2/demo/replay.mjs demo.json [tolerance]'); process.exit(2); }
const demo = JSON.parse(fs.readFileSync(file, 'utf8')), tol = +tolArg || 8;
const state = JSON.parse(await evaluate("JSON.stringify({map: Module.p2move.server.map, act: !!Module.p2move.server.activated})"));
if (!state.act) { console.log(`page is on ${state.map}, not running: start it with tools/p2/drive/start.sh first`); process.exit(2); }

// Armed for the demo's map, then the page changes level into it: the replay starts with that map's first commands, as the demo does
// Each command carries its recorded server tick (tick_count); the page runs it on that tick, `pad` ticks later
const cmds = demo.cmds.map((c) => ({ tick: c.tickCount, angles: c.angles, move: c.move, buttons: c.buttons, impulse: c.impulse, weapon: c.weapon, subtype: c.subtype, mouse: c.mouse }));
await evaluate(`(Module.p2replay = { map: ${JSON.stringify(demo.map)}, cmds: ${JSON.stringify(cmds)}, i: 0, log: [], tickShift: ${pad}, lead: ${lead} }, 1)`);
const run = (c) => evaluate(`(()=>{const f=resolveGlobalSymbol('p2_cmd').sym,p=stringToNewUTF8(${JSON.stringify(c)});f(p);_free(p);return 1})()`);
// One server tick per frame, as on the desktop at high frame rates: at headless frame rates several ticks ran per frame, the player's
// commands for them were processed together before the world ticked, and two runs of the same demo split at different moments
await run('host_framerate ' + (1 / 60));
// PROBE=file.js: test probe evaluated once the replay is set up (it may set Module.p2replay.onCmd); PROBE_OUT=expr: printed at the end
if (process.env.PROBE) console.log('probe: ' + JSON.stringify(await evaluate(fs.readFileSync(process.env.PROBE, 'utf8'))));
await run('changelevel ' + demo.map);
console.log(`replaying ${cmds.length} commands (${(cmds.length / 60).toFixed(0)} s at 60 ticks/s)`);
let done = 0, stuck = 0;
// The demos never kill the player: a death on the web is a bug. The replay stops there and the game is paused before the death
// reloads the save, so the page (and tools/p2/live) still shows where and how it happened.
const deathProbe = `(() => { if (!globalThis.__t) return null; const rt = __t.srv().rt, p = __t.splayer(); if (!p) return null;
  return rt.r32(p + __t.sfield('CBaseEntity', 'm_iHealth')) | 0; })()`;
while (true) {
  await sleep(500);
  // the page's list: tools that stop the replay early (logs/tools/stopat.sh) shorten it there
  const [i, n] = await evaluate('[Module.p2replay.i, Module.p2replay.cmds.length]');
  if (i >= Math.min(n, cmds.length)) break;
  const hp = await evaluate(deathProbe).catch(() => null);
  if (hp !== null && hp <= 0 && i > 0) {
    await run('setpause');
    await evaluate(`(Module.p2replay.cmds.length = Module.p2replay.i, 1)`);
    const at = await evaluate('__t.sorigin().map((x) => Math.round(x)).join(", ")');
    console.log(`PLAYER DIED at command ${i} (web ${at}); replay stopped, game paused`);
    break;
  }
  stuck = i === done ? stuck + 0.5 : 0; done = i;
  if (stuck >= 120) { console.log(`replay stopped advancing at command ${i}`); break; }
}
if (process.env.PROBE_OUT) console.log('PROBE_OUT ' + JSON.stringify(await evaluate(process.env.PROBE_OUT)));
const log = JSON.parse(await evaluate('JSON.stringify(Module.p2replay.log)'));
fs.writeFileSync(file.replace(/\.json$/, '') + '.rawlog.json', JSON.stringify(log)); // [command, tick, origin xyz, angles, velocity xyz, z before]
console.log('started on server tick ' + demo.cmds[0].tickCount + ', skipped ' + (await evaluate('Module.p2replay.skipped || 0')) + ' commands (page late), ' + (await evaluate('Module.p2replay.idleTicks || 0')) + ' ticks without a recorded command, dropped ' + (await evaluate('Module.p2replay.dropped || 0')));
const webMessages = JSON.parse(await evaluate('JSON.stringify(Module.p2move.server.userMessageBytes || [])'));
const webEvents = JSON.parse(await evaluate('JSON.stringify(Module.p2move.server.gameEventLog || [])'));
const names = JSON.parse(await evaluate("(()=>{const m=Module.p2move, rt=m.rt, buf=rt.malloc(256), sz=rt.malloc(4), out={}; for(let t=0;t<100;t++) if(m.userMessageInfo(t,buf,255,sz)) out[t]=rt.cstr(buf); rt.free(buf); rt.free(sz); return JSON.stringify(out)})()"));
await evaluate('(Module.p2replay = null, 1)');
await run('host_framerate 0');

// Desktop player origin at a server tick: the demo's view samples are the player origin (CmdInfo), every other tick; a web row is
// logged as that tick's commands arrive, before the tick runs, so it is compared with the desktop one tick earlier.
const views = demo.views, tickOff = demo.cmds[0].tickCount - demo.cmds[0].tick;
let vi = 0;
const viewAt = (tick) => { while (vi < views.length - 1 && views[vi + 1].tick <= tick) vi++; return views[vi]; };
const rows = [];
let offset = [0, 0, 0], first = null, worst = { d: 0 };
for (const [i, webTick, x, y, z, pitch, yaw] of log) {
  if (i < 1) continue;
  const v = viewAt(webTick - tickOff - 1);
  if (!v) continue;
  const d = Math.hypot(v.origin[0] - x, v.origin[1] - y, v.origin[2] - z);
  const yawDiff = Math.abs(((v.angles[1] - yaw) % 360 + 540) % 360 - 180);
  const row = { i, demoTick: v.tick, webTick, web: [x, y, z], demo: v.origin.map((n) => +n.toFixed(2)), d: +d.toFixed(2), yawDiff: +yawDiff.toFixed(2) };
  rows.push(row);
  if (d > worst.d) worst = row;
  if (!first && (d > tol || yawDiff > 2)) first = row;
}
fs.writeFileSync(file.replace(/\.json$/, '') + '.replay.json', JSON.stringify({ offset, tol, rows }, null, 0));
console.log(`compared ${rows.length} samples by server tick`);
console.log(first ? `FIRST DRIFT at command ${first.i} (demo tick ${first.demoTick}): web ${first.web.join(' ')} vs desktop ${first.demo.join(' ')}, ${first.d} units, yaw off ${first.yawDiff}` : `no drift over ${tol} units`);
console.log(`largest gap ${worst.d} units at command ${worst.i}`);

// User messages (captions, fades, shakes, ...): the desktop's from the demo packets, the web's from the page, both on ticks counted from
// the map's first replayed command. Per message type, in order: same bytes, and how far apart in time.
const demoStart = demo.cmds[0].tick;
const webStart = demoStart + tickOff + pad; // web messages carry server ticks; desktop ones demo ticks (server tick - tickOff)
const desk = (demo.userMessages || []).map((m) => ({ t: m.tick - demoStart, type: m.type, hex: m.hex }));
const web = webMessages.filter((m) => m.tick >= webStart).map((m) => ({ t: m.tick - webStart, type: m.type, hex: m.hex })).filter((m) => m.t <= (desk.length ? desk[desk.length - 1].t + 600 : 1e9));
const types = [...new Set(desk.map((m) => m.type).concat(web.map((m) => m.type)))].sort((a, b) => a - b);
const messageReport = [];
let messageProblems = 0;
for (const type of types) {
  const a = desk.filter((m) => m.type === type), b = web.filter((m) => m.type === type), name = names[type] || '#' + type;
  const rows = [];
  for (let k = 0; k < Math.max(a.length, b.length); k++) {
    const x = a[k], y = b[k];
    rows.push({ desktop: x && { t: x.t, hex: x.hex }, web: y && { t: y.t, hex: y.hex }, same: !!(x && y && x.hex === y.hex), dt: x && y ? y.t - x.t : null });
  }
  const bad = rows.filter((r) => !r.same).length, late = rows.filter((r) => r.same && Math.abs(r.dt) > 30).length;
  messageProblems += bad;
  messageReport.push({ type, name, desktop: a.length, web: b.length, mismatched: bad, moreThanHalfSecondApart: late, rows });
  console.log(`${name}: desktop ${a.length}, web ${b.length}${bad ? `, ${bad} differ` : ', same bytes'}${late ? `, ${late} more than 0.5 s apart` : ''}`);
}
fs.writeFileSync(file.replace(/\.json$/, '') + '.messages.json', JSON.stringify(messageReport, null, 1));

// Game events, same idea: per event name in order, the same keys and how far apart. player_use / player_drop carry the entity the player
// picked up or let go of, so they show whether the web player held the same cubes at the same times.
const deskEv = (demo.events || []).map((e) => ({ t: e.tick - demoStart, name: e.name, keys: e.keys }));
const lastT = deskEv.length ? deskEv[deskEv.length - 1].t + 600 : 1e9;
const webEv = webEvents.filter((e) => e.tick >= webStart).map((e) => ({ t: e.tick - webStart, name: e.name, keys: e.keys })).filter((e) => e.t <= lastT);
const eventReport = [];
let eventProblems = 0;
const sameKeys = (x, y) => Object.keys(x.keys).every((k) => !(k in y.keys) || String(x.keys[k]) === String(y.keys[k]));
for (const name of [...new Set(deskEv.map((e) => e.name).concat(webEv.map((e) => e.name)))].sort()) {
  const a = deskEv.filter((e) => e.name === name), b = webEv.filter((e) => e.name === name), rows = [];
  for (let k = 0; k < Math.max(a.length, b.length); k++) {
    const x = a[k], y = b[k];
    rows.push({ desktop: x, web: y, same: !!(x && y && sameKeys(x, y)), dt: x && y ? y.t - x.t : null });
  }
  const bad = rows.filter((r) => !r.same).length;
  if (/^player_(use|drop)$/.test(name)) eventProblems += bad;
  eventReport.push({ name, desktop: a.length, web: b.length, mismatched: bad, rows });
  console.log(`event ${name}: desktop ${a.length}, web ${b.length}${bad ? `, ${bad} differ` : ', same'}`);
}
const held = (list) => list.filter((e) => /^player_(use|drop)$/.test(e.name)).map((e) => `${e.name === 'player_use' ? 'pick up' : 'drop'} ${e.keys.entity} at ${(e.t / 60).toFixed(1)} s`);
console.log('held objects desktop: ' + (held(deskEv).join(', ') || 'none'));
console.log('held objects web:     ' + (held(webEv).join(', ') || 'none'));
fs.writeFileSync(file.replace(/\.json$/, '') + '.events.json', JSON.stringify(eventReport, null, 1));
process.exit(first || messageProblems || eventProblems ? 1 : 0);
