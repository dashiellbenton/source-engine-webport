#!/usr/bin/env python3
"""Mechanical fixes for compile errors left after skeletonizing (tools/skel).

usage: fix_compile_errors.py <unity-editor.log> <project-dir>

Reads a Unity editor log and patches the reported lines:
  CS7036  ctor lacks a base(...) chain the base class needs  -> ': base(default, ...)  /*TODO-ctor*/'
          (ES2 types get their real chain: ': base(typeof(<Type>))')
  CS0236 / CS0122 inside a field initializer                 -> drop the initializer  /*TODO-init*/
Every patch is a placeholder to be replaced when the class is reconstructed.
"""
import re, sys, collections, os

log, proj = sys.argv[1], sys.argv[2]
err = re.compile(r"^(Assets/[^(]+)\((\d+),(\d+)\): error (CS\d+): (.*)$")
todo = collections.defaultdict(dict)
for line in open(log, errors="replace"):
    m = err.match(line.strip())
    if m:
        todo[m.group(1)][int(m.group(2))] = (m.group(4), m.group(5))

n = 0
for rel, lines in todo.items():
    path = os.path.join(proj, rel)
    src = open(path).read().split("\n")
    for ln, (code, msg) in sorted(lines.items(), reverse=True):
        i = ln - 1
        s = src[i]
        if code == "CS7036" and "TODO-" not in s and re.search(r"\w+\s*\([^)]*\)\s*$", s):
            cls = os.path.basename(rel)[:-3]
            m = re.search(r"of '([^']+)\((.*)\)'", msg)
            nparams = 0 if not m or not m.group(2).strip() else len(re.split(r",(?![^<]*>)", m.group(2)))
            if cls.startswith("ES2UserType_") or cls.startswith("ES2_"):
                # ES2UserType_<Name> / ES2_<Name>: the real ctor passes the handled type
                src[i] = s + " : base(typeof(%s)) /*TODO-es2type*/" % ("object")
            else:
                src[i] = s + " : base(%s) /*TODO-ctor*/" % ", ".join(["default"] * max(nparams, 1))
            n += 1
        elif code in ("CS0236", "CS0122"):
            # field initializer: cut from '=' to the end of the declaration (may span lines)
            j = i
            while "=" not in src[j] and j > 0:
                j -= 1
            k = j
            while not src[k].rstrip().endswith(";"):
                k += 1
            decl = "\n".join(src[j:k + 1])
            head = decl.split("=", 1)[0].rstrip()
            src[j:k + 1] = [head + "; /*TODO-init*/"]
            n += 1
    open(path, "w").write("\n".join(src))
print("[fix] patched", n)
