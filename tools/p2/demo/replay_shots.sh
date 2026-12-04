#!/bin/bash
# Replays a parsed Portal demo in follow mode (replay_p1.mjs) while screenshotting the page every few seconds, each shot named by the
# replay's command index, for checking moments by eye (a cube carried through a portal, a door opening).
#   tools/p2/demo/replay_shots.sh logs/demo/p1/<demo>.json <shot dir> [seconds between shots, default 3]
cd "$(dirname "$0")/../../.." || exit 1
DEMO=$1; DIR=$2; EVERY=${3:-3}; API=127.0.0.1:${HEADLESS_PORT:-8799}
mkdir -p "$DIR"
REPLAY_FOLLOW=${REPLAY_FOLLOW-24} node tools/p2/demo/replay_p1.mjs "$DEMO" 8 0 > "$DIR/replay.log" 2>&1 &
RP=$!
sleep 10
while kill -0 $RP 2>/dev/null; do
  i=$(curl -s -m 5 "$API/eval" -d 'Module.p2replay?Module.p2replay.i:-1')
  case "$i" in ''|*[!0-9-]*) break ;; esac
  [ "$i" -ge 0 ] && curl -s -m 10 "$API/shot?path=$PWD/$DIR/$(printf %06d "$i").jpg" > /dev/null
  sleep "$EVERY"
done
wait $RP
cat "$DIR/replay.log"
