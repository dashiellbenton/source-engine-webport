#!/usr/bin/env python3
"""Slot tables from SDK headers (private reference in recon/hl2sdk_portal2), output to recon/slots/, never published.

MSVC vtable order: base class slots first, then methods in declaration order, except that overloads of one name are
gathered at the first one's position in reverse declaration order. Checked against what the DLL's call sites push.

  gen_slots.py <file.dll> <sdk_root> <out_dir>
"""
import collections, json, os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
from slot_table import load, scan

IFACES = {  # version -> header under public/, class
    'VEngineServer022': ('eiface.h', 'IVEngineServer'),
    'VEngineCvar007': ('icvar.h', 'ICvar'),
    'VFileSystem017': ('filesystem.h', 'IFileSystem'),
    'IBaseFileSystem': ('filesystem.h', 'IBaseFileSystem'),
    'VSERVERENGINETOOLS001': ('toolframework/itoolentity.h', 'IServerEngineTools'),
    'IConVar': ('icvar.h', 'IConVar'),
    'INetworkStringTable': ('networkstringtabledefs.h', 'INetworkStringTable'),
    'VEngineVGui001': ('ienginevgui.h', 'IEngineVGui'),
    'VScriptManager009': ('vscript/ivscript.h', 'IScriptManager'),
    'VPhysics031': ('vphysics_interface.h', 'IPhysics'),
    'IPhysicsEnvironment': ('vphysics_interface.h', 'IPhysicsEnvironment'),
    'IPhysicsCollisionSet': ('vphysics_interface.h', 'IPhysicsCollisionSet'),
    'VPhysicsSurfaceProps001': ('vphysics_interface.h', 'IPhysicsSurfaceProps'),
    'IGameEvent': ('igameevents.h', 'IGameEvent'),
    'VGUI_ivgui008': ('vgui/IVGui.h', 'IVGui'),
    'VGUI_Input005': ('vgui/IInput.h', 'IInput'),
    'VGUI_Panel009': ('vgui/IPanel.h', 'IPanel'),
    'VGUI_Surface031': ('vgui/ISurface.h', 'ISurface'),
    'VGUI_Scheme010': ('vgui/IScheme.h', 'ISchemeManager'),
    'VGUI_System010': ('vgui/ISystem.h', 'ISystem'),
    'Localize_001': ('tier3/tier3.h', 'ILocalize'),
    'VMaterialSystem080': ('materialsystem/imaterialsystem.h', 'IMaterialSystem'),
    'QueuedLoaderVersion001': ('filesystem/IQueuedLoader.h', 'IQueuedLoader'),
    'VStudioRender026': ('istudiorender.h', 'IStudioRender'),
    'VPrecacheSystem001': ('datacache/iprecachesystem.h', 'IPrecacheSystem'),
    'ICommandLine': ('tier0/icommandline.h', 'ICommandLine'),
    'IPhysicsObject': ('vphysics_interface.h', 'IPhysicsObject'),
    'IPhysicsShadowController': ('vphysics_interface.h', 'IPhysicsShadowController'),
    'IPhysicsMotionController': ('vphysics_interface.h', 'IPhysicsMotionController'),
    'IVPhysicsKeyParser': ('vphysics_interface.h', 'IVPhysicsKeyParser'),
    'IScriptVM': ('vscript/ivscript.h', 'IScriptVM'),
    'IPhysicsPlayerController': ('vphysics/player_controller.h', 'IPhysicsPlayerController'),
    'IThreadPool': ('vstdlib/jobthread.h', 'IThreadPool'),
    'IPhysicsObjectPairHash': ('vphysics_interface.h', 'IPhysicsObjectPairHash'),
    'IPhysicsFrictionSnapshot': ('vphysics/friction.h', 'IPhysicsFrictionSnapshot'),
    'IPhysicsSpring': ('vphysics_interface.h', 'IPhysicsSpring'),
    'IPhysicsConstraint': ('vphysics_interface.h', 'IPhysicsConstraint'),
    'IPhysicsConstraintGroup': ('vphysics_interface.h', 'IPhysicsConstraintGroup'),
    'IPhysicsFluidController': ('vphysics_interface.h', 'IPhysicsFluidController'),
    'IPhysicsVehicleController': ('vphysics_interface.h', 'IPhysicsVehicleController'),
    'IPhysicsCollisionData': ('vphysics_interface.h', 'IPhysicsCollisionData'),
    'IPhysicsCollisionSolver': ('vphysics_interface.h', 'IPhysicsCollisionSolver'),
    'IPhysicsCollisionEvent': ('vphysics_interface.h', 'IPhysicsCollisionEvent'),
    'IPhysicsObjectEvent': ('vphysics_interface.h', 'IPhysicsObjectEvent'),
    'IPhysicsConstraintEvent': ('vphysics_interface.h', 'IPhysicsConstraintEvent'),
    'IPhysicsTraceFilter': ('vphysics_interface.h', 'IPhysicsTraceFilter'),
    'IVPhysicsKeyHandler': ('vphysics_interface.h', 'IVPhysicsKeyHandler'),
    'IMotionEvent': ('vphysics_interface.h', 'IMotionEvent'),
    'IPhysicsPlayerControllerEvent': ('vphysics_interface.h', 'IPhysicsPlayerControllerEvent'),
    'IPhysicsGameTrace': ('vphysics_interface.h', 'IPhysicsGameTrace'),
    'ICollideable': ('engine/ICollideable.h', 'ICollideable'),
    'ITraceFilter': ('engine/IEngineTrace.h', 'ITraceFilter'),
    'IPartitionEnumerator': ('ispatialpartition.h', 'IPartitionEnumerator'),
    'IMatchEventsSubscription': ('matchmaking/imatchevents.h', 'IMatchEventsSubscription'),
    'VClient016': ('cdll_int.h', 'IBaseClientDLL'),
    'VEngineClient015': ('cdll_int.h', 'IVEngineClient'),
    'VDataCache003': ('datacache/idatacache.h', 'IDataCache'),
    'MDLCache004': ('datacache/imdlcache.h', 'IMDLCache'),
    'VPhysicsCollision007': ('vphysics_interface.h', 'IPhysicsCollision'),
    'VSoundEmitter003': ('SoundEmitterSystem/isoundemittersystembase.h', 'ISoundEmitterSystemBase'),
    'VoiceServer002': ('ivoiceserver.h', 'IVoiceServer'),
    'VEngineServerStringTable001': ('networkstringtabledefs.h', 'INetworkStringTableContainer'),
    'StaticPropMgrServer002': ('engine/IStaticPropMgr.h', 'IStaticPropMgrServer'),
    'VEngineRandom001': ('vstdlib/random.h', 'IUniformRandomStream'),
    'IEngineSoundServer003': ('engine/IEngineSound.h', 'IEngineSound'),
    'SpatialPartition001': ('ispatialpartition.h', 'ISpatialPartition'),
    'VModelInfoServer002': ('engine/ivmodelinfo.h', 'IVModelInfo'),
    'EngineTraceServer004': ('engine/IEngineTrace.h', 'IEngineTrace'),
    'GAMEEVENTSMANAGER002': ('igameevents.h', 'IGameEventManager2'),
    'ServerUploadGameStats001': ('eiface.h', 'IUploadGameStats'),
    'ISERVERPLUGINHELPERS001': ('engine/iserverplugin.h', 'IServerPluginHelpers'),
    'SceneFileCache002': ('scenefilecache/ISceneFileCache.h', 'ISceneFileCache'),
    'ServerGameDLL005': ('eiface.h', 'IServerGameDLL'),
    'ServerGameClients004': ('eiface.h', 'IServerGameClients'),
    'ServerGameEnts001': ('eiface.h', 'IServerGameEnts'),
    'MATCHFRAMEWORK_001': ('matchmaking/imatchframework.h', 'IMatchFramework'),
    'VDebugOverlay004': ('engine/ivdebugoverlay.h', 'IVDebugOverlay'),
}


