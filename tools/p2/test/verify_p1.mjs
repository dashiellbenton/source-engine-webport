// Per-map checks for the original Portal (?game=portal), against the headless page that tools/p2/drive/start.sh runs:
//   bash tools/p2/drive/start.sh testchmb_a_00 '&game=portal'   (start.sh's Portal 2 flags are ignored in Portal mode)
//   node tools/p2/test/verify_p1.mjs testchmb_a_00 testchmb_a_01 ...
// Portal runs the fork's own native server, so state comes from the console: the last "Spawn Server: <map>" and `getpos`. For each map:
//   arrive     the map spawned (after the previous map's own exit, from the second map on), no Host_Error or page error since
//   standing   the player stays put for 3 s (no falling through the floor)
//   walk       holding W (real key input) for 1 s moves the player
//   shots      screenshots at spawn and after turning around, in logs/verify_p1/<map>/
//   exit       the player is put inside the map's trigger_changelevel to the next map, which must then load
import fs from 'node:fs';
import path from 'node:path';

const ROOT = new URL('../../../', import.meta.url).pathname;
const MAPS_DIR = '/home/dbenton/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Portal/portal/maps';
const API = 'http://127.0.0.1:8799';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evaluate(code, timeout = 20000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try { const r = await fetch(API + '/eval', { method: 'POST', body: code, signal: ctl.signal }); return JSON.parse(await r.text()); }
  catch (err) { return { error: String(err) }; } finally { clearTimeout(t); }
}
const get = async (p) => { try { return await (await fetch(API + p)).text(); } catch (err) { return ''; } };
const cmd = (c) => evaluate(`(()=>{const f=resolveGlobalSymbol('p2_cmd').sym,p=stringToNewUTF8(${JSON.stringify(c)});f(p);_free(p);return 1})()`);
const consoleLines = async () => { try { return JSON.parse(await get('/console?n=4000')); } catch (e) { return []; } };
// The map the server last spawned, and whether a Host_Error or page error came after it
async function state() {
  const L = await consoleLines();
  let i = -1, map = null;
  for (let k = L.length - 1; k >= 0; k--) { const m = /Spawn Server: ([A-Za-z0-9_]+)/.exec(L[k]); if (m) { i = k; map = m[1]; break; } }
  const errs = i < 0 ? [] : L.slice(i).filter((l) => /Host_Error|^pageerror|Aborted\(/.test(l));
  return { map, errs };
}
// The player's origin from `getpos` ("setpos x y z;setang ..."), the newest answer after asking
async function playerPos() {
  const before = (await consoleLines()).length;
  await cmd('getpos'); await sleep(500);
  const L = await consoleLines();
  for (let k = L.length - 1; k >= Math.max(0, before - 5); k--) {
    const m = /setpos(?:_exact)? (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/.exec(L[k]);
    if (m) return [+m[1], +m[2], +m[3]];
  }
  return null;
}
async function shot(dir, name) { const f = path.join(dir, name + '.png'); await get('/shot?path=' + encodeURIComponent(f)); return path.relative(ROOT, f); }

function readBsp(map) {
  const d = fs.readFileSync(path.join(MAPS_DIR, map + '.bsp'));
  const lump = (i) => [d.readInt32LE(8 + i * 16), d.readInt32LE(12 + i * 16)];
  const [eo, el] = lump(0), text = d.subarray(eo, eo + el).toString('latin1');
  const ents = [];
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) { const e = {}; for (const kv of m[1].matchAll(/"([^"]*)" "([^"]*)"/g)) e[kv[1]] = kv[2]; ents.push(e); }
  const [mo, ml] = lump(14), models = [];
  for (let k = 0; k < ml / 48; k++) { const f = (i) => d.readFloatLE(mo + k * 48 + i * 4); models.push({ mins: [f(0), f(1), f(2)], maxs: [f(3), f(4), f(5)] }); }
  return { ents, models };
}
const worldBox = (bsp, e) => {
  const o = (e.origin || '0 0 0').split(' ').map(Number), m = bsp.models[+String(e.model || '').slice(1)];
  return m ? { mins: m.mins.map((v, k) => v + o[k]), maxs: m.maxs.map((v, k) => v + o[k]) } : { mins: o, maxs: o };
};

async function verify(map, next) {
  const dir = path.join(ROOT, 'logs/verify_p1', map); fs.mkdirSync(dir, { recursive: true });
  const r = { map, checks: {}, shots: [] }, ok = (k, pass, note) => { r.checks[k] = { pass: !!pass, note: note || '' }; };
  let s, p0 = null;
  for (let k = 0; k < 60; k++) { s = await state(); if (s.map === map && (p0 = await playerPos())) break; if (s.errs.length) break; await sleep(2000); }
  ok('arrive', s.map === map && p0 && !s.errs.length, `${s.map} ${s.errs.slice(-1)[0] || ''}`.trim());
  if (!r.checks.arrive.pass) return r;
  await sleep(5000);
  r.shots.push(await shot(dir, '1_spawn'));
  const p1 = await playerPos(); await sleep(3000); const p2 = await playerPos();
  ok('standing', p1 && p2 && Math.abs(p2[2] - p1[2]) < 4, `${JSON.stringify(p1)} -> ${JSON.stringify(p2)}`);
  await get('/key?down=w'); await sleep(1000); await get('/key?up=w'); await sleep(400);
  const p3 = await playerPos(), moved = p2 && p3 ? Math.hypot(p3[0] - p2[0], p3[1] - p2[1]) : 0;
  ok('walk', moved > 20, `moved ${moved.toFixed(0)} units`);
  r.shots.push(await shot(dir, '2_after_walk'));
  if (!next) { ok('exit', true, 'last map of the list: not checked'); return r; }
  const bsp = readBsp(map), trig = bsp.ents.find((e) => e.classname === 'trigger_changelevel' && (e.map || '').toLowerCase() === next);
  if (!trig) { ok('exit', false, `no trigger_changelevel to ${next}`); return r; }
  // Most exits are elevators: the trigger has "no touch" (spawnflags 2) and the elevator's logic fires its ChangeLevel input. Stand in
  // the landmark's trigger_transition volume (the elevator car, so the player is carried over) and fire it the same way.
  const zone = bsp.ents.find((e) => e.classname === 'trigger_transition' && e.targetname === trig.landmark);
  // The landmark sits on the departure car's floor; the volume can span the whole shaft, so its own box says little about where to stand
  const mark = bsp.ents.find((e) => e.classname === 'info_landmark' && e.targetname === trig.landmark);
  // A touch trigger (testchmb_a_15's incinerator, escape_01) fires when the player is inside it: its own box, feet near the bottom
  const touch = !(+trig.spawnflags & 2), b = worldBox(bsp, trig);
  const at = touch || !mark ? [(b.mins[0] + b.maxs[0]) / 2, (b.mins[1] + b.maxs[1]) / 2, b.mins[2] + 8]
    : mark.origin.split(' ').map(Number).map((v, k) => (k === 2 ? v + 8 : v));
  await cmd(`setpos ${at.map((v) => v.toFixed(0)).join(' ')}`); await sleep(1500);
  if (+trig.spawnflags & 2) { if (trig.targetname) await cmd(`ent_fire ${trig.targetname} ChangeLevel`); }
  else if (trig.targetname) await cmd(`ent_fire ${trig.targetname} enable`);
  r.shots.push(await shot(dir, '3_exit'));
  let arrived = false;
  for (let k = 0; k < 45; k++) { await sleep(2000); s = await state(); if (s.map === next) { arrived = true; break; } }
  ok('exit', arrived, arrived ? `changed to ${next}` : `still on ${s.map} after 90 s (trigger at ${at.map((v) => v.toFixed(0)).join(' ')})`);
  return r;
}

const maps = process.argv.slice(2);
if (!maps.length) { console.log('usage: node tools/p2/test/verify_p1.mjs map1 map2 ...'); process.exit(2); }
const results = [];
for (let i = 0; i < maps.length; i++) {
  const r = await verify(maps[i], maps[i + 1]);
  results.push(r);
  console.log(`${r.map}: ` + Object.entries(r.checks).map(([k, v]) => `${v.pass ? 'ok' : 'FAIL'} ${k}${v.pass ? '' : ' (' + v.note + ')'}`).join(', '));
  if (!r.checks.arrive.pass && maps[i + 1]) { await cmd('map ' + maps[i + 1]); await sleep(8000); continue; }
  if (r.checks.exit && !r.checks.exit.pass && maps[i + 1]) { await cmd('changelevel ' + maps[i + 1]); await sleep(8000); }
}
const out = path.join(ROOT, 'logs/verify_p1', maps[0] + '_to_' + maps[maps.length - 1] + '.json');
fs.writeFileSync(out, JSON.stringify(results, null, 1));
console.log('results: ' + path.relative(ROOT, out));
process.exit(results.every((r) => Object.values(r.checks).every((c) => c.pass)) ? 0 : 1);
