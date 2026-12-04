#!/usr/bin/env python3
"""Brushes of a map's world model that touch a box: bsp_brushes.py MAP x0 y0 z0 x1 y1 z1. Prints each brush's contents and planes.
Local inspection only (reads the installed map)."""
import os, struct, sys
ROOT = "/home/dbenton/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Portal 2"
b = open(os.path.join(ROOT, 'portal2/maps', sys.argv[1] + '.bsp'), 'rb').read()
lo, hi = [float(v) for v in sys.argv[2:5]], [float(v) for v in sys.argv[5:8]]
lump = lambda i: struct.unpack_from('<ii', b, 8 + i * 16)
po, pl = lump(1); planes = [struct.unpack_from('<4f', b, po + k * 20) for k in range(pl // 20)]
bo, bl = lump(18); brushes = [struct.unpack_from('<3i', b, bo + k * 12) for k in range(bl // 12)]
so, sl = lump(19); sides = [struct.unpack_from('<HhhBB', b, so + k * 8) for k in range(sl // 8)]
for bi, (first, num, contents) in enumerate(brushes):
    ps = [planes[sides[first + k][0]] for k in range(num)]
    # box outside a plane: every corner in front of it
    out = False
    for nx, ny, nz, d in ps:
        near = sum(n * (lo[k] if n > 0 else hi[k]) for k, n in enumerate((nx, ny, nz)))
        if near > d + 0.01: out = True; break
    if out: continue
    print('brush %d contents 0x%x' % (bi, contents))
    for k in range(num):
        s = sides[first + k]; nx, ny, nz, d = planes[s[0]]
        print('   n (%.3f %.3f %.3f) d %.2f%s%s' % (nx, ny, nz, d, ' bevel' if s[3] else '', ' thin' if s[4] else ''))
