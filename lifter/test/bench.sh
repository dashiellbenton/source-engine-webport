#!/usr/bin/env bash
# Speed comparison: build bench.c, print native milliseconds, then lifted milliseconds under node.
set -e
cd "$(dirname "$0")"
mkdir -p out
F="-m32 -O2 -fno-pic -fno-pie -fno-stack-protector -fcf-protection=none -msse2 -mfpmath=sse -fno-builtin -fno-tree-vectorize -fno-inline"
gcc $F -DNATIVE bench.c -o out/bench_native -no-pie
gcc $F bench.c -nostdlib -static -no-pie -Wl,-Ttext=0x10001000 -Wl,--build-id=none -o out/bench.elf
echo native; ./out/bench_native
echo lifted; cd ..; node test/bench.js test/out/bench.elf
