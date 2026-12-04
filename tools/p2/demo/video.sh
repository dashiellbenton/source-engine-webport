#!/bin/bash
# Records the web replay of each parsed demo into one video, for checking playback by eye. Local only: the video shows the player's
# own game and is never distributed.
#   tools/p2/demo/video.sh <out.mp4> <demo.json>...      (a headless page on ?game=portal must be running: tools/p2/headless.mjs)
# Follow mode by default (REPLAY_FOLLOW=24, 0 for none): drift past that puts the player back on the recording, so one divergence
# (a cube bouncing elsewhere) doesn't leave the rest of the video stuck; the corrections go to <demo>.fixes.json.
# Each demo is replayed with tools/p2/demo/replay_p1.mjs while the page's screencast is saved (headless /rec), encoded to its own clip
# with the demo's name burned in, and its frames deleted; the clips are joined at the end. Clips go to logs/video/.
cd "$(dirname "$0")/../../.." || exit 1
out=$1; shift
API=127.0.0.1:${HEADLESS_PORT:-8799}
mkdir -p logs/video
list=logs/video/clips.txt; : > $list
for j in "$@"; do
  name=$(basename "$j" .json)
  clip=logs/video/$name.mp4
  if [ ! -s "$clip" ]; then
    frames=logs/video/frames_$name; rm -rf "$frames"
    curl -s "$API/rec?dir=$PWD/$frames" > /dev/null
    REPLAY_FOLLOW=${REPLAY_FOLLOW-24} node tools/p2/demo/replay_p1.mjs "$j" 8 0 2>&1 | grep -E "FIRST|largest|stopped|follow" | sed "s/^/$name: /"
    curl -s "$API/rec?stop=1" > /dev/null
    # frames are named by capture time in ms: each one is shown until the next
    node tools/p2/demo/framelist.js "$PWD/$frames"
    title=$(echo "$name" | tr '_' ' ')
    ffmpeg -loglevel error -y -f concat -safe 0 -i "$frames/list.txt" \
      -vf "crop=iw:ih-52:0:52,scale=1280:-2,fps=30,drawtext=fontfile=/usr/share/fonts/TTF/DejaVuSans.ttf:text='$title':x=12:y=h-36:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.5" \
      -c:v libx264 -preset veryfast -crf 26 -pix_fmt yuv420p "$clip" && rm -rf "$frames"
  fi
  echo "file '$PWD/$clip'" >> $list
done
ffmpeg -loglevel error -y -f concat -safe 0 -i $list -c copy "$out" && ls -la "$out"
