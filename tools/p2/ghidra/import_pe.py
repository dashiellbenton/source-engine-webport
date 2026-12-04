#!/usr/bin/env python3
"""Import a PE into a Ghidra project and auto-analyse it (the MSVC RTTI analyser names classes and vtables).

  python tools/p2/ghidra/import_pe.py <file.dll> <project_dir>
"""
import os, sys, time
import pyghidra
lib, proj = sys.argv[1:3]
pyghidra.start()
t = time.time()
with pyghidra.open_program(lib, project_location=proj, project_name=os.path.basename(lib) + '_proj', analyze=True) as api:
    prog = api.getCurrentProgram()
    print('analysed in', int(time.time() - t), 's; functions', prog.getFunctionManager().getFunctionCount(), 'base', prog.getImageBase(), flush=True)
