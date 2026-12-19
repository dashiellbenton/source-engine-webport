// Gameplay tests for the Portal 2 page: loads sp_a1_intro1 once in headless Chromium and checks what a player would see and do, from the
// game's own state (server and client entities, HUD objects, messages, frame times), driving it with real keyboard, mouse and wheel input.
// Each test states the behaviour it expects; none of them looks at how the port implements it.
//   node tools/p2/test/run.mjs                 all tests (needs webtest/serve.js on :8766)
//   node tools/p2/test/run.mjs caption jump    tests whose names contain any of the words
//   HEADLESS_PLAIN=1 ...                       without GPU flags (software WebGL: the fps test is skipped)
// Exit code 1 when a test fails. Results also go to logs/tests.json.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || new URL('../node_modules/playwright-core', import.meta.url).pathname);

const ROOT = new URL('../../../', import.meta.url).pathname;
const URL_ = process.env.TEST_URL || 'http://localhost:8766/hl2_launcher.html?map=sp_a1_intro1&server&client&clientframe&clientview&cmd=sv_cheats%201';
const only = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`,
  headless: true,
  args: ['--headless=new'].concat(process.env.HEADLESS_PLAIN ? [] : ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu-rasterization'],
    ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']),
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleLog = [], pageErrors = [];
page.on('console', (m) => { consoleLog.push(m.text()); if (consoleLog.length > 5000) consoleLog.shift(); });
page.on('pageerror', (e) => pageErrors.push(String(e.stack || e.message).slice(0, 400)));

// Page-side helpers, installed once the page's modules exist. Addresses are this install's server.so / client.so; entity fields are found
// by name through the binaries' own datamaps (recon/*_meta.json give where each class's datamap is).
const serverMaps = Object.fromEntries(require(ROOT + 'recon/server_meta.json').datamaps.map((d) => [d.class, d.addr]));
const clientMaps = Object.fromEntries(require(ROOT + 'recon/client_meta.json').datamaps.map((d) => [d.class, d.addr]));
const helpers = `(() => {
  const T = globalThis.__t = globalThis.__t || {};
  T.serverMaps = ${JSON.stringify(serverMaps)}; T.clientMaps = ${JSON.stringify(clientMaps)};
  T.srv = () => Module.p2move; T.cli = () => Module.p2client;
  T.sbase = () => T.srv().lo >>> 0; T.cbase = () => (T.cli().report.lo >>> 0) - 0x682030;
  // datamap_t: fields, count, class name, base map; typedescription_t is 64 bytes: name +4, offset +8, embedded datamap +32
  T.field = (rt, base, maps, cls, path) => {
    let map = base + maps[cls], off = 0;
    for (const part of path.split('.')) {
      let found = null;
      for (let m = map; m && !found; m = rt.r32(m + 12) >>> 0) {
        const desc = rt.r32(m) >>> 0, n = rt.r32(m + 4);
        for (let k = 0; k < n; k++) { const e = desc + k * 64; if (rt.cstr(rt.r32(e + 4) >>> 0) === part) { found = e; break; } }
      }
      if (!found) throw new Error('no field ' + cls + '.' + path);
      off += rt.r32(found + 8); map = rt.r32(found + 32) >>> 0;
    }
    return off;
  };
  T.sfield = (cls, path) => T.field(T.srv().rt, T.sbase(), T.serverMaps, cls, path);
  T.cfield = (cls, path) => T.field(T.cli().rt, T.cbase(), T.clientMaps, cls, path);
  T.vec = (rt, p) => [0, 4, 8].map((o) => rt.dv.getFloat32(p + o, true));
  // Server entities: the entity list at server.so 0x11b0d9c, 24-byte entries, entity pointer at +4
  T.sents = () => { const rt = T.srv().rt, L = rt.r32(T.sbase() + 0x11b0d9c) >>> 0, out = [], cn = T.sfield('CBaseEntity', 'm_iClassname'), nm = T.sfield('CBaseEntity', 'm_iName');
    for (let i = 0; i < 8192; i++) { const e = rt.r32(L + i * 24 + 4) >>> 0; if (e) out.push({ i, e, cls: rt.cstr(rt.r32(e + cn) >>> 0), name: rt.cstr(rt.r32(e + nm) >>> 0) }); }
    return out; };
  T.splayer = () => { const rt = T.srv().rt, g = rt.r32(T.sbase() + 0x129801c), ed = rt.r32(g + 0x58); return rt.r32(ed + 16 + 12) >>> 0; };
  T.sorigin = () => T.vec(T.srv().rt, T.splayer() + T.sfield('CBaseEntity', 'm_vecAbsOrigin'));
  T.sangles = () => T.vec(T.srv().rt, T.splayer() + T.sfield('CBasePlayer', 'pl.v_angle'));
  T.scurtime = () => { const rt = T.srv().rt, g = rt.r32(T.sbase() + 0x129801c); return rt.dv.getFloat32(g + 12, true); };
  // Client: the local player is entity 1 of client.so's entity list (0x18aa594); its origin as the client renders it
  T.cplayer = () => { const rt = T.cli().rt, L = rt.r32(T.cbase() + 0x18aa594) >>> 0; return rt.r32(L + 4 + 1 * 16) >>> 0; }; // CEntInfo: entity pointer at +4 of each 16-byte entry
  T.corigin = () => T.vec(T.cli().rt, T.cplayer() + T.cfield('C_BaseEntity', 'm_vecAbsOrigin'));
  // The view the player saw last frame: the client's first Push3DView to the screen that frame (client_lift.js records it): origin, angles, fov
  T.cview = () => { const v = T.cli().report.mainView || [0, 0, 0, 0, 0, 0, 0]; return { origin: v.slice(0, 3), angles: v.slice(3, 6), fov: v[6] }; };
  T.ccvar = (n) => { const rt = T.cli().rt, v = rt.cvars.get(n); return v ? rt.cstr(rt.r32(v + 36) >>> 0) : null; };
  T.scvar = (n) => { const rt = T.srv().rt, v = rt.cvars.get(n); return v ? rt.cstr(rt.r32(v + 36) >>> 0) : null; };
  T.cmd = (c) => { const f = resolveGlobalSymbol('p2_cmd').sym, p = stringToNewUTF8(c); f(p); _free(p); };
  // The lifted client's HUD close caption element (CHudCloseCaption, found through the HUD by name) and its visible lines (CUtlVector at +0x1cc, count +0x1d8)
  T.captionLines = () => { const c = T.cli(), rt = c.rt, b = T.cbase(); const hud = rt.call(b + 0xb18840, -1) >>> 0, el = rt.call(b + 0xb194d0, hud, b + 0x120edec) >>> 0; return el ? rt.r32(el + 0x1d8) : -1; };
  T.clientErrors = () => (T.cli().report.clientErrors || []).concat(T.cli().report.panelErrors || []);
  return 'ok';
})()`;

async function ev(fn, arg) { return page.evaluate(fn, arg); }
const state = (expr) => page.evaluate(`(() => { const T = globalThis.__t; return ${expr}; })()`);

const results = [];
const tests = [];
const test = (name, fn, opts = {}) => tests.push({ name, fn, opts });
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const angDiff = (a, b) => { let d = ((a - b) % 360 + 540) % 360 - 180; return Math.abs(d); };
const waitFor = async (expr, ms, step = 100) => { const end = Date.now() + ms; for (;;) { const v = await state(expr); if (v) return v; if (Date.now() > end) return v; await sleep(step); } };

// A screenshot's luminance: mean and spread over the game's area (below the page's controls). PNG decoded here: 8-bit RGB(A), all filters.
async function screenLuma() {
  const png = await page.screenshot({ clip: { x: 0, y: 60, width: 1280, height: 720 } });
  let p = 8, w = 0, h = 0, ch = 0; const idat = [];
  while (p < png.length) { const n = png.readUInt32BE(p), t = png.toString('ascii', p + 4, p + 8), d = png.subarray(p + 8, p + 8 + n);
    if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ch = d[9] === 6 ? 4 : 3; } if (t === 'IDAT') idat.push(d); p += 12 + n; }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * ch, img = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) { const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = img.subarray(y * stride, (y + 1) * stride), up = y ? img.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) { const a = x >= ch ? row[x - ch] : 0, b = up[x], c = x >= ch ? up[x - ch] : 0; let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1; else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      row[x] = v & 255; } }
  let sum = 0, sq = 0, n = 0;
  for (let i = 0; i < img.length; i += ch * 7) { const l = 0.3 * img[i] + 0.59 * img[i + 1] + 0.11 * img[i + 2]; sum += l; sq += l * l; n++; }
  const mean = sum / n; return { mean, spread: Math.sqrt(sq / n - mean * mean) };
}

// ---- tests ----

// Runs first: the map's logic_auto turns camera_intro (a point_viewcontrol parented to the intro animation) on at spawn, for about 12 s
test('the intro camera holds the view while it plays', async () => {
  const cam = "T.sents().find((e) => e.name === 'camera_intro')";
  assert(await state(`!!${cam}`), 'no camera_intro on the server');
  if (await state('T.scurtime()') > 9) { await state("(T.cmd('ent_fire relay_intro_camera trigger'), 0)"); await sleep(1500); } // late start: replay it
  const camAngles = `T.vec(T.srv().rt, ${cam}.e + T.sfield('CBaseEntity', 'm_angAbsRotation'))`;
  await page.mouse.click(640, 400); // focus and pointer lock, as a player would
  const views = [];
  for (let k = 0; k < 6; k++) {
    await page.mouse.move(640, 400); await page.mouse.move(640 + 200 * (k % 2 ? -1 : 1), 300, { steps: 6 });
    await sleep(200);
    views.push(await state(`({ t: T.scurtime(), view: T.cview(), cam: ${camAngles} })`));
  }
  // The camera moves along its animation and the client draws it slightly behind the server, so allow a few degrees; a 200 px mouse move
  // turns a free view about 20
  for (const v of views) {
    if (v.t > 11.5) break;
    const off = Math.max(angDiff(v.view.angles[0], v.cam[0]), angDiff(v.view.angles[1], v.cam[1]));
    assert(off < 6, `at ${v.t.toFixed(1)} s the rendered view ${JSON.stringify(v.view.angles.map((x) => +x.toFixed(1)))} is off the camera's ${JSON.stringify(v.cam.map((x) => +x.toFixed(1)))} by ${off.toFixed(1)} degrees`);
  }
});

