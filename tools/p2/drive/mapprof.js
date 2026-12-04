// Map wasm-function[k] names in a profile line list to client.so offsets (lifted functions only)
((lines)=>lines.map(l=>{const m=/wasm-function\[(\d+)\]/.exec(l); return m? l+' = '+Module.p2client.fnAt(+m[1]) : l;}).join(' || '))(PROFILE)
