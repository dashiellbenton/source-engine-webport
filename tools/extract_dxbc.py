#!/usr/bin/env python3
"""Decompile a shipped Unity shader's compiled programs.

Windows-only builds compile their shaders for platform 4 (D3D11) only, so the SMOL-V/SPIR-V
pipeline in WEBPORT_GUIDE.md section 6 does not apply — there are no 'LOMS' chunks to
find. The programs are DXBC containers instead, and the route to readable code is:

    Shader.compressedBlob --(lz4)--> blob --(scan)--> DXBC container
      --(vkd3d-compiler -x dxbc-tpf -b spirv-binary)--> SPIR-V
      --(spirv-cross)--> GLSL

The one structural rule carried over from the guide: offsets/compressedLengths/
decompressedLengths are one list PER PLATFORM, each holding several blob groups. Keep the
nesting. Flattening them pairs an offset from one platform with a length from another;
lz4 still decompresses and you get a plausible blob with no shader in it.

Usage:
    extract_dxbc.py <assets-file> "<Shader/Name>" <outdir> [max_programs]

<assets-file> may be a bare name ('sharedassets0.assets'), resolved against GAME_DATA.
"""
import os
import subprocess
import sys

import UnityPy
import lz4.block

GAME_DATA = os.environ.get("GAME_DATA", ".")

# A DXBC container's header is: magic 'DXBC' (4) + checksum (16) + one (4) +
# total size (4) + chunk count (4). The size field is what makes extraction exact —
# scanning for the next magic instead would swallow Unity's inter-program padding.
DXBC_MAGIC = b"DXBC"
DXBC_SIZE_OFFSET = 24


def groups(values, platform_index):
    """One platform's blob groups out of a per-platform nested list."""
    if not values:
        return []
    first = values[0]
    if isinstance(first, (list, tuple)):
        return list(values[platform_index]) if platform_index < len(values) else []
    # single platform: the list is already flat
    return list(values)


def find_dxbc(blob):
    """Every DXBC container in a decompressed blob, in order."""
    out = []
    pos = 0
    while True:
        i = blob.find(DXBC_MAGIC, pos)
        if i < 0:
            return out
        if i + DXBC_SIZE_OFFSET + 4 > len(blob):
            return out
        size = int.from_bytes(blob[i + DXBC_SIZE_OFFSET:i + DXBC_SIZE_OFFSET + 4], "little")
        if 32 < size <= len(blob) - i:
            out.append(blob[i:i + size])
            pos = i + size
        else:
            pos = i + 4


def load_shader(assets_file, name):
    path = assets_file if os.path.sep in assets_file else os.path.join(GAME_DATA, assets_file)
    env = UnityPy.load(path)
    for obj in env.objects:
        if obj.type.name != "Shader":
            continue
        d = obj.parse_as_dict()
        if (d.get("m_ParsedForm", {}).get("m_Name") or d.get("m_Name")) == name:
            return d
    sys.exit("shader %r not found in %s" % (name, path))


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    assets_file, name, outdir = sys.argv[1], sys.argv[2], sys.argv[3]
    cap = int(sys.argv[4]) if len(sys.argv) > 4 else 400

    d = load_shader(assets_file, name)
    blob = d.get("compressedBlob") or d.get("m_CompressedBlob")
    blob = bytes(blob)
    platforms = d.get("platforms") or d.get("m_Platforms") or [4]
    offsets = d.get("offsets") or d.get("m_Offsets")
    clens = d.get("compressedLengths") or d.get("m_CompressedLengths")
    dlens = d.get("decompressedLengths") or d.get("m_DecompressedLengths")

    os.makedirs(outdir, exist_ok=True)
    print("%s: platforms=%s blob=%d bytes" % (name, list(platforms), len(blob)))

    n = 0
    for pi, plat in enumerate(platforms):
        offs = groups(offsets, pi)
        cls = groups(clens, pi)
        dls = groups(dlens, pi)
        for gi, (off, cl, dl) in enumerate(zip(offs, cls, dls)):
            try:
                raw = lz4.block.decompress(blob[off:off + cl], uncompressed_size=dl)
            except Exception as exc:
                print("  platform %s group %d: lz4 failed (%s)" % (plat, gi, exc))
                continue
            programs = find_dxbc(raw)
            print("  platform %s group %d: %d bytes -> %d DXBC programs"
                  % (plat, gi, len(raw), len(programs)))
            for prog in programs:
                if n >= cap:
                    print("  hit cap of %d programs" % cap)
                    return
                stem = os.path.join(outdir, "p%s_%03d" % (plat, n))
                with open(stem + ".dxbc", "wb") as fh:
                    fh.write(prog)
                # d3d-asm is the fallback view: it always works, whereas the SPIR-V path
                # can reject a program vkd3d cannot yet translate.
                run(["vkd3d-compiler", "-x", "dxbc-tpf", "-b", "d3d-asm",
                     stem + ".dxbc", "-o", stem + ".asm"])
                if run(["vkd3d-compiler", "-x", "dxbc-tpf", "-b", "spirv-binary",
                        stem + ".dxbc", "-o", stem + ".spv"]):
                    run(["spirv-cross", "--version", "330", "--no-es",
                         stem + ".spv", "--output", stem + ".glsl"])
                n += 1
    print("wrote %d programs to %s" % (n, outdir))


def run(cmd):
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=120)
    except Exception as exc:
        print("    %s: %s" % (cmd[0], exc))
        return False
    if res.returncode != 0:
        err = res.stderr.decode("utf-8", "replace").strip().splitlines()
        print("    %s failed: %s" % (cmd[0], err[0] if err else res.returncode))
        return False
    return True


if __name__ == "__main__":
    main()
