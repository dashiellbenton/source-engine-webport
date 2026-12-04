#!/usr/bin/env python3
"""Decompile a shader from a Unity game's shipped asset files (Vulkan/SPIR-V builds only; D3D11 builds: see extract_dxbc.py).

Pipeline: UnityPy -> per-platform LZ4 decompress -> scan for SMOL-V chunks
(magic 'LOMS') -> smolv2spv -> spirv-cross -> GLSL variants.

usage: decompile_shader.py <assets-file-or-name> <shader-name> <outname> [max_chunks]
       writes tools/decompiled/<outname>/ ; set GAME_DATA so bare asset names resolve
e.g.:  decompile_shader.py globalgamemanagers.assets "W/Peak_Standard" pstd
"""
import os
import struct
import subprocess
import sys

import lz4.block
import UnityPy

GAME_DATA = os.environ.get("GAME_DATA", ".")  # the game's <Name>_Data folder; bare asset names resolve against it
TOOLS = os.path.dirname(os.path.abspath(__file__))
SMOLV2SPV = os.path.join(TOOLS, "smolv2spv")

def groups(x, i):
    """offsets/lengths are one list per platform, each holding several blob
    groups. Flattening them mispairs an offset with another platform's length,
    which silently decompresses the wrong bytes (that is how GD/FoliageGD came
    back as 'no SMOL-V chunks' - it was reading the D3D11 blob)."""
    v = x[i]
    return list(v) if isinstance(v, (list, tuple)) else [v]

def main():
    assets_arg, shader_name, outname = sys.argv[1], sys.argv[2], sys.argv[3]
    assets_path = assets_arg if os.path.isabs(assets_arg) else os.path.join(GAME_DATA, assets_arg)
    outdir = os.path.join(TOOLS, "decompiled", outname)
    os.makedirs(outdir, exist_ok=True)

    env = UnityPy.load(assets_path)
    shader = None
    for obj in env.objects:
        if obj.type.name != "Shader":
            continue
        d = obj.read()
        name = d.m_ParsedForm.m_Name if d.m_ParsedForm else ""
        if name == shader_name:
            shader = d
            print(f"found shader '{name}' path_id={obj.path_id}")
            break
    if shader is None:
        print("shader not found; available:")
        for obj in env.objects:
            if obj.type.name == "Shader":
                d = obj.read()
                if d.m_ParsedForm:
                    print(" ", d.m_ParsedForm.m_Name)
        sys.exit(1)

    platforms = list(shader.platforms)
    blob = bytes(shader.compressedBlob)
    max_chunks = int(sys.argv[4]) if len(sys.argv) > 4 else 0  # 0 = all
    print("platforms:", platforms)

    total = 0
    for pi, plat in enumerate(platforms):
      for gi, (off, cl, dl) in enumerate(zip(groups(shader.offsets, pi),
                                             groups(shader.compressedLengths, pi),
                                             groups(shader.decompressedLengths, pi))):
        data = lz4.block.decompress(blob[off:off + cl], uncompressed_size=dl)
        # scan for SMOL-V chunks
        chunks = []
        start = 0
        while True:
            idx = data.find(b"LOMS", start)
            if idx < 0:
                break
            chunks.append(idx)
            start = idx + 4
        print(f"platform {plat}[{gi}]: {dl} bytes, {len(chunks)} SMOL-V chunks")
        if not chunks:
            continue
        chunks.append(len(data))
        n = len(chunks) - 1
        if max_chunks:
            n = min(n, max_chunks)
        for ci in range(n):
            smol = data[chunks[ci]:chunks[ci + 1]]
            base = os.path.join(outdir, f"p{plat}_g{gi}_c{ci:03d}")
            with open(base + ".smolv", "wb") as f:
                f.write(smol)
            r = subprocess.run([SMOLV2SPV, base + ".smolv", base + ".spv"],
                               capture_output=True, text=True)
            if r.returncode != 0:
                os.unlink(base + ".smolv")
                continue
            g = subprocess.run(["spirv-cross", "--version", "300", "--es", base + ".spv"],
                               capture_output=True, text=True)
            if g.returncode != 0:
                # fall back to desktop GLSL
                g = subprocess.run(["spirv-cross", base + ".spv"],
                                   capture_output=True, text=True)
            if g.returncode == 0:
                with open(base + ".glsl", "w") as f:
                    f.write(g.stdout)
                total += 1
            os.unlink(base + ".smolv")
    print(f"wrote {total} GLSL variants to {outdir}")

if __name__ == "__main__":
    main()
