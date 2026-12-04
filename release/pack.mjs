#!/usr/bin/env node
// Packs a Portal or Portal 2 install into one .srcpack file the launcher can open (release/files.js has the format and the file list).
//   node pack.mjs "<install folder>" <out.srcpack> [portal|portal2]
// The game is found from the folder (its gameinfo.txt) unless named. The pack holds the player's own game files: it is for their own
// use and must not be shared.
import fs from 'node:fs';
import path from 'node:path';
import { GAMES, wanted, detect, missingLibraries, packHeader } from './files.js';

const [dir, out, named] = process.argv.slice(2);
if (!dir || !out) { console.log('usage: node pack.mjs "<install folder>" <out.srcpack> [portal|portal2]'); process.exit(2); }

const all = [];
(function walk(d, rel) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(path.join(d, e.name), r);
    else if (e.isFile()) all.push(r);
  }
})(dir, '');

const found = detect(all);
const game = named || (found.length === 1 ? found[0] : null);
if (!game || !GAMES[game]) { console.log(found.length ? `several games here (${found.join(', ')}): name one` : 'no Portal or Portal 2 gameinfo.txt in that folder'); process.exit(1); }
const missing = missingLibraries(game, all);
if (missing.length) console.log(`warning: missing ${missing.join(', ')}. The page needs the game's Linux files; a Windows (Proton) install doesn't have them.`);

const entries = all.filter((p) => wanted(game, p)).sort().map((p) => [p, fs.statSync(path.join(dir, p)).size]);
const { head, files } = packHeader(game, entries);
const fd = fs.openSync(out, 'w');
fs.writeSync(fd, head);
let bytes = 0;
const buf = Buffer.alloc(8 << 20);
for (const [p, size] of files) {
  const src = fs.openSync(path.join(dir, p), 'r');
  for (let at = 0; at < size;) { const n = fs.readSync(src, buf, 0, Math.min(buf.length, size - at), at); if (!n) throw new Error('short read: ' + p); fs.writeSync(fd, buf, 0, n); at += n; }
  fs.closeSync(src);
  bytes += size;
  if (process.stdout.isTTY) process.stdout.write(`\r${GAMES[game].title}: ${(bytes / 2 ** 30).toFixed(2)} GB`);
}
fs.closeSync(fd);
console.log(`\n${out}: ${GAMES[game].title}, ${files.length} files, ${(fs.statSync(out).size / 2 ** 30).toFixed(2)} GB`);
