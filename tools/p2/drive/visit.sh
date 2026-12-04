# visit.sh x y z pitch yaw: free the player from sp_a1_intro1's intro camera, noclip, go there (retries until the server origin holds)
D=$(dirname $0)
bash $D/cmd.sh "ent_fire camera_intro disable" >/dev/null; sleep 1.5; bash $D/cmd.sh "noclip" >/dev/null; sleep 1
for i in 1 2 3 4 5; do
  bash $D/go.sh $1 $2 $3 $4 $5
  p=$(curl -s --max-time 5 --data-binary @$D/ppos.js 127.0.0.1:8799/eval)
  echo "$p" | grep -q "1d4:$1.0 1d8:$2.0" && { echo "at $1 $2 $3 (try $i)"; exit 0; }
  bash $D/cmd.sh "noclip" >/dev/null; sleep 1
done
echo "teleport failed: $p"
