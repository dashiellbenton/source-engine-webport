#!/usr/bin/env python3
"""Repoint script references from AssetRipper's decompiled assemblies onto their
real replacements (UPM package sources, or a precompiled DLL).

AssetRipper decompiles every managed assembly into Assets/Scripts/<Asm>/ and gives
each .cs file its own guid; scenes/prefabs reference a MonoBehaviour as
    {fileID: 11500000, guid: <that .cs guid>, type: 3}
A package source script is addressed the same way (with the package's .cs guid);
a type inside a precompiled DLL is
    {fileID: <int32 of MD4("s\\0\\0\\0" + namespace + name)>, guid: <dll guid>, type: 3}

Usage:
  remap_scripts.py map-src <export-asm-dir> <package-dir> <out.tsv>
  remap_scripts.py map-dll <export-asm-dir> <dll-guid> <out.tsv>
  remap_scripts.py apply <assets-dir> <map.tsv> [map.tsv ...]
"""
import os
import re
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from remap_dll_scripts import script_file_id  # noqa: E402

NS_RE = re.compile(r"^\s*namespace\s+([A-Za-z0-9_.]+)", re.M)


def meta_guid(path):
    with open(path + ".meta", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if line.startswith("guid:"):
                return line.split()[1]
    return None


def scan(root, skip_editor=False):
    """-> {full type name: guid} for every <Name>.cs whose namespace is parseable."""
    out = {}
    for dirpath, _, names in os.walk(root):
        rel = os.path.relpath(dirpath, root).split(os.sep)
        if skip_editor and ("Editor" in rel or "Tests" in rel or "Samples~" in rel
                            or "Documentation~" in rel):
            continue
        for n in names:
            if not n.endswith(".cs"):
                continue
            p = os.path.join(dirpath, n)
            if not os.path.exists(p + ".meta"):
                continue
            with open(p, encoding="utf-8", errors="replace") as fh:
                src = fh.read()
            m = NS_RE.search(src)
            ns = m.group(1) if m else ""
            name = n[:-3]
            full = (ns + "." + name) if ns else name
            out[full] = meta_guid(p)
    return out


def cmd_map_src(asm_dir, pkg_dir, out_path):
    old = scan(asm_dir)
    new = scan(pkg_dir, skip_editor=True)
    rows, missing = [], []
    for full, g in sorted(old.items()):
        if full in new:
            rows.append(("11500000", g, "11500000", new[full], full))
        else:
            missing.append(full)
    with open(out_path, "w") as fh:
        for r in rows:
            fh.write("\t".join(r) + "\n")
    print("%s: mapped %d, unmatched %d" % (os.path.basename(asm_dir), len(rows), len(missing)))
    with open(out_path + ".missing", "w") as fh:
        fh.write("\n".join(missing) + "\n")


def cmd_map_dll(asm_dir, dll_guid, out_path):
    old = scan(asm_dir)
    with open(out_path, "w") as fh:
        for full, g in sorted(old.items()):
            ns, _, name = full.rpartition(".")
            fh.write("\t".join(("11500000", g, str(script_file_id(ns, name)), dll_guid, full)) + "\n")
    print("%s: mapped %d to dll %s" % (os.path.basename(asm_dir), len(old), dll_guid))


def cmd_apply(assets_dir, maps):
    table = {}
    for mp in maps:
        with open(mp) as fh:
            for line in fh:
                ofid, og, nfid, ng, _ = line.rstrip("\n").split("\t")
                table[og] = (nfid, ng)
    pat = re.compile(r"\{fileID: (-?\d+), guid: ([0-9a-f]{32}), type: 3\}")

    def sub(m):
        hit = table.get(m.group(2))
        if hit and m.group(1) == "11500000":
            sub.hits += 1
            return "{fileID: %s, guid: %s, type: 3}" % hit
        return m.group(0)

    sub.hits = 0
    files = 0
    exts = (".unity", ".prefab", ".asset", ".controller", ".mat", ".playable",
            ".anim", ".overrideController", ".signal", ".mask", ".preset")
    for dirpath, _, names in os.walk(assets_dir):
        for n in names:
            if not n.endswith(exts):
                continue
            p = os.path.join(dirpath, n)
            before = sub.hits
            tmp = tempfile.NamedTemporaryFile("w", delete=False, dir=dirpath, encoding="utf-8", errors="surrogateescape")
            with open(p, encoding="utf-8", errors="surrogateescape") as fh:
                for line in fh:
                    tmp.write(pat.sub(sub, line) if "guid:" in line else line)
            tmp.close()
            if sub.hits > before:
                os.replace(tmp.name, p)
                files += 1
            else:
                os.unlink(tmp.name)
    print("repointed %d references across %d files" % (sub.hits, files))


if __name__ == "__main__":
    c = sys.argv[1]
    if c == "map-src":
        cmd_map_src(sys.argv[2], sys.argv[3], sys.argv[4])
    elif c == "map-dll":
        cmd_map_dll(sys.argv[2], sys.argv[3], sys.argv[4])
    elif c == "apply":
        cmd_apply(sys.argv[2], sys.argv[3:])
    else:
        sys.exit(__doc__)
