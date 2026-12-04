#!/usr/bin/env python3
"""Generates the bridge between lifted game code and a native fork library, from headers.

Forward: guest calls a stub in a guest-layout proxy {vptr, native*}; the stub calls a generated C wrapper that makes the
real virtual call. Reverse: native code calls a generated C++ class deriving the fork's interface, which calls back into
the host, which calls the guest's vtable. Slot order comes from recon/slots (Portal 2), signatures from the fork's
headers, matched by method name and argument count. Portal 2 methods the fork lacks are listed for the host to answer.

Output is written to bridge/out (not published): gen_<lib>.cpp and gen_<lib>.json.

  gen_proxy.py <lib> <fork_root> <slots_dir> <out_dir>
"""
import json, os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
from gen_slots import Headers

LIBS = {
    'vphysics': {
        'include': ['vphysics_interface.h', 'vphysics/collision_set.h', 'vphysics/object_hash.h', 'vphysics/friction.h',
                    'vphysics/player_controller.h', 'vphysics/constraints.h', 'vphysics/vehicles.h', 'vphysics/virtualmesh.h', 'vphysics/performance.h', 'vphysics/stats.h', 'vcollide_parse.h', 'vcollide.h'],
        'forward': {'VPhysics031': 'IPhysics', 'VPhysicsCollision007': 'IPhysicsCollision', 'VPhysicsSurfaceProps001': 'IPhysicsSurfaceProps',
                    'IPhysicsEnvironment': 'IPhysicsEnvironment', 'IPhysicsObject': 'IPhysicsObject', 'IPhysicsCollisionSet': 'IPhysicsCollisionSet',
                    'IPhysicsObjectPairHash': 'IPhysicsObjectPairHash', 'IPhysicsFrictionSnapshot': 'IPhysicsFrictionSnapshot',
                    'IPhysicsPlayerController': 'IPhysicsPlayerController', 'IPhysicsShadowController': 'IPhysicsShadowController',
                    'IPhysicsMotionController': 'IPhysicsMotionController', 'IVPhysicsKeyParser': 'IVPhysicsKeyParser',
                    'IPhysicsSpring': 'IPhysicsSpring', 'IPhysicsConstraint': 'IPhysicsConstraint', 'IPhysicsConstraintGroup': 'IPhysicsConstraintGroup',
                    'IPhysicsFluidController': 'IPhysicsFluidController', 'IPhysicsVehicleController': 'IPhysicsVehicleController',
                    'IPhysicsCollisionData': 'IPhysicsCollisionData'},
        'reverse': ['IPhysicsCollisionSolver', 'IPhysicsCollisionEvent', 'IPhysicsObjectEvent', 'IPhysicsConstraintEvent', 'IPhysicsTraceFilter',
                    'IVPhysicsKeyHandler', 'IMotionEvent', 'IPhysicsPlayerControllerEvent', 'IPhysicsGameTrace'],
    },
}


def params(args):
    """Split a parameter list into [(type, name)]; None when it can't be parsed."""
    args = args.strip()
    if not args or args == 'void':
        return []
    if '...' in args:
        return None
    out, depth, cur = [], 0, ''
    for c in args + ',':
        depth += c in '<('
        depth -= c in '>)'
        if c == ',' and depth == 0:
            out.append(cur.strip())
            cur = ''
        else:
            cur += c
    res = []
    for k, p in enumerate(out):
        p = re.sub(r'=.*$', '', p).strip()
        m = re.match(r'^(.*?)\b(\w+)\s*((?:\[[^\]]*\])*)$', p)
        keywords = {'int', 'float', 'bool', 'void', 'char', 'short', 'unsigned', 'double', 'const', 'long'}
        if not m or m.group(2) in keywords or not m.group(1).strip():
            return None  # unnamed: the wrapper would need invented names; headers here name their parameters
        res.append(((m.group(1).strip() + ('*' if m.group(3) else '')).replace(' ', ' '), m.group(2)))
    return res


