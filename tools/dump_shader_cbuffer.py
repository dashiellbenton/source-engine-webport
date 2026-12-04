#!/usr/bin/env python3
"""Dump a shipped shader's reflection and de-anonymise its decompiled GLSL.

spirv-cross names uniform block members `_mN`, which makes a decompiled
shader unreadable: you get `_262._m64` with no way to know it means `_UV1`.
Unity ships the mapping in the Shader asset itself -- every SerializedProgram
carries m_CommonParameters.m_ConstantBuffers, and each vector/matrix param there
records its BYTE OFFSET inside the buffer plus a name index into the pass's
m_NameIndices table. Replaying std140 packing over those offsets recovers the
member order exactly, so `_262._m64` becomes `_UV1`.

usage:
  dump_shader_cbuffer.py <assets-file-or-name> <shader-name> [glsl-to-rewrite ...]

e.g.:
  dump_shader_cbuffer.py globalgamemanagers.assets "W/Peak_Rock" \
      decompiled/prock/p18_c046.glsl

Prints the map, and for each GLSL file writes a sibling `.named.glsl` with the
material-buffer members substituted. Texture/sampler names are printed too --
spirv-cross emits them in declaration order as SPIRV_Cross_Combined,
SPIRV_Cross_Combined_1, _2, ... so the Nth printed texture is the Nth combined
sampler.
"""
import os
import re
import sys

import UnityPy

GAME_DATA = os.environ.get("GAME_DATA", ".")


def collect(shader, cb_name="UnityPerMaterial"):
    """Merge every pass/stage's view of one constant buffer, keyed by byte offset.

    A single stage only reports the params it actually reads, so the vertex and
    fragment programs each see a partial buffer; the union is still missing any
    property no stage uses, which shows up as a gap in the offsets.
    """
    by_off = {}
    textures = []
    for sub in shader.m_SubShaders:
        for p in sub.m_Passes:
            inv = {v: k for k, v in p.m_NameIndices}
            for stage in ("progVertex", "progFragment", "progGeometry", "progHull", "progDomain"):
                prog = getattr(p, stage, None)
                if prog is None or prog.m_CommonParameters is None:
                    continue
                cp = prog.m_CommonParameters
                for cb in cp.m_ConstantBuffers:
                    if inv.get(cb.m_NameIndex) != cb_name:
                        continue
                    for v in cb.m_VectorParams:
                        by_off.setdefault(v.m_Index, (inv.get(v.m_NameIndex), v.m_Dim))
                    for m in cb.m_MatrixParams:
                        by_off.setdefault(m.m_Index, (inv.get(m.m_NameIndex), 4 * m.m_RowCount))
                if stage == "progFragment" and not textures:
                    for t in cp.m_TextureParams:
                        textures.append(inv.get(t.m_NameIndex))
    return by_off, textures


def fill_gaps(by_off):
    """Insert placeholders where no stage referenced a property.

    Members are laid out contiguously, so a missing offset still consumes a slot
    and would shift every later _mN by one if ignored.
    """
    offs = sorted(by_off)
    out = dict(by_off)
    for a, b in zip(offs, offs[1:]):
        dim = by_off[a][1]
        step = 16 if dim > 2 else (8 if dim == 2 else 4)
        # vec3/vec4 occupy a 16-byte slot; vec2 8; float 4.
        cur = a + step
        while cur < b:
            out[cur] = (f"_UNUSED{cur}", 1)
            cur += 4
    return out


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    assets_arg, shader_name = sys.argv[1], sys.argv[2]
    glsl_files = sys.argv[3:]
    path = assets_arg if os.path.isabs(assets_arg) else os.path.join(GAME_DATA, assets_arg)

    env = UnityPy.load(path)
    parsed = None
    for obj in env.objects:
        if obj.type.name != "Shader":
            continue
        d = obj.read()
        if d.m_ParsedForm and d.m_ParsedForm.m_Name == shader_name:
            parsed = d.m_ParsedForm
            break
    if parsed is None:
        print(f"shader {shader_name!r} not found in {path}")
        sys.exit(1)

    by_off, textures = collect(parsed)
    by_off = fill_gaps(by_off)
    members = {i: by_off[off] + (off,) for i, off in enumerate(sorted(by_off))}

    for i in sorted(members):
        name, dim, off = members[i]
        print(f"_m{i:<3} = {name:<28} dim{dim} off{off}")
    print("\n-- textures (spirv-cross combined-sampler order) --")
    for i, t in enumerate(textures):
        suffix = "" if i == 0 else f"_{i}"
        print(f"SPIRV_Cross_Combined{suffix} = {t}")

    for g in glsl_files:
        src = open(g).read()
        # The material block is whichever uniform the file dereferences with the
        # member count we just recovered; find it by its declaration size.
        # ES output is `layout(std140) uniform`, desktop adds `binding = N,`.
        blocks = re.findall(r"layout\([^)]*std140[^)]*\) uniform \w+\s*\n\{(.*?)\n\} (_\d+);", src, re.S)
        want = [members[i][1] for i in sorted(members)]
        target = None
        for body, var in blocks:
            # Match on the declared type sequence, not the count: properties past the
            # last one any stage reads leave trailing members no offset can reveal.
            got = []
            for line in body.strip().splitlines():
                m = re.search(r"\b(vec4|vec3|vec2|float)\s+_m\d+\s*;", line)
                if not m:
                    got = None
                    break
                got.append({"vec4": 4, "vec3": 3, "vec2": 2, "float": 1}[m.group(1)])
            if got and len(got) >= len(want) and got[:len(want)] == want:
                target = var
                for extra in range(len(want), len(got)):
                    members[extra] = (f"_UNMAPPED_TAIL{extra}", got[extra], -1)
                break
        if target is None:
            print(f"{g}: no uniform block matching {len(want)} members; skipped")
            continue
        named = re.sub(rf"{target}\._m(\d+)", lambda m: members[int(m.group(1))][0], src)
        out = g.replace(".glsl", ".named.glsl")
        open(out, "w").write(named)
        print(f"wrote {out} (block {target})")


if __name__ == "__main__":
    main()
