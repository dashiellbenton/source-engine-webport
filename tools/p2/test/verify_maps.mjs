// Per-map checks for one chapter at a time, against the headless page that tools/p2/drive/start.sh runs (control on 127.0.0.1:8799).
//   node tools/p2/test/verify_maps.mjs sp_a1_intro2 sp_a1_intro3 ...
// The page must already be on the first map. For each map:
//   arrive     the map is running (after the previous map's own exit, from the second map on) and the page reported no errors
//   standing   the player stays put for 3 s after spawning (no falling through the floor)
//   walk       holding W (real key input) for 1 s moves the player
//   shots      screenshots at spawn and after turning around, in logs/verify/<map>/, for a person to look at
//   exit       the map's own departure elevator takes the player to the next map: the player is moved onto the elevator's approach
//              trigger (the doors open) and then onto its floor trigger (doors close, the transition script runs changelevel). The
//              puzzles themselves are not solved, so this checks the map's start and end, not its middle.
// Results go to logs/verify/<chapter>.json and are printed; exit code 1 if any check failed.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = new URL('../../../', import.meta.url).pathname;
const MAPS_DIR = '/home/dbenton/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Portal 2/portal2/maps';
const API = 'http://127.0.0.1:8799';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evaluate(code, timeout = 20000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try { const r = await fetch(API + '/eval', { method: 'POST', body: code, signal: ctl.signal }); return JSON.parse(await r.text()); }
  catch (err) { return { error: String(err) }; } finally { clearTimeout(t); }
}
const get = async (p) => { try { return await (await fetch(API + p)).text(); } catch (err) { return ''; } };
const cmd = (c) => evaluate(`(()=>{const f=resolveGlobalSymbol('p2_cmd').sym,p=stringToNewUTF8(${JSON.stringify(c)});f(p);_free(p);return 1})()`);
const state = () => evaluate("JSON.stringify({map: Module.p2move.server.map, act: !!Module.p2move.server.activated, lvl: Module.p2move.server.level, err: (Module.p2move.server.levelError||'').slice(0,300)})").then((s) => { try { return JSON.parse(s); } catch (e) { return { error: String(s) }; } });
// The player's origin on the server, through the page helpers (tools/p2/test/run.mjs's __t, installed by tools/p2/drive/start.sh). A fixed
// address of the old build's player list read here before, so after the move to the Dec 9 build every check saw the spawn point.
const playerPos = () => evaluate("(()=>{try{return __t.sorigin().map(v=>+v.toFixed(1));}catch(e){return null;}})()").then((s) => { try { return JSON.parse(s); } catch (e) { return s; } });
const pageErrors = async () => { try { return JSON.parse(await get('/console?n=4000')).filter((l) => l.startsWith('pageerror') || l.includes('Aborted(')); } catch (e) { return []; } };

