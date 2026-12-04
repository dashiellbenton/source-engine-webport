#!/usr/bin/env python3
"""Repoint m_Script references from a precompiled assembly onto source scripts.

The export ships Unity's own 2019 package assemblies (UnityEngine.UI.dll,
Unity.TextMeshPro.dll). They cannot be used on a newer editor — IL2CPP rejects
them outright ("Unresolved field reference : UnityEngine.Vector2
UnityEngine.UIVertex::uv0", because UIVertex's uvs became Vector4 in 2020) — so
the fix is to use the editor's own package and move every reference over.

Unity addresses a type inside a precompiled assembly as
    {fileID: <int32 of MD4("s\\0\\0\\0" + namespace + name)>, guid: <dll guid>}
and a type inside a source script as
    {fileID: 11500000, guid: <that .cs file's guid>}
so the remap is a pure lookup, no field edits.

Usage:
  remap_dll_scripts.py map  <assembly-types.txt> <dll-guid> <package-dir> [--out map.tsv]
  remap_dll_scripts.py apply <map.tsv> <assets-dir>
"""
import os
import re
import struct
import sys
import tempfile


# ---------------------------------------------------------------- MD4
def md4(data):
    """Minimal MD4; OpenSSL 3 dropped it and Unity's script ids need it."""
    h = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476]
    msg = bytearray(data)
    bitlen = (8 * len(data)) & 0xFFFFFFFFFFFFFFFF
    msg.append(0x80)
    while len(msg) % 64 != 56:
        msg.append(0)
    msg += struct.pack("<Q", bitlen)

    def lrot(x, n):
        x &= 0xFFFFFFFF
        return ((x << n) | (x >> (32 - n))) & 0xFFFFFFFF

    for off in range(0, len(msg), 64):
        X = list(struct.unpack("<16I", msg[off:off + 64]))
        a, b, c, d = h
        for i in [0, 4, 8, 12]:
            a = lrot(a + ((b & c) | (~b & d)) + X[i], 3)
            d = lrot(d + ((a & b) | (~a & c)) + X[i + 1], 7)
            c = lrot(c + ((d & a) | (~d & b)) + X[i + 2], 11)
            b = lrot(b + ((c & d) | (~c & a)) + X[i + 3], 19)
        for i in [0, 1, 2, 3]:
            a = lrot(a + ((b & c) | (b & d) | (c & d)) + X[i] + 0x5A827999, 3)
            d = lrot(d + ((a & b) | (a & c) | (b & c)) + X[i + 4] + 0x5A827999, 5)
            c = lrot(c + ((d & a) | (d & b) | (a & b)) + X[i + 8] + 0x5A827999, 9)
            b = lrot(b + ((c & d) | (c & a) | (d & a)) + X[i + 12] + 0x5A827999, 13)
        for i in [0, 2, 1, 3]:
            a = lrot(a + (b ^ c ^ d) + X[i] + 0x6ED9EBA1, 3)
            d = lrot(d + (a ^ b ^ c) + X[i + 8] + 0x6ED9EBA1, 9)
            c = lrot(c + (d ^ a ^ b) + X[i + 4] + 0x6ED9EBA1, 11)
            b = lrot(b + (c ^ d ^ a) + X[i + 12] + 0x6ED9EBA1, 15)
        h = [(h[0] + a) & 0xFFFFFFFF, (h[1] + b) & 0xFFFFFFFF,
             (h[2] + c) & 0xFFFFFFFF, (h[3] + d) & 0xFFFFFFFF]
    return struct.pack("<4I", *h)


def script_file_id(namespace, name):
    digest = md4(("s\0\0\0" + namespace + name).encode("utf-8"))
    return struct.unpack("<i", digest[:4])[0]


# ---------------------------------------------------------------- map
def find_source_guid(package_dir, type_name):
    """A MonoBehaviour type must live in a .cs file of the same name."""
    for dirpath, _, names in os.walk(package_dir):
        # match on components of the path *inside* the package: the editor install
        # itself lives under a directory called "Editor".
        rel = os.path.relpath(dirpath, package_dir).split(os.sep)
        if "Tests" in rel or "Editor" in rel:
            continue
        target = type_name + ".cs"
        if target in names:
            meta = os.path.join(dirpath, target + ".meta")
            if not os.path.exists(meta):
                continue
            with open(meta, encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if line.startswith("guid:"):
                        return line.split()[1]
    return None


def cmd_map(types_file, dll_guid, package_dir, out_path):
    rows = []
    missing = []
    with open(types_file, encoding="utf-8") as fh:
        for full in (l.strip() for l in fh if l.strip()):
            ns, _, name = full.rpartition(".")
            fid = script_file_id(ns, name)
            guid = find_source_guid(package_dir, name)
            if guid is None:
                missing.append(full)
                continue
            rows.append((fid, dll_guid, guid, full))

    with open(out_path, "w", encoding="utf-8") as fh:
        for fid, old, new, full in rows:
            fh.write("%d\t%s\t%s\t%s\n" % (fid, old, new, full))
    print("mapped %d types, %d without a source file" % (len(rows), len(missing)))
    for m in missing[:15]:
        print("   no source:", m)


# ---------------------------------------------------------------- apply
def cmd_apply(map_path, assets_dir):
    table = {}
    with open(map_path, encoding="utf-8") as fh:
        for line in fh:
            fid, old, new, _full = line.rstrip("\n").split("\t")
            table[(fid, old)] = new

    pat = re.compile(r"\{fileID: (-?\d+), guid: ([0-9a-f]{32}), type: 3\}")

    def sub(m):
        key = (m.group(1), m.group(2))
        if key in table:
            sub.hits += 1
            return "{fileID: 11500000, guid: %s, type: 3}" % table[key]
        return m.group(0)

    sub.hits = 0
    files = 0
    for dirpath, _, names in os.walk(assets_dir):
        for n in names:
            if not n.endswith((".unity", ".prefab", ".asset", ".controller", ".mat")):
                continue
            p = os.path.join(dirpath, n)
            before = sub.hits
            tmp = tempfile.NamedTemporaryFile("w", delete=False, dir=dirpath, encoding="utf-8")
            # scenes reach hundreds of MB: stream, never read one whole
            with open(p, encoding="utf-8", errors="replace") as fh:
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
    if sys.argv[1] == "map":
        out = sys.argv[5] if len(sys.argv) > 5 else "map.tsv"
        cmd_map(sys.argv[2], sys.argv[3], sys.argv[4], out)
    elif sys.argv[1] == "apply":
        cmd_apply(sys.argv[2], sys.argv[3])
    else:
        sys.exit(__doc__)