test('after the intro camera, the view starts where the camera left it', async () => {
  await waitFor('T.scurtime() > 13.5', 15000);
  await sleep(500);
  const v = await state('T.cview()'), a = await state('T.sangles()');
  assert(angDiff(v.angles[1], a[1]) < 2 && angDiff(v.angles[0], a[0]) < 2, `rendered view ${JSON.stringify(v.angles)} vs the server's eye angles ${JSON.stringify(a)}`);
});

test('the game asks for the pointer lock once, not every frame', async () => {
  // The engine sets its cursor state every frame; asking the browser for the lock each time made it refuse ("Too many pointer lock
  // requests in a short window of time") and log an error per frame
  await ev(() => { const el = document.getElementById('canvas'), orig = el.requestPointerLock; globalThis.__lockCalls = 0; el.requestPointerLock = function () { globalThis.__lockCalls++; return orig.apply(this, arguments); }; });
  await page.mouse.click(640, 400);
  await sleep(3000);
  const calls = await ev(() => globalThis.__lockCalls), refused = consoleLog.filter((l) => /Too many pointer lock/.test(l)).length;
  const locked = await ev(() => !!document.pointerLockElement);
  assert(calls <= 2, `${calls} pointer lock requests in 3 s`);
  assert(refused === 0, `${refused} "too many pointer lock requests" errors`);
  assert(locked, 'no pointer lock after clicking the game');
});