# Argument counts where the shipped DLL differs from the reference header, by reading call sites.
ARGC = {
    'EngineTraceServer004': {'GetBrushInfo': 4},  # sites at 10395255 and 10393fe3 push 4; 3 left the stack unbalanced and corrupted saved registers
}

# Adjacent methods in a different order in the shipped vtable.
SWAPS = {
    'VModelInfoServer002': ('GetCollideForVirtualTerrain', 'IsUsingFBTexture'),  # slot 38 is pushed 4 args; slot 39 takes one index and its result is used as a CPhysCollide
}

# Slots the shipped DLL has but the reference header lacks: version -> (slot to insert at, count). Evidence in comments.
INSERTS = {
    'VClient016': (1, 1),  # slot 0 is Connect, slot 1 tears down the same state, slot 2 asks for the engine interfaces like Init; reference header has no slot 1
    'MDLCache004': (32, 2),  # server.dll calls slot 37 with (3, x), which fits SetAsyncLoad at header slot 35; FinishPendingLoads at 31 is right
}


def preprocess(src):
    # Conditional blocks as they were for a Windows release build; anything undecidable keeps its first branch.
    false_syms = {'_X360', 'TRACK_BLOCKING_IO', '_DEBUG', 'USE_MEM_DEBUG', '_CERT', '_PS3', '_LINUX', 'LINUX', 'POSIX', '_POSIX', 'OSX', '_OSX', 'DBGFLAG_VALIDATE', 'NO_MALLOC_OVERRIDE', 'SWIG'}
    true_syms = {'_WIN32', 'WIN32', 'CLIENT_DLL_', 'NDEBUG'}
    def value(expr):
        e = expr.strip()
        e = re.sub(r'defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)', lambda m: {True: '1', False: '0'}.get((m.group(1) or m.group(2)) in true_syms, '0') if (m.group(1) or m.group(2)) in true_syms | false_syms else 'U', e)
        e = re.sub(r'\b(\w+)\b', lambda m: m.group(1) if m.group(1).isdigit() or m.group(1) == 'U' else ('0' if m.group(1) in false_syms else '1' if m.group(1) in true_syms else 'U'), e)
        e = e.replace('&&', ' and ').replace('||', ' or ').replace('!', ' not ')
        if 'U' in e:
            return None
        try:
            return bool(eval(e))
        except Exception:
            return None
    out, stack = [], []  # stack: (active, taken)
    for line in src.split('\n'):
        t = line.strip()
        m = re.match(r'#\s*(ifdef|ifndef|if|elif|else|endif)\b(.*)', t)
        if m:
            k, rest = m.group(1), m.group(2)
            rest = re.sub(r'//.*', '', rest)
            if k in ('if', 'ifdef', 'ifndef'):
                v = value(f'defined({rest.strip()})') if k != 'if' else value(rest)
                if k == 'ifndef' and v is not None:
                    v = not v
                v = True if v is None else v
                stack.append([v, v])
            elif k == 'elif' and stack:
                v = value(rest)
                v = False if v is None else v
                stack[-1] = [v and not stack[-1][1], stack[-1][1] or v]
            elif k == 'else' and stack:
                stack[-1] = [not stack[-1][1], True]
            elif k == 'endif' and stack:
                stack.pop()
            continue
        if all(x[0] for x in stack):
            out.append(line)
    return '\n'.join(out)


