#!/usr/bin/env python3
"""Mechanical metadata harvest from a 32-bit i386 Source-engine ELF game library (server.so / client.so).

No decompiler needed: everything here is read from data structures the compiler and the engine's
macros leave in the binary.

  python3 -I tools/p2/harvest_elf.py <lib.so> <out.json>

Output JSON:
  rtti      : {typeinfo_addr: {name, mangled, kind, bases:[{name, offset, flags}]}}
  vtables   : {vtable_addr: {class, offset_to_top, slots:[func_addr...]}}  (primary + secondary vtables)
  factories : [{classname, factory_obj, ctor_site}]          LINK_ENTITY_TO_CLASS map names
  datamaps  : [{addr, class, base, fields:[{name, type, offset, count, flags, external}]}]
  sendtables: [{addr, name, props:[{name, type, offset, flags, nbits, datatable}]}]
  recvtables: same shape as sendtables, from client.so
  convars   : [{name, help, default, flags}] (best effort: name/default pairs adjacent in .rodata refs)

Every pointer read goes through the relocation table, so the numbers are file VAs (link-time addresses).
"""
import json, struct, sys, re, bisect
import lief

R_386_32, R_386_RELATIVE, R_386_GLOB_DAT, R_386_JUMP_SLOT = 1, 8, 6, 7


class Elf:
    def __init__(self, path):
        self.b = lief.parse(path)
        self.secs = [(s.virtual_address, s.virtual_address + s.size, s) for s in self.b.sections if s.virtual_address]
        self.segs = []
        raw = open(path, 'rb').read()
        self.raw = raw
        for seg in self.b.segments:
            if seg.type == lief.ELF.Segment.TYPE.LOAD:
                self.segs.append((seg.virtual_address, seg.virtual_address + seg.physical_size, seg.file_offset))
        # Relocations: address -> (type, symbol name or None, symbol value)
        self.rel = {}
        for r in self.b.relocations:
            sym = r.symbol.name if r.has_symbol else None
            sval = r.symbol.value if r.has_symbol else 0
            self.rel[r.address] = (int(r.type.value) & 0xff if hasattr(r.type, 'value') else int(r.type), sym, sval)
        self.symbols = {}
        for s in list(self.b.symbols):
            if s.value and s.name:
                self.symbols.setdefault(s.value, s.name)
        self.text = self.sec('.text')
        self.rodata = self.sec('.rodata')

    def sec(self, name):
        s = self.b.get_section(name)
        return (s.virtual_address, s.virtual_address + s.size) if s else (0, 0)

    def secname(self, va):
        for a, e, s in self.secs:
            if a <= va < e:
                return s.name
        return None

    def off(self, va):
        for a, e, fo in self.segs:
            if a <= va < e:
                return fo + va - a
        return None

    def u32(self, va):
        o = self.off(va)
        if o is None:
            return None
        return struct.unpack_from('<I', self.raw, o)[0]

    def i32(self, va):
        o = self.off(va)
        return None if o is None else struct.unpack_from('<i', self.raw, o)[0]

    def ptr(self, va):
        """Pointer-sized value at va after relocation. Returns (value, import_symbol_or_None)."""
        r = self.rel.get(va)
        v = self.u32(va)
        if r:
            t, sym, sval = r
            if t == R_386_32 or t == R_386_GLOB_DAT:
                if sval:
                    return sval + (v or 0), None
                return 0, sym
        return v, None

    def cstr(self, va, limit=512):
        o = self.off(va)
        if o is None or va == 0:
            return None
        e = self.raw.find(b'\0', o, o + limit)
        if e < 0:
            return None
        try:
            s = self.raw[o:e].decode('ascii')
        except UnicodeDecodeError:
            return None
        return s

    def in_text(self, va):
        return self.text[0] <= va < self.text[1]


