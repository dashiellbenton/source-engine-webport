#!/usr/bin/env python3
"""Fix up harvest_ghidra.py output: typedescription_t here packs fieldSize (u16) and flags (u16) at +0xc,
and the external name sits at +0x10, so 'count' splits and 'flags' holds the external-name pointer.

  python3 -I tools/p2/normalize_tables.py recon/server_tables.json
"""
import json, sys
p = sys.argv[1]
d = json.load(open(p))
for m in d['datamaps']:
    for f in m['fields']:
        c = f.pop('count', None) or 0
        f.pop('external', None)
        f.pop('flags', None)
        f['size'] = c & 0xffff
        f['flags'] = c >> 16
json.dump(d, open(p, 'w'), indent=1)