def strip(src):
    src = re.sub(r'/\*.*?\*/', '', src, flags=re.S)
    src = re.sub(r'//.*', '', src)
    return preprocess(src)


class Headers:
    def __init__(self, root):
        self.root, self.cache, self.index = root, {}, None

    def find_class(self, name):
        if self.index is None:
            self.index = {}
            for d, _, fs in os.walk(os.path.join(self.root, 'public')):
                for f in fs:
                    if f.endswith('.h'):
                        p = os.path.join(d, f)
                        try:
                            src = strip(open(p, errors='replace').read())
                        except OSError:
                            continue
                        for m in re.finditer(r'(?:abstract_class|class)\s+(\w+)\s*(?::\s*([^{;]*))?\{', src):
                            self.index.setdefault(m.group(1), (src, m))
        return self.index.get(name)

    def methods(self, name):
        got = self.find_class(name)
        if not got:
            return None, [f'class {name} not found']
        src, m = got
        out, notes = [], []
        bases = re.findall(r'public\s+(\w+)', m.group(2) or '')
        if bases:  # only the first base shares the primary vtable; later ones get their own vptr and vtable
            b, n = self.methods(bases[0])
            notes += n
            if b:
                out += b
        notes += [f'secondary vtable: {x}' for x in bases[1:]]
        inherited = len(out)
        depth, i, body = 1, m.end(), []
        while depth and i < len(src):
            c = src[i]
            depth += (c == '{') - (c == '}')
            if depth == 1 or c == '}':
                body.append(c if depth == 1 and c != '}' else ';' if c == '}' else '')
            i += 1
        body = ''.join(body)
        own = []
        for v in re.finditer(r'virtual\s+([^;]*?)\b(~?\w+)\s*\(([^;]*?)\)\s*(const)?[^;()]*(?:\([^)]*\))?[^;()]*;', body):
            args = v.group(3).strip()
            n = 0
            if args and args != 'void':
                d, parts = 0, 1
                for c in args:
                    d += c in '<('
                    d -= c in '>)'
                    parts += c == ',' and d == 0
                n = parts
            ret = ' '.join(v.group(1).split())
            if ret.endswith('~'):  # a destructor overrides the inherited destructor's slot
                d = next((k for k, x in enumerate(out) if x['name'] == '~'), None)
                if d is None:
                    own.append({'name': '~', 'argc': 1, 'ret': 'void*', 'args': 'unsigned flags', 'class': name})
                continue
            own.append({'name': v.group(2), 'argc': n, 'ret': ret, 'args': ' '.join(args.split()), 'class': name, 'const': bool(v.group(4))})
        # overrides of an inherited name reuse its slot; new overloads gather, reversed
        seen = {}
        for f in own:
            seen.setdefault(f['name'], []).append(f)
        placed = set()
        for f in own:
            if f['name'] in placed:
                continue
            placed.add(f['name'])
            group = list(reversed(seen[f['name']]))
            for g in group:
                hit = next((k for k, x in enumerate(out[:inherited]) if x['name'] == g['name'] and x['args'] == g['args']), None)
                if hit is not None:
                    out[hit] = g
                else:
                    out.append(g)
        return out, notes