def classify(t, fwd, rev):
    b = t.replace('const ', '').replace(' ', '')
    if b in ('float',):
        return 'f'
    if b in ('double',):
        return 'd'
    m = re.match(r'^(\w+)\*$', b)
    if m and m.group(1) in fwd:
        return 'P:' + m.group(1)
    if m and m.group(1) in rev:
        return 'R:' + m.group(1)
    if re.match(r'^(\w+)\*\*$', b) and re.match(r'^(\w+)\*\*$', b).group(1) in fwd:
        return 'PP:' + re.match(r'^(\w+)\*\*$', b).group(1)
    if b.endswith('*') or b.endswith('&'):
        return 'i'
    if b in ('int', 'bool', 'char', 'short', 'unsignedint', 'uint', 'unsignedshort', 'uint32', 'unsignedchar', 'unsigned', 'byte'):
        return 'i'
    if re.match(r'^[A-Za-z_]\w*_t$', b) or b in ('PhysInterfaceId_t',):
        return 'i'
    return None


def ret_kind(t, fwd):
    b = t.replace('const ', '').replace('virtual', '').replace(' ', '')
    if b == 'void':
        return 'v'
    if b == 'float':
        return 'f'
    if b == 'double':
        return 'd'
    if b == 'bool':
        return 'b'
    m = re.match(r'^(\w+)\*$', b)
    if m and m.group(1) in fwd:
        return 'P:' + m.group(1)
    if b.endswith('*') or b in ('int', 'unsignedint', 'uint', 'unsigned', 'unsignedshort', 'short', 'char', 'uint32') or re.match(r'^\w+_t$', b):
        return 'i'
    return None


