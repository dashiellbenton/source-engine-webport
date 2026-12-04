#!/usr/bin/env python3
"""Rebuild Send/RecvTable prop lists from the disassembly of each table's builder function (the decompiler
loses stack-passed args). Walks instructions in address order: strings stored or pushed before a call are that
call's name argument; a call whose pending strings include DT_x closes table x.

  python tools/p2/ghidra/harvest_sendprops.py <project_dir> <project_name> <program> <out.json>
"""
import json, re, sys, collections
import pyghidra
proj, pname, prog_name, out = sys.argv[1:5]
pyghidra.start()
project = pyghidra.open_project(proj, pname, create=False)
with pyghidra.program_context(project, '/' + prog_name) as prog:
    from ghidra.program.flatapi import FlatProgramAPI
    api = FlatProgramAPI(prog)
    rm = prog.getReferenceManager(); fm = prog.getFunctionManager(); lst = prog.getListing(); mem = prog.getMemory()

    def cstr(a):
        b = bytearray()
        try:
            for i in range(160):
                c = mem.getByte(a.add(i)) & 0xff
                if c == 0:
                    break
                if c < 32 or c > 126:
                    return None
                b.append(c)
        except Exception:
            return None
        return b.decode() if b else None

    funcs = {}
    for dat in lst.getDefinedData(True):
        if dat.hasStringValue() and str(dat.getValue()).startswith('DT_'):
            for r in rm.getReferencesTo(dat.getAddress()):
                f = fm.getFunctionContaining(r.getFromAddress())
                if f:
                    funcs[f.getEntryPoint().getOffset()] = f
    tables, ctors = {}, collections.Counter()
    multi = 0
    for f in funcs.values():
        pend, imms, props, owners = [], [], [], []
        # Builders are laid out out of order (table ctor first, guarded prop ctors in a cold block), so attribute
        # every prop in the function to the DT_ name the function passes to the table ctor.
        for ins in lst.getInstructions(f.getBody(), True):
            if ins.getFlowType().isCall():
                tg = ins.getFlows()
                t = hex(tg[0].getOffset()) if tg else '0x0'
                dts = [x for x, _ in pend if x.startswith('DT_')]
                names = [x for x in pend if not x[0].startswith('DT_')]
                if dts and not names:
                    owners.append((dts[-1], t))
                elif names:
                    # cdecl pushes right to left: (this, name, offset, ...), so offset is the push just before name.
                    props.append({'name': names[0][0], 'ctor': t, 'offset': names[0][1]})
                    ctors[t] += 1
                pend, imms = [], []
                continue
            val = None
            for i in range(ins.getNumOperands()):
                for o in ins.getOpObjects(i):
                    if hasattr(o, 'getUnsignedValue'):
                        val = o.getUnsignedValue()
            hit = False
            for rf in ins.getReferencesFrom():
                if rf.getReferenceType().isData():
                    x = cstr(rf.getToAddress())
                    if x and re.match(r'^[\w.\[\]"]+$', x):
                        pend.append((x, imms[-1] if imms else None))
                        hit = True
            if not hit and val is not None and str(ins.getMnemonicString()) == 'PUSH':
                imms.append(val)
        if len(set(o[0] for o in owners)) > 1:
            multi += 1
        if owners:
            tables.setdefault(owners[0][0], {'builder': hex(f.getEntryPoint().getOffset()), 'ctor': owners[0][1], 'props': props})
    print('functions naming more than one table', multi, flush=True)
    json.dump({'tables': tables, 'prop_ctors': ctors.most_common(20)}, open(out, 'w'), indent=1)
    print('builders', len(funcs), 'tables', len(tables), 'props', sum(len(t['props']) for t in tables.values()), flush=True)
    for k in ('DT_BaseEntity', 'DT_Prop_Portal', 'DT_WeaponPortalgun', 'DT_BasePlayer'):
        v = tables.get(k)
        print(k, v and len(v['props']), v and [p['name'] for p in v['props'][:8]], flush=True)
