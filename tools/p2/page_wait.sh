#!/bin/bash
# Waits until the headless page (tools/p2/page_restart.sh) has loaded its first map: its lightmaps are in. Exits 1 after 7.5 minutes.
PORT=${HEADLESS_PORT:-8799}
sleep 5
for i in $(seq 1 90); do curl -s -m 3 "127.0.0.1:$PORT/console?n=20000" | grep -q "Redownloading all lightmaps" && { echo ready; exit 0; }; sleep 5; done
echo "page not ready"; exit 1
