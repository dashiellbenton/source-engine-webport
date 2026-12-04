#!/usr/bin/env bash
# Import GameAssembly.dll into Ghidra (headless, PyGhidra), apply Il2CppInspector's types and names, and
# export one pseudocode .c file per class (guide section 16c, step 3). Run from the project root.
#
#   GHIDRA_HOME=/path/to/ghidra_12.x_PUBLIC \
#   GAME_DIR="/path/to/folder holding GameAssembly.dll" \
#   bash tools/ghidra_pipeline.sh [decomp-only]
#
# Optional variables:
#   INSPECTOR_OUT  Il2CppInspector output folder holding cpp/appdata/il2cpp-types.h, metadata.json and
#                  il2cpp_ghidra.py (the -p script)                         default il2cpp/inspector
#   OUT            where Ghidra's project and the pseudocode go             default il2cpp
#   VENV           a venv with pyghidra installed (put first on PATH)       default: whatever is on PATH
#   MAXMEM         JVM heap for Ghidra                                      default 14G
#   GAME_BIN       binary name inside GAME_DIR (GameAssembly.dll, GameAssembly.so, libil2cpp.so) default GameAssembly.dll
#   DECOMP_ASSEMBLIES  comma list of assemblies to export (see export_decomp.py)
#
# "decomp-only" skips the import/typing step and only re-exports pseudocode from an existing project.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${GHIDRA_HOME:?set GHIDRA_HOME to the Ghidra install folder}"
: "${GAME_DIR:?set GAME_DIR to the folder holding GameAssembly.dll}"
INSPECTOR_OUT="${INSPECTOR_OUT:-il2cpp/inspector}"
OUT="${OUT:-il2cpp}"
[ -n "${VENV:-}" ] && export PATH="$VENV/bin:$PATH"

mkdir -p "$OUT/ghidra_proj" "$OUT/decomp" "$OUT/ghidra_scripts"
export IL2CPP_HEADER="$(realpath "$INSPECTOR_OUT")/cpp/appdata/il2cpp-types.h"
export IL2CPP_META="$(realpath "$INSPECTOR_OUT")/metadata.json"
export DECOMP_OUT="$(realpath "$OUT")/decomp"
export MAXMEM="${MAXMEM:-14G}"

# il2cpp_ghidra.py loads metadata.json from ITS OWN folder, so stage both next to the helper scripts.
SCRIPTS="$(realpath "$OUT")/ghidra_scripts"
cp "$HERE"/ghidra_scripts/*.py "$SCRIPTS/"
cp "$INSPECTOR_OUT/il2cpp_ghidra.py" "$INSPECTOR_OUT/metadata.json" "$SCRIPTS/"

H=("$GHIDRA_HOME/support/pyghidraRun" -H)
# Ghidra names the program after the RESOLVED file, so a symlinked GameAssembly.so stays ".so".
BIN="${GAME_BIN:-GameAssembly.dll}"
PROG="$(basename "$(realpath "$GAME_DIR/$BIN")")"
PROJ="$(realpath "$OUT")/ghidra_proj"
if [ "${1:-}" != "decomp-only" ]; then
  "${H[@]}" "$PROJ" port -import "$GAME_DIR/$BIN" -overwrite \
     -scriptPath "$SCRIPTS" \
     -noanalysis -postScript parse_il2cpp_header.py -postScript il2cpp_ghidra.py
fi
"${H[@]}" "$PROJ" port -process "$PROG" -noanalysis \
   -scriptPath "$SCRIPTS" -postScript export_decomp.py
echo "[pipeline] DONE - pseudocode in $DECOMP_OUT"
