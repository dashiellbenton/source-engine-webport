// Hooks IClientRenderable slot 28 (ShadowCastType) on the first client entity whose class matches window.__cls, counting calls and
// return values in window.__sct; also lists the matching entities' shadow handles (GetShadowHandle, slot 6)
(()=>{const c=Module.p2client.rt,b=(Module.p2client.report.lo>>>0)-0x682030,arr=c.r32(b+0x18aa594);const re=new RegExp(window.__cls||'DynamicProp');
let e=0;const found=[];for(let i=0;i<2048;i++){const x=c.r32(arr+i*16+4);if(!x)continue;let n='';try{n=c.cstr(c.r32(c.r32(c.r32(x)-4)+4))}catch(z){} if(re.test(n)){found.push(i+':'+n);if(!e)e=x;}}
if(!e)return 'none';const r=e+4,vt=c.r32(r),orig=c.r32(vt+28*4);window.__sct={};
c.w32(vt+28*4,c.stub('sct',function(){const v=c.call(orig,c.arg(0))|0;window.__sct[v]=(window.__sct[v]||0)+1;return v;}));
const sh=c.call(c.r32(vt+6*4),r)>>>0;return found.slice(0,6).join(' ')+' shadowHandle0='+sh.toString(16)})()
