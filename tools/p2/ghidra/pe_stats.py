#!/usr/bin/env python3
"""Numbers that decide lifter design for a PE: instruction mix, indirect branches, imports, and the direct-call
closure of chosen classes' vtables. Read-only.

  python tools/p2/ghidra/pe_stats.py <project_dir> <project_name> <program> <vtables.json> <out.json> Class...
"""
import collections, json, re, sys
import pyghidra
proj, pname, prog_name, vt_p, out = sys.argv[1:6]
classes = sys.argv[6:]
pyghidra.start()
project = pyghidra.open_project(proj, pname, create=False)
with pyghidra.program_context(project, '/' + prog_name) as prog:
    from ghidra.program.flatapi import FlatProgramAPI
    from ghidra.util.task import ConsoleTaskMonitor
    api = FlatProgramAPI(prog); lst = prog.getListing(); fm = prog.getFunctionManager(); mon = ConsoleTaskMonitor()
    mix = collections.Counter(); ind_call = ind_jmp = total = 0
    for ins in lst.getInstructions(True):
        total += 1
        m = str(ins.getMnemonicString())
        ft = ins.getFlowType()
        if ft.isCall() and ft.isComputed():
            ind_call += 1
        elif ft.isJump() and ft.isComputed():
            ind_jmp += 1
        if m.startswith('F') and not m.startswith('FS'):
            mix['x87'] += 1
        elif re.match(r'^(ADD|SUB|MUL|DIV|MIN|MAX|SQRT|RCP|RSQRT|CMP|COMI|UCOMI)(SS|SD|PS|PD)$|^MOV(SS|SD|APS|UPS|APD|UPD|D|Q|DQA|DQU|LPS|HPS|LHPS|HLPS)$|^P[A-Z]+$|^CVT|^SHUFP|^UNPCK|^XORP|^ANDP|^ANDNP|^ORP', m):
            mix['sse'] += 1
        elif m.startswith('LOCK') or m in ('XCHG', 'CMPXCHG', 'XADD'):
            mix['atomic'] += 1
    imports = collections.Counter()
    for s in prog.getSymbolTable().getExternalSymbols():
        imports[str(s.getParentNamespace())] += 1
    vts = json.load(open(vt_p))
    res = {'instructions': total, 'mix': dict(mix), 'indirect_calls': ind_call, 'computed_jumps': ind_jmp,
           'functions': fm.getFunctionCount(), 'imports': dict(imports), 'closures': {}}
    for c in classes:
        roots = [a for v in vts.values() if v['class'] in ('.?AV%s@@' % c,) for a in v['slots']]
        seen, work = set(), [int(a, 16) for a in roots]
        size = 0
        while work:
            a = work.pop()
            if a in seen:
                continue
            seen.add(a)
            f = fm.getFunctionAt(api.toAddr(a))
            if not f:
                continue
            size += f.getBody().getNumAddresses()
            for g in f.getCalledFunctions(mon):
                if not g.isExternal() and not g.isThunk():
                    work.append(g.getEntryPoint().getOffset())
        res['closures'][c] = {'roots': len(set(roots)), 'functions': len(seen), 'bytes': size}
    json.dump(res, open(out, 'w'), indent=1)
    print(json.dumps(res, indent=0)[:1800])