def demangle_typename(m):
    # Itanium type-name string ("11CBaseEntity", "N5vgui5PanelE") -> readable. Minimal: nested names and plain.
    def parse(s, i):
        if s[i] == 'N':
            i += 1
            parts = []
            while s[i] != 'E':
                if s[i] == 'I':
                    depth, j = 1, i + 1
                    while depth:
                        depth += {'I': 1, 'E': -1}.get(s[j], 0); j += 1
                    parts[-1] += '<' + s[i + 1:j - 1] + '>'
                    i = j
                    continue
                n, i = parse_src(s, i)
                parts.append(n)
            return '::'.join(parts), i + 1
        n, i = parse_src(s, i)
        if i < len(s) and s[i] == 'I':
            return n + '<' + s[i + 1:-1] + '>', len(s)
        return n, i

    def parse_src(s, i):
        j = i
        while s[j].isdigit():
            j += 1
        if j == i:
            return s[i:], len(s)
        ln = int(s[i:j])
        return s[j:j + ln], j + ln
    try:
        return parse(m, 0)[0]
    except Exception:
        return m


def harvest_rtti(E):
    """Find every typeinfo object: its first word is a relocation to one of the __cxxabiv1 class_type_info vtables."""
    kinds = {
        '_ZTVN10__cxxabiv117__class_type_infoE': 'class',
        '_ZTVN10__cxxabiv120__si_class_type_infoE': 'si',
        '_ZTVN10__cxxabiv121__vmi_class_type_infoE': 'vmi',
    }
    rtti = {}
    for va, (t, sym, sval) in E.rel.items():
        k = kinds.get(sym) if sym else None
        if k is None and sval:
            k = kinds.get(E.symbols.get(sval - 8)) if False else None
        if not k:
            continue
        namep, _ = E.ptr(va + 4)
        m = E.cstr(namep)
        if not m:
            continue
        ent = {'mangled': m, 'name': demangle_typename(m), 'kind': k, 'bases': []}
        if k == 'si':
            b, _ = E.ptr(va + 8)
            ent['bases'].append({'ti': b, 'offset': 0, 'flags': 2})
        elif k == 'vmi':
            n = E.u32(va + 12)
            for i in range(min(n or 0, 64)):
                b, _ = E.ptr(va + 16 + i * 8)
                fl = E.i32(va + 20 + i * 8)
                ent['bases'].append({'ti': b, 'offset': fl >> 8, 'flags': fl & 0xff})
        rtti[va] = ent
    for ent in rtti.values():
        for b in ent['bases']:
            b['name'] = rtti.get(b['ti'], {}).get('name', hex(b['ti']))
    return rtti


def harvest_vtables(E, rtti):
    """A vtable is [offset_to_top][typeinfo*][slot0][slot1]...; find every word that points at a known typeinfo."""
    tis = set(rtti)
    vt = {}
    for a, e, s in E.secs:
        if s.name not in ('.data.rel.ro', '.data.rel.ro.local', '.data', '.rodata'):
            continue
        for va in range(a + 4, e - 4, 4):
            p, _ = E.ptr(va)
            if p not in tis:
                continue
            ott = E.i32(va - 4)
            if ott is None or ott > 0 or ott < -0x100000:
                continue
            # Ignore typeinfo base-class lists (they point at typeinfo too): vtable slot 0 must be text/import/0.
            slots = []
            cur = va + 4
            while cur < e:
                if cur != va + 4 and (cur in vt_starts_guard):
                    break
                v, imp = E.ptr(cur)
                if imp in ('__cxa_pure_virtual', '__cxa_deleted_virtual'):
                    slots.append(imp); cur += 4; continue
                if v and E.in_text(v):
                    slots.append(v); cur += 4; continue
                if v == 0 and not slots:
                    slots.append(0); cur += 4; continue
                break
            if not slots:
                continue
            vt[va + 4] = {'class': rtti[p]['name'], 'offset_to_top': ott, 'slots': slots}
    return vt


vt_starts_guard = set()


