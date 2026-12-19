//========= Port code, not Valve's ============//
// Portal 2's IVRenderView (VEngineRenderView013, 56 slots) onto the fork's (014, 52), for the lifted client. The page builds the guest object
// (client_lift.js) and passes each call here with its guest arguments, after unwrapping proxied textures, materials and world lists.
// Portal 2 passes the render context explicitly (dropped: the fork draws to the current one), its CViewSetup and WorldListInfo_t differ,
// and DrawTranslucentSurfaces takes a list of sort indices. Calls that hand the engine guest entities or renderers do nothing yet.
//=============================================//
#include "ivrenderview.h"
#include "view_shared.h"
#include "tier1/utlmap.h"
#include "model_types.h"
#include "gl_rmain.h"
#include "globalvars_base.h"
#include "modelloader.h"
#include "host.h"
#include "gl_model_private.h"
#include "mathlib/mathlib.h"
#include "materialsystem/imaterialsystem.h"
#include "VGuiMatSurface/IMatSystemSurface.h"
#include "materialsystem/imaterialsystemhardwareconfig.h"
#include <emscripten.h>
#include <unordered_map>
#include "tier0/memdbgon.h"

extern IVRenderView *LiftedRenderView_Fork();
int LiftedClient_DrawStaticProps(const unsigned short *leaves, int count); // staticpropmgr.cpp

// Portal 2's CViewSetup as client.so has it (260 bytes; the private SDK header lacks the unscaled sizes, read here from CHLClient::
// GetPlayerView's field copy at 0x937360): x 0, m_nUnscaledX 4, y 8, m_nUnscaledY 12, width 16, m_nUnscaledWidth 20, height 24,
// m_nUnscaledHeight 28, m_bOrtho 32, ortho left/top/right/bottom 36-48, m_bCustomViewMatrix 52, m_matCustomViewMatrix 56, fov 104,
// fovViewmodel 108, origin 112, angles 124, zNear 136, zFar 140, zNearViewmodel 144, zFarViewmodel 148, m_flAspectRatio 152, depth of
// field 156-180, m_nMotionBlurMode 184, shutter 188-236, off-center top/bottom/left/right 240-252, flags byte 256 (off-center 0, subrect 1,
// bloom 2, DoF 3, HDR 4, world normal 5, cull front 6, cache full scene 7).
static inline int I(const void *p, int o) { return *(const int *)((const char *)p + o); }
static inline float F(const void *p, int o) { return *(const float *)((const char *)p + o); }
// Tone mapping for the page's ?hdr mode. Portal 2's client asks its own hardware config, answers LDR, and never calls the tone map API,
// so the shaders' tone map constant (pixel c30.x) stayed 1. Each guest 3D view gets the page's exposure (p2_set_tonemap, through
// IMatRenderContext::GetToneMappingScaleLinear's store); 2D views and the frame outside any view get 1, so the HUD isn't scaled.
extern IMaterialSystemHardwareConfig *g_pMaterialSystemHardwareConfig; // tier2
static float s_flPageToneMap = 1.0f;
extern "C" EMSCRIPTEN_KEEPALIVE void p2_set_tonemap(float flScale)
{
	if (IsFinite(flScale) && flScale > 0.0f)
		s_flPageToneMap = flScale;
}
static CUtlVector<bool> s_ViewIs3D;
static int s_nToneMapApplied;
extern "C" EMSCRIPTEN_KEEPALIVE int p2_tonemap_debug() { return !g_pMaterialSystemHardwareConfig ? -1 : g_pMaterialSystemHardwareConfig->GetHardwareHDRType() * 100000000 + g_pMaterialSystemHardwareConfig->GetHDREnabled() * 10000000 + g_pMaterialSystemHardwareConfig->GetHDRType() * 1000000 + MIN(s_nToneMapApplied, 999999); } // tests
static void ApplyViewToneMap()
{
	s_nToneMapApplied++;
	bool hdr = g_pMaterialSystemHardwareConfig && g_pMaterialSystemHardwareConfig->GetHDRType() != HDR_TYPE_NONE;
	float scale = ( hdr && s_ViewIs3D.Count() && s_ViewIs3D.Tail() ) ? s_flPageToneMap : 1.0f;
	CMatRenderContextPtr pRenderContext( materials );
	pRenderContext->SetToneMappingScaleLinear( Vector( scale, scale, scale ) );
}
static int s_LastPush51[66]; // tests: the last guest view Push3DView's depth-texture form got (render view slot -12)
static CViewSetup ForkView(const void *g)
{
	CViewSetup v;
	v.x = I(g, 0);
	v.m_nUnscaledX = I(g, 4);
	v.y = I(g, 8);
	v.m_nUnscaledY = I(g, 12);
	v.width = I(g, 16);
	v.m_nUnscaledWidth = I(g, 20);
	v.height = I(g, 24);
	v.m_nUnscaledHeight = I(g, 28);
	v.m_bOrtho = *((const unsigned char *)g + 32) != 0;
	v.m_OrthoLeft = F(g, 36);
	v.m_OrthoTop = F(g, 40);
	v.m_OrthoRight = F(g, 44);
	v.m_OrthoBottom = F(g, 48);
	v.fov = F(g, 104);
	v.fovViewmodel = F(g, 108);
	v.origin.Init(F(g, 112), F(g, 116), F(g, 120));
	v.angles.Init(F(g, 124), F(g, 128), F(g, 132));
	v.zNear = F(g, 136);
	v.zFar = F(g, 140);
	v.zNearViewmodel = F(g, 144);
	v.zFarViewmodel = F(g, 148);
	v.m_flAspectRatio = F(g, 152);
	v.m_flOffCenterTop = F(g, 240);
	v.m_flOffCenterBottom = F(g, 244);
	v.m_flOffCenterLeft = F(g, 248);
	v.m_flOffCenterRight = F(g, 252);
	unsigned char flags = *((const unsigned char *)g + 256);
	v.m_bOffCenter = (flags & 1) != 0;
	v.m_bRenderToSubrectOfLargerScreen = (flags & 2) != 0;
	v.m_bDoBloomAndToneMapping = (flags & 4) != 0;
	v.m_bCacheFullSceneState = (flags & 0x80) != 0;
	return v;
}

