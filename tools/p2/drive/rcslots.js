// Logs the first arguments of guest IMatRenderContext vtable slots window.__rcSlots (binary slot numbers); slots in window.__rcMute are
// not forwarded. Result in window.__rcLog.
(()=>{const c=Module.p2client.rt, b=(Module.p2client.report.lo>>>0)-0x682030; const ms=c.r32(b+0x1998b40);
const rc=c.method(ms, 113); const vt=c.r32(rc); window.__rcLog={};
for (const s of window.__rcSlots) { const orig=c.r32(vt+s*4); c.w32(vt+s*4, c.stub('rc'+s, function(){ const l=window.__rcLog[s]=window.__rcLog[s]||[]; if(l.length<4){ const a=[1,2,3].map(k=>c.arg(k)>>>0); const p=a[0]; let mem=''; try{ if(p>0x10000&&p<c.u8.length-32) mem=[0,4,8,12,16,20,24,28].map(o=>c.r32(p+o)>>>0).join(','); }catch(e){} l.push(a.map(x=>x.toString(16)).join(' ')+' | '+mem); } if (window.__rcMute && window.__rcMute.includes(s)) return 0; const A=[]; for(let k=0;k<20;k++) A.push(c.arg(k)); return c.call(orig, ...A); })); }
return 'rc '+(rc>>>0).toString(16)})()
