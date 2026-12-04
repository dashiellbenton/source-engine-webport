#!/bin/bash
# Runs console commands in the headless page (tools/p2/headless.mjs), one after another.
#   tools/p2/cmd.sh "sv_cheats 1" "noclip" "setpos 0 0 0"        (HEADLESS_PORT: another headless instance)
for c in "$@"; do
  curl -s -m 10 127.0.0.1:${HEADLESS_PORT:-8799}/eval -d "(()=>{const f=resolveGlobalSymbol('p2_cmd').sym,p=stringToNewUTF8($(node -e 'console.log(JSON.stringify(process.argv[1]))' -- "$c"));f(p);_free(p);return 1})()" > /dev/null
done
