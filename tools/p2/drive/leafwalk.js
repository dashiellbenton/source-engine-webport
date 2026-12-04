// Renderables the client's leaf system (client.so CClientLeafSystem at 0x193acc0) holds per leaf: the function pointer at +0xc8 takes a
// leaf and returns its first element (uint16 *); elements at +0x74 are 8 bytes {renderable uint16 0, ..., next uint16 6}. Counts for the
// last world list's leaves and for every leaf 0..maxLeaf
(()=>{const r=Module.p2client.report, rt=Module.p2client.rt, base=r.lo-0x682030, ls=base+0x193acc0, li=r.lastLeafInfo, fn=rt.r32(ls+0xc8), el=rt.r32(ls+0x74);
 const walk=leaf=>{ const p=rt.call(fn, leaf)>>>0; let e=rt.u8[p]|(rt.u8[p+1]<<8), n=0, ids=[]; while(e!==0xffff && n<4096){ n++; ids.push(rt.u8[el+e*8]|(rt.u8[el+e*8+1]<<8)); e=rt.u8[el+e*8+6]|(rt.u8[el+e*8+7]<<8);} return ids; };
 const inList=new Set(), all=new Set(); let lw=0;
 if(li){ const n=rt.r32(li+4), data=rt.r32(li+12); for(let i=0;i<n;i++){ const ids=walk(rt.u8[data+i*8]|(rt.u8[data+i*8+1]<<8)); if(ids.length) lw++; ids.forEach(x=>inList.add(x)); } }
 for(let leaf=0; leaf<8000; leaf++) walk(leaf).forEach(x=>all.add(x));
 return JSON.stringify({listLeaves: li?rt.r32(li+4):0, listLeavesWithRenderables: lw, renderablesInList: inList.size, renderablesInAnyLeaf: all.size, drawn: r.modelCounters().drawn});})()
