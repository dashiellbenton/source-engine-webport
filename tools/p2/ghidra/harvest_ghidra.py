#!/usr/bin/env python3
"""Read-only harvest from an analysed project: datamap field tables and Send/RecvTable props, as JSON
(names, types, offsets only).

  python tools/p2/ghidra/harvest_ghidra.py <project_dir> <project_name> <program> <meta.json> <out.json>
"""
import json, re, sys
import pyghidra
proj, pname, prog_name, meta_p, out = sys.argv[1:6]
pyghidra.start()
project = pyghidra.open_project(proj, pname, create=False)
with pyghidra.program_context(project, '/' + prog_name) as prog:
    from ghidra.app.decompiler import DecompInterface
    from ghidra.util.task import ConsoleTaskMonitor
    from ghidra.program.flatapi import FlatProgramAPI
    api = FlatProgramAPI(prog)
    dec = DecompInterface(); dec.openProgram(prog); mon = ConsoleTaskMonitor()
    base = prog.getImageBase().getOffset()
    rm = prog.getReferenceManager(); fm = prog.getFunctionManager(); mem = prog.getMemory(); lst = prog.getListing()
    cache = {}

    def decomp(f):
        k = f.getEntryPoint().getOffset()
        if k not in cache:
            c = dec.decompileFunction(f, 120, mon).getDecompiledFunction()
            cache[k] = c.getC() if c else ''
        return cache[k]

    def u32(v):
        try:
            return mem.getInt(api.toAddr(v)) & 0xffffffff
        except Exception:
            return None

    def cstr(v):
        if not v:
            return None
        try:
            b = bytearray()
            a = api.toAddr(v)
            for i in range(200):
                c = mem.getByte(a.add(i)) & 0xff
                if c == 0:
                    return b.decode('latin1')
                b.append(c)
        except Exception:
            pass
        return None

    meta = json.load(open(meta_p))
    dms = []
    for d in meta['datamaps']:
        va = (int(d['addr'], 16) if isinstance(d['addr'], str) else d['addr']) + base
        desc = n = None
        for r in rm.getReferencesTo(api.toAddr(va)):
            f = fm.getFunctionContaining(r.getFromAddress())
            if not f:
                continue
            s = decomp(f)
            m1 = re.search(r'_DAT_%08x = &(?:DAT|PTR\w*?)_([0-9a-f]+);' % va, s)
            m2 = re.search(r'_DAT_%08x = (0x[0-9a-f]+|\d+);' % (va + 4), s)
            if m1 and m2:
                desc, n = int(m1.group(1), 16), int(m2.group(1), 0)
                break
        ent = {'class': d['class'], 'addr': hex(va), 'desc': hex(desc) if desc else None, 'num': n, 'fields': []}
        if desc and n:
            for i in range(min(n, 4000)):
                p = desc + i * 0x40
                ent['fields'].append({'type': u32(p), 'name': cstr(u32(p + 4) or 0), 'offset': u32(p + 8),
                                      'count': u32(p + 0xc), 'flags': u32(p + 0x10), 'external': cstr(u32(p + 0x14) or 0)})
        dms.append(ent)
    print('datamaps', len(dms), 'resolved', sum(1 for x in dms if x['desc']), 'fields', sum(len(x['fields']) for x in dms), flush=True)

    # Tables: every DT_ string in .rodata, the functions referencing it, and the prop-ctor calls in them.
    tables = {}
    pat = re.compile(r'(FUN_[0-9a-f]+)\(&DAT_[0-9a-f]+,"([^"]+)",\s*([^,)]*)')
    it = lst.getDefinedData(True)
    n_str = 0
    for dat in it:
        if not dat.hasStringValue():
            continue
        v = dat.getValue()
        if not (isinstance(v, str) or hasattr(v, 'startswith')):
            continue
        v = str(v)
        if not v.startswith('DT_'):
            continue
        n_str += 1
        for r in rm.getReferencesTo(dat.getAddress()):
            f = fm.getFunctionContaining(r.getFromAddress())
            if not f:
                continue
            s = decomp(f)
            props = [{'ctor': a, 'name': b, 'off': c.strip()} for a, b, c in pat.findall(s)]
            t = tables.setdefault(v, {'funcs': [], 'props': []})
            t['funcs'].append(hex(f.getEntryPoint().getOffset()))
            # Only the table's own builder passes the name as the table-ctor's last argument; other references
            # (a parent table naming a child) must not donate their props.
            q = re.escape(v)
            own = re.search(r'= "%s";(?:[^;]*;){0,6}\s*FUN_\w+\(\);|,"%s"\)' % (q, q), s)
            if own and len(props) > len(t['props']):
                t['props'] = props
                t['builder'] = hex(f.getEntryPoint().getOffset())
    print('DT strings', n_str, 'tables', len(tables), 'with props', sum(1 for t in tables.values() if t['props']), flush=True)
    json.dump({'image_base': hex(base), 'datamaps': dms, 'tables': tables}, open(out, 'w'), indent=1)
