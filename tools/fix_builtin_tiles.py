#!/usr/bin/env python3
"""Restore the fields of built-in UnityEngine.Tilemaps.Tile assets.

usage: fix_builtin_tiles.py <GameName_Data dir> <ExportedProject/Assets dir>
Assumes AssetRipper's default layout: Assets/MonoBehaviour/*.asset and Assets/Sprite/Sprite.asset;
scenes are taken from ProjectSettings/EditorBuildSettings.asset and matched to the game's levelN files.

AssetRipper exports Tile (an engine-module MonoBehaviour with no script data in
IL2CPP builds) as an empty MonoBehaviour: m_Sprite/m_Color/m_Transform/... are
lost, so every tilemap cell renders nothing. This reads the original Tile data
straight from the game files with UnityPy and writes it back into the exported
.asset YAML.

Matching: exported scene Tilemap.m_TileAssetArray entries (guid) are zipped with
the original level file's Tilemap.m_TileAssetArray (file, pathID) - same order,
tilemaps matched by their (refcount) signature.
"""
import glob
import os
import re
import struct
import sys

import UnityPy

if len(sys.argv) != 3:
    sys.exit("usage: fix_builtin_tiles.py <GameName_Data dir> <ExportedProject/Assets dir>")
GAME = os.path.join(sys.argv[1], "")  # trailing slash: the paths below are built by string concatenation
ROOT = os.path.join(sys.argv[2], "")
BUILTIN_TILE = "m_Script: {fileID: 13312, guid: 0000000000000000e000000000000000, type: 0}"

_envs = {}


def env_for(path):
    if path not in _envs:
        _envs[path] = UnityPy.load(path)
    return _envs[path]


def file_obj(env):
    return list(env.files.values())[0]


def resolve(env, fid, pid):
    """PPtr (fileID, pathID) inside env -> (env, object)."""
    f = file_obj(env)
    if fid != 0:
        ext = os.path.basename(f.externals[fid - 1].path)
        cand = [GAME + ext, GAME + "Resources/" + ext]
        path = next((c for c in cand if os.path.exists(c)), None)
        if path is None:
            return None, None
        env = env_for(path)
        if not env.files:
            return None, None
        f = file_obj(env)
    return env, f.objects.get(pid)


def exported_scene_tilemaps(scene):
    text = open(scene, encoding="utf-8", errors="replace").read()
    out = []
    for m in re.finditer(r"m_TileAssetArray:\n((?:  - m_RefCount: \d+\n    m_Data: \{[^}]*\}\n)*)", text):
        entries = re.findall(r"m_RefCount: (\d+)\n    m_Data: \{fileID: (-?\d+)(?:, guid: ([0-9a-f]+))?", m.group(1))
        out.append([(int(rc), guid) for rc, fid, guid in entries])
    return out


def sprite_index():
    idx = {}
    for meta in glob.glob(ROOT + "**/*.png.meta", recursive=True) + glob.glob(ROOT + "**/*.jpg.meta", recursive=True):
        t = open(meta, encoding="utf-8", errors="replace").read()
        g = re.search(r"^guid: ([0-9a-f]+)", t, re.M).group(1)
        mode = re.search(r"spriteMode: (\d)", t)
        if mode and mode.group(1) == "1":
            idx.setdefault(os.path.basename(meta)[:-9], (g, 21300000))
        for iid, name in re.findall(r"213: (-?\d+)\n    second: (.*)\n", t):
            idx.setdefault(name.strip(), (g, int(iid)))
    for a in glob.glob(ROOT + "Sprite/*.asset"):
        t = open(a, encoding="utf-8", errors="replace").read()
        n = re.search(r"m_Name: (.*)", t)
        g = re.search(r"^guid: ([0-9a-f]+)", open(a + ".meta").read(), re.M).group(1)
        if n and n.group(1).strip():
            idx.setdefault(n.group(1).strip(), (g, 21300000))
    return idx


def parse_tile(raw):
    nl = struct.unpack_from("<i", raw, 28)[0]
    off = (32 + nl + 3) & ~3
    sfid, spid = struct.unpack_from("<iq", raw, off); off += 12
    col = struct.unpack_from("<4f", raw, off); off += 16
    mat = struct.unpack_from("<16f", raw, off); off += 64
    gfid, gpid = struct.unpack_from("<iq", raw, off); off += 12
    flags, coll = struct.unpack_from("<ii", raw, off)
    return sfid, spid, col, mat, (gfid, gpid), flags, coll


