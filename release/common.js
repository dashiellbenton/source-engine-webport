// What the launcher (index.html) and the pack page (pack.html) share: picking the player's install (folder or .srcpack), the Linux
// libraries a Windows install needs, browser storage, and the source the game page reads its files from (webtest/pre.js).
import { GAMES, wanted, missingLibraries, findLibraries, headerLength, readHeader } from './files.js';

export const CHUNK = 1 << 20; // as webtest/pre.js

// ---- browser storage (IndexedDB): the libraries picked from a depot, and the folders picked before ----
const db = new Promise((ok) => {
  const r = indexedDB.open('source-web', 2);
  r.onupgradeneeded = () => { for (const s of ['libraries', 'folders']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
  r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
});
async function get(store, key) {
  const d = await db; if (!d) return undefined;
  return new Promise((ok) => { const r = d.transaction(store).objectStore(store).get(key); r.onsuccess = () => ok(r.result); r.onerror = () => ok(undefined); });
}
async function put(store, key, value) {
  const d = await db; if (!d) return;
  await new Promise((ok) => { const t = d.transaction(store, 'readwrite'); t.objectStore(store).put(value, key); t.oncomplete = ok; t.onerror = ok; });
}
export async function loadLibs(game) { return new Map(Object.entries((await get('libraries', game)) || {})); }
async function saveLibs(game, map) { await put('libraries', game, Object.fromEntries(map)); }

// ---- picking an install ----
// A picked install: { games: [...], paths: [...], blobOf(path), canSave, name }. Paths are install-relative ("portal2/pak01_dir.vpk").

// ?nopicker uses the folder input instead (browsers without the picker; automated tests, which can't answer its dialog)
const hasPicker = typeof window !== 'undefined' && 'showDirectoryPicker' in window && !/[?&]nopicker\b/.test(location.search);
// ?game=portal2 or ?game=portal: the game to open when the picked folder holds both (steamapps/common)
export const WANT = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('game') : null;

// The folder holding a game's gameinfo.txt: the picked folder, or one inside it (the player picked steamapps/common)
async function findInstall(dir) {
  const isInstall = async (d) => {
    const games = [];
    for (const g of Object.keys(GAMES)) { try { await (await d.getDirectoryHandle(GAMES[g].gameinfo.split('/')[0])).getFileHandle('gameinfo.txt'); games.push(g); } catch (err) { /* not this game */ } }
    return games;
  };
  let games = await isInstall(dir);
  if (games.length) return { dir, games };
  let first = null;
  for await (const [, h] of dir.entries()) {
    if (h.kind !== 'directory') continue;
    games = await isInstall(h);
    if (!games.length) continue;
    if (!WANT || games.includes(WANT)) return { dir: h, games };
    first = first || { dir: h, games };
  }
  return first;
}

// Lists only what the games read: their search folders, and their libraries if the install has them (a Linux one). Two passes, so the
// slow one (opening each file) can show how far along it is: progress(done, total), total 0 while still listing.
async function scanInstall(dir, games, progress) {
  const handles = [];
  const walk = async (d, rel) => {
    const subs = [];
    for await (const [name, h] of d.entries()) {
      const p = rel + name;
      if (h.kind === 'directory') { if (name !== 'bin' && !(name === 'soundcache' && rel.endsWith('maps/'))) subs.push([h, p + '/']); }
      else if (games.some((g) => wanted(g, p))) { handles.push([p, h]); if (handles.length % 250 === 0) progress(handles.length, 0); }
    }
    await Promise.all(subs.map(([h, p]) => walk(h, p)));
  };
  const roots = new Set(games.flatMap((g) => GAMES[g].roots));
  await Promise.all(Array.from(roots).map(async (r) => { try { await walk(await dir.getDirectoryHandle(r), r + '/'); } catch (err) { /* not in this install */ } }));
  for (const g of games) for (const lib of GAMES[g].libraries) {
    try { let d = dir; const parts = lib.split('/'); for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p); handles.push([lib, await d.getFileHandle(parts.at(-1))]); } catch (err) { /* a Windows install */ }
  }
  const files = new Map();
  let at = 0, done = 0;
  const worker = async () => { while (at < handles.length) { const [p, h] = handles[at++]; files.set(p, await h.getFile()); if (++done % 100 === 0) progress(done, handles.length); } };
  await Promise.all(Array.from({ length: 32 }, worker));
  progress(handles.length, handles.length);
  return files;
}

function fromFiles(files, games, name) {
  return { games, paths: Array.from(files.keys()), blobOf: (p) => files.get(p), canSave: true, name };
}

// Opens the folder picker (Chromium: no upload prompt, and only the needed folders are read; elsewhere a folder input)
// upload: the folder input even where the picker exists. Chromium's picker refuses every folder under Program Files and Program Files
// (x86) ("contains system files"), where Steam installs on Windows by default; the folder input has no such list. Nothing is uploaded.
export const hasFolderPicker = hasPicker;
export async function pickInstall(progress, input, upload) {
  if (!hasPicker || upload) return pickInstallFromInput(input, progress);
  let dir;
  try { dir = await showDirectoryPicker({ id: 'source-web-install', mode: 'read' }); } catch (err) { return null; } // cancelled
  return openHandle(dir, progress);
}
export async function openHandle(dir, progress) {
  progress(0, 'Looking for the game in ' + dir.name + '...');
  const found = await findInstall(dir);
  if (!found) throw new Error('No Portal or Portal 2 install in "' + dir.name + '" (no portal/gameinfo.txt or portal2/gameinfo.txt).');
  const files = await scanInstall(found.dir, found.games, (n, total) => progress(n, total ? 'Opening ' + found.dir.name + ': ' + n + ' of ' + total + ' files' : 'Listing ' + found.dir.name + ': ' + n + ' files...', total));
  await put('folders', 'install', dir); // the folder as picked, so steamapps/common can open the other game next time
  return fromFiles(files, found.games, found.dir.name);
}

// The folder picked last time (Chromium keeps the handle; reading it again needs the player's OK, given by a click)
export async function rememberedInstall() { return hasPicker ? get('folders', 'install') : undefined; }
export async function reopenInstall(handle, progress) {
  if ((await handle.requestPermission({ mode: 'read' })) !== 'granted') throw new Error('The browser didn\'t allow reading "' + handle.name + '" again; pick it instead.');
  return openHandle(handle, progress);
}

// Browsers without the folder picker: a folder input lists every file in the picked folder first
function pickInstallFromInput(input, progress) {
  return new Promise((resolve, reject) => {
    input.onchange = () => {
      const all = Array.from(input.files);
      input.value = '';
      if (!all.length) return resolve(null);
      progress(all.length, 'Reading ' + all.length + ' files...');
      const rel = all.map((f) => f.webkitRelativePath.split('/').slice(1).join('/'));
      const infos = rel.filter((p) => /(^|\/)(portal2|portal)\/gameinfo\.txt$/.test(p));
      const info = (WANT && GAMES[WANT] && infos.find((p) => p.endsWith(GAMES[WANT].gameinfo))) || infos[0];
      if (!info) return reject(new Error('No Portal or Portal 2 install in that folder (no portal/gameinfo.txt or portal2/gameinfo.txt).'));
      const base = info.replace(/(portal2|portal)\/gameinfo\.txt$/, '');
      const games = Object.keys(GAMES).filter((g) => rel.includes(base + GAMES[g].gameinfo));
      const files = new Map();
      rel.forEach((p, i) => { if (p.startsWith(base)) { const q = p.slice(base.length); if (games.some((g) => wanted(g, q))) files.set(q, all[i]); } });
      resolve(fromFiles(files, games, (all[0].webkitRelativePath.split('/')[0] + '/' + base).split('/').filter(Boolean).pop()));
    };
    input.click();
  });
}

// A .srcpack: only its header is read now
export async function openPack(file) {
  const first = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const header = readHeader(new Uint8Array(await file.slice(0, headerLength(first)).arrayBuffer()));
  const where = new Map(header.files.map(([p, size, at]) => [p, [at, size]]));
  return { games: [header.game], paths: header.files.map((f) => f[0]), blobOf: (p) => { const w = where.get(p); return w && file.slice(w[0], w[0] + w[1]); }, canSave: false, name: file.name };
}

// ---- the Linux libraries (a Windows install has none) ----
export function libsMissing(game, picked, libs) { return missingLibraries(game, picked.paths.concat(Array.from(libs.keys()))); }

// Picks the downloaded depot folder and keeps the game's libraries from it; returns how many it found
export async function pickLibs(game, input) {
  const map = await loadLibs(game);
  let found = 0;
  if (hasPicker) {
    let dir;
    try { dir = await showDirectoryPicker({ id: 'source-web-depot', mode: 'read' }); } catch (err) { return -1; }
    for (const lib of GAMES[game].libraries) {
      try { let d = dir; const parts = lib.split('/'); for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p); map.set(lib, await (await d.getFileHandle(parts.at(-1))).getFile()); found++; } catch (err) { /* not there */ }
    }
  } else {
    const files = await new Promise((ok) => { input.onchange = () => { const f = Array.from(input.files); input.value = ''; ok(f); }; input.click(); });
    if (!files.length) return -1;
    for (const [lib, i] of findLibraries(game, files.map((f) => f.webkitRelativePath))) { map.set(lib, files[i]); found++; }
  }
  if (found) await saveLibs(game, map);
  return found;
}

