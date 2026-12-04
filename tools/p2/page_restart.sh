#!/bin/bash
# Restarts the headless test page: stops whatever headless.mjs listens on the control port (by PID), waits for the port to free, then
# runs a new one at low priority in the foreground (start this script as a background job; the page stays up while it runs).
#   tools/p2/page_restart.sh [url]        (default: original Portal, testchmb_a_00; HEADLESS_PORT for another port)
#   tools/p2/page_wait.sh                  waits until the page's first map is in
cd "$(dirname "$0")/../.." || exit 1
PORT=${HEADLESS_PORT:-8799}
URL=${1:-'http://localhost:8766/hl2_launcher.html?game=portal&map=testchmb_a_00'}
for pid in $(ss -ltnpH "sport = :$PORT" | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do kill "$pid"; done
for i in $(seq 1 30); do [ -z "$(ss -ltnH "sport = :$PORT")" ] && break; sleep 1; done
exec nice -n 10 tools/p2/limited.sh node tools/p2/headless.mjs "$URL"
