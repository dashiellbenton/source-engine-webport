#!/usr/bin/env python3
"""Slot tables for engine interfaces: what a Portal 2 game DLL's call sites say about each slot, aligned with the fork's header.

Finds each interface's global pointer in the PE from `push "Name"; call factory; mov [global], eax`, then reads every
`mov ecx,[global]` ... `call vtable slot` site for the argument count (pushes since the previous call, x87/SSE pushes
via `sub esp` included) and string arguments. Aligns those with the fork's method order by dynamic programming on the
argument count. The alignment is a hint: rows are marked by evidence, and nothing here proves a slot's meaning.

  slot_table.py <file.dll> <fork_header> <ForkClass> <Interface> [out.json]
"""
import collections, json, re, struct, sys
import capstone, pefile


def load(path):
    pe = pefile.PE(path, fast_load=True)
    text = pe.sections[0]
    return pe, pe.OPTIONAL_HEADER.ImageBase, text.get_data(), pe.OPTIONAL_HEADER.ImageBase + text.VirtualAddress


def cstring(pe, base, addr):
    try:
        data = pe.get_data(addr - base, 128)
    except Exception:
        return None
    end = data.find(b'\0')
    if end < 2:
        return None
    s = data[:end]
    return s.decode('latin1') if all(32 <= c < 127 for c in s) else None


def insns(code, va):
    md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
    md.detail = False
    pos = 0
    while pos < len(code):
        got = False
        for addr, size, mn, ops in md.disasm_lite(code[pos:pos + 0x10000], va + pos):
            got = True
            pos = addr + size - va
            yield addr, mn, ops
        if not got:
            pos += 1


