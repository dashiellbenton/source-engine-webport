// Wraps the client's IVEngineClient CullBox (slot 33, the leaf system's frustum test, client.so 0x951470) to count results and keep a few boxes
(()=>{const r=Module.p2client.report, rt=Module.p2client.rt, base=r.lo-0x682030, eng=rt.r32(base+0x1905cbc), vt=rt.r32(eng), orig=rt.r32(vt+0x84);
 if (r.cull) return 'already';
 const st=r.cull={kept:0, culled:0, boxes:[]}; const f=p=>[0,4,8].map(k=>Math.round(rt.dv.getFloat32(p+k,true)));
 const probe=rt.iface('CullProbe', {33: function(){ const a=rt.arg(1)>>>0, b=rt.arg(2)>>>0; const res=rt.call(orig, rt.arg(0), a, b)&255; if(res) st.culled++; else st.kept++; if(st.boxes.length<6) st.boxes.push([res, f(a), f(b)]); return res; }});
 rt.w32(vt+0x84, rt.r32(rt.r32(probe)+0x84)); return 'ok';})()
