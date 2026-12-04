#!/usr/bin/env python3
"""Read-only probe of an analysed project: who references an address or a string; decompile those functions."""
import os, sys
import pyghidra
proj, pname, prog_name, out = sys.argv[1:5]
targets = sys.argv[5:]
pyghidra.start()
project = pyghidra.open_project(proj, pname, create=False)
with pyghidra.program_context(project, '/' + prog_name) as prog:
    from ghidra.app.decompiler import DecompInterface
    from ghidra.util.task import ConsoleTaskMonitor
    from ghidra.program.flatapi import FlatProgramAPI
    api = FlatProgramAPI(prog)
    dec = DecompInterface(); dec.openProgram(prog); mon = ConsoleTaskMonitor()
    base = prog.getImageBase().getOffset()
    rm = prog.getReferenceManager(); fm = prog.getFunctionManager(); mem = prog.getMemory()
    seen = set()
    with open(out, 'w') as o:
        for t in targets:
            if t.startswith('0x'):
                addrs = [api.toAddr(int(t, 16) + base)]
            else:
                addrs = []
                a = mem.getMinAddress()
                while True:
                    a = mem.findBytes(a, (t + '\0').encode(), None, True, mon)
                    if a is None:
                        break
                    addrs.append(a); a = a.add(1)
            for a in addrs:
                refs = list(rm.getReferencesTo(a))
                o.write(f'// == {t} at {a}: {len(refs)} refs\n')
                for r in refs[:4]:
                    f = fm.getFunctionContaining(r.getFromAddress())
                    if f and f.getEntryPoint() not in seen:
                        seen.add(f.getEntryPoint())
                        c = dec.decompileFunction(f, 120, mon).getDecompiledFunction()
                        o.write(f'// ref from {r.getFromAddress()} {r.getReferenceType()}\n' + (c.getC() if c else '// no decomp\n'))
                    elif not f:
                        o.write(f'// data ref from {r.getFromAddress()}\n')
