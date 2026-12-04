#!/usr/bin/env bash
# Serve the newest WebGL build on :PORT, replacing whatever server was there.
#
#   bash tools/serve.sh [port]           (default 8090; run from anywhere - it works from the project root)
#   BUILD_ROOT=path/to/builds            folder holding b1/ b2/ ... (default ExportedProject/Builds/WebGL)
#
# Why it exists (guide: "Never test the build you did not serve"): `pkill devserve; ... &` raced. The new
# server started while the old one still held the port, bound nothing, and the next test silently ran
# against the PREVIOUS build. So: kill, WAIT for the port to actually free, start, poll for HTTP 200, then
# verify the running process is serving the newest build before returning. Prints the build it serves.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE/.."
PORT="${1:-8090}"
BUILD_ROOT="${BUILD_ROOT:-ExportedProject/Builds/WebGL}"
mkdir -p logs

pkill -f "devserve.py $PORT" 2>/dev/null
for _ in $(seq 1 40); do
  { command -v ss >/dev/null 2>&1 && ss -ltn "sport = :$PORT" 2>/dev/null | grep -q ":$PORT"; } || break
  sleep 0.25
done

newest="$(ls -d "$BUILD_ROOT"/b[0-9]* 2>/dev/null | sed 's#.*/b##' | sort -n | tail -1)"
if [ -z "$newest" ]; then echo "no build found under $BUILD_ROOT (expected folders b1, b2, ...)" >&2; exit 1; fi
DIR="$BUILD_ROOT/b${newest}"

nohup python3 -u tools/devserve.py "$PORT" "$DIR" > logs/devserve.out 2>&1 &
disown

code=000
for _ in $(seq 1 40); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/index.html" 2>/dev/null)"
  [ "$code" = "200" ] && break
  sleep 0.25
done

served="$(head -1 logs/devserve.out 2>/dev/null)"
if [ "$code" != "200" ]; then
  echo "FAILED to serve $DIR on :$PORT (last status $code)" >&2
  exit 1
fi
# Confirm the RUNNING server is the newest build, not a survivor of the previous one.
if ! pgrep -af "devserve.py $PORT $DIR" >/dev/null; then
  echo "WARNING: a different devserve holds :$PORT - $served" >&2
  exit 1
fi
echo "serving b${newest} on :$PORT"
