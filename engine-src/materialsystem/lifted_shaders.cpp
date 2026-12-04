//========= Port code, not Valve's ============//
// Portal 2's shader library is not linked here: the page lifts the player's own stdshader_dx9.so to wasm, and this file
// is the native side of that. CLiftedShader looks like an IShader to the material system and calls the lifted code through
// the page; lifted_gen.inc has the wrappers that lifted code uses to call native interfaces.
//=============================================//
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include "materialsystem_global.h"
#include "IShaderSystem.h"
#include "materialsystem/IShader.h"
#include "materialsystem/imaterialsystem.h"
#include "materialsystem/imaterial.h"
#include "materialsystem/imaterialvar.h"
#include "materialsystem/itexture.h"
#include "materialsystem/imaterialsystemhardwareconfig.h"
#include "materialsystem/materialsystem_config.h"
#include "shaderapi/ishaderdynamic.h"
#include "shaderapi/ishadershadow.h"
#include "shaderapi/ishaderapi.h"
#include "tier1/interface.h"
#include "tier0/memdbgon.h"

class LiftedVarAccess : public IMaterialVar
{
public:
	static void CheckLayout()
	{
		COMPILE_TIME_ASSERT( offsetof( LiftedVarAccess, m_pStringVal ) == 4 );
		COMPILE_TIME_ASSERT( offsetof( LiftedVarAccess, m_intVal ) == 8 );
		COMPILE_TIME_ASSERT( offsetof( LiftedVarAccess, m_VecVal ) == 0xc );
		COMPILE_TIME_ASSERT( offsetof( LiftedVarAccess, m_nTempIndex ) == 0x1d );
		COMPILE_TIME_ASSERT( offsetof( LiftedVarAccess, m_Name ) == 0x1e );
	}
	using IMaterialVar::GetIntValueInternal;
	using IMaterialVar::GetFloatValueInternal;
	using IMaterialVar::GetVecValueInternal;
	using IMaterialVar::VectorSizeInternal;
};

#include "lifted_gen.inc"
#include "lifted_gen_p1.inc" // the original Portal's library (-game portal), from the public SDK 2013 headers
#include "tier0/icommandline.h"

EM_JS(void, lifted_js_init, (void *const *wrappers, int n, void *native), { Module.p2lifted.init(wrappers, n, native); });
EM_JS(int, lifted_js_connect, (void *factory, int bIsMaterialSystem), { return Module.p2lifted.connect(factory, bIsMaterialSystem); });
EM_JS(int, lifted_js_count, (), { return Module.p2lifted.count(); });
EM_JS(int, lifted_js_shader, (int i), { return Module.p2lifted.shader(i); });
EM_JS(int, lifted_js_call, (int shader, int slot, const int *args, int n), { return Module.p2lifted.call(shader, slot, args, n); });
EM_JS(int, lifted_js_owns, (void *p), { return Module.p2lifted.owns(p); });
EM_JS(void, lifted_js_delete, (void *p), { Module.p2lifted.destroy(p); });

// Portal 2 methods with no twin on the fork's IShaderDynamicAPI, answered from what the fork does have.
static void LiftedCurrentViewport(IShaderDynamicAPI *self, int *x, int *y, int *w, int *h)
{
	ShaderViewport_t vp;
	static_cast<IShaderAPI *>(self)->GetViewports(&vp, 1);
	*x = vp.m_nTopLeftX; *y = vp.m_nTopLeftY; *w = vp.m_nWidth; *h = vp.m_nHeight;
}
static void LiftedRenderTargetDimensions(IShaderDynamicAPI *self, int *w, int *h)
{
	IMatRenderContext *pRenderContext = ((IMaterialSystem *)Sys_GetFactoryThis()(MATERIAL_SYSTEM_INTERFACE_VERSION, NULL))->GetRenderContext();
	pRenderContext->GetRenderTargetDimensions(*w, *h);
	pRenderContext->Release();
}

static void LiftedBindSRGBRead(int sampler, int flags)
{
	// Portal 2's bind flags: the top bit asks for an sRGB read, 0x40000000 (TEXTURE_BINDFLAGS_SHADOWDEPTH) for depth comparison
	g_pShaderAPI->SetBindSRGBRead(sampler, (flags & 0x80000000) != 0);
	g_pShaderAPI->SetBindShadowFilter(sampler, (flags & 0x40000000) != 0);
}

// Portal 2's TEXTURE_LOCAL_ENV_CUBEMAP (standard texture 25), which the fork has no id for: the render context's local cubemap, as the
// fork's own env_cubemap binding does. Without it the cube sampler kept whatever cube was bound last (the normalization cubemap), and
// envmapped brushes came out magenta.
static void LiftedBindLocalCubemap(int sampler)
{
	CreateInterfaceFn factory = Sys_GetFactoryThis();
	IMatRenderContext *pRenderContext = ((IMaterialSystem *)factory(MATERIAL_SYSTEM_INTERFACE_VERSION, NULL))->GetRenderContext();
	ITexture *pCube = pRenderContext->GetLocalCubemap();
	pRenderContext->Release();
	IShaderSystem *pShaderSystem = (IShaderSystem *)factory(SHADERSYSTEM_INTERFACE_VERSION, NULL);
	if (pCube && pShaderSystem)
		pShaderSystem->BindTexture((Sampler_t)sampler, pCube);
}

// Source SDK 2013's GetPixelFogCombo1(bool bSupportsRadial), called by the original Portal's shaders; the fork has no radial fog combo.
static int LiftedPixelFogCombo1(IShaderDynamicAPI *self, int)
{
	return self->GetPixelFogCombo();
}