test('level loads and both lifted libraries run', async () => {
  // The game is on screen: not a black (or blank) page. The bedroom is mid-grey with plenty of detail.
  const luma = await screenLuma();
  assert(luma.mean > 25 && luma.spread > 15, `screen luminance mean ${luma.mean.toFixed(1)}, spread ${luma.spread.toFixed(1)}: the game isn't showing`);
  assert(pageErrors.length === 0, 'page errors: ' + pageErrors.join(' | '));
  const ents = await state('T.sents().length');
  assert(ents > 300, `server has ${ents} entities; sp_a1_intro1 spawns well over 300`);
  const scenes = await state("T.sents().filter((e) => e.cls === 'logic_choreographed_scene').length");
  assert(scenes > 10, `${scenes} choreographed scenes on the server`);
  const errs = await state('T.clientErrors()');
  assert(errs.length === 0, 'client errors: ' + errs.join(' | '));
  const t0 = await state('T.scurtime()'); await sleep(1000); const t1 = await state('T.scurtime()');
  assert(t1 - t0 > 0.7 && t1 - t0 < 1.5, `server clock advanced ${(t1 - t0).toFixed(2)} s in 1 s of real time`);
});

test('frame rate is at least 30 fps', async () => {
  const fps = await ev(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 5000) requestAnimationFrame(f); else res(n * 1000 / (performance.now() - t0)); }; requestAnimationFrame(f); }));
  const frames0 = await state('T.cli().report.clientCalls[11] || 0'); await sleep(3000); const frames1 = await state('T.cli().report.clientCalls[11] || 0');
  const gameFps = (frames1 - frames0) / 3;
  assert(gameFps >= 30, `game frames (HudUpdate calls) ${gameFps.toFixed(1)}/s, page ${fps.toFixed(1)}/s`);
}, { skipPlain: true });

test('console variables reach the lifted client and server', async () => {
  const c0 = await state("T.ccvar('cc_linger_time')"), s0 = await state("T.scvar('sv_gravity')");
  assert(c0 !== null && s0 !== null, 'cc_linger_time (client) and sv_gravity (server) are registered');
  await state("(T.cmd('cc_linger_time 2.5'), T.cmd('sv_gravity 512'), 0)");
  await sleep(300);
  const c1 = await state("T.ccvar('cc_linger_time')"), s1 = await state("T.scvar('sv_gravity')");
  await state(`(T.cmd('cc_linger_time ${c0}'), T.cmd('sv_gravity ${s0}'), 0)`);
  assert(parseFloat(c1) === 2.5, `client cc_linger_time is "${c1}" after setting 2.5`);
  assert(parseFloat(s1) === 512, `server sv_gravity is "${s1}" after setting 512`);
});

