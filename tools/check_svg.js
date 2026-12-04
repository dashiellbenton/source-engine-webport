#!/usr/bin/env node
// Boot a published page or SVG the way a player opens it and report whether the game started.
//   node tools/check_svg.js <url-or-file-url> [shot.png] [settle-seconds]
// Waits for window.unityInstance (set by the page once createUnityInstance resolves), lets the first scene settle,
// screenshots, and lists page errors / failed requests / dialogs. Add ?mute to the URL if the runtime supports it (§9).
// Needs `npm i playwright` (or NODE_PATH pointing at an install) and a Chromium: `npx playwright install chromium`.
const pw = require('playwright');
const url = process.argv[2], shot = process.argv[3] || 'svg-check.png', settle = Number(process.argv[4] || 20);
if (!url) { console.error('usage: check_svg.js <url> [shot.png] [settle-seconds]'); process.exit(2); }
(async () => {
  const b = await pw.chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1024, height: 768 } });
  const logs = [], dialogs = [], hosts = new Map();
  p.on('console', m => logs.push('[' + m.type() + '] ' + m.text()));
  p.on('pageerror', e => logs.push('[pageerror] ' + e.message));
  p.on('dialog', async d => { dialogs.push(d.message()); try { await d.dismiss(); } catch (e) {} });
  p.on('requestfailed', r => logs.push('[requestfailed] ' + r.url() + ' ' + (r.failure() && r.failure().errorText)));
  p.on('response', r => { try { const h = new URL(r.url()).host || '(local)'; hosts.set(h, (hosts.get(h) || 0) + 1); } catch (e) {} });
  const t0 = Date.now();
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  let ok = false;
  try { await p.waitForFunction(() => typeof window.unityInstance !== 'undefined', null, { timeout: 600000, polling: 2000 }); ok = true; } catch (e) {}
  const booted = ((Date.now() - t0) / 1000).toFixed(0);
  if (ok) await p.waitForTimeout(settle * 1000);
  await p.screenshot({ path: shot }).catch(() => {});
  console.log('url          : ' + url);
  console.log('document     : ' + await p.evaluate(() => document.contentType));
  console.log('unityInstance: ' + ok + ' (after ' + booted + ' s)');
  console.log('hosts        : ' + [...hosts.entries()].map(([h, n]) => h + ' x' + n).join(', '));
  console.log('dialogs      : ' + (dialogs.length ? dialogs.join(' | ') : 'none'));
  const errs = logs.filter(l => /pageerror|uncaught|failed to|requestfailed|\[error\]/i.test(l));
  console.log('errors       : ' + errs.length); errs.slice(0, 10).forEach(l => console.log('  ' + l.slice(0, 240)));
  console.log('screenshot   : ' + shot + '  (look at it: a black canvas can still report unityInstance=true)');
  await b.close();
  process.exit(ok && dialogs.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
