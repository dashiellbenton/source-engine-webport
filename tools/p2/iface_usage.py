#!/usr/bin/env python3
"""Measure which vtable slots a game library really calls on each engine interface. Linear disassembly of .text:
find `push "Name###"; call factory; mov [global], eax`, then track global -> register -> vtable -> `call [vt+off]`.
A lower bound: calls through a pointer copied to the stack or a member are not seen.

  python3 -I tools/p2/iface_usage.py <lib.so> <out.json>
"""
import json, re, sys, collections
import lief, capstone
from capstone import x86_const as X
path, out = sys.argv[1:3]
b = lief.parse(path); s = b.get_section('.text')
raw = open(path, 'rb').read()
ro = b.get_section('.rodata')


def cstr(v):
    if not (ro.virtual_address <= v < ro.virtual_address + ro.size):
        return None
    o = ro.file_offset + v - ro.virtual_address
    e = raw.find(b'\0', o, o + 80)
    try:
        return raw[o:e].decode('ascii')
    except Exception:
        return None


md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
md.detail = True; md.skipdata = True
name = re.compile(r'^[A-Za-z_]+\d{3}$')
glob = {}; pending = None; since = 0
regs = {}; vt = {}
used = collections.defaultdict(collections.Counter)
code = raw[s.file_offset:s.file_offset + s.size]
insns = list(md.disasm(code, s.virtual_address))
# first pass: interface globals
for i in insns:
    if i.id == 0:
        continue
    if i.id == X.X86_INS_PUSH and i.operands[0].type == X.X86_OP_IMM:
        n = cstr(i.operands[0].imm)
        if n and name.match(n):
            pending, since = n, 0
    elif pending:
        since += 1
        if since > 8:
            pending = None
        elif i.id == X.X86_INS_MOV and i.operands[0].type == X.X86_OP_MEM and i.operands[1].type == X.X86_OP_REG \
                and i.operands[1].reg == X.X86_REG_EAX and i.operands[0].mem.base == 0 and i.operands[0].mem.disp:
            glob.setdefault(i.operands[0].mem.disp & 0xffffffff, pending)
            pending = None
print('interface globals', len(glob))
for i in insns:
    if i.id == 0:
        continue
    if i.id == X.X86_INS_MOV and i.operands[0].type == X.X86_OP_REG and i.operands[1].type == X.X86_OP_MEM:
        d, m = i.operands[0].reg, i.operands[1].mem
        base_is_iface = m.base in regs
        base_is_vt = m.base in vt
        iface = regs.get(m.base); vtab = vt.get(m.base)
        regs.pop(d, None); vt.pop(d, None)
        if m.base == 0 and m.index == 0 and (m.disp & 0xffffffff) in glob:
            regs[d] = glob[m.disp & 0xffffffff]
        elif base_is_iface and m.disp == 0:
            vt[d] = iface
        elif base_is_vt:
            used[vtab][m.disp] += 1
    elif i.id == X.X86_INS_CALL:
        o = i.operands[0]
        if o.type == X.X86_OP_MEM and o.mem.base in vt:
            used[vt[o.mem.base]][o.mem.disp] += 1
        for r in (X.X86_REG_EAX, X.X86_REG_ECX, X.X86_REG_EDX):
            regs.pop(r, None); vt.pop(r, None)
    elif i.id in (X.X86_INS_RET, X.X86_INS_JMP):
        regs.clear(); vt.clear()
res = {k: {'distinct_slots': len(v), 'calls': sum(v.values()), 'slots': sorted(x // 4 for x in v)} for k, v in used.items()}
json.dump(res, open(out, 'w'), indent=1, sort_keys=True)
for k, v in sorted(res.items(), key=lambda t: -t[1]['calls'])[:32]:
    print(f"{k:34} slots={v['distinct_slots']:4} calls={v['calls']}")
print('total distinct slots', sum(v['distinct_slots'] for v in res.values()), 'calls', sum(v['calls'] for v in res.values()))