FIELD_TYPES = [  # Portal 2 / Source 1.5 fieldtype_t order (public/datamap.h); verify against the binary's usage
    'FIELD_VOID', 'FIELD_FLOAT', 'FIELD_STRING', 'FIELD_VECTOR', 'FIELD_QUATERNION', 'FIELD_INTEGER', 'FIELD_BOOLEAN',
    'FIELD_SHORT', 'FIELD_CHARACTER', 'FIELD_COLOR32', 'FIELD_EMBEDDED', 'FIELD_CUSTOM', 'FIELD_CLASSPTR',
    'FIELD_EHANDLE', 'FIELD_EDICT', 'FIELD_POSITION_VECTOR', 'FIELD_TIME', 'FIELD_TICK', 'FIELD_MODELNAME',
    'FIELD_SOUNDNAME', 'FIELD_INPUT', 'FIELD_FUNCTION', 'FIELD_VMATRIX', 'FIELD_VMATRIX_WORLDSPACE',
    'FIELD_MATRIX3X4_WORLDSPACE', 'FIELD_INTERVAL', 'FIELD_MODELINDEX', 'FIELD_MATERIALINDEX', 'FIELD_VECTOR2D',
    'FIELD_INTEGER64', 'FIELD_VECTOR4D']


def harvest_datamaps(E, rtti_names):
    """datamap_t = {typedescription_t *dataDesc; int dataNumFields; char const *dataClassName; datamap_t *baseMap; ...}
    Recognise one by: dataClassName points at a C string naming a known RTTI class (or a C-ish identifier),
    dataNumFields in [0, 2000], dataDesc points into data. typedescription_t size is found by probing the
    stride at which fieldName (offset 4) pointers keep resolving to identifier strings."""
    out = []
    ident = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')
    cand = []
    for a, e, s in E.secs:
        if s.name not in ('.data', '.data.rel', '.data.rel.ro', '.data.rel.local', '.bss'):
            continue
        if s.name == '.bss':
            continue
        for va in range(a, e - 16, 4):
            n = E.i32(va + 4)
            if n is None or not (0 <= n <= 2000):
                continue
            cn, _ = E.ptr(va + 8)
            name = E.cstr(cn, 128)
            if not name or not ident.match(name) or (name not in rtti_names and not name.startswith(('C', 'c'))):
                continue
            desc, _ = E.ptr(va)
            if n and not E.secname(desc or 0):
                continue
            base, _ = E.ptr(va + 12)
            cand.append((va, desc, n, name, base))
    for va, desc, n, name, base in cand:
        fields = []
        stride = None
        if n:
            for st in (0x48, 0x44, 0x40, 0x4c, 0x50, 0x54, 0x58, 0x5c, 0x60, 0x3c, 0x38, 0x34):
                ok = 0
                for i in range(min(n, 6)):
                    fp, _ = E.ptr(desc + i * st + 4)
                    s2 = E.cstr(fp or 0, 128)
                    t = E.u32(desc + i * st)
                    if s2 is not None and t is not None and t < 64:
                        ok += 1
                if ok == min(n, 6):
                    stride = st
                    break
            if stride is None:
                continue
            for i in range(n):
                d = desc + i * stride
                t = E.u32(d)
                fp, _ = E.ptr(d + 4)
                fields.append({
                    'type': FIELD_TYPES[t] if t is not None and t < len(FIELD_TYPES) else t,
                    'name': E.cstr(fp or 0, 128),
                    'offset': E.i32(d + 8),
                    'count': E.u32(d + 12),
                    'flags': E.u32(d + 16),
                    'external': E.cstr((E.ptr(d + 20)[0]) or 0, 128),
                })
        out.append({'addr': va, 'class': name, 'base': base, 'num': n, 'stride': stride, 'fields': fields})
    byaddr = {d['addr']: d['class'] for d in out}
    for d in out:
        d['base_class'] = byaddr.get(d['base'])
    return out