// Portal 2's WorldListInfo_t: m_ViewFogVolume 0, m_LeafCount 4, m_bHasWater 8, m_pLeafDataList 12, an array of 8-byte
// WorldListLeafData_t (uint16 leafIndex, int16 waterData, uint16 firstTranslucentSurface, uint16 translucentSurfaceCount). It is built from
// the fork's two arrays; firstTranslucentSurface holds the leaf's own sort index, which is what the fork's DrawTranslucentSurfaces takes.
struct GuestLeafData { unsigned short leafIndex; short waterData; unsigned short firstTranslucent; unsigned short translucentCount; };
static std::unordered_map<IWorldRenderList *, CUtlVector<GuestLeafData> *> s_LeafData;

// The static props go with a world list's first DrawWorldLists call after each BuildWorldLists (the lifted client never sees them; see
// LiftedClient_DrawStaticProps). Shadow depth and water surface passes get none.
static std::unordered_map<IWorldRenderList *, bool> s_PropsPending;
static CUtlVector<unsigned short> s_PropLeaves;
static int s_nStaticProps;
static bool s_bNoStaticProps; // tests: native slot -3 toggles them
static void DrawStaticPropsForList(IWorldRenderList *list, unsigned long flags)
{
	if (s_bNoStaticProps || !s_PropsPending[list] || (flags & DRAWWORLDLISTS_DRAW_SHADOWDEPTH) || flags == DRAWWORLDLISTS_DRAW_WATERSURFACE)
		return;
	s_PropsPending[list] = false;
	auto it = s_LeafData.find(list);
	if (it == s_LeafData.end())
		return;
	s_PropLeaves.SetCount(it->second->Count());
	for (int i = 0; i < s_PropLeaves.Count(); i++)
		s_PropLeaves[i] = it->second->Element(i).leafIndex;
	s_nStaticProps += LiftedClient_DrawStaticProps(s_PropLeaves.Base(), s_PropLeaves.Count());
}