test('a scene line plays as speech and shows its caption', async () => {
  // Captions are on in the player's config (closecaption 1), which the page runs once the client is up
  const cc = await waitFor("T.ccvar('closecaption') === '1'", 15000);
  assert(cc, `closecaption is "${await state("T.ccvar('closecaption')")}" 15 s after loading`);
  // Wait for the intro's own lines to leave the screen, so the line seen next is this scene's
  const clear = await waitFor('T.captionLines() === 0', 40000, 250);
  assert(clear, 'caption lines never cleared: ' + await state('T.captionLines()'));
  await state('(globalThis.__soundLog = [], 0)');
  const before = await state('(T.srv().server.userMessageNames || {}).CloseCaption || 0');
  // The announcer's art line (a master caption: it sends its own CloseCaption, where a combined line's slaves don't)
  await state("(T.cmd('ent_fire this_is_art_vcd start'), 0)");
  const shown = await waitFor('T.captionLines() > 0', 6000);
  const after = await state('(T.srv().server.userMessageNames || {}).CloseCaption || 0');
  const speech = await state("globalThis.__soundLog.filter((s) => s[0] === 's' && (s[1] === 5 || s[1] === 6) && /^vo\\//.test(s[2]))");
  assert(speech.length > 0, 'the server emitted no vo/ speech sound');
  assert(speech.every((s) => s[3] !== 0), 'speech EmitSound returned guid 0: ' + JSON.stringify(speech));
  assert(after > before, 'the server sent no CloseCaption message for the line; speech ' + JSON.stringify(speech));
  assert(shown > 0, 'the client HUD showed no caption line within 6 s');
});

test('walking forward moves the player smoothly', async () => {
  await state("(T.cmd('noclip 0'), 0)");
  await page.mouse.click(640, 400);
  // Walk one second in each of four directions (turned on the server and in the client's input) and keep the longest walk: the room's
  // walls stop some of them. The rendered view is recorded every browser frame while walking.
  let best = { moved: 0 };
  for (const yaw of [0, 90, 180, 270]) {
    await state(`(T.cmd('setang 0 ${yaw} 0'), T.cmd('lifted_setang 0 ${yaw} 0'), 0)`);
    await sleep(300);
    const p0 = await state('T.sorigin()');
    await ev(() => { const T = globalThis.__t, me = { s: [], last: null, t0: performance.now() }; globalThis.__walk = me; const f = () => { if (globalThis.__walk !== me) return; const o = T.cview().origin; if (me.last) me.s.push([performance.now() - me.t0, Math.hypot(o[0] - me.last[0], o[1] - me.last[1])]); me.last = o; if (performance.now() - me.t0 < 1000) requestAnimationFrame(f); }; requestAnimationFrame(f); });
    await page.keyboard.down('w');
    await sleep(1000);
    await page.keyboard.up('w');
    await sleep(400);
    const p1 = await state('T.sorigin()'), moved = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    // frames between 0.3 s (up to speed) and the first stop (a wall), or the end
    const steps = await ev(() => globalThis.__walk.s);
    let run = steps.filter((x) => x[0] > 300);
    const stop = run.findIndex((x, k) => k > 3 && run.slice(k, k + 6).every((y) => y[1] < 0.01));
    if (stop > 0) run = run.slice(0, stop);
    if (moved > best.moved) best = { yaw, moved, frames: run.length, still: run.filter((x) => x[1] < 0.01).length };
  }
  // Portal 2 walks at 175 units/s after a short acceleration. At 60 fps the view should move on nearly every frame: a player simulated on
  // alternate ticks, or snapshots every other frame, leave half the frames still
  assert(best.moved > 120, `longest 1 s walk covered ${best.moved.toFixed(1)} units (yaw ${best.yaw})`);
  assert(best.frames >= 10, `only ${best.frames} walking frames to judge`);
  assert(best.still <= best.frames * 0.15, `rendered view stood still on ${best.still} of ${best.frames} frames while walking`);
});

test('moving the mouse alone does not move the player', async () => {
  // The fork's (HL2) client ends each user command with a ground-contact bit; read one bit off, the following commands in a packet carried
  // view angles in forwardmove, so turning walked the player and walls made it jitter
  await state("(T.cmd('noclip 0'), T.cmd('setpos -8709 1690 40'), 0)");
  await sleep(1200);
  await page.mouse.click(640, 400);
  const p0 = await state('T.sorigin()');
  for (let k = 0; k < 6; k++) { await page.mouse.move(640, 400); await page.mouse.move(640 + (k % 2 ? -250 : 250), 400 + (k % 3 - 1) * 120, { steps: 8 }); }
  await sleep(600);
  const p1 = await state('T.sorigin()');
  assert(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 1, `player moved ${Math.hypot(p1[0] - p0[0], p1[1] - p0[1]).toFixed(1)} units from mouse movement alone: ${JSON.stringify(p0)} -> ${JSON.stringify(p1)}`);
});

