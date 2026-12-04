#!/bin/bash
# chain.sh maps...: changelevel to each map in turn (page started with start.sh), wait for it, print the result, new page errors and
# the level error, and screenshot it to logs/chain_<map>.png. Stops at the first map that fails or kills the page.
D=$(dirname "$0"); L=$(cd "$D/../../.." && pwd)/logs
for m in "$@"; do
  n0=$(curl -s -m10 -d 'String(Module.__perr||0)' 127.0.0.1:8799/eval | tr -d '"')
  bash $D/cmd.sh "changelevel $m" >/dev/null; sleep 6; r=""
  for k in $(seq 1 40); do r=$(curl -s -m10 -d "Module.p2move.server.map+'/'+Module.p2move.server.activated+'/'+Module.p2move.server.level" 127.0.0.1:8799/eval); echo "$r" | grep -q "$m/true\|failed" && break; sleep 3; done
  sleep 8
  e=$(curl -s -m10 '127.0.0.1:8799/console?n=3000' | python3 -c "
import json,sys
a=json.load(sys.stdin); print(' | '.join(l[:220].replace(chr(10),' ') for l in a if l.startswith('pageerror') or 'Aborted(' in l)[-600:])" 2>/dev/null)
  le=$(curl -s -m10 -d '(Module.p2move.server.levelError||"").slice(0,200)' 127.0.0.1:8799/eval)
  curl -s -m20 "127.0.0.1:8799/shot?path=$L/chain_$m.png" >/dev/null
  echo "$m -> $r ${le:+err=$le} ${e:+PAGEERR=$e}"
  echo "$r" | grep -q "$m/true" || exit 1
  [ -n "$e" ] && exit 1
done
