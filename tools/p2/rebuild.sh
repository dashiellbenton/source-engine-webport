#!/bin/bash
# Rebuild the fork's engine and the local test page. Pass "configure" to reconfigure first.
source /home/dbenton/portal-1-staticrecomp/emsdk/emsdk_env.sh >/dev/null 2>&1
cd "$(dirname "$0")/../../engine-src" || exit 1
export CC=emcc CXX=em++ LINKFLAGS=--profiling-funcs
if [ "$1" = configure ]; then
  python3 waf configure -T release --notests -4 --togles --emscripten --disable-warns --build-games=portal --prefix=build/install 2>&1 | tail -1 | cut -c1-100
fi
python3 waf install -j${BUILD_JOBS:-2} 2>&1 | grep -E 'error|finished' | cut -c1-170 | head -12
bash ../webtest/build.sh 2>&1 | tail -1
