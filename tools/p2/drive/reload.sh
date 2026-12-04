# Load sp_a1_intro1 in the headless runner (extra URL parameters in $1) and wait until the client's proxies are set up
U='http://localhost:8766/hl2_launcher.html?map=sp_a1_intro1&server&client&clientframe&clientview&serverwatch'"$1"
curl -s --max-time 30 "127.0.0.1:8799/goto?url=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$U")"; echo
for i in $(seq 1 40); do sleep 5; r=$(echo 'String(Object.keys((Module.p2client&&Module.p2client.report.proxyMats)||{}).length)' | curl -s --max-time 5 --data-binary @- 127.0.0.1:8799/eval); [ "$r" = '"17"' ] && { echo ready $i; break; }; done
