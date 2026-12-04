#!/usr/bin/env python3
"""Pull entity factories and ConVar registrations out of decompiled .init_array functions (names only).

  python3 -I tools/p2/extract_init.py <init_decomp_dir> <out.json>
"""
import json, os, re, sys
d, out = sys.argv[1:3]
fac = {}
cv = {}
ctor = re.compile(r'(FUN_[0-9a-f]+)\(&DAT_([0-9a-f]+),"([A-Za-z_][\w.]*)",(&?\w+|"[^"]*"),(0x[0-9a-f]+|\d+),')
fp = re.compile(r'_DAT_([0-9a-f]+) = &vtable_CEntityFactory_(\w+?)_;\s*\n(?:.*\n){0,3}?.*?\(\*\*\(code \*\*\)\*\w+\)\(\w+,&DAT_\1,"([^"]+)"\)')
counts = {}
for n in sorted(os.listdir(d)):
    s = open(os.path.join(d, n)).read()
    for m in fp.finditer(s):
        fac[m.group(3)] = re.sub(r'^\d+', '', m.group(2))
    for m in ctor.finditer(s):
        counts[m.group(1)] = counts.get(m.group(1), 0) + 1
        cv[m.group(3)] = {'obj': '0x' + m.group(2), 'ctor': m.group(1), 'flags': m.group(5)}
json.dump({'factories': fac, 'convars': cv, 'convar_ctors': counts}, open(out, 'w'), indent=1, sort_keys=True)
print('factories', len(fac), 'convar-like', len(cv), 'ctors', counts)
for k in ('prop_weighted_cube', 'trigger_multiple', 'func_button', 'prop_button', 'prop_portal', 'weapon_portalgun', 'logic_auto', 'trigger_catapult', 'prop_paint_bomb', 'info_paint_sprayer'):
    print(' ', k, fac.get(k))
