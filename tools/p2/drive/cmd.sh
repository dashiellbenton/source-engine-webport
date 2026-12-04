# Console command(s) into the running page through p2_cmd (engine/cmd.cpp)
printf '(()=>{ const f=resolveGlobalSymbol("p2_cmd").sym; const p=stringToNewUTF8(%s); f(p); _free(p); return "sent"; })()' "$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$1")" | curl -s --max-time 5 --data-binary @- 127.0.0.1:8799/eval
