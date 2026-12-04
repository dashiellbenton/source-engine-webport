// The JS stack saved when the client's guest arena first passed 45 MB, lifted frames as client.so offsets
(()=>{const c=Module.p2client, t=c.rt.overTrap; if(!t) return 'none'; return t.split('\n').map(l=>{const m=/wasm-function\[(\d+)\]/.exec(l); return m && /wasm:\/\/wasm\/[0-9a-f]+:/.test(l) ? 'lifted '+c.fnAt(+m[1]) : l.trim().slice(0,90);}).slice(0,60).join(' || ')})()
