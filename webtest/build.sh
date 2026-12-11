#!/usr/bin/env bash
# Links the fork's launcher for the local renderer test, with game files from the local server.
set -e
cd "$(dirname "$0")/../engine-src"
command -v emcc > /dev/null || source "${EMSDK_ENV:-$HOME/portal-1-staticrecomp/emsdk/emsdk_env.sh}" > /dev/null 2>&1
O=../webtest/out; mkdir -p $O
libs=""; for lib in build/install/*.so; do n=$(basename $lib .so); [ $n = libvideo_bink ] || libs="$libs -l${n#lib}"; done
# The Bink movie module (ffmpeg) goes last, so adding it moves none of the other libraries' memory or table slots
[ -f build/install/libvideo_bink.so ] && libs="$libs -lvideo_bink"
# VScript for the lifted server: open-source Squirrel 3 (recon/squirrel, MIT; SQUIRREL_DIR for another checkout) and bridge/p2sq.cpp, linked into the page as objects so the
# br_sq_* exports stay. Same flags as the fork's libraries. Squirrel's compiler reports errors with longjmp; it uses no C++ exceptions.
SQ=${SQUIRREL_DIR:-../recon/squirrel}; SQO=../webtest/out/sq; mkdir -p $SQO
SQF="-std=c++11 -w -O2 -fPIC -pthread -sSHARED_MEMORY=1 -I$SQ/include -I$SQ/squirrel"
for f in $SQ/squirrel/*.cpp $SQ/sqstdlib/sqstdmath.cpp $SQ/sqstdlib/sqstdstring.cpp $SQ/sqstdlib/sqstdrex.cpp ../bridge/p2sq.cpp; do
  b=$(basename $f .cpp); [ $SQO/$b.o -nt $f ] || em++ $SQF -c $f -o $SQO/$b.o
done
sqobjs=$(ls $SQO/*.o)
# The heap cap below the lifted regions (webtest/sbrk_cap.c), wrapping sbrk for every caller
emcc -O2 -fPIC -pthread -sSHARED_MEMORY=1 -I"$(dirname "$(command -v emcc)")/system/lib/mimalloc/include" -c ../webtest/sbrk_cap.c -o $O/sbrk_cap.o
# Fast host stubs (adapters.js p2fastStubs): webtest/fast_stubs.wat, embedded as base64 in a generated pre-js
wat2wasm --enable-threads ../webtest/fast_stubs.wat -o $O/fast_stubs.wasm
echo "Module.p2fastStubsWasm = '$(base64 -w0 $O/fast_stubs.wasm)';" > $O/fast_stubs.gen.js
# Stack: thread stacks as big as the main one, and the stack pointer checked on every function entry (wasm has no guard page, so an
# overflow would otherwise overwrite the thread's pthread struct and TLS slots and crash later in pthread_setspecific). The main stack is
# 16 MB: the client's polyhedron cache (mathlib ClipLinkedGeometry) stackallocs inside its loops and overflowed 4 MB on sp_a2_sphere_peek.
emcc -sUSE_BZIP2=1 -sUSE_SDL=2 -sUSE_FREETYPE=1 -sUSE_LIBJPEG=1 -sUSE_LIBPNG -sMALLOC=mimalloc \
  -sMAIN_MODULE -sINITIAL_MEMORY=2047mb -sSHARED_MEMORY=1 -sUSE_PTHREADS -sPTHREAD_POOL_SIZE=8 -sPTHREAD_POOL_SIZE_STRICT=2 \
  -sFULL_ES3 -sSTACK_SIZE=16mb -sDEFAULT_PTHREAD_STACK_SIZE=4mb -sSTACK_OVERFLOW_CHECK=2 -sFORCE_FILESYSTEM=1 --shell-file=emscripten/shell.html \
  --pre-js $O/fast_stubs.gen.js --pre-js ../webtest/lifted.js --pre-js ../webtest/adapters.js --pre-js ../webtest/server_move.js --pre-js ../webtest/client_lift.js --pre-js ../webtest/pre.js -sEXPORTED_RUNTIME_METHODS=FS,addRunDependency,removeRunDependency,wasmMemory,wasmTable \
  -L build/install/ build/launcher_main/libhl2_launcher.a $sqobjs $O/sbrk_cap.o -Wl,--wrap=sbrk $libs -o $O/hl2_launcher.html
cp build/install/*.so $O/
cp ../webtest/lifted_shaders.json ../webtest/lifted_shaders_p1.json $O/
cp ../webtest/lifted_client.json ../webtest/warm_portal.json ../webtest/warm_portal2.json $O/
cp ../webtest/lift_test.html $O/
ls -la $O/hl2_launcher.* | awk '{print $5,$NF}'
