// Count calls to one server player vtable slot (window.__vtSlot), forwarding to the original with `this` and 3 args. Result in window.__vtHits.
(()=>{const m=Module.p2move, rt=m.rt, lo=m.lo; const g=rt.r32(lo+0x129801c), ed=rt.r32(g+0x58), p=rt.r32(ed+16+12);
const vt=rt.r32(p), slot=window.__vtSlot, orig=rt.r32(vt+slot*4); window.__vtHits=0;
rt.w32(vt+slot*4, rt.stub('vthook'+slot, function(){ window.__vtHits++; return rt.call(orig, rt.arg(0), rt.arg(1), rt.arg(2), rt.arg(3)); }));
return 'vt '+(vt-lo>>>0).toString(16)+' slot '+slot+' orig '+(orig-lo>>>0).toString(16);})()
