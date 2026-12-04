#!/usr/bin/env python3
"""Mnemonic census and function list of an analysed program, to scope the lifter. Read-only; mnemonics and
addresses only.

  python tools/p2/ghidra/census.py <project_dir> <project_name> <program> <out.json>
"""
import collections, json, sys
import pyghidra
proj, pname, prog_name, out = sys.argv[1:5]
pyghidra.start()
project = pyghidra.open_project(proj, pname, create=False)
with pyghidra.program_context(project, '/' + prog_name) as prog:
    c = collections.Counter()
    for ins in prog.getListing().getInstructions(True):
        c[str(ins.getMnemonicString())] += 1
    fn = [(f.getEntryPoint().getOffset(), f.getBody().getNumAddresses()) for f in prog.getFunctionManager().getFunctions(True) if not f.isExternal()]
    json.dump({'mnemonics': c.most_common(), 'functions': fn}, open(out, 'w'))
    tot = sum(c.values()); run = 0
    print('distinct', len(c), 'total', tot)
    for i, (m, n) in enumerate(c.most_common()):
        run += n
        if i in (9, 19, 39, 59, 79, 99, 149):
            print('top', i + 1, 'cover %.3f%%' % (100 * run / tot))
    print(' '.join(f'{m}:{n}' for m, n in c.most_common()))
