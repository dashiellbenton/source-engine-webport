#!/usr/bin/env python3
"""Import one ELF into a Ghidra project, auto-analyse it, apply RTTI vtable names, decompile the .init_array
functions to one text file per function. Reading only: nothing from the binary is executed.

  python tools/p2/ghidra/import_analyze.py <lib.so> <project_dir> <meta.json> <out_dir>
"""
import json, os, struct, sys, time
import pyghidra
lib, proj, meta_p, out = sys.argv[1:5]
os.makedirs(out, exist_ok=True)
pyghidra.start()
t = time.time()
with pyghidra.open_program(lib, project_location=proj, project_name=os.path.basename(lib) + '_proj', analyze=True) as api:
    print('analysed in', int(time.time() - t), 's', flush=True)
    from ghidra.app.decompiler import DecompInterface
    from ghidra.program.model.symbol import SourceType
    from ghidra.util.task import ConsoleTaskMonitor
    prog = api.getCurrentProgram()
    base = prog.getImageBase().getOffset()
    A = lambda v: api.toAddr(v + base)
    meta = json.load(open(meta_p))
    st = prog.getSymbolTable()
    named = 0
    for k, v in meta['vtables'].items():
        try:
            st.createLabel(A(int(k, 16)), 'vtable_' + v['class'].replace('::', '__').replace('<', '_').replace('>', '_').replace(' ', '').replace(',', '_').replace('*', 'p'), SourceType.ANALYSIS)
            named += 1
        except Exception:
            pass
    print('vtable labels', named, flush=True)
    sec = prog.getMemory().getBlock('.init_array')
    n = sec.getSize() // 4
    entries = [api.getInt(sec.getStart().add(4 * i)) & 0xffffffff for i in range(n)]
    dec = DecompInterface(); dec.openProgram(prog)
    mon = ConsoleTaskMonitor()
    done = 0
    for e in entries:
        if e in (0, 0xffffffff):
            continue
        ad = api.toAddr(e) if e >= base else A(e)
        f = api.getFunctionAt(ad) or api.createFunction(ad, None)
        if not f:
            continue
        r = dec.decompileFunction(f, 120, mon)
        c = r.getDecompiledFunction()
        if c:
            open(os.path.join(out, f'{e:08x}.c'), 'w').write(c.getC())
            done += 1
    print('init functions decompiled', done, 'of', n, flush=True)
