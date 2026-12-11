#!/bin/bash
# Builds the web release: one folder (and a zip of it) to put on any static web server. It holds the engine and launcher built from
# engine-src, the page scripts, the lifter, and the launcher page. No game files: players pick their own install or .srcpack.
#   release/build.sh [--no-engine]        (--no-engine: package the last build instead of rebuilding)
# Output: dist/source-web/ and dist/source-web-<date>.zip. Rebuilds run 2 compile jobs at low priority (BUILD_JOBS to change).
set -e
cd "$(dirname "$0")/.."
ROOT=$PWD
if [ "$1" != --no-engine ]; then nice -n 15 tools/p2/limited.sh bash tools/p2/rebuild.sh; fi

OUT=dist/source-web
rm -rf "$OUT"; mkdir -p "$OUT/lifter/node_modules/iced-x86"
# the engine page and its modules (webtest/build.sh's output)
cp webtest/out/hl2_launcher.html webtest/out/hl2_launcher.js webtest/out/hl2_launcher.wasm webtest/out/*.so "$OUT/"
# libvideo_bink.so holds ffmpeg (LGPL 2.1+): its licence and where its source is (tools/build_ffmpeg.sh builds it)
if [ -f "$OUT/libvideo_bink.so" ]; then
  FF=${FFMPEG_DIR:-$HOME/ffmpeg-src/install}; mkdir -p "$OUT/licenses/ffmpeg"; cp "$FF/COPYING.LGPLv2.1" "$OUT/licenses/ffmpeg/"
  printf '%s\n' 'libvideo_bink.so contains FFmpeg 7.1.1 (https://ffmpeg.org), licensed under the GNU LGPL 2.1 or later (COPYING.LGPLv2.1).' \
    'Source: https://ffmpeg.org/releases/ffmpeg-7.1.1.tar.xz, built unmodified by tools/build_ffmpeg.sh in this project (Bink decoders and demuxer only).' \
    'The library is a separate module loaded at run time, so it can be replaced with another build of FFmpeg.' > "$OUT/licenses/ffmpeg/README.txt"
fi
cp webtest/out/lifted_shaders.json webtest/out/lifted_shaders_p1.json webtest/out/lifted_client.json webtest/out/warm_portal.json webtest/out/warm_portal2.json "$OUT/"
# the lifter, loaded by the page at run time (its own sources and iced-x86, MIT)
cp lifter/lifter.js lifter/discover.js lifter/elf.js lifter/guest_runtime.js "$OUT/lifter/"
cp lifter/node_modules/iced-x86/iced_x86.js lifter/node_modules/iced-x86/iced_x86_bg.wasm lifter/node_modules/iced-x86/LICENSE.txt lifter/node_modules/iced-x86/package.json "$OUT/lifter/node_modules/iced-x86/"
# the launcher, the pack tool and the notes
cp release/index.html release/pack.html release/style.css release/common.js release/files.js release/coi-sw.js release/pack.mjs release/package.json "$OUT/"
cp README.md "$OUT/README.md"

# nothing from a game install may be in here
if find "$OUT" -iname '*.vpk' -o -iname '*.bsp' -o -iname '*.vtf' -o -iname '*.mdl' -o -iname 'gameinfo.txt' -o -iname '*.srcpack' | grep -q .; then
  echo "game files found in $OUT: not packaging"; exit 1
fi

ZIP=dist/source-web-$(date +%Y%m%d).zip
rm -f "$ZIP"; (cd dist && zip -qr "$(basename "$ZIP")" source-web)
echo "$OUT ($(du -sh "$OUT" | cut -f1)), $ZIP ($(du -sh "$ZIP" | cut -f1))"