def harvest_tables(E, prefix='DT_'):
    """SendTable/RecvTable = {Prop *props; int nProps; char const *netTableName; ...}; name starts with DT_."""
    out = []
    for a, e, s in E.secs:
        if s.name not in ('.data', '.data.rel', '.data.rel.ro', '.data.rel.local'):
            continue
        for va in range(a, e - 12, 4):
            n = E.i32(va + 4)
            if n is None or not (0 <= n <= 1024):
                continue
            np_, _ = E.ptr(va + 8)
            nm = E.cstr(np_ or 0, 128)
            if not nm or not nm.startswith(prefix):
                continue
            props, _ = E.ptr(va)
            out.append({'addr': va, 'name': nm, 'num': n, 'props_addr': props})
    return out


def harvest_factories(E):
    """LINK_ENTITY_TO_CLASS(map, Class) -> static CEntityFactory<Class> g_Factory("map").
    In the static initialiser, the map name string's address is pushed right before the factory ctor call.
    Find every text reference to a lowercase identifier string that is followed (within 24 bytes) by a call,
    and record (string, call target). The call target that occurs most often is the CEntityFactory ctor family."""
    import capstone
    md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
    a, e = E.text
    code = E.raw[E.off(a):E.off(a) + (e - a)]
    pat = re.compile(r'^[a-z][a-z0-9_]*$')
    hits = []
    # Scan for "lea reg,[ebx+disp]" / "mov [esp+x], imm" / "push imm" whose operand resolves to a string.
    # PIC code uses GOT-relative lea; compute GOT base = .got.plt address.
    got = E.sec('.got.plt')[0]
    last = []
    for ins in md.disasm(code, a):
        tgt = None
        if ins.mnemonic == 'lea' and '[e' in ins.op_str and '+' in ins.op_str or ins.mnemonic == 'lea' and '-' in ins.op_str:
            m = re.search(r'\[(e[a-z]{2}) ([+-]) (0x[0-9a-f]+|\d+)\]', ins.op_str)
            if m:
                disp = int(m.group(3), 0) * (1 if m.group(2) == '+' else -1)
                tgt = (got + disp) & 0xffffffff
        elif ins.mnemonic in ('push', 'mov'):
            m = re.search(r'0x[0-9a-f]{5,8}$', ins.op_str)
            if m:
                tgt = int(m.group(0), 16)
        if tgt is not None:
            s = E.cstr(tgt, 64)
            if s and pat.match(s) and ('_' in s):
                last.append((ins.address, s))
        if ins.mnemonic == 'call':
            for addr, s in last:
                if ins.address - addr < 40:
                    try:
                        hits.append((s, int(ins.op_str, 16), ins.address))
                    except ValueError:
                        pass
            last = []
        if len(last) > 4:
            last = last[-4:]
    return hits


def main():
    path, outp = sys.argv[1], sys.argv[2]
    E = Elf(path)
    rtti = harvest_rtti(E)
    names = {v['name'] for v in rtti.values()}
    vt = harvest_vtables(E, rtti)
    dm = harvest_datamaps(E, names)
    st = harvest_tables(E)
    fac = harvest_factories(E)
    from collections import Counter
    c = Counter(t for _, t, _ in fac)
    out = {
        'binary': path,
        'rtti': {hex(k): v for k, v in rtti.items()},
        'vtables': {hex(k): {**v, 'slots': [hex(s) if isinstance(s, int) else s for s in v['slots']]} for k, v in vt.items()},
        'datamaps': dm,
        'tables': st,
        'string_call_pairs_top_targets': [(hex(t), n) for t, n in c.most_common(15)],
        'string_call_pairs': [(s, hex(t), hex(at)) for s, t, at in fac],
    }
    json.dump(out, open(outp, 'w'), indent=1, default=lambda o: hex(o) if isinstance(o, int) else str(o))
    print(f'{path}: rtti={len(rtti)} vtables={len(vt)} datamaps={len(dm)} '
          f'(with fields {sum(1 for d in dm if d["fields"])}) tables={len(st)} string-call pairs={len(fac)}')
    print('top call targets after identifier strings:', out['string_call_pairs_top_targets'][:8])


if __name__ == '__main__':
    main()
