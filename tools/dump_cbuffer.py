#!/usr/bin/env python3
"""Map a shader's material properties onto the cbuffer slots spirv-cross prints.

spirv-cross renders a DXBC constant buffer as one flat array — `cb0_0._m0[N]` — with no
names, so a decompiled program reads as arithmetic on anonymous registers. Unity ships the
reflection needed to undo that: each SerializedProgram carries m_ConstantBuffers with the
byte offset and name index of every parameter.

A cbuffer register is 16 bytes, so the index into that flat array is simply
`byte_offset / 16`, and the component is `(byte_offset % 16) / 4`. That is easier than the
Vulkan path, where the members are separate `_mN` fields whose numbering shifts whenever a
property no stage uses leaves a gap.

Two things this gets right that a naive version does not, both from WEBPORT_GUIDE.md
section 6:
  * merge every stage — each reports only the parameters it reads, so vertex and fragment
    each see a partial buffer and only the union is the real layout;
  * list textures in declaration order, because that is exactly spirv-cross's
    SPIRV_Cross_Combined / _1 / _2 numbering.

Usage:
    dump_cbuffer.py <assets-file> "<Shader/Name>"
"""
import os
import sys

import UnityPy

GAME_DATA = os.environ.get("GAME_DATA", ".")


def name_table(ps):
    """m_NameIndices maps a name to the small integer the parameter tables refer to.

    It deserialises as a list of (name, index) pairs in Unity 6, but has been a dict in
    other versions, so accept both rather than guessing."""
    raw = ps.get("m_NameIndices")
    table = {}
    if isinstance(raw, dict):
        for k, v in raw.items():
            table[v] = k
    elif isinstance(raw, list):
        for entry in raw:
            if isinstance(entry, (list, tuple)) and len(entry) == 2:
                a, b = entry
                if isinstance(a, str):
                    table[b] = a
                else:
                    table[a] = b
            elif isinstance(entry, dict):
                nm = entry.get("first") or entry.get("Key") or entry.get("m_Name")
                ix = entry.get("second") if "second" in entry else entry.get("Value")
                if nm is not None and ix is not None:
                    table[ix] = nm
    return table


def walk_programs(parsed):
    """(stage, pass, parameter-block) for every shader stage that declares parameters.

    The tables live on the prog dict itself (progFragment.m_CommonParameters), not on the
    individual subprograms — a subprogram is one compiled keyword variant."""
    for sub in parsed.get("m_SubShaders", []):
        for ps in sub.get("m_Passes", []):
            for key, value in ps.items():
                if not key.startswith("prog") or not isinstance(value, dict):
                    continue
                common = value.get("m_CommonParameters")
                if common:
                    yield key, ps, common


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    assets_file, name = sys.argv[1], sys.argv[2]
    path = assets_file if os.sep in assets_file else os.path.join(GAME_DATA, assets_file)

    env = UnityPy.load(path)
    shader = None
    for obj in env.objects:
        if obj.type.name != "Shader":
            continue
        d = obj.parse_as_dict()
        if (d.get("m_ParsedForm", {}).get("m_Name") or d.get("m_Name")) == name:
            shader = d
            break
    if shader is None:
        sys.exit("shader %r not found in %s" % (name, path))

    parsed = shader.get("m_ParsedForm", {})

    print("=== %s ===" % name)
    print("\n-- declared properties (ShaderLab order) --")
    props = parsed.get("m_PropInfo", {}).get("m_Props", []) or []
    for i, p in enumerate(props):
        print("  %2d  %-28s type=%s default=%s"
              % (i, p.get("m_Name"), p.get("m_Type"), p.get("m_DefValue0")))

    # Merge the per-stage views into one layout.
    # One entry per (cbuffer, byte offset). Stages are merged: each stage lists only the
    # parameters it actually reads, so the union is the real layout.
    merged = {}
    textures = {}
    for stage, ps, params in walk_programs(parsed):
        rev = name_table(ps)
        for cbi, cb in enumerate(params.get("m_ConstantBuffers", []) or []):
            cb_name = rev.get(cb.get("m_NameIndex"), "cb%d" % cbi)
            for vp in cb.get("m_VectorParams", []) or []:
                nm = rev.get(vp.get("m_NameIndex"), "?")
                merged.setdefault((cb_name, vp.get("m_Index", 0)),
                                  (nm, vp.get("m_Dim"), stage))
            for mp in cb.get("m_MatrixParams", []) or []:
                nm = rev.get(mp.get("m_NameIndex"), "?")
                merged.setdefault((cb_name, mp.get("m_Index", 0)),
                                  (nm + " (matrix)", 16, stage))
        for tp in params.get("m_TextureParams", []) or []:
            nm = rev.get(tp.get("m_NameIndex"), "?")
            textures.setdefault(tp.get("m_Index", 0), (nm, stage))

    print("\n-- cbuffer layout (spirv-cross prints these as cbN_N._m0[index]) --")
    last_cb = None
    for cb_name, off in sorted(merged, key=lambda k: (k[0], k[1])):
        nm, dim, stage = merged[(cb_name, off)]
        if cb_name != last_cb:
            print("  [%s]" % cb_name)
            last_cb = cb_name
        print("    _m0[%-3d].%-4s byte_off=%-5d %-28s (%s)"
              % (off // 16, "xyzw"[(off % 16) // 4:(off % 16) // 4 + (dim or 4)],
                 off, nm, stage))

    print("\n-- textures, in the order spirv-cross numbers them --")
    for i, idx in enumerate(sorted(textures)):
        nm, stage = textures[idx]
        print("  slot %d (t%d) %-24s (%s)" % (i, idx, nm, stage))


if __name__ == "__main__":
    main()
