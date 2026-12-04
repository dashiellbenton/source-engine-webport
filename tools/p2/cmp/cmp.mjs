// Compares the web port's picture with the desktop game's along a recorded path: the player is put at the demo's position and view
// every STEP seconds (setpos/setang, noclip, HUD and weapon model off) on both, each spot is screenshotted at the same resolution, and
// pairs under the similarity threshold are written side by side for a closer look. Local only: the pictures are the player's own game.
//   node tools/p2/cmp/cmp.mjs plan    <demo.json> <name> [step s, default 0.1] [max samples]  -> logs/cmp/<name>/plan.json
//   node tools/p2/cmp/cmp.mjs desktop <name>     desktop Portal through Steam: writes portal/cfg/webcmp.cfg, runs it, collects the JPEGs
//   node tools/p2/cmp/cmp.mjs web     <name>     the headless page (tools/p2/headless.mjs, HEADLESS_PORT) on ?game=portal at the same size
//   node tools/p2/cmp/cmp.mjs compare <name> [threshold, default 0.95]  SSIM per pair (ffmpeg), report + side-by-sides of the low ones
// The world isn't replayed (doors, cubes and droppers stay as each map starts on both), so this finds rendering differences.
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = new URL('../../..', import.meta.url).pathname;
const P1 = '/home/dbenton/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Portal';
const W = 1280, H = 720;
const [mode, a1, a2, a3, a4] = process.argv.slice(2);
const dir = (name) => `${ROOT}logs/cmp/${name}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const f2 = (n) => (+n).toFixed(2);
// the same settings on both: picture only, no HUD, no weapon model, LDR, the player out of the way
const SETUP = ['sv_cheats 1', 'noclip', 'notarget', 'cl_drawhud 0', 'r_drawviewmodel 0', 'closecaption 0', 'crosshair 0', 'fov 75', 'mat_motion_blur_enabled 0'];
const spot = (s) => `setpos ${f2(s.origin[0])} ${f2(s.origin[1])} ${f2(s.origin[2])}; setang ${f2(s.angles[0])} ${f2(s.angles[1])} 0`;

if (mode === 'plan') {
  const demo = JSON.parse(fs.readFileSync(a1, 'utf8')), step = +a3 || 0.1, max = +a4 || 1e9, tick = 0.015;
  const views = demo.views.filter((v) => v.tick >= 0 && (v.origin[0] || v.origin[1] || v.origin[2]));
  const samples = [];
  let next = views[0].tick * tick;
  for (const v of views) if (v.tick * tick >= next && samples.length < max) { samples.push({ t: +(v.tick * tick).toFixed(2), origin: v.origin, angles: v.angles }); next += step; }
  fs.mkdirSync(dir(a2), { recursive: true });
  fs.writeFileSync(`${dir(a2)}/plan.json`, JSON.stringify({ map: demo.map, step, samples }));
  console.log(`${samples.length} spots on ${demo.map}, every ${step} s`);
} else if (mode === 'desktop') {
  // Desktop Portal through Steam, untouched by keyboard or mouse, so the PC stays usable. Needs Proton (the Linux build exited right
  // after loading a map) and gamescope as Portal's launch option (gamescope -W 1280 -H 720 -w 1280 -h 720 -- %command%: inside it the
  // game keeps focus, where it paused itself whenever its window lost focus). What this build allows, found the hard way: the first +
  // command on the launch line arrives mangled (so a throwaway +echo goes first); wait does nothing and Valve's test-script waits are
  // debug-only; jpeg takes one shot a second; config.cfg edits are replaced at launch (Steam Cloud), so LDR goes in through autoexec.cfg.
  // So: the launch line starts the chamber with servercfgfile pointing at webcmp.cfg; the chamber's start runs it, and it queues
  // everything on the game's own clock with entity I/O (a point_servercommand with delays): the movie recorder at a fixed 30 frames a
  // second of game time, each spot's setpos/setang 0.1 s apart. Spot k is on a known frame; those are kept, the others deleted as
  // they come. The game is closed at the end (its quit doesn't run from the server console).
  const plan = JSON.parse(fs.readFileSync(`${dir(a1)}/plan.json`, 'utf8'));
  const logFile = `${P1}/portal/console.log`, cfg = `${P1}/portal/cfg/config.cfg`, movie = `${P1}/portal`;
  const anyGame = () => execFileSync('ps', ['-eo', 'pid,args']).toString().split('\n').filter((l) => /hl2_linux -game|[A-Z]:\\.*hl2\.exe -game/i.test(l) && !/steam\.exe|steam-launch-wrapper|reaper|proton |pressure-vessel|_v2-entry-point|bwrap|pv-adverb/.test(l)).map((l) => +l.trim().split(' ')[0]);
  for (let k = 0; k < 24 && anyGame().length; k++) await sleep(5000); // an earlier run's Portal may still be closing
  if (anyGame().length) { console.log('desktop: another Portal is still running; close it first'); process.exit(1); }
  try { fs.unlinkSync(logFile); } catch (e) { /* none */ }
  for (const f of fs.readdirSync(movie)) if (/^wcmov\d*\.(jpg|wav)$/.test(f)) fs.unlinkSync(`${movie}/${f}`); // a crashed run's leftovers
  const saved = fs.readFileSync(cfg); // put back at the end, in case the game saves this run's settings over it
  const autoexec = `${P1}/portal/cfg/autoexec.cfg`, savedAuto = fs.existsSync(autoexec) ? fs.readFileSync(autoexec) : null;
  fs.writeFileSync(autoexec, (savedAuto ? savedAuto.toString('latin1') + '\n' : '') + 'mat_hdr_level 0\n', 'latin1');
  const restore = () => { fs.writeFileSync(cfg, saved); if (savedAuto) fs.writeFileSync(autoexec, savedAuto); else try { fs.unlinkSync(autoexec); } catch (e) { /* gone */ } try { fs.unlinkSync(`${P1}/portal/cfg/webcmp.cfg`); } catch (e) { /* gone */ } };
  process.on('exit', restore);
  const FPS = 30, T0 = 2, MOVIE = 1, FRAME = (k) => Math.ceil((T0 + k * 0.1 - MOVIE) * FPS) + 2;
  const lines = ['servercfgfile server.cfg'].concat(SETUP, [`host_framerate ${(1 / FPS).toFixed(6)}`, 'ent_create point_servercommand targetname wcsrv']);
  const q = (cmd, t) => lines.push(`ent_fire wcsrv command "${cmd}" ${t.toFixed(3)}`);
  q('startmovie wcmov jpg jpeg_quality 90', MOVIE); // once the game is running, not during the load
  plan.samples.forEach((sm, k) => {
    const t = T0 + k * 0.1;
    q(`setpos ${f2(sm.origin[0])} ${f2(sm.origin[1])} ${f2(sm.origin[2])}`, t);
    q(`setang ${f2(sm.angles[0])} ${f2(sm.angles[1])} 0`, t);
  });
  const end = T0 + plan.samples.length * 0.1 + 1;
  q('endmovie', end); q('host_framerate 0', end);
  fs.writeFileSync(`${P1}/portal/cfg/webcmp.cfg`, lines.join('\n') + '\n');
  const want = new Map(plan.samples.map((_, k) => [FRAME(k), k]));
  fs.rmSync(`${dir(a1)}/desktop`, { recursive: true, force: true }); fs.mkdirSync(`${dir(a1)}/desktop`, { recursive: true });
  const sweep = () => {
    for (const f of fs.readdirSync(movie)) {
      const m = /^wcmov(\d+)\.jpg$/.exec(f); if (!m) continue;
      const k = want.get(+m[1]);
      try { if (k !== undefined) fs.renameSync(`${movie}/${f}`, `${dir(a1)}/desktop/${String(k).padStart(5, '0')}.jpg`); else fs.unlinkSync(`${movie}/${f}`); } catch (e) { /* still being written */ }
    }
    return fs.readdirSync(`${dir(a1)}/desktop`).length;
  };
  console.log(`desktop: ${plan.samples.length} spots on ${plan.map}; Portal opens in the screen's bottom-right corner, records, and is closed when done`);
  // Out of the player's way: a Hyprland window rule (added at run time, dropped by a config reload at the end) floats the game's
  // window almost entirely off the screen and never gives it focus, so it can't grab the mouse or keyboard. One pixel stays on the
  // screen so the compositor keeps it drawing. Tried before and dropped: gamescope (a Proton game under Flatpak Steam starts outside
  // it), a special workspace (it grabbed the player's input), a Hyprland headless output (the mouse got stuck), Xvfb (Flatpak Steam's
  // sandbox only sees the real display).
  const mon = JSON.parse(execFileSync('hyprctl', ['monitors', '-j']).toString()).find((m) => m.x === 0 && m.y === 0) || { width: 1920, height: 1080, scale: 1 };
  const peek = +process.env.CMP_PEEK || 1; // pixels left on the screen
  const cornerX = Math.round(mon.width / mon.scale) - peek, cornerY = Math.round(mon.height / mon.scale) - peek;
  execFileSync('hyprctl', ['eval', `hl.window_rule({ match = { class = "^(steam_app_400|hl2_linux)$" }, float = true, no_focus = true, no_initial_focus = true, move = "${cornerX} ${cornerY}", size = "${W} ${H}" })`]);
  process.on('exit', () => { try { execFileSync('hyprctl', ['reload']); } catch (e) { /* no rule to drop */ } });
  const started = Date.now();
  spawn('flatpak', ['run', 'com.valvesoftware.Steam', '-applaunch', '400', '-novid', '-windowed', '-noborder', '-w', String(W), '-h', String(H), '-nosound', '-condebug',
    '+echo', 'webcmp', '+servercfgfile', 'webcmp.cfg', '+map', plan.map], { detached: true, stdio: 'ignore' }).unref();
  const log = () => (fs.existsSync(logFile) && fs.statSync(logFile).mtimeMs > started ? fs.readFileSync(logFile, 'utf8') : '');
  // checks while it runs, so a failed run stops with a reason instead of hanging
  let n = 0, last = Date.now(), problem = '', seenGame = false, missing = 0;
  // the rule's move doesn't stick (the game places its window itself once mapped): put it back in the corner whenever it leaves
  const tuck = () => { try { for (const c of JSON.parse(execFileSync('hyprctl', ['clients', '-j']).toString())) if (/^(steam_app_400|hl2_linux)$/.test(c.class) && (c.at[0] !== cornerX || c.at[1] !== cornerY)) execFileSync('hyprctl', ['dispatch', `hl.dsp.window.move({ window = "address:${c.address}", x = ${cornerX}, y = ${cornerY} })`]); } catch (e) { /* no window yet */ } };
  while (true) {
    await sleep(2000);
    tuck();
    const now = sweep(), text = log(), found = anyGame().length > 0;
    missing = found ? 0 : missing + 1;
    const running = missing < 3; // Wine's processes come and go while it starts the game: gone only when missing three checks running
    seenGame = seenGame || found;
    if (now > n) { n = now; last = Date.now(); }
    const err = /(Host_Error[^\n]*|map load failed[^\n]*|'webcmp\.cfg' not present[^\n]*)/i.exec(text);
    if (err) { problem = err[1]; break; }
    if (now >= plan.samples.length) break;
    if (seenGame && !running) { problem = 'the game quit early'; break; }
    if (!now && Date.now() - started > 240000) { problem = !seenGame ? 'the game never started' : /SV_ActivateServer/.test(text) ? 'the chamber loaded but no frames came (webcmp.cfg not run?)' : 'the chamber never loaded'; break; }
    if (now && Date.now() - last > 60000) { problem = 'no new frame for 60 s'; break; }
  }
  for (const pid of anyGame()) { try { process.kill(pid); } catch (e) { /* gone */ } }
  for (let k = 0; k < 24 && anyGame().length; k++) await sleep(5000);
  await sleep(3000); sweep();
  for (const f of fs.readdirSync(movie)) if (/^wcmov\d*\.(jpg|wav)$/.test(f)) fs.unlinkSync(`${movie}/${f}`);
  restore();
  const got = fs.readdirSync(`${dir(a1)}/desktop`).length;
  console.log(`desktop: ${got} of ${plan.samples.length} frames` + (problem ? ` -- STOPPED: ${problem}` : ''));
  if (problem) { console.log('last console lines:\n' + log().trim().split('\n').slice(-12).join('\n')); process.exit(1); }
  process.exit(0);
} else if (mode === 'web') {
  const plan = JSON.parse(fs.readFileSync(`${dir(a1)}/plan.json`, 'utf8'));
  const API = 'http://127.0.0.1:' + (process.env.HEADLESS_PORT || 8799);
  const ev = async (c) => JSON.parse(await (await fetch(API + '/eval', { method: 'POST', body: c })).text());
  const run = (c) => ev(`(()=>{const f=resolveGlobalSymbol('p2_cmd').sym,p=stringToNewUTF8(${JSON.stringify(c)});f(p);_free(p);return 1})()`);
  const frames = (n) => ev(`new Promise((r)=>{let k=${n};const f=()=>--k>0?requestAnimationFrame(f):r(1);requestAnimationFrame(f);})`);
  await run('map ' + plan.map);
  await sleep(30000);
  for (const c of SETUP) await run(c);
  await frames(30);
  const r = await ev(`(()=>{const b=document.querySelector('canvas').getBoundingClientRect();return [b.x,b.y,b.width,b.height].map(Math.round).join(',')})()`);
  fs.mkdirSync(`${dir(a1)}/web`, { recursive: true });
  for (let k = 0; k < plan.samples.length; k++) {
    await run(spot(plan.samples[k]));
    await frames(4);
    await fetch(`${API}/shot?path=${encodeURIComponent(`${dir(a1)}/web/${String(k).padStart(5, '0')}.jpg`)}&clip=${r}`);
    if (k % 500 === 0) console.log(`web: ${k}/${plan.samples.length}`);
  }
  console.log(`web: ${plan.samples.length} shots (canvas ${r})`);
} else if (mode === 'compare') {
  const plan = JSON.parse(fs.readFileSync(`${dir(a1)}/plan.json`, 'utf8')), th = +a2 || 0.95, d = dir(a1);
  const n = Math.min(fs.readdirSync(`${d}/desktop`).length, fs.readdirSync(`${d}/web`).length);
  // SSIM on both pictures at the same small size (the web canvas can differ by a few pixels)
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', `${d}/desktop/%05d.jpg`, '-i', `${d}/web/%05d.jpg`, '-frames:v', String(n),
    '-lavfi', '[0]scale=480:270[a];[1]scale=480:270[b];[a][b]ssim=stats_file=' + `${d}/ssim.log`, '-f', 'null', '-']);
  const rows = fs.readFileSync(`${d}/ssim.log`, 'utf8').trim().split('\n').map((l, k) => ({ k, ssim: +/All:([\d.]+)/.exec(l)[1], t: plan.samples[k] && plan.samples[k].t }));
  const low = rows.filter((r) => r.ssim < th);
  fs.rmSync(`${d}/low`, { recursive: true, force: true }); fs.mkdirSync(`${d}/low`);
  // side by side: desktop left, web right; the lowest first in the report
  for (const r of low) execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', `${d}/desktop/${String(r.k).padStart(5, '0')}.jpg`, '-i', `${d}/web/${String(r.k).padStart(5, '0')}.jpg`,
    '-filter_complex', '[0]scale=640:360[a];[1]scale=640:360[b];[a][b]hstack', `${d}/low/${String(r.k).padStart(5, '0')}_${r.ssim.toFixed(3)}.jpg`]);
  fs.writeFileSync(`${d}/report.json`, JSON.stringify({ threshold: th, compared: rows.length, low: low.sort((x, y) => x.ssim - y.ssim) }, null, 1));
  console.log(`${rows.length} pairs, ${low.length} under ${th} (mean ${(rows.reduce((s, r) => s + r.ssim, 0) / rows.length).toFixed(3)}); side by sides in logs/cmp/${a1}/low`);
} else console.log('usage: node tools/p2/cmp/cmp.mjs plan|desktop|web|compare ...');
