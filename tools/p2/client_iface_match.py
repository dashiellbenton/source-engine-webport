#!/usr/bin/env python3
"""How many slots of each interface Portal 2's client calls have a same-named, same-count method on the fork's class.
  client_iface_match.py <p2_sdk_root> <fork_root>
"""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from gen_slots_gcc import Headers, methods

CLASSES = ['ICvar', 'IVEngineClient', 'IVRenderView', 'IVModelRender', 'IVModelInfoClient', 'IVEfx', 'IEngineTrace', 'IEngineSound', 'IGameEventManager2', 'INetworkStringTableContainer', 'IShadowMgr', 'IStaticPropMgrClient', 'ISpatialPartition', 'IVDebugOverlay', 'IEngineVGui', 'IGameUIFuncs', 'IMDLCache', 'IStudioRender', 'IMaterialSystem', 'IFileSystem', 'IPhysics', 'IPhysicsCollision', 'IPhysicsSurfaceProps', 'ISoundEmitterSystemBase', 'IUniformRandomStream', 'IInputSystem', 'ISurface', 'IPanel', 'IVGui', 'ISchemeManager', 'IInput', 'ILocalize', 'ISystem', 'IBaseClientDLL']
p2, fk = Headers(sys.argv[1]), Headers(sys.argv[2])
tot = hit = 0
for c in CLASSES:
    a, b = methods(p2, c), methods(fk, c)
    if not a or not b:
        print(f'{c:32} p2={len(a or [])} fork={len(b or [])} missing on one side')
        continue
    names = {(m['name'], m['argc']) for m in b}
    miss = [m['name'] for m in a if (m['name'], m['argc']) not in names]
    tot += len(a); hit += len(a) - len(miss)
    print(f'{c:32}{len(a):5} slots {len(a) - len(miss):5} match  {len(miss):4} not: {" ".join(miss)[:150]}')
print('total', tot, 'match', hit)
