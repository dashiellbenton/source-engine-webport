#!/bin/bash
# Replays a list of parsed demos one after another and prints each one's summary: chapter.sh logs/demo/p2web_1.json logs/demo/p2web_2.json ...
# Each replay changes level into its demo's map from whatever map the page is on; the page is restarted on sp_a1_intro1 first.
cd "$(dirname "$0")/../../.." || exit 1
for f in "$@"; do
  tools/p2/drive/start.sh sp_a1_intro1 >/dev/null 2>&1
  echo "== $f ($(node -e "console.log(require('./$f').map)"))"
  timeout 1500 node tools/p2/demo/replay.mjs "$f" 2>&1 | grep -E "started|FIRST|largest|held objects|stopped advancing|differ"
  node -e "
const fs=require('fs'), f='$f'.replace(/\.json$/,'')+'.replay.json'; if(!fs.existsSync(f)) process.exit();
const r=JSON.parse(fs.readFileSync(f)).rows; let k=r.findIndex((x,j)=>x.i>60 && r.slice(j,j+40).every(y=>y.d>15)); console.log('sustained drift from', r[k]?r[k].i+' ('+(r[k].i/60).toFixed(1)+' s) of '+r.length:'never ('+r.length+' samples)');"
done
