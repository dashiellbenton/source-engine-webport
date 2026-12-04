// Visible vgui panels (through the engine's IPanel, natives.list[1]): name / class, position and size, from the embedded root down
(()=>{const c=Module.p2client, rt=c.rt, n=c.natives, T=Module.p2tables(), W=Module.wasmTable;
 const row=(cls,name)=>T[cls].filter(x=>x.name===name && x.w!==undefined)[0];
 const ip=n.list[1], call=(name,...a)=>W.get(n.wrappers[row('IPanel',name).w])(ip,...a);
 const sfc=n.list[0], root=W.get(n.wrappers[row('ISurface','GetEmbeddedPanel').w])(sfc)>>>0;
 const tmp=rt.malloc(16), out=[];
 const walk=(p,d)=>{ if(!p||d>12||out.length>200) return; const vis=call('IsVisible',p)&255; if(!vis) return;
   call('GetPos',p,tmp,tmp+4); call('GetSize',p,tmp+8,tmp+12); const s=x=>{const v=W.get(n.wrappers[row('IPanel',x).w])(ip,p); return v?rt.cstr(v):''};
   out.push(' '.repeat(d)+s('GetName')+' / '+s('GetClassName')+' @'+[0,4,8,12].map(o=>rt.r32(tmp+o)|0).join(','));
   const k=call('GetChildCount',p)|0; for(let i=0;i<k;i++) walk(call('GetChild',p,i)>>>0,d+1); };
 walk(root,0); return out.join('\n');})()
