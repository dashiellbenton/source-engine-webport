# go.sh x y z pitch yaw: setpos on the server, view angles on the client
D=$(dirname $0)
bash $D/cmd.sh "setpos $1 $2 $3" >/dev/null; sleep 0.5; bash $D/cmd.sh "lifted_setang $4 $5 0" >/dev/null; sleep 2