// The page asks here for what the library asks its factory for, because the interface versions differ.
static void *LiftedNativeInterface(int which)
{
	CreateInterfaceFn factory = Sys_GetFactoryThis();
	switch (which)
	{
	case 0: return factory(MATERIALSYSTEM_HARDWARECONFIG_INTERFACE_VERSION, NULL);
	case 1: return factory(SHADERSYSTEM_INTERFACE_VERSION, NULL);
	case 2: return factory(MATERIAL_SYSTEM_INTERFACE_VERSION, NULL);
	case 3: return (void *)LiftedCurrentViewport;
	case 4: return (void *)LiftedRenderTargetDimensions;
	case 5: return (void *)LiftedBindSRGBRead;
	case 6: return (void *)LiftedBindLocalCubemap;
	case 7: return (void *)LiftedPixelFogCombo1;
	}
	return NULL;
}

class CLiftedShader : public IShader
{
public:
	explicit CLiftedShader(int guest) : m_guest(guest) {}
	int Call(int slot, const int *a, int n) const { return lifted_js_call(m_guest, slot, a, n); }
	char const *GetName() const { return (char const *)Call(0, NULL, 0); }
	char const *GetFallbackShader(IMaterialVar **params) const { int a[] = { (int)params }; return (char const *)Call(1, a, 1); }
	int GetNumParams() const { return Call(2, NULL, 0); }
	void InitShaderParams(IMaterialVar **ppParams, const char *pMaterialName) { int a[] = { (int)ppParams, (int)pMaterialName }; Call(3, a, 2); }
	void InitShaderInstance(IMaterialVar **ppParams, IShaderInit *pShaderInit, const char *pMaterialName, const char *pTextureGroupName) { int a[] = { (int)ppParams, (int)pShaderInit, (int)pMaterialName, (int)pTextureGroupName }; Call(4, a, 4); }
	void DrawElements(IMaterialVar **params, int nModulationFlags, IShaderShadow *pShaderShadow, IShaderDynamicAPI *pShaderAPI, VertexCompressionType_t vertexCompression, CBasePerMaterialContextData **pContextDataPtr) { int a[] = { (int)params, nModulationFlags, (int)pShaderShadow, (int)pShaderAPI, (int)vertexCompression, (int)pContextDataPtr }; Call(5, a, 6); }
	char const *GetParamName(int paramIndex) const { int a[] = { paramIndex }; return (char const *)Call(6, a, 1); }
	char const *GetParamHelp(int paramIndex) const { int a[] = { paramIndex }; return (char const *)Call(7, a, 1); }
	ShaderParamType_t GetParamType(int paramIndex) const { int a[] = { paramIndex }; return (ShaderParamType_t)Call(8, a, 1); }
	char const *GetParamDefault(int paramIndex) const { int a[] = { paramIndex }; return (char const *)Call(9, a, 1); }
	int ComputeModulationFlags(IMaterialVar **params, IShaderDynamicAPI *pShaderAPI) { int a[] = { (int)params, (int)pShaderAPI }; return Call(10, a, 2); }
	bool NeedsPowerOfTwoFrameBufferTexture(IMaterialVar **params, bool bCheckSpecificToThisFrame) const { int a[] = { (int)params, bCheckSpecificToThisFrame }; return (Call(11, a, 2) & 0xff) != 0; }
	bool NeedsFullFrameBufferTexture(IMaterialVar **params, bool bCheckSpecificToThisFrame) const { int a[] = { (int)params, bCheckSpecificToThisFrame }; return (Call(12, a, 2) & 0xff) != 0; }
	bool IsTranslucent(IMaterialVar **params) const { int a[] = { (int)params }; return (Call(13, a, 1) & 0xff) != 0; }
	int GetParamFlags(int paramIndex) const { int a[] = { paramIndex }; return Call(14, a, 1); }
	int GetFlags() const { return Call(15, NULL, 0); }
private:
	int m_guest;
};

static bool s_bLiftedShadersUp = false; // -nativeshaders (the fork's own games) never connects the lifted library

class CLiftedShaderDLL : public IShaderDLLInternal
{
public:
	bool Connect(CreateInterfaceFn factory, bool bIsMaterialSystem)
	{
		s_bLiftedShadersUp = true;
		if (!V_stricmp(CommandLine()->ParmValue("-game", ""), "portal"))
			lifted_js_init(g_LiftedWrappersP1, sizeof(g_LiftedWrappersP1) / sizeof(g_LiftedWrappersP1[0]), (void *)LiftedNativeInterface);
		else
			lifted_js_init(g_LiftedWrappers, sizeof(g_LiftedWrappers) / sizeof(g_LiftedWrappers[0]), (void *)LiftedNativeInterface);
		if (!lifted_js_connect((void *)factory, bIsMaterialSystem))
			return false;
		for (int i = 0, n = lifted_js_count(); i < n; i++)
			m_shaders.AddToTail(new CLiftedShader(lifted_js_shader(i)));
		return true;
	}
	void Disconnect(bool) {}
	int ShaderCount() const { return m_shaders.Count(); }
	IShader *GetShader(int nShader) { return m_shaders[nShader]; }
private:
	CUtlVector<CLiftedShader *> m_shaders;
};

IShaderDLLInternal *GetLiftedShaderDLL()
{
	static CLiftedShaderDLL s_dll;
	return &s_dll;
}

// Context data made by lifted shaders has a guest vtable, so native delete can't be used on it.
bool LiftedDeleteContext(void *p)
{
	if (!s_bLiftedShadersUp || !lifted_js_owns(p))
		return false;
	lifted_js_delete(p);
	return true;
}
#endif
