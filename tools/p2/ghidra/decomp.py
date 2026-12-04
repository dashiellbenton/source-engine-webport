#!/usr/bin/env python3
"""Decompile the functions at the given client-relative addresses of an analysed project.

  decomp.py <project dir> <project name> <program> <out.c> 0x<addr>...
"""
import sys
import pyghidra
proj, pname, prog_name, out = sys.argv[1:5]
pyghidra.start()
project = pyghidra.open_project(proj, pname, create=False)
with pyghidra.program_context(project, '/' + prog_name) as prog:
    from ghidra.app.decompiler import DecompInterface
    from ghidra.util.task import ConsoleTaskMonitor
    from ghidra.program.flatapi import FlatProgramAPI
    api = FlatProgramAPI(prog)
    dec = DecompInterface(); dec.openProgram(prog); mon = ConsoleTaskMonitor()
    base = prog.getImageBase().getOffset()
    fm = prog.getFunctionManager()
    with open(out, 'w') as o:
        for t in sys.argv[5:]:
            a = api.toAddr(int(t, 16) + base)
            f = fm.getFunctionContaining(a)
            if not f:  # reached only through a vtable: define it (in the project's own analysis, nothing else)
                tx = prog.startTransaction('decomp.py')
                api.disassemble(a); f = api.createFunction(a, None)
                prog.endTransaction(tx, True)
            c = dec.decompileFunction(f, 180, mon).getDecompiledFunction() if f else None
            o.write(f'// == {t}\n' + (c.getC() if c else '// no function\n'))
