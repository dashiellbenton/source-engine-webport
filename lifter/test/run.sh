#!/usr/bin/env bash
# Build each test source natively and as a static image, lift the image, compare the results.
set -e
cd "$(dirname "$0")"
mkdir -p out
F="-m32 -O1 -fno-pic -fno-pie -fno-stack-protector -fcf-protection=none -msse2 -mfpmath=sse -fno-builtin -fno-tree-vectorize"
for T in cases cases2; do
  gcc $F -DNATIVE $T.c -o out/native -no-pie -lm
  gcc $F $T.c -nostdlib -static -no-pie -Wl,-Ttext=0x10001000 -Wl,--build-id=none -o out/lift.elf
  N=$(./out/native)
  (cd .. && PROBE=$PROBE node test/difftest.js test/out/lift.elf "$N")
done
