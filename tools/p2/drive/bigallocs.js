// Guest return addresses (client.so offsets) on the stack at the client's allocations of 64 KB and more (guest_runtime bigAllocs)
(()=>{const r=Module.p2client.report, base=r.lo-0x682030, rt=Module.p2client.rt; return rt.bigAllocs.map(([n,w])=>n+': '+w.map(x=>{const o=(x-base)>>>0; return o<r.imageBytes? '+'+o.toString(16): null}).filter(Boolean).join(' ')).join(' || ')})()