static void BuildGuestInfo(IVRenderView *rv, IWorldRenderList *list, const WorldListInfo_t &fork, void *guest)
{
	CUtlVector<GuestLeafData> *&data = s_LeafData[list];
	if (!data)
		data = new CUtlVector<GuestLeafData>;
	// The guest keeps the info's leaf pointer while it draws its views, so the array never moves: room for every leaf of the map up
	// front. A reallocating SetCount left the client reading a freed array, and its detail object system then stamped frame numbers
	// into "leaves" thousands past its own leaf table (CClientLeafSystem::DrawDetailObjectsInLeaf), over other guest heap blocks.
	int nLeafs = host_state.worldbrush ? host_state.worldbrush->numleafs : 0;
	data->EnsureCapacity(MAX(nLeafs, fork.m_LeafCount));
	data->SetCount(fork.m_LeafCount);
	bool water = false;
	for (int i = 0; i < fork.m_LeafCount; i++)
	{
		GuestLeafData &d = data->Element(i);
		d.leafIndex = fork.m_pLeafList[i];
		d.waterData = fork.m_pLeafFogVolume[i];
		d.firstTranslucent = (unsigned short)i;
		// Every sort group (one flag bit each): with flags 0 the fork checks none, so no leaf had translucent surfaces and the client never
		// asked for them (glass, decals on glass)
		d.translucentCount = rv->LeafContainsTranslucentSurfaces(list, i, (1 << MAX_MAT_SORT_GROUPS) - 1) ? 1 : 0;
		water |= d.waterData != -1;
	}
	*(int *)guest = fork.m_ViewFogVolume;
	*(int *)((char *)guest + 4) = fork.m_LeafCount;
	*((unsigned char *)guest + 8) = water;
	*(void **)((char *)guest + 12) = data->Base();
}

// DrawBrushModelArray (slot 55): (render context, count, instances, flags). Portal 2's BrushArrayInstanceData_t, read from the client's
// calls: brush-to-world matrix3x4 pointer 0, model_t 4 (the engine's own, from model info), diffuse modulation 8 (rgba), stencil state 24;
// 28 bytes. Each becomes a fork DrawBrushModelEx with no entity, so the brushes' material proxies get no proxy data. Flags carry
// STUDIO_TRANSPARENCY for the translucent pass. The stencil state (portal views) is dropped.
struct GuestBrushInstance { matrix3x4_t *brushToWorld; model_t *model; float diffuse[4]; void *stencil; };
extern void *g_pLiftedBrushProxyData; // gl_rsurf.cpp
static int s_nBrushes, s_nTranslucentBrushes, s_nBrushRing;
static model_t *s_LastBrushes[16];
static void DrawBrushArray(IVRenderView *rv, int count, const GuestBrushInstance *inst, int flags)
{
	DrawBrushModelMode_t mode = (flags & STUDIO_TRANSPARENCY) ? DBM_DRAW_TRANSLUCENT_ONLY : DBM_DRAW_OPAQUE_ONLY;
	float color[3], blend = rv->GetBlend();
	rv->GetColorModulation(color);
	for (int i = 0; i < count; i++)
	{
		const GuestBrushInstance &b = inst[i];
		if (!b.model || !b.brushToWorld)
			continue;
		Vector origin;
		QAngle angles;
		MatrixAngles(*b.brushToWorld, angles, origin);
		rv->SetColorModulation(b.diffuse);
		rv->SetBlend(b.diffuse[3]);
		rv->DrawBrushModelEx(NULL, b.model, origin, angles, mode);
		s_nBrushes++;
		if (mode == DBM_DRAW_TRANSLUCENT_ONLY)
			s_nTranslucentBrushes++;
		s_LastBrushes[s_nBrushRing++ & 15] = b.model; // tests: recent brush models (slot -10)
	}
	rv->SetColorModulation(color);
	rv->SetBlend(blend);
}

// Portal 2's Frustum_t, read from the client's box test (client.so 0xe3ea20): two groups of four planes, 0xa0 apart, each holding normal
// x, y, z at 0, 0x10, 0x20 and distances at 0x30 (four lanes each), then per-axis lane masks at 0x40, 0x50, 0x60 (all ones where that
// normal component is negative, choosing the box's min there). A box is culled when a plane has n . p < d for its farthest corner p, which
// is the fork's "fully behind the plane" test. The fork's six planes come from g_Frustum (set by Push3DView); the two spare lanes never cull.
static void GuestFrustumFromFork(float *f)
{
	memset(f, 0, 0x140);
	for (int i = 0; i < 8; i++)
	{
		float *g = f + (i / 4) * 0x28; // 0xa0 bytes per group
		int lane = i % 4;
		if (i >= FRUSTUM_NUMPLANES)
		{
			g[12 + lane] = -FLT_MAX;
			continue;
		}
		const cplane_t *pl = g_Frustum.GetPlane(i);
		for (int k = 0; k < 3; k++)
		{
			g[k * 4 + lane] = pl->normal[k];
			((unsigned int *)g)[16 + k * 4 + lane] = pl->normal[k] < 0 ? 0xffffffffu : 0;
		}
		g[12 + lane] = pl->dist;
	}
}

