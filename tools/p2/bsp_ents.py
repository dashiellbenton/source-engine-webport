#!/usr/bin/env python3
"""Entity classes and static prop models of a map in the install, and which classes the fork has no code for. Local inspection only."""
import os, re, struct, subprocess, sys
ROOT = "/home/dbenton/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Portal 2"
b = open(os.path.join(ROOT, 'portal2/maps', sys.argv[1] + '.bsp'), 'rb').read()
lump = lambda i: struct.unpack_from('<iiii', b, 8 + i * 16)
off, ln, ver, _ = lump(0)
ents = b[off:off + ln].decode('latin1')
blocks = re.findall(r'\{[^{}]*\}', ents)
count, models = {}, {}
for e in blocks:
    m = re.search(r'"classname" "([^"]+)"', e)
    if not m: continue
    c = m.group(1); count[c] = count.get(c, 0) + 1
    mm = re.search(r'"model" "(models/[^"]+)"', e)
    if mm: models.setdefault(c, set()).add(mm.group(1))
src = subprocess.run(['grep', '-rhoE', r'LINK_ENTITY_TO_CLASS\( *[a-zA-Z0-9_]+', 'engine-src/game/server', 'engine-src/game/shared'], capture_output=True, text=True).stdout
have = {x.split('(')[1].strip() for x in src.split('\n') if '(' in x}
print('missing from fork:'); [print(' ', c, count[c], sorted(models.get(c, []))[:6]) for c in sorted(count) if c not in have]
print('present, with models:'); [print(' ', c, count[c], sorted(models[c])) for c in sorted(models) if c in have]
n = struct.unpack_from('<i', b, off := lump(35)[0])[0]; p = off + 4
for i in range(n):
    gid, flags, v, o, l = struct.unpack_from('<iHHii', b, p); p += 16
    if gid == 0x73707270:
        q = o; cnt = struct.unpack_from('<i', b, q)[0]; q += 4
        print('static prop models:', cnt); names = [b[q + k * 128:q + k * 128 + 128].split(b'\0')[0].decode() for k in range(cnt)]; print(' ', names)
