# Run Squirrel source in the lifted server's VM (root scope); printl output lands in Module.p2move.server.vscript.log
# usage: sq.sh 'local g = Entities.FindByName(null, "@glados").GetScriptScope(); printl(g.debug)'
SRC=$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$1")
printf '(()=>{ const v=Module.p2move.server.vscript, n0=v.printed; const p=stringToNewUTF8(%s), nm=stringToNewUTF8("probe"); const f=Module._br_sq_compile(p, nm); if(!f) return "compile failed"; Module._br_sq_run(f, 0); Module._br_sq_release(f); _free(p); _free(nm); return v.log.slice(v.log.length-(v.printed-n0)).join(""); })()' "$SRC" | curl -s --max-time 10 --data-binary @- 127.0.0.1:8799/eval; echo