// Native 34. a: the guest's arguments after `this` (pointers already unwrapped by the page). Slots are Portal 2's. Float results come
// back as the double; GetLightAtPoint (27) writes its colorVec to a[-1], the hidden result pointer the page passes there.
extern IMatSystemSurface *g_pMatSystemSurface;
static int s_nSkipped;
double LiftedRenderView(int slot, int *a)
{
	IVRenderView *rv = LiftedRenderView_Fork();
	if (!rv)
		return 0;
	if (slot == -2)
		return s_nStaticProps; // static props drawn, for the page's report
	extern int g_nLiftedPropsCulled[3];
	if (slot <= -4 && slot >= -6)
		return g_nLiftedPropsCulled[-4 - slot]; // culled by frustum, fade, occlusion
	if (slot == -3)
		return s_bNoStaticProps = !s_bNoStaticProps;
	if (slot == -7)
		return s_nBrushes; // brush models drawn
	if (slot == -12)
	{
		memcpy((void *)a[0], s_LastPush51, sizeof(s_LastPush51));
		return 0;
	}
	if (slot == -13)
	{
		// IMatSystemSurface::DrawPanelIn3DSpace for the page (Portal 2's MatSystemSurface006 slot 164), the arguments as the guest pushed
		// them: VPANEL, const VMatrix *panelCenterToWorld, pixel width, pixel height, world width and height as raw floats. The panels are
		// native vgui panels (the guest's forward to them), so the fork's surface paints them in 3D the way it paints its own. As a soft
		// slot nothing drew: chamber signs, indicator panels and the other vgui_screen entities were missing in the world.
		if (!g_pMatSystemSurface || !a[0] || !a[1])
			return 0;
		float flWorldWidth, flWorldHeight;
		memcpy(&flWorldWidth, &a[4], 4);
		memcpy(&flWorldHeight, &a[5], 4);
		g_pMatSystemSurface->DrawPanelIn3DSpace((vgui::VPANEL)(unsigned)a[0], *(const VMatrix *)a[1], a[2], a[3], flWorldWidth, flWorldHeight);
		return 1;
	}
	if (slot == -11)
	{
		// IMatRenderContext::SetStencilState for the page: Portal 2's ShaderStencilState_t (m_bEnable 0, fail/zfail/pass ops 4-12, compare
		// 16, reference 20, test mask 24, write mask 28; the fork's enum values) through the fork's separate setters
		const unsigned char *st = (const unsigned char *)a[0];
		const int *w = (const int *)st;
		CMatRenderContextPtr rc(materials);
		rc->SetStencilEnable(st[0] != 0);
		rc->SetStencilFailOperation((StencilOperation_t)w[1]);
		rc->SetStencilZFailOperation((StencilOperation_t)w[2]);
		rc->SetStencilPassOperation((StencilOperation_t)w[3]);
		rc->SetStencilCompareFunction((StencilComparisonFunction_t)w[4]);
		rc->SetStencilReferenceValue(w[5]);
		rc->SetStencilTestMask((uint32)w[6]);
		rc->SetStencilWriteMask((uint32)w[7]);
		return 0;
	}
	if (slot == -10)
	{
		// tests: translucent brush count, then the recent brush models' names into a[0] (16 x 64 bytes)
		for (int i = 0; i < 16; i++)
			Q_strncpy((char *)a[0] + i * 64, s_LastBrushes[i] ? modelloader->GetName(s_LastBrushes[i]) : "", 64);
		return s_nTranslucentBrushes;
	}
	if (slot == -9)
	{
		// The lifted client's gpGlobals, refreshed from the engine's client globals before each client call. Portal 2's CGlobalVarsBase:
		// realtime 0, framecount 4, absoluteframetime 8, curtime 12, frametime 16, maxClients 20, tickcount 24, interval_per_tick 28,
		// interpolation_amount 32, simTicksThisFrame 36, network_protocol 40 (the timestamp fields at 0x34 and 0x38 stay as the page set them)
		extern CGlobalVarsBase g_ClientGlobalVariables;
		const CGlobalVarsBase &g = g_ClientGlobalVariables;
		char *p = (char *)a[0];
		*(float *)(p + 0) = g.realtime; *(int *)(p + 4) = g.framecount; *(float *)(p + 8) = g.absoluteframetime;
		*(float *)(p + 12) = g.curtime; *(float *)(p + 16) = g.frametime; *(int *)(p + 20) = g.maxClients; *(int *)(p + 24) = g.tickcount;
		*(float *)(p + 28) = g.interval_per_tick; *(float *)(p + 32) = g.interpolation_amount; *(int *)(p + 36) = g.simTicksThisFrame;
		*(int *)(p + 40) = g.network_protocol;
		return 0;
	}
	if (slot == -8)
	{
		GuestFrustumFromFork((float *)a[0]); // IVEngineClient::GetFrustumList, filled by the page
		return 0;
	}
	float *fa = (float *)a;
	switch (slot)
	{
	case 1: rv->DrawIdentityBrushModel((IWorldRenderList *)a[0], (model_t *)a[1]); return 0;
	case 2: rv->TouchLight((dlight_t *)a[0]); return 0;
	case 3: rv->Draw3DDebugOverlays(); return 0;
	case 4: rv->SetBlend(fa[0]); return 0;
	case 5: return rv->GetBlend();
	case 6: rv->SetColorModulation((const float *)a[0]); return 0;
	case 7: rv->GetColorModulation((float *)a[0]); return 0;
	case 8: rv->SceneBegin(); return 0;
	case 9: rv->SceneEnd(); return 0;
	case 10: rv->GetVisibleFogVolume(*(const Vector *)a[0], (VisibleFogVolumeInfo_t *)a[2]); return 0; // the vis override is dropped
	case 11: return (int)rv->CreateWorldList();
	case 12:
	{
		WorldListInfo_t info;
		IWorldRenderList *list = (IWorldRenderList *)a[0];
		rv->BuildWorldLists(list, &info, a[2], (const VisOverrideData_t *)a[3], (a[4] & 0xff) != 0, (float *)a[5]);
		BuildGuestInfo(rv, list, info, (void *)a[1]);
		s_PropsPending[list] = true;
		return 0;
	}
	case 13:
		rv->DrawWorldLists((IWorldRenderList *)a[1], (unsigned long)a[2], fa[3]);
		DrawStaticPropsForList((IWorldRenderList *)a[1], (unsigned long)a[2]);
		return 0;
	case 14: memset((void *)a[0], 0, 8); return 0; // GetWorldListIndicesInfo: no index batching here
	case 15: rv->DrawTopView((a[0] & 0xff) != 0); return 0;
	case 16: rv->TopViewBounds(*(const Vector2D *)a[0], *(const Vector2D *)a[1]); return 0;
	case 17: rv->DrawLights(); return 0;
	case 18: rv->DrawMaskEntities(); return 0;
	case 19:
		// (render context, list, sort list, sort count, flags): one fork call per sort index
		for (int k = 0; k < a[3]; k++)
			rv->DrawTranslucentSurfaces((IWorldRenderList *)a[1], ((int *)a[2])[k], (unsigned long)a[4], false);
		return 0;
	case 20: rv->DrawLineFile(); return 0;
	case 21: rv->DrawLightmaps((IWorldRenderList *)a[0], a[1]); return 0;
	case 22: rv->ViewSetupVis((a[0] & 0xff) != 0, a[1], (const Vector *)a[2]); return 0;
	case 23: return rv->AreAnyLeavesVisible((int *)a[0], a[1]);
	case 24: rv->VguiPaint(); return 0;
	case 25: rv->ViewDrawFade((byte *)a[0], (IMaterial *)a[1]); return 0;
	case 26: rv->OLD_SetProjectionMatrix(fa[0], fa[1], fa[2]); return 0;
	case 27: *(colorVec *)a[-1] = rv->GetLightAtPoint(*(Vector *)a[0]); return 0;
	case 28: return rv->GetViewEntity();
	case 29: return rv->GetViewEntity() == a[0]; // IsViewEntity
	case 30: return rv->GetFieldOfView();
	case 31: return (int)rv->GetAreaBits();
	case 32: rv->SetFogVolumeState(a[0], (a[1] & 0xff) != 0); return 0;
	case 35: return rv->LeafContainsTranslucentSurfaces((IWorldRenderList *)a[0], a[1], (unsigned long)a[2]);
	case 36: return rv->DoesBoxIntersectWaterVolume(*(const Vector *)a[0], *(const Vector *)a[1], a[2]);
	case 37: rv->SetAreaState((unsigned char *)a[0], (unsigned char *)a[1]); return 0;
	case 38: rv->VGui_Paint(a[0]); return 0;
	case 39: { CViewSetup v = ForkView((void *)a[1]); rv->Push3DView(v, a[2], (ITexture *)a[3], (VPlane *)a[4]); s_ViewIs3D.AddToTail(true); ApplyViewToneMap(); return 0; }
	case 40: { CViewSetup v = ForkView((void *)a[1]); rv->Push2DView(v, a[2], (ITexture *)a[3], (VPlane *)a[4]); s_ViewIs3D.AddToTail(false); ApplyViewToneMap(); return 0; }
	case 41: rv->PopView((VPlane *)a[1]); if (s_ViewIs3D.Count()) s_ViewIs3D.RemoveMultipleFromTail(1); ApplyViewToneMap(); return 0;
	case 42: rv->SetMainView(*(const Vector *)a[0], *(const QAngle *)a[1]); return 0;
	case 43: rv->ViewSetupVisEx((a[0] & 0xff) != 0, a[1], (const Vector *)a[2], *(unsigned int *)a[3]); return 0;
	case 44: rv->OverrideViewFrustum((VPlane *)a[0]); return 0;
	case 47: rv->BeginUpdateLightmaps(); return 0;
	case 48: rv->EndUpdateLightmaps(); return 0;
	case 49: rv->OLD_SetOffCenterProjectionMatrix(fa[0], fa[1], fa[2], fa[3], fa[4], fa[5], fa[6], fa[7]); return 0;
	case 50: rv->OLD_SetProjectionMatrixOrtho(fa[0], fa[1], fa[2], fa[3], fa[4], fa[5]); return 0;
	case 51: { CViewSetup v = ForkView((void *)a[1]); memcpy(s_LastPush51, (void *)a[1], sizeof(s_LastPush51)); rv->Push3DView(v, a[2], (ITexture *)a[3], (VPlane *)a[4], (ITexture *)a[5]); s_ViewIs3D.AddToTail(true); ApplyViewToneMap(); return 0; }
	case 52: { CViewSetup v = ForkView((void *)a[0]); rv->GetMatricesForView(v, (VMatrix *)a[1], (VMatrix *)a[2], (VMatrix *)a[3], (VMatrix *)a[4]); return 0; }
	case 54: return 0; // DoesBrushModelNeedPowerOf2Framebuffer
	case 55: DrawBrushArray(rv, a[1], (const GuestBrushInstance *)a[2], a[3]); return 0;
	// DrawBrushModel(entity, model, origin, angles, sort) and DrawBrushModelEx(entity, model, origin, angles, mode): the entity is a guest
	// object, so it is dropped (no proxy data, as for the arrays)
	// The guest entity's IClientRenderable is at +4 (C_BaseEntity's GetClientRenderable, client.so 0x789cc0); it goes to the materials'
	// proxies as their proxy data (gl_rsurf.cpp g_pLiftedBrushProxyData), as the engine would pass it
	case 0:
		g_pLiftedBrushProxyData = a[0] ? (void *)(a[0] + 4) : NULL;
		rv->DrawBrushModel(NULL, (model_t *)a[1], *(const Vector *)a[2], *(const QAngle *)a[3], (a[4] & 0xff) != 0);
		g_pLiftedBrushProxyData = NULL;
		s_nBrushes++;
		return 0;
	case 53:
		g_pLiftedBrushProxyData = a[0] ? (void *)(a[0] + 4) : NULL;
		rv->DrawBrushModelEx(NULL, (model_t *)a[1], *(const Vector *)a[2], *(const QAngle *)a[3], (DrawBrushModelMode_t)a[4]);
		g_pLiftedBrushProxyData = NULL;
		s_nBrushes++;
		if (a[4] == DBM_DRAW_TRANSLUCENT_ONLY)
			s_nTranslucentBrushes++;
		s_LastBrushes[s_nBrushRing++ & 15] = (model_t *)a[1];
		return 0;
	// 33 InstallBrushSurfaceRenderer, 34 DrawBrushModelShadow, 45 DrawBrushModelShadowDepth, 46 UpdateBrushModelLightmap: guest
	// renderables or renderers, which native code can't call yet
	default: s_nSkipped++; return 0;
	}
}

// IRefCounted on a world list, for the page's wrapper (op 0 AddRef, 1 Release); a released list drops its guest leaf data
double LiftedRenderView_List(int op, IWorldRenderList *list)
{
	if (op == 0)
		return list->AddRef();
	int left = list->Release();
	if (left <= 0)
	{
		// The leaf data stays: a guest view can still hold this list's info after its last Release, and the next list made at this
		// address reuses it
		s_PropsPending.erase(list);
	}
	return left;
}

