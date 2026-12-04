#!/usr/bin/env python3
"""Cross-check every [DllImport("__Internal")] in Assets against the .jslib files (guide 3c).
    python3 tools/check_jslib.py <Assets-dir>
"""
import os
import re
import sys


def main(root):
    declared, defined = set(), set()
    for d, _, names in os.walk(root):
        for n in names:
            p = os.path.join(d, n)
            if n.endswith(".cs"):
                s = open(p, errors="replace").read()
                if "__Internal" in s:
                    declared |= set(re.findall(r'\[DllImport\("__Internal"\)\]\s*(?:private|public|internal)?\s*static extern \S+ (\w+)\s*\(', s))
            elif n.endswith(".jslib"):
                defined |= set(re.findall(r'^\s*(\w+)\s*:\s*function', open(p, errors="replace").read(), re.M))
    missing = sorted(declared - defined)
    print("check_jslib: %d imported, %d defined" % (len(declared), len(defined)))
    for m in missing:
        print("  MISSING:", m)
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