def scan(pe, base, code, va):
    glob = {}  # global address -> interface name
    sites = collections.defaultdict(lambda: collections.defaultdict(list))
    window = collections.deque(maxlen=48)
    regs_holding = {}  # register -> interface, register -> (interface, slot)
    pending = {}
    pushes = []
    last_name = None
    for addr, mn, ops in insns(code, va):
        if mn == 'push' and ops.startswith('0x'):
            s = cstring(pe, base, int(ops, 16))
            if s and re.match(r'^[A-Za-z_][A-Za-z0-9_ .]*[0-9]$', s):
                last_name = s
        m = re.match(r'mov dword ptr \[(0x[0-9a-f]+)\], eax', mn + ' ' + ops)
        if m and last_name:
            glob.setdefault(int(m.group(1), 16), last_name)
            last_name = None
        if mn in ('ret', 'retf', 'jmp', 'int3'):
            pushes, regs_holding, pending = [], {}, {}
            continue
        if mn == 'push':
            pushes.append(ops)
            continue
        m = re.match(r'sub esp, (0x[0-9a-f]+|\d+)$', ops if mn == 'x' else mn + ' ' + ops)
        if m:
            pushes.extend(['float'] * (int(m.group(1), 0) // 4))
            continue
        full = mn + ' ' + ops
        m = re.match(r'mov (e[a-z]{2}), dword ptr \[(0x[0-9a-f]+)\]$', full)
        if m:
            g = int(m.group(2), 16)
            if g in glob:
                regs_holding[m.group(1)] = glob[g]
            else:
                regs_holding.pop(m.group(1), None)
            continue
        m = re.match(r'mov (e[a-z]{2}), dword ptr \[(e[a-z]{2})\]$', full)
        if m and m.group(2) in regs_holding:
            regs_holding[m.group(1)] = ('vt', regs_holding[m.group(2)])
            continue
        m = re.match(r'mov (e[a-z]{2}), dword ptr \[(e[a-z]{2})(?: \+ (0x[0-9a-f]+))?\]$', full)
        if m and isinstance(regs_holding.get(m.group(2)), tuple) and regs_holding[m.group(2)][0] == 'vt':
            pending[m.group(1)] = (regs_holding[m.group(2)][1], int(m.group(3) or '0', 16) // 4)
            continue
        if mn == 'call':
            target = None
            m = re.match(r'dword ptr \[(e[a-z]{2})(?: \+ (0x[0-9a-f]+))?\]$', ops)
            if m and isinstance(regs_holding.get(m.group(1)), tuple) and regs_holding[m.group(1)][0] == 'vt':
                target = (regs_holding[m.group(1)][1], int(m.group(2) or '0', 16) // 4)
            elif ops in pending:
                target = pending[ops]
            if target:
                strs = [cstring(pe, base, int(p, 16)) for p in pushes if p.startswith('0x')]
                sites[target[0]][target[1]].append({'addr': addr, 'argc': len(pushes), 'strings': [x for x in strs if x]})
            pushes, regs_holding, pending = [], {}, {}
    return glob, sites


def fork_methods(header, cls):
    src = re.sub(r'//.*', '', open(header, errors='replace').read())
    src = re.sub(r'/\*.*?\*/', '', src, flags=re.S)
    m = re.search(r'class\s+' + cls + r'\b[^;{]*\{', src)
    depth, i, body = 1, m.end(), []
    while depth:
        c = src[i]
        depth += (c == '{') - (c == '}')
        body.append(c)
        i += 1
    body = ''.join(body)
    out = []
    for v in re.finditer(r'virtual\s+([^;{]*?)\b(~?\w+)\s*\(([^;{]*?)\)\s*(const)?\s*(?:FMTFUNCTION\([^)]*\))?\s*(?:=\s*0)?\s*[;{]', body):
        args = v.group(3).strip()
        n = 0
        if args and args != 'void':
            depth, parts = 0, 1
            for c in args:
                depth += c in '<(' ; depth -= c in '>)'
                parts += c == ',' and depth == 0
            n = parts
        out.append({'name': v.group(2), 'argc': n, 'sig': ' '.join(v.group(0).split())[8:]})
    return out


def align(slots, forks):
    # Slots with no call sites match anything at no score; a mismatch is allowed but costs.
    n, m = len(slots), len(forks)
    score = [[0] * (m + 1) for _ in range(n + 1)]
    back = {}
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            a = slots[i - 1]
            pair = 0 if a is None else (2 if a == forks[j - 1]['argc'] else -3)
            best = max((score[i - 1][j - 1] + pair, 'm'), (score[i - 1][j] - 1, 's'), (score[i][j - 1] - 1, 'f'))
            score[i][j], back[(i, j)] = best
    i, j, out = n, m, {}
    while i and j:
        k = back[(i, j)]
        if k == 'm':
            out[i - 1] = j - 1
            i -= 1
            j -= 1
        elif k == 's':
            i -= 1
        else:
            j -= 1
    return out


def main():
    dll, header, cls, iface = sys.argv[1:5]
    pe, base, code, va = load(dll)
    glob, sites = scan(pe, base, code, va)
    used = sites.get(iface, {})
    print(f'globals found {len(glob)}; {iface}: {sum(len(v) for v in used.values())} sites, {len(used)} slots')
    forks = fork_methods(header, cls)
    n = max(list(used) + [len(forks) - 1]) + 1
    mode = lambda v: collections.Counter(x['argc'] for x in v).most_common(1)[0]
    slots = [mode(used[k])[0] if k in used else None for k in range(n)]
    mapping = align(slots, forks)
    rows = []
    for k in range(n):
        v = used.get(k, [])
        f = forks[mapping[k]] if k in mapping else None
        strs = collections.Counter(s for x in v for s in x['strings']).most_common(3)
        rows.append({'slot': k, 'sites': len(v), 'argc': slots[k], 'agree': round(mode(v)[1] / len(v), 2) if v else None,
                     'fork': f['name'] if f else None, 'fork_argc': f['argc'] if f else None, 'strings': [s for s, _ in strs]})
    for r in rows:
        flag = '' if r['argc'] is None or r['fork_argc'] == r['argc'] else ' MISMATCH'
        print(f"{r['slot']:3} sites {r['sites']:4} argc {str(r['argc']):>4} ({r['agree']}) -> {str(r['fork']):32} {str(r['fork_argc']):>4}{flag}  {' | '.join(r['strings'])[:70]}")
    if len(sys.argv) > 5:
        json.dump(rows, open(sys.argv[5], 'w'), indent=1)


if __name__ == '__main__':
    main()
