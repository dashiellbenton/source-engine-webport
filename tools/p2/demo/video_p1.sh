#!/bin/bash
# Original Portal wiki demos -> logs/video/portal1_demos.mp4, in chamber order (logs/video/order.txt, made from logs/demo/p1/), several
# pages at once. VIDEO_RAM_GB / VIDEO_JOBS / PAGE_GB as in video_parallel.mjs.
cd "$(dirname "$0")/../../.." || exit 1
list=""; for f in $(cat logs/video/order.txt); do [ -f "$f" ] && list="$list $f"; done
exec tools/p2/limited.sh node tools/p2/demo/video_parallel.mjs portal logs/video/portal1_demos.mp4 $list
