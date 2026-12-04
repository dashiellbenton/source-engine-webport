#!/usr/bin/env python3
"""How much of a library do these functions reach by direct calls? Usage: reach.py <objdump.txt> <vt.js output> [--stop 0xaddr,...]
Reports reached functions, code size, PLT imports, and indirect call sites. Local inspection only."""
import re, sys, collections
dis, vt = sys.argv[1], sys.argv[2]
stop = set(int(x, 16) for x in sys.argv[sys.argv.index('--stop') + 1].split(',')) if '--stop' in sys.argv else set()
insn = {}; order = []
syms = {}
for l in open(dis, errors='ignore'):
    m = re.match(r'\s*([0-9a-f]+):\t(.*)', l)
    if m:
        a = int(m.group(1), 16); insn[a] = m.group(2).strip(); order.append(a)
        continue
    m = re.match(r'([0-9a-f]+) <([^>]+)>:', l)
    if m: syms[int(m.group(1), 16)] = m.group(2)
idx = {a: i for i, a in enumerate(order)}
roots = [int(a, 16) for _, a in re.findall(r'^\s*(\d+)\s+([0-9a-f]+)\s', open(vt).read(), re.M)]
roots = [r for r in roots if r in idx]
seen = set(); work = list(roots); size = 0; plt = collections.Counter(); indirect = collections.Counter(); globs = set()
while work:
    f = work.pop()
    if f in seen or f in stop: continue
    seen.add(f)
    # walk linear until ret/unconditional tail, following local jumps
    q = [f]; vis = set()
    while q:
        a = q.pop()
        while a in idx and a not in vis:
            vis.add(a); t = insn[a]
            m = re.match(r'(call|jmp|j[a-z]+)\s+([0-9a-f]+)(?: <([^>]+)>)?', t)
            if m:
                tgt = int(m.group(2), 16); name = m.group(3) or ''
                if name.endswith('@plt'): plt[name.split('@')[0]] += 1
                elif m.group(1) == 'call': work.append(tgt)
                elif m.group(1) == 'jmp':
                    # a jump outside a small range is a tail call
                    if abs(tgt - a) > 0x4000: work.append(tgt)
                    else: q.append(tgt)
                    break
                else: q.append(tgt)
            elif t.startswith('call'):
                m2 = re.search(r'\*(0x[0-9a-f]+)?\(%e', t)
                if m2: indirect[m2.group(1) or '0'] += 1
            elif t.startswith('ret') or t.startswith('hlt') or t.startswith('jmp'): break
            for g in re.findall(r'\b0x([0-9a-f]{6,8})\b', t):
                g = int(g, 16)
                if g > 0x1000: globs.add(g)
            i = idx[a] + 1
            a = order[i] if i < len(order) else None
    size += len(vis)
print('roots', len(roots), 'functions', len(seen), 'instructions', size, 'absolute refs', len(globs))
print('plt imports', len(plt), plt.most_common(40))
print('indirect by vtable offset', indirect.most_common(25))