test('an instructor hint reaches the client', async () => {
  // env_instructor_hint sends instructor_server_hint_create as a game event; the client's game instructor shows it ("LOOK UP" in the intro)
  const before = await state("(T.cli().report.gameEventNames || {}).instructor_server_hint_create || 0");
  await state("(T.cmd('ent_fire hint_press_to_crouch showhint'), 0)");
  const got = await waitFor(`((T.cli().report.gameEventNames || {}).instructor_server_hint_create || 0) > ${before}`, 3000);
  await state("(T.cmd('ent_fire hint_press_to_crouch endhint'), 0)");
  assert(got, 'no instructor_server_hint_create event reached the client: ' + JSON.stringify(await state('T.cli().report.gameEventNames')));
});

test('models drawn one at a time reach the screen (Wheatley)', async () => {
  // NPCs, flexed and translucent models go through IVModelRender DrawModelSetup/DrawModelExecute, not the batched arrays; drawing
  // Wheatley's own entity directly must reach the studio renderer
  const drawn = await state(`(() => { const cl = T.cli().rt, b = T.cbase(), L = cl.r32(b + 0x18aa594) >>> 0, e = T.sents().find((x) => x.name === '@sphere');
    const ce = cl.r32(L + 4 + e.i * 16) >>> 0, mr = Module.wasmTable.get(T.cli().natives.modelRender), a = cl.malloc(8), n0 = mr(-26, a), inst = cl.malloc(4); cl.u8[inst] = 255;
    const r = cl.method(ce + 4, 9, 1, inst); return [r, mr(-26, a) - n0]; })()`);
  assert(drawn[0] && drawn[1] === 1, `Wheatley's DrawModel returned ${drawn[0]} and drew ${drawn[1]} models`);
});

test('jumping lifts the player and lands without errors', async () => {
  await state("(T.cmd('noclip 0'), 0)");
  await sleep(500);
  const z0 = (await state('T.sorigin()'))[2];
  await page.keyboard.down(' '); await sleep(80); await page.keyboard.up(' ');
  let peak = z0;
  for (let k = 0; k < 20; k++) { await sleep(50); peak = Math.max(peak, (await state('T.sorigin()'))[2]); }
  await sleep(800);
  const z1 = (await state('T.sorigin()'))[2];
  assert(peak - z0 > 20, `jump peaked ${(peak - z0).toFixed(1)} units above the start`);
  assert(Math.abs(z1 - z0) < 2, `player ended ${(z1 - z0).toFixed(1)} units from the start height`);
  const errs = await state('T.clientErrors()');
  assert(errs.length === 0 && pageErrors.length === 0, 'errors: ' + errs.concat(pageErrors).join(' | '));
});

test('mouse movement turns the view', async () => {
  const v0 = await state('T.cview()'), a0 = await state('T.sangles()');
  await page.mouse.move(640, 400); await page.mouse.move(840, 400, { steps: 10 });
  await sleep(500);
  const v1 = await state('T.cview()'), a1 = await state('T.sangles()');
  assert(angDiff(v0.angles[1], v1.angles[1]) > 3, `rendered yaw changed ${angDiff(v0.angles[1], v1.angles[1]).toFixed(2)} degrees for a 200 px mouse move`);
  // The server aims (portals, use) with the angles it gets in user commands
  assert(angDiff(a0[1], a1[1]) > 3, `server eye yaw changed ${angDiff(a0[1], a1[1]).toFixed(2)} degrees (rendered ${angDiff(v0.angles[1], v1.angles[1]).toFixed(2)})`);
});

test('scrolling up zooms in, down zooms out', async () => {
  // Portal 2 binds the wheel to +zoom / -zoom (MWHEELUP / MWHEELDOWN): zoomed in, the player's FOV is narrower
  const fov = 'T.cli().rt.r32(T.cplayer() + T.cfield(\'C_BasePlayer\', \'m_iFOV\'))';
  const f0 = await state(fov);
  await page.mouse.wheel(0, -120); await sleep(600);
  const fIn = await state(fov);
  await page.mouse.wheel(0, 120); await sleep(600);
  const fOut = await state(fov);
  assert(fIn !== 0 && fIn < (f0 || 90), `scroll up: FOV ${f0} -> ${fIn}, expected narrower`);
  assert(fOut === 0 || fOut >= (f0 || 90), `scroll down: FOV ${fIn} -> ${fOut}, expected back to normal`);
});

