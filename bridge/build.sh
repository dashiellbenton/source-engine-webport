#!/usr/bin/env bash
# Builds the bridge as a side module like the fork's own libraries (each keeps its own tier1 and ConVar list), plus a small main.
set -e
cd "$(dirname "$0")"
source /home/dbenton/portal-1-staticrecomp/emsdk/emsdk_env.sh >/dev/null 2>&1
E=../engine-src
mkdir -p out
cp $E/build/install/libtier0.so $E/build/install/libvstdlib.so $E/build/install/libvphysics.so out/
INC="-I$E/public -I$E/public/tier0 -I$E/public/tier1 -I$E/common"
DEF="-DPOSIX=1 -D_POSIX=1 -DPLATFORM_POSIX=1 -DGNUC -DNO_HOOK_MALLOC -DNO_MEMOVERRIDE_NEW_DELETE=1 -DNDEBUG -D_DLL_EXT=.so"
F="-std=c++11 -fpermissive -w -fPIC -pthread -sSHARED_MEMORY=1 -msimd128 -msse -fvisibility=hidden"
em++ $F -O2 $DEF $INC -c p2bridge.cpp -o out/p2bridge.o
SQ=../recon/squirrel
em++ -std=c++11 -w -O2 -fPIC -pthread -sSHARED_MEMORY=1 -fexceptions -fvisibility=hidden -I$SQ/include -c p2sq.cpp -o out/p2sq.o
for f in $SQ/squirrel/*.cpp $SQ/sqstdlib/sqstdmath.cpp $SQ/sqstdlib/sqstdstring.cpp $SQ/sqstdlib/sqstdrex.cpp; do b=$(basename $f .cpp); [ out/sq_$b.o -nt $f ] || em++ -std=c++11 -w -O2 -fPIC -pthread -sSHARED_MEMORY=1 -fexceptions -fvisibility=hidden -I$SQ/include -I$SQ/squirrel -c $f -o out/sq_$b.o; done
SQ=../recon/squirrel
em++ -std=c++11 -w -O2 -fPIC -pthread -sSHARED_MEMORY=1 -fexceptions -fvisibility=hidden -I$SQ/include -c p2sq.cpp -o out/p2sq.o
for f in $SQ/squirrel/*.cpp $SQ/sqstdlib/sqstdmath.cpp $SQ/sqstdlib/sqstdstring.cpp $SQ/sqstdlib/sqstdrex.cpp; do b=$(basename $f .cpp); [ out/sq_$b.o -nt $f ] || em++ -std=c++11 -w -O2 -fPIC -pthread -sSHARED_MEMORY=1 -fexceptions -fvisibility=hidden -I$SQ/include -I$SQ/squirrel -c $f -o out/sq_$b.o; done
em++ $F -O1 $DEF $INC -I$E/public/vphysics -I$E/public/mathlib -c out/gen_vphysics.cpp -o out/gen_vphysics.o
cd out
em++ p2bridge.o gen_vphysics.o p2sq.o sq_*.o ../$E/build/tier1/libtier1.a -L. ./libtier0.so ./libvstdlib.so -sSIDE_MODULE=1 -shared -fexceptions -pthread -sSHARED_MEMORY=1 -fPIC -Wl,--allow-multiple-definition -o libp2bridge.so
cat > main.cpp <<'M'
#include <dlfcn.h>
#include <emscripten.h>
extern "C" EMSCRIPTEN_KEEPALIVE void *p2_sym(const char *name) { return dlsym(RTLD_DEFAULT, name); }
int main() { return 0; }
M
em++ -pthread -sSHARED_MEMORY=1 main.cpp -L. ./libp2bridge.so ./libtier0.so ./libvstdlib.so ./libvphysics.so -sMAIN_MODULE=1 -fexceptions -sUSE_PTHREADS -sPTHREAD_POOL_SIZE=0 \
  -sMALLOC=mimalloc -sINITIAL_MEMORY=2047mb -sSTACK_SIZE=4mb -sMODULARIZE=1 -sEXPORT_NAME=P2Bridge -sENVIRONMENT=node,worker,web \
  -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=wasmMemory,HEAPU8,FS,UTF8ToString,wasmTable,stringToNewUTF8 -o p2bridge.js
ls -la p2bridge.* libp2bridge.so
