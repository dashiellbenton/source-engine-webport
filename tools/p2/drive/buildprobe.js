// Wraps CClientLeafSystem::BuildRenderablesList (vtable 0x121a224 slot 14) to keep its SetupRenderInfo_t: words 0..0x34 and the world
// list info it points at (leaf count +4, data +12)
(()=>{const r=Module.p2client.report, rt=Module.p2client.rt, base=r.lo-0x682030, ls=base+0x193acc0, vt=rt.r32(ls), orig=rt.r32(vt+14*4);
 if (r.build) return 'already'; const st=r.build={calls:0, last:null};
 const probe=rt.iface('BuildProbe', {14: function(){ const self=rt.arg(0), info=rt.arg(1)>>>0; st.calls++;
   const w=[]; for(let q=0;q<0x38;q+=4) w.push((rt.r32(info+q)>>>0).toString(16)); const wl=rt.r32(info)>>>0;
   st.last={info:w, wlCount: wl?rt.r32(wl+4):null, wlData: wl?(rt.r32(wl+12)>>>0).toString(16):null, ourInfo:(r.lastLeafInfo>>>0).toString(16), ourData: r.lastLeafInfo?(rt.r32(r.lastLeafInfo+12)>>>0).toString(16):null};
   return rt.call(orig, self, info); }});
 rt.w32(vt+14*4, rt.r32(rt.r32(probe)+14*4)); return 'ok';})()
