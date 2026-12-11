#!/usr/bin/env python3
"""Map addresses of one build of an i386 ELF library to another build of the same library (a Steam update that moved code).

Samples 24-byte anchors through the old file's sections, finds each one in the new file near its old place (nearest exact match), and
keeps the runs where neighbouring anchors agree on the shift. An address maps by the shift of the anchors around it; an address whose
neighbours disagree (inside code that changed) reports None, so it can be checked by hand.

  addr_delta.py OLD.so NEW.so                 summary of the shifts per section
  addr_delta.py OLD.so NEW.so 0x18ab5bc ...   map image offsets (what the port's JS adds to the image base)
  addr_delta.py OLD.so NEW.so --json out.json  write the piecewise table: [[old_start, old_end, shift], ...]
"""
import bisect, json, struct, sys

ANCHOR, STEP, WINDOW = 24, 64, 0x40000


def sections(path):
    d = open(path, 'rb').read()
    shoff, = struct.unpack_from('<I', d, 0x20)
    shentsize, shnum, shstrndx = struct.unpack_from('<HHH', d, 0x2e)
    hdr = [struct.unpack_from('<IIIIIIIIII', d, shoff + i * shentsize) for i in range(shnum)]
    strtab = hdr[shstrndx][4]
    out = {}
    for h in hdr:
        name = d[strtab + h[0]:d.index(b'\0', strtab + h[0])].decode()
        out[name] = {'addr': h[3], 'off': h[4], 'size': h[5], 'type': h[1]}
    return d, out


def build(old_path, new_path):
    od, osec = sections(old_path)
    nd, nsec = sections(new_path)
    table = []
    for name in ('.text', '.rodata', '.data.rel.ro', '.data', '.init_array', '.eh_frame', '.gcc_except_table'):
        if name not in osec or name not in nsec or osec[name]['type'] == 8:  # NOBITS (.bss) has no bytes; see below
            continue
        o, n = osec[name], nsec[name]
        points = []  # (old addr, shift)
        for off in range(0, o['size'] - ANCHOR, STEP):
            chunk = od[o['off'] + off:o['off'] + off + ANCHOR]
            if len(set(chunk)) < 6:  # padding and zero runs match anywhere
                continue
            old_addr = o['addr'] + off
            guess = n['off'] + off + (n['addr'] - o['addr'])
            lo, hi = max(n['off'], guess - WINDOW), min(n['off'] + n['size'], guess + WINDOW)
            a = nd.find(chunk, guess, hi)
            b = nd.rfind(chunk, lo, guess + ANCHOR)
            cands = [x for x in (a, b) if x >= 0]
            if not cands:
                continue
            best = min(cands, key=lambda x: abs(x - guess))
            new_addr = best - n['off'] + n['addr']
            points.append((old_addr, new_addr - old_addr))
        # runs of agreeing neighbours: a shift is trusted where at least 3 anchors in a row agree
        runs = []
        k = 0
        while k < len(points):
            j = k
            while j + 1 < len(points) and points[j + 1][1] == points[k][1]:
                j += 1
            if j - k >= 2:
                runs.append([points[k][0], points[j][0] + STEP, points[k][1], name])
            k = j + 1
        table += runs
    # .bss: the same shift as the end of .data (it follows it), checked against the section headers
    if '.bss' in osec and '.bss' in nsec:
        table.append([osec['.bss']['addr'], osec['.bss']['addr'] + osec['.bss']['size'], nsec['.bss']['addr'] - osec['.bss']['addr'], '.bss'])
    table.sort()
    return table


def lookup(table, starts, a):
    i = bisect.bisect_right(starts, a) - 1
    if i >= 0 and table[i][0] <= a < table[i][1]:
        return a + table[i][2], table[i][3]
    # between two runs that agree: the same shift
    if 0 <= i < len(table) - 1 and table[i][2] == table[i + 1][2] and table[i][1] <= a < table[i + 1][0]:
        return a + table[i][2], table[i][3]
    return None, None


if __name__ == '__main__':
    old_path, new_path = sys.argv[1:3]
    table = build(old_path, new_path)
    starts = [t[0] for t in table]
    rest = sys.argv[3:]
    if rest and rest[0] == '--json':
        json.dump([t[:3] for t in table], open(rest[1], 'w'))
        rest = []
    if not rest:
        last = None
        for t in table:
            if (t[3], t[2]) != last:
                print(f'{t[3]:<14} from {t[0]:#010x} shift {t[2]:+#x}')
                last = (t[3], t[2])
    for x in rest:
        a = int(x, 16)
        n, sec = lookup(table, starts, a)
        print(f'{a:#x} -> ' + (f'{n:#x} ({sec}, {n - a:+#x})' if n is not None else 'None (changed code: check by hand)'))
