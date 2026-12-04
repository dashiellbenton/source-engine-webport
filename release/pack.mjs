#!/usr/bin/env node
// Packs a Portal or Portal 2 install into one .srcpack file the launcher can open (release/files.js has the format and the file list).
//   node pack.mjs "<install folder>" <out.srcpack> [portal|portal2] [--libs "<Linux depot folder>"]
// The game is found from the folder (its gameinfo.txt) unless named. A Windows install has no Linux libraries: --libs takes them
// from a downloaded depot (Steam's console: download_depot 400 404 for Portal, download_depot 620 624 for Portal 2).
// The pack holds the player's own game files: it is for their own use and must not be shared.
import fs from 'node:fs';
import path from 'node:path';
import { GAMES, wanted, detect, missingLibraries, findLibraries, packHeader } from './files.js';

const args = process.argv.slice(2), li = args.indexOf('--libs'), libDir = li >= 0 ? args.splice(li, 2)[1] : null;
const [dir, out, named] = args;
if (!dir || !out) { console.log('usage: node pack.mjs "<install folder>" <out.srcpack> [portal|portal2] [--libs "<Linux depot folder>"]'); process.exit(2); }

function walk(d, rel, out) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(path.join(d, e.name), r, out);
    else if (e.isFile()) out.push(r);
  }
  return out;
}
const all = walk(dir, '', []);
// where each file is read from: the install, or for the libraries, the depot
const source = new Map(all.map((p) => [p, path.join(dir, p)]));

const found = detect(all);
const game = named || (found.length === 1 ? found[0] : null);
if (!game || !GAMES[game]) { console.log(found.length ? `several games here (${found.join(', ')}): name one` : 'no Portal or Portal 2 gameinfo.txt in that folder'); process.exit(1); }
if (libDir) {
  const found = walk(libDir, '', []);
  for (const [lib, i] of findLibraries(game, found)) { source.set(lib, path.join(libDir, found[i])); if (!all.includes(lib)) all.push(lib); }
}
const missing = missingLibraries(game, all);
if (missing.length) console.log(`warning: missing ${missing.join(', ')}. A Windows install needs --libs with the Linux depot (download_depot ${GAMES[game].appid} ${GAMES[game].linuxDepot} in Steam's console).`);

const entries = all.filter((p) => wanted(game, p)).sort().map((p) => [p, fs.statSync(source.get(p)).size]);
const { head, files } = packHeader(game, entries);
const fd = fs.openSync(out, 'w');
fs.writeSync(fd, head);
let bytes = 0;
const buf = Buffer.alloc(8 << 20);
for (const [p, size] of files) {
  const src = fs.openSync(source.get(p), 'r');
  for (let at = 0; at < size;) { const n = fs.readSync(src, buf, 0, Math.min(buf.length, size - at), at); if (!n) throw new Error('short read: ' + p); fs.writeSync(fd, buf, 0, n); at += n; }
  fs.closeSync(src);
  bytes += size;
  if (process.stdout.isTTY) process.stdout.write(`\r${GAMES[game].title}: ${(bytes / 2 ** 30).toFixed(2)} GB`);
}
fs.closeSync(fd);
console.log(`\n${out}: ${GAMES[game].title}, ${files.length} files, ${(fs.statSync(out).size / 2 ** 30).toFixed(2)} GB`);