// The BSP's entities and brush model bounds
function readBsp(map) {
  const d = fs.readFileSync(path.join(MAPS_DIR, map + '.bsp'));
  const lump = (i) => [d.readInt32LE(8 + i * 16), d.readInt32LE(12 + i * 16)];
  const [eo, el] = lump(0), text = d.subarray(eo, eo + el).toString('latin1');
  const ents = [];
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) {
    const e = {}, outputs = [];
    for (const kv of m[1].matchAll(/"([^"]*)" "([^"]*)"/g)) { if (/^On[A-Z]/.test(kv[1])) outputs.push(kv[1] + ' ' + kv[2]); else e[kv[1]] = kv[2]; }
    e.outputs = outputs; ents.push(e);
  }
  const [mo, ml] = lump(14), models = [];
  for (let k = 0; k < ml / 48; k++) { const f = (i) => d.readFloatLE(mo + k * 48 + i * 4); models.push({ mins: [f(0), f(1), f(2)], maxs: [f(3), f(4), f(5)] }); }
  return { ents, models };
}
// World bounds of a brush entity: a brush model is stored relative to its entity's origin (an entity without an origin key sits at 0)
const worldBox = (bsp, e) => {
  const o = (e.origin || '0 0 0').split(' ').map(Number), m = bsp.models[+String(e.model || '').slice(1)];
  if (!m) return { mins: o, maxs: o };
  return { mins: m.mins.map((v, k) => v + o[k]), maxs: m.maxs.map((v, k) => v + o[k]) };
};
const center = (bsp, e) => { const b = worldBox(bsp, e); return [0, 1, 2].map((k) => (b.mins[k] + b.maxs[k]) / 2); };
function exitTriggers(bsp) {
  // the departure elevator's: maps with both elevators have an arrival_elevator-... one too, and it came first in sp_a1_intro6
  const doors = bsp.ents.filter((e) => e.classname === 'trigger_once' && /source_elevator_door_open_trigger$/.test(e.targetname || ''));
  const approach = doors.find((e) => !/^arrival_elevator/.test(e.targetname)) || (doors.length === 1 ? doors[0] : null);
  // the departure elevator's floor; maps without one (sp_a1_intro7, sp_a1_wakeup) end in a trigger that starts the transition relay or
  // calls the transition script itself
  const floor = bsp.ents.find((e) => e.classname === 'trigger_once' && e.outputs.some((o) => /^OnTrigger \S*departure_elevator-close/.test(o)))
    || bsp.ents.find((e) => /^trigger_(once|multiple)$/.test(e.classname) && e.outputs.some((o) => /@transition_from_map\x1bTrigger|@transition_from_mapTrigger/.test(o)))
    || bsp.ents.find((e) => e.classname === 'trigger_once' && e.targetname === 'transition_trigger')
    // sp_a2_bts3, bts4: an unnamed trigger at the end of the map runs the transition script
    || bsp.ents.find((e) => /^trigger_(once|multiple)$/.test(e.classname) && e.outputs.some((o) => /^On(StartTouch|Trigger) @transition_script\x1bRunScriptCode\x1bTransitionFromMap\(\)/.test(o)));
  // the approach trigger's bottom: at its center height the player was stuck in the air (sp_a1_intro6's is 100 units tall)
  const low = (b) => [(b.mins[0] + b.maxs[0]) / 2, (b.mins[1] + b.maxs[1]) / 2, b.mins[2] + 4];
  return { approach: approach && low(worldBox(bsp, approach)), floor: floor && { at: center(bsp, floor), box: worldBox(bsp, floor) } };
}
async function moveTo(p, pitch = 0, yaw = 0) {
  await cmd(`setpos ${p[0]} ${p[1]} ${p[2]}`); await sleep(400); await cmd(`lifted_setang ${pitch} ${yaw} 0`); await sleep(600);
}
async function shot(dir, name) { const f = path.join(dir, name + '.png'); await get('/shot?path=' + encodeURIComponent(f)); return path.relative(ROOT, f); }

