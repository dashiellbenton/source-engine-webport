#!/usr/bin/env python3
"""List global pointers that code reached from a vtable by direct calls loads and then calls through. Usage: reach_globals.py <objdump.txt> <vt.js output>. Local inspection only."""
import re, sys, collections
insn = {}; order = []
for l in open(sys.argv[1], errors='ignore'):
    m = re.match(r'\s*([0-9a-f]+):\t(.*)', l)
    if m:
        a = int(m.group(1), 16); insn[a] = re.sub(r' <[^>]*>', '', m.group(2).strip()); order.append(a)
idx = {a: i for i, a in enumerate(order)}
work = [int(a, 16) for _, a in re.findall(r'^\s*(\d+)\s+([0-9a-f]+)\s', open(sys.argv[2]).read(), re.M)]
seen = set(); vis = set()
while work:
    f = work.pop()
    if f in seen or f not in idx: continue
    seen.add(f); q = [f]
    while q:
        a = q.pop()
        while a in idx and a not in vis:
            vis.add(a); t = insn[a]
            m = re.match(r'(call|jmp|j[a-z]+)\s+([0-9a-f]+)$', t)
            if m:
                tgt = int(m.group(2), 16)
                if m.group(1) == 'call': work.append(tgt)
                elif m.group(1) == 'jmp':
                    if abs(tgt - a) > 0x4000: work.append(tgt)
                    else: q.append(tgt)
                    break
                else: q.append(tgt)
            elif t.startswith(('ret', 'hlt', 'jmp')): break
            i = idx[a] + 1
            a = order[i] if i < len(order) else None
found = collections.Counter()
for a in vis:
    m = re.match(r'mov\s+0x(1[0-9a-f]{6}),%(e[a-z]{2})$', insn[a])
    if not m: continue
    i = idx[a]; w = [insn.get(order[i + k], '') for k in range(1, 10) if i + k < len(order)]
    if any(re.match(r'mov\s+\(%' + m.group(2) + r'\),%e[a-z]{2}$', x) for x in w) and any(x.startswith('call   *0x') or x.startswith('call   *(') for x in w):
        found[m.group(1)] += 1
print(len(seen), 'functions')
print(' '.join('0x' + k for k, _ in found.most_common()))
