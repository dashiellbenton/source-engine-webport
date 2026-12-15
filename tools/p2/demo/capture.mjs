// Saves a frame of the headless page every N replayed commands while a replay runs (tools/p2/demo/replay.mjs), for side-by-side
// comparison with the wiki's video of the same demo (tools/p2/demo/compare.py).
//   node tools/p2/demo/capture.mjs <outdir> [every=120] [limitSeconds=1800]
// Writes <outdir>/web_<command>.jpg and <outdir>/frames.json ([command, demo tick]). Stops when the replay ends or after the limit.
import fs from 'node:fs';
const API = 'http://127.0.0.1:' + (process.env.HEADLESS_PORT || 8799);
const [out, everyArg, limitArg] = process.argv.slice(2);
const every = +everyArg || 120, end = Date.now() + 1000 * (+limitArg || 1800);
fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = async (code) => JSON.parse(await (await fetch(API + '/eval', { method: 'POST', body: code, signal: AbortSignal.timeout(5000) })).text());
const frames = []; let next = every, started = false;
while (Date.now() < end) {
  let s;
  try { s = await ev('Module.p2replay ? [Module.p2replay.i, Module.p2replay.cmds.length, (Module.p2replay.cmds[Math.max(0, Module.p2replay.i - 1)] || {}).tick] : null'); } catch (e) { await sleep(500); continue; }
  if (!s) { if (started) break; await sleep(300); continue; }
  started = true;
  const [i, n, tick] = s;
  if (i >= n) break;
  if (i >= next) {
    const img = Buffer.from(await (await fetch(API + '/frame?q=80')).arrayBuffer());
    fs.writeFileSync(`${out}/web_${i}.jpg`, img); frames.push([i, tick]);
    fs.writeFileSync(`${out}/frames.json`, JSON.stringify(frames));
    next = i - (i % every) + every;
  }
  await sleep(100);
}
console.log(`captured ${frames.length} frames`);
