#!/usr/bin/env python3
"""Print disassembly around addresses. Usage: at.py <objdump.txt> <before> <after> <hexaddr>... Local inspection only."""
import re, sys
lines = open(sys.argv[1], errors='ignore').read().split('\n')
A = lambda l: (lambda m: int(m.group(1), 16) if m else 0)(re.match(r'\s*([0-9a-f]+):', l))
T = lambda l: re.sub(r' <[^>]*>', '', l.split('\t')[-1])
before, after = int(sys.argv[2]), int(sys.argv[3])
for h in sys.argv[4:]:
    a = int(h, 16)
    k = next(i for i, l in enumerate(lines) if A(l) == a)
    print('=== ' + h)
    print('\n'.join('%x %s' % (A(x), T(x)[:52]) for x in lines[k - before:k + after]))
