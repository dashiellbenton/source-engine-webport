#!/usr/bin/env python3
"""Slot tables for interfaces a Linux (GCC) Portal 2 library calls, matched against the fork's same-named classes.

GCC's order differs from MSVC's: methods stay in declaration order, overloads are not gathered or reversed, and a virtual
destructor takes two slots. Output goes to recon/slots_gcc (private, derived from the SDK headers), one JSON per class,
and each row says whether the fork has a method of that name and argument count.

  gen_slots_gcc.py <p2_sdk_root> <fork_root> <out_dir>
"""
import json, os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
import types
for _m in ("capstone", "pefile"):
    sys.modules.setdefault(_m, types.ModuleType(_m))  # only the header parser is used here
from gen_slots import Headers, strip

CLASSES = ['IShaderDynamicAPI', 'IShaderShadow', 'IMaterialSystemHardwareConfig', 'IMaterialVar', 'ITexture', 'IMaterial', 'IShaderInit']
# The hardware config declares its methods through this macro; expanded so the common parser sees them.
MACRO = re.compile(r'DEFCONFIGMETHOD\(\s*([^,]+?)\s*,\s*(\w+\s*\([^)]*\))\s*,[^\n]*\)')


def argc(args):
    args = args.strip()
    if not args or args == 'void':
        return 0
    d, n = 0, 1
    for c in args:
        d += c in '<('
        d -= c in '>)'
        n += c == ',' and d == 0
    return n


def methods(h, name):
    got = h.find_class(name)
    if not got:
        return None
    src, m = got
    src = MACRO.sub(lambda x: f'virtual {x.group(1)} {x.group(2)} const = 0;', src)
    start = src.find(m.group(0))
    out = []
    for b in re.findall(r'public\s+(\w+)', m.group(2) or '')[:1]:
        out += methods(h, b) or []
    depth, i, body = 1, start + len(m.group(0)), []
    while depth and i < len(src):
        c = src[i]
        depth += (c == '{') - (c == '}')
        if depth == 1 or c == '}':
            body.append(c if depth == 1 and c != '}' else ';' if c == '}' else '')
        i += 1
    for v in re.finditer(r'virtual\s+([^;]*?)\b(~?\w+)\s*\(([^;]*?)\)\s*(const)?[^;()]*(?:\([^)]*\))?[^;()]*;', ''.join(body)):
        ret, fn, args = ' '.join(v.group(1).split()), v.group(2), ' '.join(v.group(3).split())
        if ret.endswith('~') or fn.startswith('~'):
            if not any(x['name'] == '~' for x in out):
                out += [{'name': '~', 'argc': 0, 'ret': 'void', 'args': '', 'class': name}, {'name': '~deleting', 'argc': 0, 'ret': 'void', 'args': '', 'class': name}]
            continue
        hit = next((k for k, x in enumerate(out) if x['name'] == fn and x['args'] == args), None)
        row = {'name': fn, 'argc': argc(args), 'ret': ret, 'args': args, 'class': name}
        if hit is None:
            out.append(row)
        else:
            out[hit] = row
    return out


def main():
    root, fork, outdir = sys.argv[1:4]
    os.makedirs(outdir, exist_ok=True)
    p2, fk = Headers(root), Headers(fork)
    print(f'{"class":32}{"slots":>6}{"in fork":>8}{"missing":>8}')
    for c in CLASSES:
        ms = methods(p2, c)
        if not ms:
            print(c, 'not in the Portal 2 headers')
            continue
        fm = methods(fk, c) or []
        have = {(x['name'], x['argc']) for x in fm}
        names = {x['name'] for x in fm}
        rows = [{'slot': k, **m, 'fork': (m['name'], m['argc']) in have, 'fork_name': m['name'] in names} for k, m in enumerate(ms)]
        json.dump(rows, open(os.path.join(outdir, c + '.json'), 'w'), indent=1)
        missing = [r for r in rows if not r['fork']]
        print(f'{c:32}{len(rows):6}{len(rows) - len(missing):8}{len(missing):8}  {" ".join(r["name"] for r in missing)[:900]}')


if __name__ == '__main__':
    main()
