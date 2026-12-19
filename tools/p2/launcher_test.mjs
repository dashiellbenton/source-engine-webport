// Launcher end to end in headless Chromium: pick an install through the folder input (?nopicker), pick the depot libraries if asked,
// log the launcher's status, start, log the game frame's status line, then the frame rate box and prefetch stats, screenshot, and
// close the browser.
//   node tools/p2/launcher_test.mjs <launcher url ending ?nopicker> <install folder> [seconds after start] [depot folder] [screenshot]
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || new URL('./node_modules/playwright-core', import.meta.url).pathname);
const [url, dir, secs = '60', depot = '', shot = 'logs/launcher_test.jpg'] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`,
  args: ['--headless=new', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu-rasterization'] });
const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => log('ERR', String(e).slice(0, 300)));
  await page.goto(url);
  await page.waitForFunction(() => window.crossOriginIsolated, null, { timeout: 30000 }).catch(() => log('not cross-origin isolated'));
  const chooser = page.waitForEvent('filechooser');
  await page.click('#folder');
  await (await chooser).setFiles(dir);
  let last = '';
  for (let k = 0; k < 600; k++) {
    const s = await page.evaluate(() => [document.getElementById('status').textContent, !document.getElementById('startBox').hidden && !document.getElementById('start').disabled, !document.getElementById('libBox').hidden]);
    if (s[0] !== last) { log('launcher:', s[0]); last = s[0]; }
    if (s[1] && / files\.$/.test(s[0])) break;
    if (s[2] && depot) {
      const c2 = page.waitForEvent('filechooser'); await page.click('#libs'); await (await c2).setFiles(depot);
      await page.waitForFunction(() => document.getElementById('libBox').hidden, null, { timeout: 60000 }); log('depot libraries picked');
    }
    await wait(100);
  }
  await page.click('#start');
  const frame = () => page.frames().find((f) => /hl2_launcher/.test(f.url()));
  const end = Date.now() + +secs * 1000; last = '';
  while (Date.now() < end) {
    const f = frame();
    const s = f ? await f.evaluate(() => { const e = document.getElementById('status'); return e ? e.textContent : ''; }).catch(() => '') : '';
    if (s !== last) { log('game:', s); last = s; }
    await wait(1000);
  }
  const f = frame();
  log('fps box:', await f.evaluate(() => (document.getElementById('p2moveReadout') || {}).textContent));
  log('prefetch:', JSON.stringify(await f.evaluate(() => Module.p2prefetch || null)));
  await page.screenshot({ path: shot, quality: 60 });
} finally { await browser.close(); }
