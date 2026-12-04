#!/usr/bin/env python3
"""Adapters between Portal 2's lifted client.so and the fork's native interfaces, using the shader generator's method.

  gen_client_adapters.py <p2_sdk_root> <fork_root> <out.inc> <out.json>
"""
import os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
import gen_shader_adapters as gen

gen.CLASSES = ['ISurface', 'IPanel', 'IVGui', 'IInput', 'ISystem', 'ISchemeManager', 'IScheme', 'IBaseFileSystem', 'IMaterialSystem', 'IMaterial', 'ITexture', 'IMaterialVar', 'IMatRenderContext', 'IBorder', 'IImage', 'IVEngineClient', 'IMesh', 'IVEngineServer',
               'IPhysics', 'IPhysicsEnvironment', 'IPhysicsObject', 'IPhysicsCollision', 'IPhysicsSurfaceProps', 'IPhysicsShadowController', 'IPhysicsMotionController',
               'IPhysicsConstraint', 'IPhysicsSpring', 'IPhysicsFrictionSnapshot', 'IPhysicsCollisionSet', 'IPhysicsObjectPairHash', 'IPhysicsPlayerController',
               'IPhysicsConstraintGroup', 'IPhysicsFluidController', 'IVModelInfo', 'IMDLCache', 'IGameEventManager2', 'IGameEvent', 'IMaterialSystemHardwareConfig', 'INetworkStringTableContainer', 'INetworkStringTable', 'INetChannelInfo']
# IMaterialVar crosses as the real object: guest code reads its fields inline
gen.POINTERS = set(gen.CLASSES) - {'IMaterialVar'}

# Types nested in the classes they're used on, which the generated free functions can't name bare
NESTED = {'SurfaceFeature_e': 'ISurface::SurfaceFeature_e', 'LanguageItem': 'IInput::LanguageItem', 'ConversionModeItem': 'IInput::ConversionModeItem', 'SentenceModeItem': 'IInput::SentenceModeItem', 'backgroundtype_e': 'IBorder::backgroundtype_e', 'sides_e': 'IBorder::sides_e', 'priority_t': 'IPhysicsMotionController::priority_t'}

if __name__ == '__main__':
    gen.main()
    out = sys.argv[3]
    text = open(out).read()
    for bare, full in NESTED.items():
        text = re.sub(r'(?<![:\w])' + bare + r'\b', full, text)
    # IMesh's primary vtable starts with IVertexBuffer's ten slots; IIndexBuffer has same-named methods, so those calls name their base
    text = re.sub(r'(static [^\n]*lifted_IMesh_([0-9]|10)\([^\n]*\{ (?:return )?)self->', lambda m: m.group(1) + 'static_cast<IVertexBuffer *>(self)->' if int(m.group(2)) < 10 else m.group(0), text)
    open(out, 'w').write(text)