// The story after the second wake-up, as the real game plays it: Wheatley knocks and says hello, the player walks into the door's
// trigger and the door opens, Wheatley talks, the announcer warns of an emergency evacuation, Wheatley goes up into the ceiling and the
// container ride's lines play. Started with the map's own @debug_skip_to_second_stasis relay, which skips the first wake-up exercises.
// Runs last: it changes the level's state.
// Late in the run, since it ends in the second wake-up. The wake-up exercise the way a player does it, with only the map's own logic: each announcer line (openingexercise01-08) starts when the
// last one ends or when the player does what it asks (ai_script_conditions on looking up, looking down, standing at the art). The last line
// unlocks the bed (return_to_bed_button) and shows its "use" hint, an instructor locator on the bed itself; using the bed starts the second
// wake-up. Before the client had a trace interface, the locator saw that hint as hidden behind the bed and never drew it.
test('wake-up exercise: look up, look down, see the art, then the bed shows E SLEEP and using it sleeps', async () => {
  const look = (pitch, yaw) => state(`(T.cmd('setang ${pitch} ${yaw} 0'), T.cmd('lifted_setang ${pitch} ${yaw} 0'), 0)`);
  const ent = (n) => `T.sents().find((x) => x.name === '${n}')`;
  // A step's condition is waiting when it is enabled, or done when it is gone (each kills itself once satisfied; earlier tests that turn
  // the view or start the art scene can already have satisfied some)
  const enabled = (n) => `(() => { const e = ${ent(n)}; return !e || !(T.srv().rt.u8[e.e + T.sfield('CAI_ScriptConditions', 'm_fDisabled')]); })()`;
  // "Look up": the ceiling condition is enabled when openingexercise02 ends
  assert(await waitFor(enabled('stare_at_ceiling_aisc'), 60000, 500), 'the look-up step never came (stare_at_ceiling_aisc still disabled)');
  await look(-85, 90);
  assert(await waitFor(enabled('stare_at_floor_aisc'), 30000, 500), 'looking up did not lead to the look-down step');
  await look(85, 90);
  assert(await waitFor(enabled('stare_at_art_aisc'), 60000, 500), 'looking down did not lead to the art step');
  // At the art (the bed is between the player and it, so the player is placed there), facing it
  await state("(T.cmd('setpos -8630 1655 28'), 0)"); await look(0, 0);
  const unlocked = `(() => { const e = ${ent('return_to_bed_button')}; return !!e && !T.srv().rt.u8[e.e + T.sfield('CBaseButton', 'm_bLocked')]; })()`;
  assert(await waitFor(unlocked, 180000, 500), 'the announcer never got to unlocking the bed');
  // The locator target on the bed: client.so's CLocatorPanel (0x196b0e8), 10 targets of 0x1dc bytes from +0x1d8: in use at +0x10, world
  // position at +4, flags at +0x1c (bit 0: drawn on screen)
  await look(30, 90); await sleep(1500);
  const shown = await state(`(() => { const rt = T.cli().rt, p = rt.r32(T.cbase() + 0x196b0e8) >>> 0; if (!p) return 'no locator panel';
    for (let i = 0; i < 10; i++) { const t = p + 0x1d8 + i * 0x1dc; if (rt.u8[t + 0x10] && Math.abs(rt.dv.getFloat32(t + 4, true) + 8628) < 1) return rt.r32(t + 0x1c) & 1 ? 'shown' : 'hidden, flags ' + rt.r32(t + 0x1c).toString(16); }
    return 'no locator target on the bed'; })()`);
  assert(shown === 'shown', 'bed hint: ' + shown);
  // A press can land on a frame where the use trace misses (the view still settling); a player would press again
  const n = consoleLog.length;
  let pressed = false;
  for (let k = 0; k < 3 && !pressed; k++) { await page.keyboard.down('e'); await sleep(150); await page.keyboard.up('e'); pressed = await waitFor(`!${ent('return_to_bed_button')}`, 5000); }
  assert(pressed, 'using the bed did not press it (return_to_bed_button still there)');
  // The second wake-up starts with the announcer's courtesy call, an ambient_generic playing the script sound Announcer.OpeningCourtesy01.
  // Its wave has to be precached while the level loads (the sound emitter's InternalGetParametersForSound), or it never plays or captions.
  assert(await waitFor('T.captionLines() > 0', 8000), 'no caption after using the bed');
  const missed = consoleLog.slice(n).find((l) => /sound not precached/.test(l));
  assert(!missed, missed);
});