async function verify(map, next, first) {
  const dir = path.join(ROOT, 'logs/verify', map); fs.mkdirSync(dir, { recursive: true });
  const r = { map, checks: {}, shots: [] }, ok = (k, pass, note) => { r.checks[k] = { pass: !!pass, note: note || '' }; };
  // arrive
  let s; for (let k = 0; k < 60; k++) { s = await state(); if ((s.map === map && s.act) || s.lvl === 'failed') break; await sleep(2000); }
  const errs = await pageErrors();
  ok('arrive', s.map === map && s.act && !s.err && !errs.length, `${s.map}/${s.act}/${s.lvl} ${s.err || ''} ${errs.slice(-1)[0] || ''}`.trim());
  if (!r.checks.arrive.pass) return r;
  await sleep(6000);
  r.shots.push(await shot(dir, '1_spawn'));
  // standing
  const p0 = await playerPos(); await sleep(3000); const p1 = await playerPos();
  ok('standing', p0 && p1 && Math.abs(p1[2] - p0[2]) < 4, `${JSON.stringify(p0)} -> ${JSON.stringify(p1)}`);
  // walk (real key input)
  await get('/key?down=w'); await sleep(1000); await get('/key?up=w'); await sleep(400);
  const p2 = await playerPos(), moved = p1 && p2 ? Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) : 0;
  ok('walk', moved > 20, `moved ${moved.toFixed(0)} units`);
  r.shots.push(await shot(dir, '2_after_walk'));
  // look around: the client's view yaw + 180
  const view = await evaluate('JSON.stringify(__t.cview())').then((v) => { try { return JSON.parse(v); } catch (e) { return null; } });
  if (view) { await cmd(`lifted_setang 0 ${(view.angles[1] + 180) % 360} 0`); await sleep(1500); r.shots.push(await shot(dir, '3_turned')); }
  // exit
  if (!next) { ok('exit', true, 'last map of the list: not checked'); return r; }
  const ex = exitTriggers(readBsp(map));
  if (!ex.floor) { ok('exit', false, 'no departure elevator floor trigger found in the map'); return r; }
  if (ex.approach) { await moveTo(ex.approach); await sleep(4000); }
  // Walk in from the approach (real key input), as a player does. Dropped in with setpos at the floor trigger's map position, the player
  // ended up inside the car's roof: the car leaves its map position before the door opens (sp_a1_intro6's goes 40 units down), and once
  // pushers see the player (partition list 1024) the car is blocked by a player inside it and never leaves. Maps without an approach
  // trigger, or where the walk doesn't get there, still drop the player just under the trigger's top.
  const stand = [ex.floor.at[0], ex.floor.at[1], ex.floor.box.maxs[2] - 2];
  let walked = false;
  if (ex.approach) {
    for (let k = 0; k < 40 && !walked; k++) {
      const p = await playerPos(); if (!p) break;
      const dx = stand[0] - p[0], dy = stand[1] - p[1]; if (process.env.VERIFY_DEBUG) console.error("walk", k, JSON.stringify(p), stand.map(Math.round));
      if (Math.hypot(dx, dy) < 12) { walked = true; break; }
      await cmd(`lifted_setang 0 ${(Math.atan2(dy, dx) * 180 / Math.PI).toFixed(1)} 0`);
      await get('/key?down=w'); await sleep(250); await get('/key?up=w');
    }
    await sleep(500);
  }
  if (!walked) await moveTo(stand);
  r.shots.push(await shot(dir, '4_elevator'));
  let arrived = false;
  for (let k = 0; k < 45; k++) { await sleep(2000); s = await state(); if (s.map === next) { arrived = true; break; } if (k === 10) r.shots.push(await shot(dir, '5_elevator_ride')); }
  ok('exit', arrived, (walked ? 'walked in; ' : 'placed; ') + (arrived ? `changed to ${next}` : `still on ${s.map} after 90 s (elevator at ${stand.map((x) => x.toFixed(0)).join(' ')})`));
  return r;
}

const maps = process.argv.slice(2);
if (!maps.length) { console.log('usage: node tools/p2/test/verify_maps.mjs map1 map2 ...'); process.exit(2); }
const results = [];
for (let i = 0; i < maps.length; i++) {
  const r = await verify(maps[i], maps[i + 1], i === 0);
  results.push(r);
  const line = Object.entries(r.checks).map(([k, v]) => `${v.pass ? 'ok' : 'FAIL'} ${k}${v.pass ? '' : ' (' + v.note + ')'}`).join(', ');
  console.log(`${r.map}: ${line}`);
  if (!r.checks.arrive || !r.checks.arrive.pass) break;
  if (r.checks.exit && !r.checks.exit.pass && maps[i + 1]) { // go on with the next map anyway, loaded directly
    await cmd('changelevel ' + maps[i + 1]); await sleep(8000);
  }
}
const out = path.join(ROOT, 'logs/verify', (maps[0] || 'run') + '_to_' + maps[maps.length - 1] + '.json');
fs.writeFileSync(out, JSON.stringify(results, null, 1));
console.log('results: ' + path.relative(ROOT, out));
process.exit(results.every((r) => Object.values(r.checks).every((c) => c.pass)) ? 0 : 1);
