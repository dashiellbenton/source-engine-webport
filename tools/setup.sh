#!/usr/bin/env bash
# tools/setup.sh - one-time (re-runnable) setup for the tools bundled in WEBPORT_GUIDE.md.
#
#   bash tools/setup.sh            install what needs no root (pip --user, git clone, g++, dotnet build), report the rest
#   bash tools/setup.sh --check    change nothing; only report what is present / missing
#
# It never uses sudo. Outside tools/ it only runs `pip install --user`.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
CHECK=0
[ "${1:-}" = "--check" ] && CHECK=1
PY="${PYTHON:-python3}"
MISSING=0

ok()   { printf '  ok       %s\n' "$*"; }
miss() { printf '  MISSING  %-22s %s\n' "$1" "$2"; MISSING=1; }
note() { printf '  note     %s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }

echo "== Python ($PY)"
if ! have "$PY"; then miss python3 "install Python 3.9 or newer"; exit 1; fi
ok "$("$PY" --version 2>&1)"
for spec in "UnityPy:UnityPy" "lz4:lz4" "PIL:Pillow" "numpy:numpy"; do
  mod="${spec%%:*}"; pkg="${spec##*:}"
  if "$PY" -c "import $mod" 2>/dev/null; then
    ok "python module $mod"
  elif [ "$CHECK" = 1 ]; then
    miss "python module $mod" "$PY -m pip install --user $pkg"
  elif "$PY" -m pip install --user "$pkg" >/dev/null 2>&1; then
    ok "python module $mod (installed)"
  else
    miss "python module $mod" "pip refused (externally-managed Python?). Use a venv: $PY -m venv .venv && . .venv/bin/activate && pip install UnityPy lz4 Pillow numpy"
  fi
done

echo "== smolv2spv (SMOL-V -> SPIR-V, guide section 6)"
if [ -x smolv2spv ]; then
  ok "tools/smolv2spv"
elif [ "$CHECK" = 1 ]; then
  miss smolv2spv "run: bash tools/setup.sh"
elif ! have g++; then
  miss g++ "install a C++ compiler (apt: g++, pacman: gcc, brew: gcc)"
elif ! have git && [ ! -d smol-v ]; then
  miss git "install git (needed to fetch github.com/aras-p/smol-v)"
else
  if [ ! -d smol-v ]; then
    git clone --depth 1 https://github.com/aras-p/smol-v.git smol-v >/dev/null 2>&1 \
      || miss smol-v "git clone failed - put github.com/aras-p/smol-v into tools/smol-v by hand"
  fi
  if [ -f smol-v/source/smolv.cpp ] && g++ -O2 -std=c++11 -o smolv2spv smolv2spv.cpp smol-v/source/smolv.cpp; then
    ok "tools/smolv2spv (built)"
  else
    miss smolv2spv "build failed - see the compiler output above"
  fi
fi

echo "== skel (Roslyn skeletoniser, IL2CPP only, guide section 16d)"
if ! have dotnet; then
  note "skipped: no .NET SDK (only needed for IL2CPP games; https://dotnet.microsoft.com/download)"
elif [ "$CHECK" = 1 ]; then
  if ls skel/bin/Release/net*/skel.dll >/dev/null 2>&1; then ok "tools/skel built"; else note "tools/skel not built yet (bash tools/setup.sh)"; fi
else
  export DOTNET_CLI_TELEMETRY_OPTOUT=1
  major="$(dotnet --version | cut -d. -f1)"
  if dotnet build skel -c Release -v q -nologo >/dev/null 2>&1; then
    ok "tools/skel built"
  elif env SKEL_TFM="net${major}.0" dotnet build skel -c Release -v q -nologo >/dev/null 2>&1; then
    ok "tools/skel built with SKEL_TFM=net${major}.0 (export that variable whenever you run skel)"
  else
    miss skel "dotnet build tools/skel failed (needs nuget.org for Microsoft.CodeAnalysis.CSharp)"
  fi
fi

echo "== External programs (not bundled - install from your package manager / official site)"
if have spirv-cross; then ok spirv-cross; else miss spirv-cross "needed for shader decompiling (apt/pacman/brew: spirv-cross)"; fi
if have vkd3d-compiler; then ok vkd3d-compiler; else note "vkd3d-compiler absent: only needed for Windows-only (D3D11/DXBC) builds, guide 6a (apt: vkd3d-compiler, pacman: vkd3d)"; fi
if have git; then ok git; else note "git absent"; fi
if have node || have npx; then ok "node"; else note "node absent: only needed if you drive the build with Playwright from Node"; fi
ar_found=""
for d in "$HOME/assetripperpremium" "$HOME/assetripper"; do [ -d "$d" ] && { ok "AssetRipper folder $d"; ar_found=1; }; done
if [ -z "$ar_found" ]; then
  if have AssetRipper.GUI.Premium || have AssetRipper.GUI.Free || have AssetRipper; then ok "AssetRipper on PATH"
  else miss AssetRipper "see guide section 0a (settings to use: tools/AssetRipper.Settings.json)"; fi
fi
if [ -n "${GHIDRA_HOME:-}" ] && [ -x "$GHIDRA_HOME/support/pyghidraRun" ]; then ok "Ghidra at $GHIDRA_HOME"
else note "Ghidra not configured: only for IL2CPP games (set GHIDRA_HOME, guide 16c)"; fi

echo "== Porter name (the 'Ported by <name>' credit, guide G7)"
if (cd .. && PORTER_FILE="${PORTER_FILE:-porter.json}" "$PY" tools/porter.py get >/dev/null 2>&1); then
  ok "stored: $(cd .. && "$PY" tools/porter.py credit 2>/dev/null)"
elif [ -f ../porter.json ]; then
  ok "porter.json says: no credit line wanted"
else
  note "NOT SET YET - before the first web build run:  python3 tools/porter.py ask   (agents: ask the person first, then porter.py set \"<answer>\")"
fi

echo
if [ "$MISSING" = 0 ]; then echo "setup: everything required is present."; else echo "setup: some required items are MISSING (see above)."; fi
exit "$MISSING"