def is_builtin_tile(env, raw):
    sfid, spid = struct.unpack_from("<iq", raw, 16)
    e2, so = resolve(env, sfid, spid)
    if so is None:
        return False
    d = so.read()
    return getattr(d, "m_ClassName", "") == "Tile" and getattr(d, "m_Namespace", "") == "UnityEngine.Tilemaps"


def fmt(v):
    return ("%g" % v) if v != int(v) else str(int(v))


def main():
    guid_to_asset = {}
    for a in glob.glob(ROOT + "MonoBehaviour/*.asset"):
        t = open(a, encoding="utf-8", errors="replace").read()
        if BUILTIN_TILE in t and "m_Sprite:" not in t:
            g = re.search(r"^guid: ([0-9a-f]+)", open(a + ".meta").read(), re.M).group(1)
            guid_to_asset[g] = a
    print("empty builtin tiles:", len(guid_to_asset))
    sidx = sprite_index()
    scenes = [l.split("path: ")[1].strip() for l in open(ROOT + "../ProjectSettings/EditorBuildSettings.asset") if "path: " in l]
    fixed = {}
    for li, scene in enumerate(scenes):
        exp = exported_scene_tilemaps(ROOT + "../" + scene)
        if not exp:
            continue
        env = env_for(GAME + "level%d" % li)
        orig = []
        for o in file_obj(env).objects.values():
            if o.type.name == "Tilemap":
                arr = o.read_typetree()["m_TileAssetArray"]
                orig.append([(e["m_RefCount"], e["m_Data"]["m_FileID"], e["m_Data"]["m_PathID"]) for e in arr])
        used = set()
        for ex in exp:
            sig = [rc for rc, _ in ex]
            match = next((i for i, oa in enumerate(orig) if i not in used and [rc for rc, _, _ in oa] == sig), None)
            if match is None:
                print("  no match for tilemap in", scene, len(ex))
                continue
            used.add(match)
            for (rc, guid), (_, fid, pid) in zip(ex, orig[match]):
                if not guid or guid not in guid_to_asset or guid in fixed or pid == 0:
                    continue
                tenv, to = resolve(env, fid, pid)
                if to is None:
                    continue
                raw = to.get_raw_data()
                if not is_builtin_tile(tenv, raw):
                    continue
                sfid, spid, col, mat, go, flags, coll = parse_tile(raw)
                sprite_ref = "{fileID: 0}"
                if spid != 0:
                    senv, so = resolve(tenv, sfid, spid)
                    sname = so.read().m_Name if so is not None else None
                    if sname in sidx:
                        g, iid = sidx[sname]
                        sprite_ref = "{fileID: %d, guid: %s, type: 3}" % (iid, g)
                    elif not sname:
                        # UNNAMED_SPRITE_FALLBACK: texture-less 4x4 collision sprites; all exported copies are identical
                        g = re.search(r"^guid: ([0-9a-f]+)", open(ROOT + "Sprite/Sprite.asset.meta").read(), re.M).group(1)
                        sprite_ref = "{fileID: 21300000, guid: %s, type: 2}" % g
                    else:
                        print("  sprite not found:", sname, "for", guid_to_asset[guid])
                if go != (0, 0):
                    print("  note: instanced GameObject ignored for", guid_to_asset[guid])
                names = ["e%d%d" % (r, c) for r in range(4) for c in range(4)]
                # Matrix4x4 is stored column-major (m00,m10,m20,m30,m01,...)
                vals = {"e%d%d" % (i % 4, i // 4): mat[i] for i in range(16)}
                lines = ["  m_Sprite: " + sprite_ref,
                         "  m_Color: {r: %s, g: %s, b: %s, a: %s}" % tuple(fmt(c) for c in col),
                         "  m_Transform:"]
                lines += ["    %s: %s" % (n, fmt(vals[n])) for n in names]
                lines += ["  m_InstancedGameObject: {fileID: 0}",
                          "  m_Flags: %d" % flags,
                          "  m_ColliderType: %d" % coll]
                fixed[guid] = "\n".join(lines) + "\n"
    for g, body in fixed.items():
        a = guid_to_asset[g]
        t = open(a, encoding="utf-8").read()
        if not t.endswith("\n"):
            t += "\n"
        open(a, "w", encoding="utf-8").write(t + body)
    print("fixed:", len(fixed), "unresolved:", len(set(guid_to_asset) - set(fixed)))


if __name__ == "__main__":
    main()