def main():
    lib, fork_root, slots_dir, out_dir = sys.argv[1:5]
    cfg = LIBS[lib]
    h = Headers(fork_root)
    fwd_classes = set(cfg['forward'].values())
    rev_classes = set(cfg['reverse'])
    cpp = ['// Generated by tools/p2/gen_proxy.py. Do not publish without checking provenance.', '#include <emscripten.h>', '#include "tier1/interface.h"', '#include "mathlib/mathlib.h"',
           '#include "bitvec.h"', '#include "utlvector.h"', '#include "cmodel.h"', '#include "tier1/utlvector.h"']
    cpp += [f'#include "{f}"' for f in cfg['include']]
    cpp += ['EM_JS(double, p2_rev, (int guest, const char *iface, int slot, double *a, int n), { return Module.p2rev(guest, UTF8ToString(iface), slot, a, n); });', 'extern "C" {']
    desc = {'forward': {}, 'reverse': {}, 'unmatched': {}}
    for ver, cls in cfg['forward'].items():
        ms, _ = h.methods(cls)
        if not ms:
            print('no fork class', cls)
            continue
        p2 = slot_rows(slots_dir, ver)
        if p2 is None:
            print('no slots for', ver)
            continue
        table, missing = {}, []
        used = set()
        for r in p2:
            cands = [m for k, m in enumerate(ms) if m['name'] == r['name'] and m['argc'] == r['argc'] and k not in used]
            if not cands:
                missing.append(r['slot'])
                continue
            m = cands[0]
            used.add(ms.index(m))
            ps = params(m['args'])
            rk = ret_kind(m['ret'], fwd_classes)
            kinds = [classify(t, fwd_classes, rev_classes) for t, _ in ps] if ps is not None else None
            if m['name'] == '~' or ps is None or rk is None or kinds is None or None in kinds:
                missing.append(r['slot'])
                continue
            fn = f"br_{cls}_{r['slot']}"
            ps = [('IPhysicsMotionController::priority_t' if t == 'priority_t' else t, n) for t, n in ps]
            plist = ', '.join([f'{cls} *self'] + [f'{t} {n}' for t, n in ps])
            call = f"self->{m['name']}({', '.join(n for _, n in ps)})"
            # reference parameters arrive as pointers in wasm, and references are written in the header as &; keep the types as they are
            cpp.append(f"EMSCRIPTEN_KEEPALIVE {m['ret'] if m['ret'] else 'void'} {fn}({plist}) {{ {'return ' if rk != 'v' else ''}{call}; }}")
            table[r['slot']] = {'fn': '_' + fn, 'args': kinds, 'ret': rk, 'name': m['name']}
        desc['forward'][ver] = {'cls': cls, 'table': table}
        desc['unmatched'][ver] = missing
    for cls in cfg['reverse']:
        ms, notes = h.methods(cls)
        p2 = slot_rows(slots_dir, cls)
        if not ms or p2 is None:
            print('no reverse', cls, notes)
            continue
        slot_of = {}
        for r in p2:
            slot_of.setdefault((r['name'], r['argc']), r['slot'])
        lines = [f'class Rev_{cls} : public {cls} {{ public: int guest; Rev_{cls}(int g) : guest(g) {{}}']
        rtable = {}
        for k, m in enumerate(ms):
            if m['name'] == '~':
                continue
            ps = params(m['args'])
            sl = slot_of.get((m['name'], m['argc']))
            kinds = [classify(t, fwd_classes, rev_classes) for t, _ in ps] if ps is not None else None
            rk = ret_kind(m['ret'], fwd_classes)
            sig = ', '.join(f'{t} {n}' for t, n in ps) if ps is not None else m['args']
            const = ' const' if m.get('const') else ''
            body = None
            if ps is not None and rk is not None and kinds is not None and None not in kinds and sl is not None:
                vals = []
                for (t, n), kd in zip(ps, kinds):
                    if t.rstrip().endswith('&'):
                        vals.append(f'(double)(int)&{n}')
                    elif kd in ('f', 'd'):
                        vals.append(f'(double){n}')
                    else:
                        vals.append(f'(double)(int){n}')
                arr = f"double a[] = {{ {', '.join(vals) or '0'} }};"
                call = f'p2_rev(guest, "{cls}", {sl}, a, {len(ps)})'
                ret = '' if rk == 'v' else ('return (' + m['ret'] + ')(int)' if rk in ('i', 'b') or rk.startswith('P') else 'return (' + m['ret'] + ')')
                body = f'{{ {arr} {ret}{call}; }}'
                rtable[sl] = {'args': kinds, 'ret': rk, 'name': m['name']}
            else:
                ret = '' if m['ret'] == 'void' else f"return ({m['ret']})0;"
                body = f'{{ {ret} }}'
            lines.append(f"  virtual {m['ret']} {m['name']}({sig}){const} {body}")
        lines.append('};')
        lines.append(f'EMSCRIPTEN_KEEPALIVE {cls} *br_new_Rev_{cls}(int g) {{ return new Rev_{cls}(g); }}')
        cpp[cpp.index('extern "C" {'):cpp.index('extern "C" {')] = ['#define EMS_CLASS_' + cls, *[x for x in lines[:-1]], '']
        cpp.append(lines[-1])
        desc['reverse'][cls] = rtable
    cpp.append('}')
    os.makedirs(out_dir, exist_ok=True)
    open(os.path.join(out_dir, f'gen_{lib}.cpp'), 'w').write('\n'.join(cpp) + '\n')
    json.dump(desc, open(os.path.join(out_dir, f'gen_{lib}.json'), 'w'), indent=0)
    fw = sum(len(v['table']) for v in desc['forward'].values())
    print('forward methods', fw, 'reverse methods', sum(len(v) for v in desc['reverse'].values()))
    for v, m in desc['unmatched'].items():
        print(' ', v, 'unmatched slots', len(m))


def slot_rows(slots_dir, name):
    try:
        return json.load(open(os.path.join(slots_dir, name + '.json')))
    except OSError:
        return None


if __name__ == '__main__':
    main()
