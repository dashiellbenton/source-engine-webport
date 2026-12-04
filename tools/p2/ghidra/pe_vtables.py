#!/usr/bin/env python3
"""List MSVC vtables in an analysed PE by reading RTTI complete-object-locators: a vtable's slot -1 points at a
COL (signature 0, offset, cdOffset, typeDescriptor, hierarchy) whose type descriptor holds the `.?AV` name.
Output: class name, offset, slot addresses. Read-only.

  python tools/p2/ghidra/pe_vtables.py <project_dir> <project_name> <program> <out.json>
"""
import json, sys
import pyghidra
proj, pname, prog_name, out = sys.argv[1:5]
pyghidra.start()
project = pyghidra.open_project(proj, pname, create=False)
with pyghidra.program_context(project, '/' + prog_name) as prog:
    from ghidra.program.flatapi import FlatProgramAPI
    api = FlatProgramAPI(prog); mem = prog.getMemory()
    text = mem.getBlock('.text')
    tlo, thi = text.getStart().getOffset(), text.getEnd().getOffset()
    def u32(v):
        try:
            return mem.getInt(api.toAddr(v)) & 0xffffffff
        except Exception:
            return None
    def cstr(v):
        b = bytearray()
        try:
            for i in range(300):
                c = mem.getByte(api.toAddr(v + i)) & 0xff
                if not c:
                    return b.decode('latin1')
                b.append(c)
        except Exception:
            pass
        return None
    res = {}
    for name in ('.rdata', '.data'):
        blk = mem.getBlock(name)
        if not blk:
            continue
        lo, hi = blk.getStart().getOffset(), blk.getEnd().getOffset()
        for a in range(lo, hi - 8, 4):
            col = u32(a)
            if col is None or u32(col) != 0:
                continue
            first = u32(a + 4)
            if first is None or not (tlo <= first <= thi):
                continue
            td = u32(col + 12)
            if not td:
                continue
            n = cstr(td + 8)
            if not n or not n.startswith('.?A'):
                continue
            slots, p = [], a + 4
            while True:
                v = u32(p)
                if v is None or not (tlo <= v <= thi):
                    break
                slots.append(hex(v)); p += 4
            res[hex(a + 4)] = {'class': n, 'offset': u32(col + 4), 'slots': slots}
    json.dump(res, open(out, 'w'), indent=1)
    print('vtables', len(res), 'classes', len({v['class'] for v in res.values()}), flush=True)