def main():
    dll, root, outdir = sys.argv[1:4]
    os.makedirs(outdir, exist_ok=True)
    pe, base, code, va = load(dll)
    _, sites = scan(pe, base, code, va)
    h = Headers(root)
    print(f'{"interface":30}{"slots":>6}{"called":>7}{"sites":>7}{"beyond":>7}{"argc ok":>9}')
    for ver, (_, cls) in IFACES.items():
        ms, notes = h.methods(cls)
        if not ms:
            print(ver, 'NO', notes)
            continue
        if ver in SWAPS:
            i = next(k for k, m in enumerate(ms) if m['name'] == SWAPS[ver][0])
            j = next(k for k, m in enumerate(ms) if m['name'] == SWAPS[ver][1])
            ms[i], ms[j] = ms[j], ms[i]
        if ver in INSERTS:
            at, n = INSERTS[ver]
            ms = ms[:at] + [{'name': f'Unknown{at + k}', 'argc': None, 'ret': '?', 'args': '?', 'class': cls} for k in range(n)] + ms[at:]
        for name, n in ARGC.get(ver, {}).items():
            for m in ms:
                if m['name'] == name:
                    m['argc'] = n
        used = sites.get(ver, {})
        checked = ok = beyond = 0
        rows = []
        for k, m in enumerate(ms):
            v = used.get(k, [])
            argc = collections.Counter(x['argc'] for x in v).most_common(1)[0][0] if v else None
            if v:
                checked += 1
                ok += argc == m['argc']
            rows.append({'slot': k, **m, 'sites': len(v), 'site_argc': argc})
        beyond = sum(1 for k in used if k >= len(ms))
        json.dump(rows, open(os.path.join(outdir, ver + '.json'), 'w'), indent=1)
        print(f'{ver:30}{len(ms):6}{len(used):7}{sum(len(v) for v in used.values()):7}{beyond:7}{ok:5}/{checked:<3} {" ".join(notes)[:60]}')


if __name__ == '__main__':
    main()
