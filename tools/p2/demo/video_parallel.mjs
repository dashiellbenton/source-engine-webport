// Records demo replays into one video with several headless pages at once, then joins the clips in the order given. Local only: the
// video shows the player's own game and is never distributed.
//   tools/p2/limited.sh node tools/p2/demo/video_parallel.mjs <portal|portal2> <out.mp4> <demo.json>...
// Each page (tools/p2/headless.mjs, control ports 8800 and up) takes the next demo: screencast on (/rec), the game's replay driver
// (replay_p1.mjs in follow mode for Portal, replay.mjs for Portal 2), screencast off, then the clip is encoded with the demo's name and
// its frames deleted. Clips go to logs/video/<game>/ and are reused when present. The clips are timed to game speed (framelist.js), so a
// page that ran slower because others were recording still plays back at the right speed.
// RAM: as many pages as fit VIDEO_RAM_GB (default 10, the limit for this work) at about PAGE_GB per page (3.5 Portal, 4.5 Portal 2), at
// most VIDEO_JOBS if set; a new page also waits while the machine has less than PAGE_GB + 2 GB available. Run it through limited.sh so
// the whole run stays inside that memory scope.
// When it ends: desktop popup (~/.claude/hooks/notify-waiting.sh) and logs/video/<game>/run.log.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const [game, out, ...demos] = process.argv.slice(2);
if (!/^portal2?$/.test(game || '') || !out || !demos.length) { console.log('usage: node tools/p2/demo/video_parallel.mjs <portal|portal2> <out.mp4> <demo.json>...'); process.exit(2); }
const ROOT = new URL('../../..', import.meta.url).pathname;
process.chdir(ROOT);
const PAGE_GB = +process.env.PAGE_GB || (game === 'portal' ? 3.5 : 4.5), BUDGET = +process.env.VIDEO_RAM_GB || 10;
const jobs = Math.max(1, Math.min(+process.env.VIDEO_JOBS || 99, Math.floor(BUDGET / PAGE_GB), demos.length));
const dir = `logs/video/${game}`; fs.mkdirSync(dir, { recursive: true });
const logFile = `${dir}/run.log`;
const say = (s) => { const line = new Date().toTimeString().slice(0, 8) + ' ' + s; console.log(line); fs.appendFileSync(logFile, line + '\n'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const url = game === 'portal' ? 'http://localhost:8766/hl2_launcher.html?game=portal&map=testchmb_a_00' : 'http://localhost:8766/hl2_launcher.html?map=sp_a1_intro1';
const interval = game === 'portal' ? 0.015 : 1 / 60; // server tick length, for each clip's length in game time
const availGB = () => { const m = /MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8')); return m ? +m[1] / 1048576 : os.freemem() / 2 ** 30; };
const api = (port, path, body) => fetch(`http://127.0.0.1:${port}${path}`, body === undefined ? {} : { method: 'POST', body }).then((r) => r.text());

async function startPage(port) {
  while (availGB() < PAGE_GB + 2) { say(`page ${port}: waiting for memory (${availGB().toFixed(1)} GB available)`); await sleep(30000); }
  const child = spawn('node', ['tools/p2/headless.mjs', url], { env: { ...process.env, HEADLESS_PORT: String(port) }, stdio: 'ignore' });
  // ready when the page's game runs: Portal 2's lifted server activated, or the original Portal's first map spawned
  const ready = game === 'portal2' ? '!!(Module.p2move && Module.p2move.server && Module.p2move.server.activated)' : 'null';
  for (let t = 0; t < 600; t += 5) {
    await sleep(5000);
    try {
      if (game === 'portal2' ? (await api(port, '/eval', ready)).trim() === 'true' : JSON.parse(await api(port, '/console?n=20000')).some((l) => /Spawn Server/.test(l))) { await sleep(5000); return child; }
    } catch (e) { /* not up yet */ }
  }
  throw new Error(`page ${port} never got ready`);
}

function runReplay(port, demo) {
  const script = game === 'portal' ? 'tools/p2/demo/replay_p1.mjs' : 'tools/p2/demo/replay.mjs';
  return new Promise((resolve) => {
    let text = '';
    const p = spawn('node', [script, demo], { env: { ...process.env, HEADLESS_PORT: String(port), REPLAY_FOLLOW: game === 'portal' ? (process.env.REPLAY_FOLLOW ?? '24') : '' } });
    p.stdout.on('data', (d) => { text += d; }); p.stderr.on('data', (d) => { text += d; });
    p.on('close', () => resolve(text));
  });
}

async function record(port, demo) {
  const name = demo.split('/').pop().replace(/\.json$/, ''), clip = `${dir}/${name}.mp4`;
  if (fs.existsSync(clip) && fs.statSync(clip).size) { say(`${name}: clip already there`); return; }
  const frames = `${ROOT}${dir}/frames_${name}`;
  fs.rmSync(frames, { recursive: true, force: true });
  const t0 = Date.now();
  await api(port, `/rec?dir=${encodeURIComponent(frames)}`);
  const text = await runReplay(port, demo);
  await api(port, '/rec?stop=1');
  for (const line of text.split('\n').filter((l) => /FIRST|largest|stopped|follow|held objects/.test(l))) say(`${name}: ${line}`);
  const d = JSON.parse(fs.readFileSync(demo, 'utf8')), gameSec = (d.cmds[d.cmds.length - 1].tickCount - d.cmds[0].tickCount) * interval;
  execFileSync('node', ['tools/p2/demo/framelist.js', frames, String(gameSec)]);
  const title = name.replace(/_/g, ' ').replace(/'/g, '');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', `${frames}/list.txt`, '-vf',
    `crop=iw:ih-52:0:52,scale=1280:-2,fps=30,drawtext=fontfile=/usr/share/fonts/TTF/DejaVuSans.ttf:text='${title}':x=12:y=h-36:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.5`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', clip]);
  fs.rmSync(frames, { recursive: true, force: true });
  say(`${name}: clip done (${Math.round((Date.now() - t0) / 60000)} min for ${Math.round(gameSec / 60)} min of play)`);
}

say(`${game}: ${demos.length} demos, ${jobs} pages at once (${BUDGET} GB budget, ~${PAGE_GB} GB a page)`);
let next = 0, done = 0;
const pages = [];
async function worker(k) {
  const port = 8800 + k;
  let child = await startPage(port);
  pages.push(child);
  while (next < demos.length) {
    const demo = demos[next++];
    try { await record(port, demo); }
    catch (e) {
      say(`${demo}: failed (${e.message.split('\n')[0]}), restarting page ${port}`);
      try { await api(port, '/quit'); } catch (e2) { /* gone */ }
      child.kill('SIGKILL'); child = await startPage(port); pages.push(child);
    }
    say(`progress: ${++done}/${demos.length}`);
  }
  try { await api(port, '/quit'); } catch (e) { /* gone */ }
}
await Promise.all(Array.from({ length: jobs }, (_, k) => sleep(k * 20000).then(() => worker(k)))); // staggered: startup is the heaviest part
const list = `${dir}/clips.txt`;
fs.writeFileSync(list, demos.map((d) => `${dir}/${d.split('/').pop().replace(/\.json$/, '')}.mp4`).filter((c) => fs.existsSync(c)).map((c) => `file '${ROOT}${c}'`).join('\n') + '\n');
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out]);
say(`done: ${out}`);
try { execFileSync('sh', [os.homedir() + '/.claude/hooks/notify-waiting.sh', 'Stop']); } catch (e) { /* no popup */ }
process.exit(0);
