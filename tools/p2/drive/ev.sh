# Run a statement block in the headless page (use return for the value): ev.sh 'const x = 1; return x'
printf '(()=>{ %s })()' "$1" | curl -s --max-time ${EV_TIMEOUT:-20} --data-binary @- 127.0.0.1:8799/eval; echo