test('second wake-up: Wheatley at the door, then the container ride starts', async () => {
  await ev(() => { const T = globalThis.__t, rt = T.srv().rt, seen = globalThis.__scenesSeen = {}; const scenes = T.sents().filter((x) => x.cls === 'logic_choreographed_scene').map((x) => x.e);
    globalThis.__sceneWatch = setInterval(() => { const L = rt.r32(T.sbase() + 0x11b0d9c) >>> 0; for (let i = 0; i < 8192; i++) { const e = rt.r32(L + i * 24 + 4) >>> 0; if (!e || e > rt.u8.length - 4096) continue;
      if (rt.u8[e + 968] && rt.cstr(rt.r32(e + T.sfield('CBaseEntity', 'm_iClassname')) >>> 0) === 'logic_choreographed_scene') { const f = rt.cstr(rt.r32(e + 888) >>> 0).toLowerCase(); seen[f.split('/').pop()] = 1; } } }, 250); });
  const cc0 = await state('T.srv().server.userMessageNames.CloseCaption || 0');
  // Using the bed (the test before) started the second wake-up; only when it didn't is it started here
  if (await state("!!T.sents().find((x) => x.name === 'return_to_bed_button')")) await state("(T.cmd('ent_fire @debug_skip_to_second_stasis trigger'), 0)");
  // Wheatley knocks about 8 s after waking: "Hello? Anyone in there?"
  const hello = await waitFor("Object.keys(__scenesSeen).some((f) => /^openinghello/.test(f))", 20000, 250);
  assert(hello, 'no Wheatley hello scene after the second wake-up; scenes seen: ' + JSON.stringify(await state('Object.keys(__scenesSeen)')));
  // Walk into the door: the door hint trigger enables the door trigger, which opens the door. The trigger is only enabled once Wheatley's
  // hello lines are over, and they take their real length now (voice durations), so the player stays at the door and tries again.
  const doorLine = "Object.keys(__scenesSeen).some((f) => /^openingdooropened|^openingfirstlook|^intro_ride0[12]/.test(f))";
  let opened = false;
  // Inside door_open_trigger (x -5959..-5897; the door is at -5967): -5880 left the player's box a unit short of it, which only the fork's
  // padded brush bounds (Mod_LoadSubmodels) covered up
  for (let k = 0; k < 12 && !opened; k++) { await state("(T.cmd('setpos -5915 1455 221'), 0)"); opened = await waitFor(doorLine, 10000, 250); }
  assert(opened, 'no Wheatley line after the door opened; scenes seen: ' + JSON.stringify(await state('Object.keys(__scenesSeen)')));
  const z0 = await state("T.vec(T.srv().rt, T.sents().find((x) => x.name === '@sphere').e + T.sfield('CBaseEntity', 'm_vecAbsOrigin'))[2]");
  // "Prepare for emergency evacuation" (the announcer's safeguards scene), then Wheatley up to the ceiling and the ride's lines
  const evac = await waitFor("!!__scenesSeen['openingsafeguards01.vcd'] || Object.keys(__scenesSeen).some((f) => /^openingyouallright|^openingbraindamage/.test(f))", 60000, 500);
  const seen = await state('Object.keys(__scenesSeen)');
  const cc1 = await state('T.srv().server.userMessageNames.CloseCaption || 0');
  await ev(() => clearInterval(globalThis.__sceneWatch));
  assert(evac, 'the sequence stopped before the container ride; scenes seen: ' + JSON.stringify(seen));
  assert(cc1 - cc0 >= 5, `only ${cc1 - cc0} captions went out during the sequence`);
});

// After everything above (level load, material precache, scenes, the container ride), engine messages still work: nothing overwrote tier0's
// spew thread-local, and a Warning() goes through without the page crashing.
test('engine warnings still print after playing (thread-local state intact, no stack overflow)', async () => {
  const hit = await state('globalThis.__tier0Watch && globalThis.__tier0Watch.hit');
  assert(!hit, 'main thread tsd pointer overwritten: ' + JSON.stringify(hit));
  const n = consoleLog.length;
  await state("(T.cmd('echo tier0_spew_check'), 0)"); await sleep(500);
  assert(consoleLog.slice(n).some((l) => l.includes('tier0_spew_check')), 'echo did not print');
  assert(!pageErrors.some((e) => /out of bounds|[Ss]tack overflow/.test(e)), 'page error: ' + pageErrors.find((e) => /out of bounds|[Ss]tack overflow/.test(e)));
});

