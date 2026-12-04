#!/usr/bin/env python3
"""Prints a class's vtable from a stripped i386 .so, found through its RTTI name.

  vtable.py <lib.so> <mangled name, e.g. 9CLocalize> [count]
"""
import struct, sys

lib, name, count = sys.argv[1], sys.argv[2].encode(), int(sys.argv[3]) if len(sys.argv) > 3 else 60
d = open(lib, 'rb').read()
ph, n = struct.unpack_from('<I', d, 0x1c)[0], struct.unpack_from('<H', d, 0x2c)[0]
segs = [struct.unpack_from('<8I', d, ph + k * 32) for k in range(n)]
segs = [(s[1], s[2], s[4]) for s in segs if s[0] == 1]
o2v = lambda o: [va + o - off for off, va, fs in segs if off <= o < off + fs][0]
nv = o2v(d.find(name + b'\0'))
for j in range(0, len(d) - 4, 4):
    if struct.unpack_from('<I', d, j)[0] == nv:  # typeinfo's name pointer; its vptr is the word before
        ti = o2v(j - 4)
        for q in range(0, len(d) - 8, 4):
            if struct.unpack_from('<II', d, q) == (0, ti):
                fns = struct.unpack_from(f'<{count}I', d, q + 8)
                print(f'vtable {o2v(q + 8):x}:', ' '.join(f'{k}:{f:x}' for k, f in enumerate(fns)))
