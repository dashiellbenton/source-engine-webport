#!/usr/bin/env python3
"""Strip IL2CPP codegen noise from Ghidra pseudocode and name the runtime helpers.

il2cpp/decomp/<Asm>/<Class>.c  ->  il2cpp/clean/<Asm>/<Class>.c
Removes: lazy metadata-init blocks (if (cRamXXXX == '\0') {...; cRamXXXX = '\x01';}),
class-init checks (cctor_finished_or_no_cctor), LOCK()/UNLOCK(), Ghidra warnings.
Also renames the runtime helpers listed in pseudo_names.json (addresses differ per binary).

usage:
  clean_pseudo.py [il2cpp-dir]          default ./il2cpp ; reads <dir>/decomp, writes <dir>/clean
  clean_pseudo.py --rank [il2cpp-dir]   most-called FUN_ addresses: name the top ~20 in pseudo_names.json
"""
import os, re, sys

import json


def load_names():
    """Helper-name map {"FUN_<addr>": "readable_name"} for THIS binary (addresses differ per binary).
    Read from $PSEUDO_NAMES or tools/pseudo_names.json; empty if neither exists."""
    p = os.environ.get("PSEUDO_NAMES") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "pseudo_names.json")
    return json.load(open(p)) if os.path.exists(p) else {}


NAMES = load_names()
name_re = re.compile("|".join(map(re.escape, NAMES))) if NAMES else None


def strip_blocks(src, head_re):
    """Remove every `if (...)` statement whose condition matches head_re, braces balanced."""
    out, i = [], 0
    for m in head_re.finditer(src):
        pass
    while True:
        m = head_re.search(src, i)
        if not m:
            out.append(src[i:])
            break
        out.append(src[i:m.start()])
        j = m.end()
        # skip whitespace to '{' or a single statement
        k = j
        while k < len(src) and src[k] in " \t\r\n":
            k += 1
        if k < len(src) and src[k] == "{":
            depth, k2 = 0, k
            while k2 < len(src):
                if src[k2] == "{":
                    depth += 1
                elif src[k2] == "}":
                    depth -= 1
                    if depth == 0:
                        break
                k2 += 1
            i = k2 + 1
        else:
            i = src.find(";", k) + 1
        # also eat the rest of the line
        while i < len(src) and src[i] in " \t":
            i += 1
        if i < len(src) and src[i] == "\n":
            i += 1
    return "".join(out)


init_re = re.compile(r"[ \t]*if \(cRam[0-9a-f]+ == '\\0'\)\s*", re.M)
cctor_re = re.compile(r"[ \t]*if \(\([^;{]*?->_1\)\.cctor_finished_or_no_cctor == 0\)\s*", re.M)
noise_re = re.compile(r"^[ \t]*(LOCK\(\);|UNLOCK\(\);|/\* WARNING:.*\*/)[ \t]*\n", re.M)


def clean(src):
    if name_re:
        src = name_re.sub(lambda m: NAMES[m.group(0)], src)
    src = strip_blocks(src, init_re)
    src = strip_blocks(src, cctor_re)
    src = noise_re.sub("", src)
    src = re.sub(r"\n{3,}", "\n\n", src)
    return src




def rank(decomp_dir, top=40):
    """Count FUN_/func_ addresses over the raw pseudocode. The top ~20 are the runtime helpers worth naming."""
    import collections
    counts = collections.Counter()
    for dp, _, fs in os.walk(decomp_dir):
        for f in fs:
            if f.endswith(".c"):
                counts.update(re.findall(r"\b(?:FUN_|func_0x)[0-9a-f]+\b", open(os.path.join(dp, f), errors="replace").read()))
    for name, n in counts.most_common(top):
        print("%7d  %s" % (n, name))


if __name__ == "__main__":
    flags = [a for a in sys.argv[1:] if a.startswith("--")]
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    ROOT = args[0] if args else "il2cpp"
    if "--rank" in flags:
        rank(os.path.join(ROOT, "decomp"))
        sys.exit(0)
    for dp, _, fs in os.walk(os.path.join(ROOT, "decomp")):
        for f in fs:
            if not f.endswith(".c"):
                continue
            rel = os.path.relpath(os.path.join(dp, f), os.path.join(ROOT, "decomp"))
            dst = os.path.join(ROOT, "clean", rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            open(dst, "w").write(clean(open(os.path.join(dp, f), errors="replace").read()))
    print("cleaned")
