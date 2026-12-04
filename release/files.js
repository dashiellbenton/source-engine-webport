// Which of a game install's files the web port reads, shared by the launcher page (release/index.html) and the pack tool
// (release/pack.mjs). Paths are relative to the install folder ("Portal 2/", "Portal/") and use forward slashes.
//
// Pack file (.srcpack): "SRCPACK1", then the header's length (uint32, little endian), then the header as UTF-8 JSON
// { "game": "portal" | "portal2", "files": [[path, size, offset]...] } with offsets from the start of the pack, then the files' bytes.

export const GAMES = {
  portal2: {
    title: 'Portal 2',
    gameinfo: 'portal2/gameinfo.txt',
    // the folders the engine searches (the local test server's roots: webtest/serve.js)
    roots: ['portal2', 'platform', 'update', 'portal2_dlc1', 'portal2_dlc2'],
    // the game's own Linux libraries, translated in the page
    libraries: ['bin/linux32/stdshader_dx9.so', 'bin/linux32/vscript.so', 'portal2/bin/linux32/server.so', 'portal2/bin/linux32/client.so'],
    // a Windows install has the same game data but Windows binaries; the Linux ones are this Steam depot
    appid: 620, linuxDepot: 624,
  },
  portal: {
    title: 'Portal',
    gameinfo: 'portal/gameinfo.txt',
    roots: ['portal', 'hl2', 'platform'],
    libraries: ['bin/stdshader_dx9.so'],
    appid: 400, linuxDepot: 404,
  },
};

// Inside the roots, binaries folders and the sound cache are left out (the engine's own code replaces the first, the second is rebuilt)
export function wanted(game, path) {
  const G = GAMES[game];
  if (G.libraries.includes(path)) return true;
  const parts = path.split('/');
  if (!G.roots.includes(parts[0]) || parts.length < 2) return false;
  for (let i = 1; i < parts.length - 1; i++) if (parts[i] === 'bin' || (parts[i] === 'soundcache' && parts[i - 1] === 'maps')) return false;
  return true;
}

// Games whose gameinfo.txt is among the paths
export function detect(paths) {
  const set = new Set(paths);
  return Object.keys(GAMES).filter((g) => set.has(GAMES[g].gameinfo));
}

// Library files the game needs that the paths don't have (a Windows-only install has none of them)
export function missingLibraries(game, paths) {
  const set = new Set(paths);
  return GAMES[game].libraries.filter((l) => !set.has(l));
}

// The game's libraries among paths picked from a downloaded Linux depot (Steam's console: download_depot <appid> <depot>, which
// writes steamapps/content/app_<appid>/depot_<depot>/) or any folder holding them at their install-relative paths:
// returns [[library path, index into paths]...]
export function findLibraries(game, paths) {
  const found = [];
  for (const lib of GAMES[game].libraries) {
    const i = paths.findIndex((p) => p === lib || p.endsWith('/' + lib));
    if (i >= 0) found.push([lib, i]);
  }
  return found;
}

// Header bytes for a pack of these [path, size] entries, and the entries with their offsets
export function packHeader(game, entries) {
  const enc = new TextEncoder();
  // offsets depend on the header's length, which depends on the offsets' digits: settle it in two passes
  let headerLength = 0, files, json;
  for (let pass = 0; pass < 3; pass++) {
    let at = 12 + headerLength;
    files = entries.map(([path, size]) => { const f = [path, size, at]; at += size; return f; });
    json = enc.encode(JSON.stringify({ game, files }));
    if (json.length === headerLength) break;
    headerLength = json.length;
  }
  const head = new Uint8Array(12 + json.length);
  head.set(enc.encode('SRCPACK1'), 0);
  new DataView(head.buffer).setUint32(8, json.length, true);
  head.set(json, 12);
  return { head, files };
}

// Parses a pack's header from its first bytes (read at least 12, then 12 + the length it names)
export function headerLength(first12) {
  if (new TextDecoder().decode(first12.subarray(0, 8)) !== 'SRCPACK1') throw new Error('not a .srcpack file');
  return 12 + new DataView(first12.buffer, first12.byteOffset).getUint32(8, true);
}
export function readHeader(bytes) {
  return JSON.parse(new TextDecoder().decode(bytes.subarray(12)));
}
