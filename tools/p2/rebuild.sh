#!/bin/bash
# Rebuild the fork's engine and the local test page. Pass "configure" to reconfigure first (done anyway on a fresh checkout).
# EMSDK_ENV: emsdk's emsdk_env.sh (default: this machine's; skipped when emcc is already on PATH, as in CI)
# BUILD_JOBS: compile jobs (default 2). VERBOSE=1: full output, and the script fails when a step fails (CI).
EMSDK_ENV=${EMSDK_ENV:-$HOME/portal-1-staticrecomp/emsdk/emsdk_env.sh}
command -v emcc > /dev/null || source "$EMSDK_ENV" > /dev/null 2>&1
cd "$(dirname "$0")/../../engine-src" || exit 1
export CC=emcc CXX=em++ LINKFLAGS=--profiling-funcs
if [ -n "$VERBOSE" ]; then
  set -eo pipefail
  [ "$1" = configure ] || [ ! -d build/c4che ] && python3 waf configure -T release --notests -4 --togles --emscripten --disable-warns --build-games=portal --prefix=build/install
  python3 waf install -j${BUILD_JOBS:-2}
  bash ../webtest/build.sh
  exit
fi
if [ "$1" = configure ] || [ ! -d build/c4che ]; then
  python3 waf configure -T release --notests -4 --togles --emscripten --disable-warns --build-games=portal --prefix=build/install 2>&1 | tail -1 | cut -c1-100
fi
python3 waf install -j${BUILD_JOBS:-2} 2>&1 | grep -E 'error|finished' | cut -c1-170 | head -12
bash ../webtest/build.sh 2>&1 | tail -1