// ---- what the game page reads (webtest/pre.js: window.parent.P2SOURCE) ----
// Reads one piece of a Blob synchronously: the engine reads files in the middle of a frame, and on the main thread only text-mode sync
// XHR can do that. A leading pad byte keeps a byte order mark at the piece's start from switching the decoding.
const PAD = new Blob([new Uint8Array([46])]);
function readSync(blob) {
  const url = URL.createObjectURL(new Blob([PAD, blob]));
  try {
    const x = new XMLHttpRequest();
    x.open('GET', url, false); x.overrideMimeType('text/plain; charset=x-user-defined'); x.send();
    const t = x.responseText, a = new Uint8Array(t.length - 1);
    for (let k = 0; k < a.length; k++) a[k] = t.charCodeAt(k + 1) & 255;
    return a;
  } finally { URL.revokeObjectURL(url); }
}

// list [[path, size]...] of what the page mounts, chunk() and url() to read them, entries (with the libraries) and blobOf for packing
export function makeSource(game, picked, libs) {
  const blobOf = (p) => libs.get(p) || picked.blobOf(p);
  const paths = picked.paths.filter((p) => wanted(game, p));
  for (const p of libs.keys()) if (!paths.includes(p)) paths.push(p);
  const entries = paths.map((p) => [p, blobOf(p).size]), sizes = new Map(entries), urls = new Map();
  return {
    game, entries, blobOf, list: entries.filter(([p]) => !GAMES[game].libraries.includes(p)),
    chunk(path, idx) { const b = blobOf(path); return readSync(b.slice(idx * CHUNK, Math.min(b.size, idx * CHUNK + CHUNK))); },
    url(path) { if (!sizes.has(path)) return 'data:,'; if (!urls.has(path)) urls.set(path, URL.createObjectURL(blobOf(path))); return urls.get(path); },
  };
}

// Threads need cross-origin isolation; on a host that doesn't send the headers, the service worker adds them after one reload.
// Returns an error message when the page can't be isolated.
export async function isolate() {
  if (crossOriginIsolated) return null;
  if (!('serviceWorker' in navigator)) return 'This page has to be served over http(s), not opened as a file.';
  try { await navigator.serviceWorker.register('./coi-sw.js'); } catch (err) { return 'The service worker failed: ' + err.message; }
  if (!sessionStorage.getItem('coiReloaded')) { sessionStorage.setItem('coiReloaded', '1'); location.reload(); return 'Reloading...'; }
  return 'The page isn\'t cross-origin isolated, so the engine can\'t start. Serve it over http(s) from a regular static server.';
}
