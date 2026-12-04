#!/bin/bash
# Parses the Portal Wiki's single-player demos (downloaded to /home/dbenton/p2demos/wiki, outside the repo: Valve game recordings, never
# distributed) into logs/demo/wiki/<map>.json for replay.mjs. Where two demos have the same map, the longer one wins.
cd "$(dirname "$0")/../../.." || exit 1
mkdir -p logs/demo/wiki
for f in /home/dbenton/p2demos/wiki/*.dem; do
  m=$(python3 -c "import sys;b=open(sys.argv[1],'rb').read(1072);print(b[536:796].split(b'\0')[0].decode())" "$f")
  out=logs/demo/wiki/$m.json
  if [ -s "$out" ] && [ "$(stat -c %s "$f")" -le "$(cat "$out.size" 2>/dev/null || echo 0)" ]; then continue; fi
  tools/p2/limited.sh node tools/p2/demo/demo.mjs "$f" "$out" 2>&1 | head -1 | cut -c1-160 && stat -c %s "$f" > "$out.size"
done
