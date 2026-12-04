#!/bin/bash
# Portal 2 wiki demos -> logs/video/portal2_demos.mp4, in campaign order (tools/p2/demo/p2_map_order.txt), several pages at once.
# VIDEO_RAM_GB / VIDEO_JOBS / PAGE_GB as in video_parallel.mjs.
cd "$(dirname "$0")/../../.." || exit 1
list=""; for m in $(cat tools/p2/demo/p2_map_order.txt); do [ -f logs/demo/wiki/$m.json ] && list="$list logs/demo/wiki/$m.json"; done
exec tools/p2/limited.sh node tools/p2/demo/video_parallel.mjs portal2 logs/video/portal2_demos.mp4 $list
