#!/bin/bash
# start.sh MAP [extra query]: (re)start the test server if needed and headless Chromium at MAP with the lifted server and client,
# wait until the server is up or failed, install the test suite's page helpers (__t), print the load state.
# Env passes through to headless.mjs (HEADLESS_RENDERER_PREFIX, HEADLESS_JSFLAGS).
cd "$(dirname "$0")/../../.."; mkdir -p logs
ss -ltn | grep -q ':8766 ' || { (cd webtest && setsid -f node serve.js > ../logs/serve.log 2>&1 < /dev/null); sleep 2; }
for p in $(ss -ltnp | grep ':8799 ' | grep -o 'pid=[0-9]*' | cut -d= -f2); do kill -9 $p; done; sleep 2
setsid -f tools/p2/limited.sh node tools/p2/headless.mjs "http://localhost:8766/hl2_launcher.html?map=$1&server&client&clientframe&clientview&cmd=sv_cheats%201$2" > logs/headless.log 2>&1 < /dev/null
sleep 8; c=0
until curl -s -m5 -d '(Module.p2move&&Module.p2move.server&&(Module.p2move.server.activated||Module.p2move.server.level==="failed"))?1:0' 127.0.0.1:8799/eval | grep -q 1; do sleep 5; c=$((c+1)); [ $c -gt 70 ] && break; done
node tools/p2/test/page_helpers.mjs > logs/page_helpers.js; curl -s -m20 --data-binary @logs/page_helpers.js 127.0.0.1:8799/eval >/dev/null
curl -s -m5 -d 'JSON.stringify({lvl:Module.p2move.server.level, act:!!Module.p2move.server.activated, err:(Module.p2move.server.levelError||"").slice(0,300)})' 127.0.0.1:8799/eval; echo
