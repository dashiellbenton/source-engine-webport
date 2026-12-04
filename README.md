# Source engine in the browser: Portal and Portal 2 (work in progress)

An experiment in running Portal and Portal 2 in a web browser: a Source engine built with Emscripten, plus a translator that turns
the games' own Linux libraries (`server.so`, `client.so`, the shader library) into WebAssembly so they can run in the page.

**This is an early beta.** Expect bugs, missing features, and chambers that can't be finished yet.

## Please read

- **Not for commercial use.** This project is not sold, and must not be sold, bundled with paid products, or used to make money in any
  way.
- **Not affiliated with or endorsed by Valve.** Portal, Portal 2, Half-Life and Source are trademarks of Valve Corporation. All rights to
  the games belong to Valve.
- **No game content is included.** This repository and its releases have no maps, models, textures, sounds, scripts, demos or game
  binaries. The port only runs with a copy of the game that you own: the game's files are read from your own install, in your own
  browser, and its libraries are translated on your own machine. The port's code does name addresses and interface layouts inside
  those libraries, which it needs to talk to them (interoperability).
- **The engine is based on leaked Valve source code** (see "What is in here"). It is the only Valve code in this repository.
- **Takedown:** I am willing to take down this repository if anyone from Valve or Valve's team messages me.
- Provided as is, for research and education, with no warranty.

## Playing

You need:

- A copy of **Portal** and/or **Portal 2** that you own on Steam. Linux and Windows installs both work. The page translates the
  game's **Linux** libraries, so a Windows install also needs those once: in Steam's console (`steam://open/console`) run
  `download_depot 400 404` for Portal or `download_depot 620 624` for Portal 2, then pick the folder it names
  (`steamapps/content/app_<app>/depot_<depot>`) when the launcher asks. The launcher keeps them in the browser after that.
- A desktop Chromium-based browser (Chrome, Edge, Brave, Helium...) with hardware WebGL 2. Firefox and Safari are untested.

Steps:

1. Open the hosted copy at <https://dashiellbenton.github.io/source-engine-webport/> and skip to step 3, or download the release zip
   and unpack it.
2. Serve the unpacked folder from any static web server, for example `python3 -m http.server 8000` inside it, then open
   `http://localhost:8000/`. Opening `index.html` straight from disk (`file://`) doesn't work. The page needs cross-origin isolation for
   its threads; a small service worker (`coi-sw.js`) adds the headers on servers that don't send them, after one automatic reload.
3. Click **Pick install folder** and choose the game's folder, such as `steamapps/common/Portal 2`. The browser asks whether to let the
   page see the folder. Nothing is uploaded: the files are read locally as the game needs them.
4. Pick the game if the folder has both, keep or change the start map, and click **Start**.

### Packing your install into one file

Picking a folder with thousands of files takes a moment each time. You can pack your install into one `.srcpack` file instead and open
that with **Open .srcpack file**:

- In the launcher, after picking the folder: **Save as .srcpack** (Chromium browsers).
- Or from a terminal, with Node.js 18 or newer: `node pack.mjs "<path to the install folder>" portal2.srcpack`
  (for a Windows install add `--libs "<path to the depot folder>"`)

A pack is a copy of your own game files. Keep it to yourself: sharing it means sharing Valve's game.

### Known issues

- Portal's main menu isn't drawn yet, so the launcher starts in a map (`testchmb_a_00`). Clear the start map field to get the menu.
- Rendering and physics differences from the desktop game in some chambers; see the issue tracker.
- Sound is off.

## What is in here

- `engine-src/`: the engine. It is a fork of the publicly available repository at
  <https://github.com/weliveinhell/source-engine>, with this port's changes (Emscripten build, WebGL, and the glue that hosts the
  translated game libraries). Files marked "Port code, not Valve's" are new.
- `lifter/`: the x86 to WebAssembly translator and its runtime.
- `webtest/`: the browser side: the page's adapters between the translated game code and the engine, and a local test server.
- `release/`: the launcher page, the pack tool, and the release build script.
- `bridge/`, `tools/`: build helpers, test drivers and inspection scripts.

## Building

Requirements: Emscripten (the version in `tools/p2/rebuild.sh`), Node.js, Python 3, `zip`.

- `release/build.sh` builds the engine and the page and writes `dist/source-web/` and `dist/source-web-<date>.zip`.
  `release/build.sh --no-engine` repackages the last build. Set `EMSDK_ENV` to your `emsdk_env.sh` (or have `emcc` on PATH) and
  `SQUIRREL_DIR` to a checkout of [Squirrel](https://github.com/albertodemichelis/squirrel) (commit `f9267f2`). Emscripten
  4.0.9 needs the port's patch to its WebGL library first: `patch -p1 -d "<emsdk>/upstream/emscripten" < tools/emscripten/libwebgl-4.0.9.patch`
  (without it the engine stops with "failed to lock vertex buffer").
- `.github/workflows/pages.yml` does the same on GitHub: it builds every pull request and publishes `main` to GitHub Pages (enable
  Pages with "GitHub Actions" as the source in the repository's settings).
- For development, `tools/p2/rebuild.sh` rebuilds the engine and the test page, and `webtest/serve.js` serves it with a local install
  (edit the install paths at its top).