// Last, since it leaves sp_a1_intro1. A level change has to shut the old level down everywhere: the lifted server's LevelShutdown
// (without it its physics environment outlived the level's collision models and the next level hung in IVP's solver), and the lifted
// client's own systems (its pixel visibility lists, its soundscape scripts, which a stray write had corrupted, made the next
// LevelInitPreEntity throw and the first view loop forever). The page has to answer again on the new level, with frames coming.
test('changelevel to sp_a1_intro2: the old level shuts down and the new one runs', async () => {
  const n = consoleLog.length;
  await state("(T.cmd('changelevel sp_a1_intro2'), 0)");
  // A hung page never answers an evaluate, so each probe has its own timeout
  const probe = (expr) => Promise.race([state(expr), sleep(5000).then(() => 'timeout')]);
  let v = 'timeout';
  for (const end = Date.now() + 180000; Date.now() < end; await sleep(1000)) {
    // The server's level is active and the lifted client has had its LevelInitPostEntity (call 6) since the change
    v = await probe("Module.p2move.server.map === 'sp_a1_intro2' && !!Module.p2move.server.activated");
    if (v && v !== 'timeout' && consoleLog.slice(n).some((l) => l.includes('[client.so] level call 6'))) break;
  }
  assert(v && v !== 'timeout', 'sp_a1_intro2 never became active (last probe: ' + v + ')');
  const log = consoleLog.slice(n);
  assert(log.some((l) => l.includes('[server.so] LevelShutdown calls')), 'the lifted server got no LevelShutdown');
  const used = log.find((l) => /VCollideUnload: collision model .* still used/.test(l));
  assert(!used, 'a physics object outlived its collision model: ' + used);
  const failedCall = log.find((l) => /\[client\.so\] level call \d+ failed/.test(l));
  assert(!failedCall, failedCall);
  // The lifted client's pixel visibility system (client.so 0x194c700) has its view list again: index 0xffff is the torn-down state
  const pv = await state('[0x7c, 0x7e, 0x80].map((o) => HEAPU16[(Module.p2client.report.imageBase + 0x194c700 + o) >> 1]).concat([HEAPU32[(Module.p2client.report.imageBase + 0x194c700 + 0x84) >> 2]])');
  assert(pv[1] !== 0xffff && pv[3], 'pixel visibility lists were not set up again: ' + JSON.stringify(pv) + ' | ' + log.filter((l) => /level call|missed/.test(l)).join(' ; '));
  const v0 = await probe('T.cli().report.views'); await sleep(3000); const v1 = await probe('T.cli().report.views');
  assert(v1 !== 'timeout' && v1 - v0 >= 30, 'views on the new level: ' + v0 + ' -> ' + v1 + ' in 3 s');
  assert(!pageErrors.length, 'page error: ' + pageErrors[0]);
});

// ---- runner ----

const t0 = Date.now();
await page.goto(URL_);
for (;;) { const ok = await page.evaluate(() => typeof Module !== 'undefined' && Module.p2client && Module.p2client.report && Object.keys(Module.p2client.report.proxyMats || {}).length >= 17 && Module.p2move && Module.p2move.server && Module.p2move.server.state === 'done').catch(() => false); if (ok) break; if (Date.now() - t0 > 240000) { console.log('FAIL: level did not finish loading in 240 s'); await browser.close(); process.exit(1); } await sleep(1000); }
await page.evaluate(helpers);
// Every Warning() and Msg() sets tier0's spew thread-local (g_pSpewInfo, a pthread key): self->tsd[key]. A stack overflow in wasm doesn't
// fault, it overwrites what lies under the stack (the main thread's pthread struct and TSD array sit just below its stack), and the next
// message then crashes in pthread_setspecific. The main thread's tsd pointer is watched every frame from here on; the first change is kept.
await page.evaluate(() => {
  const tsd = (wasmExports.__get_tp() + 72) >> 2, w = globalThis.__tier0Watch = { tsd: HEAP32[tsd], hit: null };
  const tick = () => { if (!w.hit && HEAP32[tsd] !== w.tsd) { w.hit = { tsd: HEAP32[tsd], was: w.tsd }; console.log('main thread tsd pointer overwritten: ' + JSON.stringify(w.hit)); }
    requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
});
console.log(`loaded in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
let failed = 0;
for (const t of tests) {
  if (only.length && !only.some((w) => t.name.includes(w))) continue;
  if (t.opts.skipPlain && process.env.HEADLESS_PLAIN) { results.push({ name: t.name, result: 'skip' }); console.log('SKIP', t.name); continue; }
  const s = Date.now();
  try { await t.fn(); results.push({ name: t.name, result: 'pass', ms: Date.now() - s }); console.log('PASS', t.name); }
  catch (e) { failed++; results.push({ name: t.name, result: 'fail', error: e.message, ms: Date.now() - s }); console.log('FAIL', t.name, '--', e.message); }
}
fs.mkdirSync(ROOT + 'logs', { recursive: true });
fs.writeFileSync(ROOT + 'logs/tests.json', JSON.stringify({ when: new Date().toISOString(), url: URL_, results }, null, 1));
console.log(`${results.filter((r) => r.result === 'pass').length} passed, ${failed} failed`);
await browser.close();
process.exit(failed ? 1 : 0);
