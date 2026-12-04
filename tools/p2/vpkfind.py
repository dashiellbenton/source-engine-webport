#!/usr/bin/env python3
"""List entries in the install's VPKs whose path contains any argument, first match per search path order. --cat prints the text.
Local inspection only; nothing it reads is copied into the repo."""
import os, struct, sys
ROOT = "/home/dbenton/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Portal 2"
PATHS = ['update', 'portal2_dlc2', 'portal2_dlc1', 'portal2', 'platform']


def cstr(b, p):
    e = b.index(b'\0', p)
    return b[p:e].decode('latin1'), e + 1


def entries(d):
    b = open(os.path.join(ROOT, d, 'pak01_dir.vpk'), 'rb').read()
    _, ver, tree = struct.unpack_from('<III', b, 0)
    hdr = 12 if ver == 1 else 28
    p = hdr
    while True:
        ext, p = cstr(b, p)
        if not ext:
            return
        while True:
            dr, p = cstr(b, p)
            if not dr:
                break
            while True:
                fn, p = cstr(b, p)
                if not fn:
                    break
                _, pre, arc, off, ln, _ = struct.unpack_from('<IHHIIH', b, p)
                p += 18
                preb = b[p:p + pre]
                p += pre
                yield (dr + '/' + fn + '.' + ext).lower(), arc, off, ln, preb, hdr + tree


def read(d, e):
    _, arc, off, ln, preb, base = e
    name = 'pak01_dir.vpk' if arc == 0x7fff else 'pak01_%03d.vpk' % arc
    with open(os.path.join(ROOT, d, name), 'rb') as f:
        f.seek(base + off if arc == 0x7fff else off)
        return preb + f.read(ln)


if __name__ == '__main__':
    cat = '--cat' in sys.argv
    want = [a for a in sys.argv[1:] if a != '--cat']
    for d in PATHS:
        if not os.path.exists(os.path.join(ROOT, d, 'pak01_dir.vpk')):
            continue
        for e in entries(d):
            if any(w in e[0] for w in want):
                print(d, e[0], e[3] + len(e[4]))
                if cat:
                    data = read(d, e)
                    print(data.decode('utf-16') if data[:2] == b'\xff\xfe' else data.decode('latin1'))
