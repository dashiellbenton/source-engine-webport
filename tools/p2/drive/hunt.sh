#!/bin/bash
# hunt.sh [rounds]: changelevel through chapter 2 maps (start the page with start.sh first). Prints each hop's result. When the page
# stops answering eval for more than ~20 s it prints "HUNG at <map>" with the renderer threads (top -H, wchan) and sends SIGWINCH to
# renderers running under a gdb wrapper (which then dump all thread backtraces).
D=$(dirname "$0")
maps=(sp_a2_trust_fling sp_a2_pit_flings sp_a2_fizzler_intro sp_a2_sphere_peek sp_a2_ricochet sp_a2_bridge_intro sp_a2_bridge_the_gap sp_a2_turret_intro sp_a2_laser_relays sp_a2_turret_blocker sp_a2_laser_vs_turret sp_a2_pull_the_rug sp_a2_column_blocker sp_a2_laser_chaining sp_a2_triple_laser sp_a2_catapult_intro)
n=0
for round in $(seq 1 ${1:-3}); do for m in "${maps[@]}"; do
  n=$((n+1)); bash $D/cmd.sh "changelevel $m" >/dev/null; sleep 6
  ok=0; for k in $(seq 1 25); do r=$(curl -s -m8 -d "Module.p2move.server.map+'/'+Module.p2move.server.activated+'/'+Module.p2move.server.level" 127.0.0.1:8799/eval); [ -z "$r" ] && { ok=2; break; }; echo "$r" | grep -q "$m/true\|failed" && { ok=1; break; }; sleep 4; done
  echo "$n $m -> $r $(date +%T)"
  if [ $ok = 2 ]; then sleep 20; r=$(curl -s -m8 -d '1' 127.0.0.1:8799/eval); if [ -z "$r" ]; then echo HUNG at $m
    for rp in $(pgrep -f "playwright.*type=renderer"); do top -H -b -n1 -p $rp | sed -n 8,12p; for t in /proc/$rp/task/*; do echo "$(basename $t) $(cat $t/comm) wchan=$(cat $t/wchan) $(awk '{print $14+$15}' $t/stat)"; done | grep -v "wchan=futex_wait 0\|epoll_wait 0"; done
    for g in $(pgrep -f 'gdb -q -batch'); do for c in $(pgrep -P $g); do kill -WINCH $c; done; done; exit 0; fi; fi
  [ $ok = 0 ] && echo "slow/failed $m"
done; done
