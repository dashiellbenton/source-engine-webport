// The client leaf system's renderable records (CClientLeafSystem 0x1939cc0, array at +0x24, 0x4c bytes each), first 40, as hex words
(()=>{const r=Module.p2client.report, rt=Module.p2client.rt, base=r.lo-0x682030, ls=base+0x1939cc0, arr=rt.r32(ls+0x24); const out=[];
 for(let i=0;i<40;i++){ const p=arr+i*0x4c, w=[]; for(let q=0;q<0x4c;q+=4) w.push((rt.r32(p+q)>>>0).toString(16)); out.push(w.join(' ')); } return out.join('\n');})()
