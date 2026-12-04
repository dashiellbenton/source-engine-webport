# @runtime PyGhidra
# Decompile every method of the target assemblies and write one .c file per class:
#   il2cpp/decomp/<Assembly>/<Namespace.Class>.c
# env: IL2CPP_META (metadata.json), DECOMP_OUT (output folder), DECOMP_ASSEMBLIES (comma list; default
#      Assembly-CSharp + -firstpass - add the game's own closed-source plugin DLLs, e.g. PlayMaker.dll)
import os, json, re
from ghidra.app.decompiler import DecompInterface, DecompileOptions
from ghidra.util.task import ConsoleTaskMonitor

meta = json.load(open(os.environ["IL2CPP_META"]))["addressMap"]
out_root = os.environ["DECOMP_OUT"]
targets = set(os.environ.get("DECOMP_ASSEMBLIES",
    "Assembly-CSharp.dll,Assembly-CSharp-firstpass.dll").split(","))

ifc = DecompInterface()
opts = DecompileOptions()
ifc.setOptions(opts)
ifc.openProgram(currentProgram)
mon = ConsoleTaskMonitor()
af = currentProgram.getAddressFactory().getDefaultAddressSpace()
fm = currentProgram.getFunctionManager()

by_class = {}
for m in meta["methodDefinitions"] + meta.get("constructedGenericMethods", []):
    grp = m.get("group", "")
    asm = grp.split("/")[0]
    if asm not in targets:
        continue
    by_class.setdefault(grp, []).append(m)

done = 0
total = sum(len(v) for v in by_class.values())
# DECOMP_SHARD="i/n": only export every n-th class starting at i, so n Ghidra processes (each on its own
# COPY of the project - a project opens in one process only) can share the work. Files already written are skipped.
shard = os.environ.get("DECOMP_SHARD")
si, sn = (int(x) for x in shard.split("/")) if shard else (0, 1)
for k, (grp, methods) in enumerate(sorted(by_class.items())):
    if k % sn != si:
        continue
    asm, _, cls = grp.partition("/")
    safe = re.sub(r"[^A-Za-z0-9_.+-]", "_", cls.replace("/", ".")) or "_global"
    d = os.path.join(out_root, asm.replace(".dll", ""))
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, safe[:200] + ".c")
    if os.path.exists(path):
        done += len(methods)
        continue
    parts = []
    seen = set()
    for m in methods:
        va = int(m["virtualAddress"], 16)
        if va in seen:
            parts.append("// %s  -> shared body @0x%x (see above)\n" % (m["dotNetSignature"], va))
            continue
        seen.add(va)
        addr = af.getAddress(va)
        f = fm.getFunctionAt(addr)
        if f is None:
            f = createFunction(addr, None)
        hdr = "// ==== %s\n// %s\n// @0x%x\n" % (m["dotNetSignature"], m["signature"], va)
        if f is None:
            parts.append(hdr + "// <no function>\n")
            continue
        r = ifc.decompileFunction(f, 120, mon)
        if r is None or not r.decompileCompleted():
            parts.append(hdr + "// <decompile failed: %s>\n" % (r.getErrorMessage() if r else "null"))
            continue
        parts.append(hdr + r.getDecompiledFunction().getC())
    with open(path, "w") as fh:
        fh.write("\n".join(parts))
    done += len(methods)
    print("[decomp] %d/%d %s" % (done, total, grp))
print("[decomp] DONE")
