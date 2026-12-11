#!/bin/bash
# Builds the minimal static ffmpeg that engine-src/video/video_bink links for the web (Bink video and audio decoders and the Bink
# demuxer only; LGPL 2.1+, linked into its own side module libvideo_bink.so so it stays replaceable).
#   tools/build_ffmpeg.sh            installs into FFMPEG_DIR (default ~/ffmpeg-src/install); does nothing if it is already there
# Needs emcc on PATH (or EMSDK_ENV). Source: the release tarball from ffmpeg.org, checked against its SHA-256.
set -e
VER=7.1.1
SHA=733984395e0dbbe5c046abda2dc49a5544e7e0e1e2366bba849222ae9e3a03b1
FFMPEG_DIR=${FFMPEG_DIR:-$HOME/ffmpeg-src/install}
SRC=${FFMPEG_SRC:-$(dirname "$FFMPEG_DIR")}
[ -f "$FFMPEG_DIR/lib/libavcodec.a" ] && [ -f "$FFMPEG_DIR/lib/libavformat.a" ] && [ -f "$FFMPEG_DIR/lib/libavutil.a" ] && [ -f "$FFMPEG_DIR/COPYING.LGPLv2.1" ] && exit 0
command -v emcc > /dev/null || source "${EMSDK_ENV:-$HOME/portal-1-staticrecomp/emsdk/emsdk_env.sh}" > /dev/null 2>&1
mkdir -p "$SRC"; cd "$SRC"
[ -f ffmpeg-$VER.tar.xz ] || curl -fsSL -o ffmpeg-$VER.tar.xz https://ffmpeg.org/releases/ffmpeg-$VER.tar.xz
echo "$SHA  ffmpeg-$VER.tar.xz" | sha256sum -c -
[ -d ffmpeg-$VER ] || tar xf ffmpeg-$VER.tar.xz
cd ffmpeg-$VER
emconfigure ./configure --prefix="$FFMPEG_DIR" --target-os=none --arch=x86_32 --enable-cross-compile \
  --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
  --disable-asm --disable-x86asm --disable-inline-asm --disable-programs --disable-doc --disable-debug \
  --disable-everything --disable-network --disable-autodetect --disable-swresample --disable-swscale --disable-avdevice \
  --disable-avfilter --disable-postproc --disable-pthreads --disable-w32threads --disable-os2threads \
  --enable-decoder=bink,binkaudio_rdft,binkaudio_dct --enable-demuxer=bink --enable-parser=none \
  --extra-cflags='-O2 -fPIC -pthread' --extra-ldflags=-pthread > configure.out
emmake make -j"${BUILD_JOBS:-2}" > make.out
emmake make install > /dev/null
cp COPYING.LGPLv2.1 "$FFMPEG_DIR/"
