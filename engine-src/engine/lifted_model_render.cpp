//========= Port code, not Valve's ============//
// Model drawing for the lifted client. Portal 2's client batches its models (CModelRenderSystem): it asks VEngineModel016 for lighting
// states and decal handles, then draws each batch with VStudioRender026's DrawModelArray, which the fork's studiorender lacks. The page
// (client_lift.js) routes those slots here with their guest arguments; each array instance becomes one fork DrawModel call, with the
// instance's pose-to-world matrices passed as they are (STUDIORENDER_DRAW_POSE_TO_WORLD).
//=============================================//
#include "render_pch.h"
#include "istudiorender.h"
#include "studio.h"
#include "materialsystem/imaterial.h"
#include "tier1/utlstring.h"
#include "gl_shader.h"
#include "datacache/imdlcache.h"
#include "tier3/tier3.h"
#include "gl_model_private.h"
#include "tier1/fmtstr.h"
#include "tier0/memdbgon.h"

extern IStudioRender *g_pStudioRender;
void LiftedFlashlightFromGuest( const unsigned char *g, FlashlightState_t &s ); // lifted_shadow_mgr.cpp
int GetLightingConditions( const Vector &vecLightingOrigin, Vector *pColors, int nMaxLocalLights, LightDesc_t *pLocalLights, ITexture *&pEnvCubemapTexture ); // l_studio.cpp

// Portal 2's MaterialLightingState_t: ambient cube 0-72, lighting origin 72, local light count 84, 4 LightDesc_t from 88 (88 bytes each).
// Its LightDesc_t has the fork's fields with m_Flags and m_OneOverThetaDotMinusPhiDot swapped (words 19 and 20).
static const int kLightDescSize = 88, kMaxLights = 4;
COMPILE_TIME_ASSERT( sizeof( LightDesc_t ) == 88 );

static void ToGuestLight( const LightDesc_t &l, unsigned char *g )
{
	const unsigned char *f = (const unsigned char *)&l;
	memcpy( g, f, kLightDescSize );
	memcpy( g + 19 * 4, f + 20 * 4, 4 );
	memcpy( g + 20 * 4, f + 19 * 4, 4 );
}

static void FromGuestLight( const unsigned char *g, LightDesc_t &l )
{
	unsigned char *f = (unsigned char *)&l;
	memcpy( f, g, kLightDescSize );
	memcpy( f + 20 * 4, g + 19 * 4, 4 );
	memcpy( f + 19 * 4, g + 20 * 4, 4 );
}

// Model lighting scale, settable for tests through native slot -4
static float s_flModelLightScale = 1.0f;

// One guest lighting state for a point: the fork's light cache (ambient cube and the strongest local lights)
// tests (slot -27): the last lighting origins asked for, with the brightness of their ambient cube
static float s_LightLog[64][4];
static int s_nLightLog;
static ITexture *ComputeGuestLightingState( const Vector &origin, unsigned char *state )
{
	Vector colors[6];
	LightDesc_t lights[kMaxLights];
	ITexture *env = NULL;
	int n = GetLightingConditions( origin, colors, kMaxLights, lights, env );
	{
		float *l = s_LightLog[s_nLightLog++ & 63];
		l[0] = origin.x; l[1] = origin.y; l[2] = origin.z; l[3] = 0;
		for ( int i = 0; i < 6; i++ )
			l[3] += ( colors[i].x + colors[i].y + colors[i].z ) / 18;
	}
	for ( int i = 0; i < 6; i++ )
		colors[i] *= s_flModelLightScale;
	for ( int i = 0; i < n; i++ )
		lights[i].m_Color *= s_flModelLightScale;
	memcpy( state, colors, sizeof( colors ) );
	memcpy( state + 72, &origin, 12 );
	*(int *)( state + 84 ) = n;
	for ( int i = 0; i < n; i++ )
		ToGuestLight( lights[i], state + 88 + i * kLightDescSize );
	return env; // the nearest env_cubemap
}

static void SetForkLighting( DrawModelInfo_t &info, const unsigned char *state )
{
	if ( !state )
	{
		for ( int i = 0; i < 6; i++ )
			info.m_vecAmbientCube[i].Init( 1, 1, 1 );
		info.m_nLocalLightCount = 0;
		return;
	}
	memcpy( info.m_vecAmbientCube, state, 72 );
	int n = clamp( *(const int *)( state + 84 ), 0, kMaxLights );
	info.m_nLocalLightCount = n;
	for ( int i = 0; i < n; i++ )
		FromGuestLight( state + 88 + i * kLightDescSize, info.m_LocalLightDescs[i] );
}

// StudioArrayInstanceData_t: m_nLOD 0, m_nBody 4, m_nSkin 8, m_pPoseToWorld 12, m_pFlexWeights 16, m_pDelayedFlexWeights 20,
// m_pLightingState 24, m_pDecalLightingState 28, m_pEnvCubemapTexture 32, m_Decals 36, m_nFlashlightUsage 40, m_pStencilState 44,
// m_pColorMeshInfo 48, m_DiffuseModulation 52-68. Decals, stencil and color meshes are left out for now.
static int s_nDrawn, s_nRejected;

// The array's flashlights (StudioModelArrayInfo2_t: count 0, FlashlightInstance_t * 4; each instance 324 bytes, Portal 2's
// FlashlightState_t at 4 and m_WorldToTexture at 256) as the fork's, for the instances whose m_nFlashlightUsage bits pick them
static const int kMaxArrayFlashlights = 4;
static FlashlightState_t s_ArrayLights[kMaxArrayFlashlights];
static VMatrix s_ArrayLightMatrices[kMaxArrayFlashlights];
static ITexture *s_ArrayLightDepth[kMaxArrayFlashlights];
static Vector s_ArrayLightForward[kMaxArrayFlashlights];
static float s_ArrayLightCone[kMaxArrayFlashlights]; // the cone's half-angle, radians, around the light's forward axis (its x)
static int s_nDepthDraws; // tests: slot -9
static int s_nArrayLights, s_nLitDraws, s_nArraysWithLights; // tests: slot -5, -6
static void SetArrayFlashlights( const int *info2 )
{
	s_nArrayLights = MIN( info2[0], kMaxArrayFlashlights );
	const unsigned char *fl = (const unsigned char *)info2[1];
	if ( !fl )
		s_nArrayLights = 0;
	if ( s_nArrayLights > 0 )
		s_nArraysWithLights++;
	for ( int i = 0; i < s_nArrayLights; i++ )
	{
		LiftedFlashlightFromGuest( fl + i * 324 + 4, s_ArrayLights[i] );
		memcpy( &s_ArrayLightMatrices[i], fl + i * 324 + 256, sizeof( VMatrix ) );
		s_ArrayLightDepth[i] = *(ITexture *const *)( fl + i * 324 + 320 );
		matrix3x4_t m;
		QuaternionMatrix( s_ArrayLights[i].m_quatOrientation, m );
		MatrixGetColumn( m, 0, s_ArrayLightForward[i] );
		float th = tanf( DEG2RAD( s_ArrayLights[i].m_fHorizontalFOVDegrees ) * 0.5f ), tv = tanf( DEG2RAD( s_ArrayLights[i].m_fVerticalFOVDegrees ) * 0.5f );
		s_ArrayLightCone[i] = atanf( sqrtf( th * th + tv * tv ) );
	}
}

// Whether a sphere can be inside a light's range and cone (the client lists every light for every model; see lifted_shadow_mgr.cpp)
static bool SphereInLight( int i, const Vector &center, float radius )
{
	Vector d = center - s_ArrayLights[i].m_vecLightOrigin;
	float dist = d.Length();
	if ( dist - radius > s_ArrayLights[i].m_FarZ )
		return false;
	if ( dist <= radius )
		return true;
	float angle = acosf( clamp( DotProduct( d, s_ArrayLightForward[i] ) / dist, -1.0f, 1.0f ) );
	return angle <= s_ArrayLightCone[i] + asinf( radius / dist );
}
static float s_LastLight[20];
static CUtlVector<CUtlString> s_DarkModels;
static bool s_bLogAll; // tests: slot -8 logs every model, not only the dark ones
static void DrawInstance( studiohdr_t *hdr, studiohwdata_t *hw, const unsigned char *inst, int flags )
{
	if ( !hdr || !hw || hdr->id != ( ( 'T' << 24 ) + ( 'S' << 16 ) + ( 'D' << 8 ) + 'I' ) || !hw->m_pLODs || !hw->m_NumLODs )
	{
		s_nRejected++;
		return;
	}
	matrix3x4_t *pose = *(matrix3x4_t *const *)( inst + 12 );
	if ( !pose )
	{
		s_nRejected++;
		return;
	}
	DrawModelInfo_t info;
	memset( &info, 0, sizeof( info ) );
	info.m_pStudioHdr = hdr;
	info.m_pHardwareData = hw;
	info.m_Decals = STUDIORENDER_DECAL_INVALID;
	info.m_Body = *(const int *)( inst + 4 );
	info.m_Skin = *(const int *)( inst + 8 );
	info.m_Lod = clamp( *(const int *)( inst + 0 ), hw->m_RootLOD, hw->m_NumLODs - 1 );
	SetForkLighting( info, *(const unsigned char *const *)( inst + 24 ) );
	memcpy( s_LastLight, info.m_vecAmbientCube, 72 ); // tests: the last instance's ambient cube and local light count (slot -3)
	s_LastLight[18] = (float)info.m_nLocalLightCount;
	s_LastLight[19] = *(const unsigned char *const *)( inst + 24 ) ? 1.0f : 0.0f;
	{
		// tests (slot -7): models drawn with an all-black ambient cube and no local lights, with their lighting origin
		const unsigned char *ls = *(const unsigned char *const *)( inst + 24 );
		float sum = 0;
		for ( int i = 0; i < 18; i++ )
			sum += s_LastLight[i];
		if ( s_bLogAll || ( ls && sum < 0.01f && info.m_nLocalLightCount == 0 ) )
		{
			char line[160];
			const float *o = (const float *)( ls + 72 );
			static const float zero[3] = { 0, 0, 0 };
			if ( !ls )
				o = zero;
			Q_snprintf( line, sizeof( line ), "%s @ %.0f %.0f %.0f amb %.3f", hdr->pszName(), o[0], o[1], o[2], sum );
			int k;
			for ( k = 0; k < s_DarkModels.Count() && Q_strcmp( s_DarkModels[k].Get(), line ); k++ )
				;
			if ( k == s_DarkModels.Count() && s_DarkModels.Count() < 64 )
				s_DarkModels.AddToTail( CUtlString( line ) );
		}
	}

	// The fork's DrawModel doesn't read the info's lighting; the caller sets it, as the engine's own model render does
	g_pStudioRender->SetAmbientLightColors( info.m_vecAmbientCube );
	g_pStudioRender->SetLocalLights( info.m_nLocalLightCount, info.m_LocalLightDescs );

	// The instance's env cubemap (m_pEnvCubemapTexture, from ComputeLightingState) as the local cubemap $envmap env_cubemap reads
	ITexture *cube = *(ITexture *const *)( inst + 32 );
	if ( cube )
	{
		CMatRenderContextPtr pRenderContext( materials );
		pRenderContext->BindLocalCubemap( cube );
	}

	const float *mod = (const float *)( inst + 52 );
	g_pStudioRender->SetColorModulation( mod );
	g_pStudioRender->SetAlphaModulation( mod[3] );
	Vector origin( pose[0][0][3], pose[0][1][3], pose[0][2][3] );
	// Flashlights: the fork's studiorender redraws the model additively once per light added as a shadow with no material
	unsigned int usage = *(const unsigned int *)( inst + 40 );
	bool lit = false;
	if ( flags & STUDIORENDER_SHADOWDEPTHTEXTURE )
	{
		usage = 0;
		s_nDepthDraws++;
	} // the flashlight's own depth pass: no light passes
	Vector center, extents = ( hdr->hull_max - hdr->hull_min ) * 0.5f;
	VectorTransform( ( hdr->hull_min + hdr->hull_max ) * 0.5f, pose[0], center );
	float radius = extents.Length() * 1.5f; // slack for bones away from the root
	for ( int i = 0; i < s_nArrayLights; i++ )
	{
		if ( ( usage & ( 1u << i ) ) && SphereInLight( i, center, radius ) )
		{
			g_pStudioRender->AddShadow( NULL, NULL, &s_ArrayLights[i], &s_ArrayLightMatrices[i], s_ArrayLightDepth[i] );
			lit = true;
		}
	}
	g_pStudioRender->DrawModel( NULL, info, pose, *(float *const *)( inst + 16 ), *(float *const *)( inst + 20 ), origin,
		( flags & ( STUDIORENDER_DRAW_GROUP_MASK | STUDIORENDER_DRAW_NO_SHADOWS | STUDIORENDER_SHADOWDEPTHTEXTURE ) ) | STUDIORENDER_DRAW_POSE_TO_WORLD );
	if ( lit )
	{
		g_pStudioRender->ClearAllShadows();
		s_nLitDraws++;
	}
	s_nDrawn++;
}

// DrawModelShadowArray's StudioShadowArrayInstanceData_t: m_nLOD 0, m_nBody 4, m_nSkin 8, m_pPoseToWorld 12, m_pFlexWeights 16,
// m_pDelayedFlexWeights 20. The client has set the forced material (the depth-write or shadow-build material); no lighting.
static int s_nShadowDraws, s_nShadowFlags, s_nRttShadowDraws; // tests: slot -10, the last shadow array's flags (-11)
static int s_nSingleDraws; // tests: slot -26, models drawn through DrawModelExecute
static CUtlVector<CUtlString> s_ForcedNames;
static void DrawShadowInstance( studiohdr_t *hdr, studiohwdata_t *hw, const unsigned char *inst, int flags )
{
	if ( !hdr || !hw || !hw->m_pLODs || !hw->m_NumLODs )
		return;
	matrix3x4_t *pose = *(matrix3x4_t *const *)( inst + 12 );
	if ( !pose )
		return;
	DrawModelInfo_t info;
	memset( &info, 0, sizeof( info ) );
	info.m_pStudioHdr = hdr;
	info.m_pHardwareData = hw;
	info.m_Decals = STUDIORENDER_DECAL_INVALID;
	info.m_Body = *(const int *)( inst + 4 );
	info.m_Skin = *(const int *)( inst + 8 );
	info.m_Lod = clamp( *(const int *)( inst + 0 ), hw->m_RootLOD, hw->m_NumLODs - 1 );
	for ( int i = 0; i < 6; i++ )
		info.m_vecAmbientCube[i].Init( 1, 1, 1 );
	g_pStudioRender->SetAmbientLightColors( info.m_vecAmbientCube );
	g_pStudioRender->SetLocalLights( 0, NULL );
	Vector origin( pose[0][0][3], pose[0][1][3], pose[0][2][3] );
	g_pStudioRender->DrawModel( NULL, info, pose, *(float *const *)( inst + 16 ), *(float *const *)( inst + 20 ), origin,
		( flags & ( STUDIORENDER_DRAW_GROUP_MASK | STUDIORENDER_SHADOWDEPTHTEXTURE ) ) | STUDIORENDER_DRAW_NO_SHADOWS | STUDIORENDER_DRAW_POSE_TO_WORLD );
	s_nShadowDraws++;
}

// Native 37, VStudioRender026. a: the guest's arguments after `this`. Slots are the binary's (8 IAppSystem slots first).
double LiftedStudioRender( int slot, int *a )
{
	if ( !g_pStudioRender )
		return 0;
	switch ( slot )
	{
	case -1: return s_nDrawn; // counters for the page's report
	case -2: return s_nRejected;
	case -3: memcpy( (void *)a[0], s_LastLight, sizeof( s_LastLight ) ); return 0;
	case -4: s_flModelLightScale = *(float *)&a[0]; return 0;
	case -7:
	{
		char *out = (char *)a[0];
		out[0] = 0;
		for ( int i = 0; i < s_DarkModels.Count(); i++ )
		{
			Q_strncat( out, s_DarkModels[i].Get(), 8192 );
			Q_strncat( out, "\n", 8192 );
		}
		s_DarkModels.RemoveAll();
		return 0;
	}
	case -8: s_bLogAll = !s_bLogAll; return s_bLogAll;
	case -9: return s_nDepthDraws;
	case -5: return s_nLitDraws;
	case -6: return s_nArraysWithLights;
	case 26: g_pStudioRender->SetColorModulation( (const float *)a[0] ); return 0;
	case 27: g_pStudioRender->SetAlphaModulation( *(float *)&a[0] ); return 0;
	case 32:
		if ( a[0] && s_ForcedNames.Count() < 8 )
		{
			// tests (slot -11): the forced materials seen, with their override type
			CUtlString n( CFmtStr( "%s/%d", ( (IMaterial *)a[0] )->GetName(), a[1] ).Get() );
			if ( s_ForcedNames.Find( n ) < 0 )
				s_ForcedNames.AddToTail( n );
		}
		g_pStudioRender->ForcedMaterialOverride( (IMaterial *)a[0], (OverrideType_t)a[1] );
		return 0;
	case -11:
	{
		char *out = (char *)a[0];
		out[0] = 0;
		for ( int i = 0; i < s_ForcedNames.Count(); i++ )
		{
			Q_strncat( out, s_ForcedNames[i].Get(), 1024 );
			Q_strncat( out, " ", 1024 );
		}
		return s_nShadowFlags;
	}
	case 46:
	{
		// DrawModelArray( const StudioModelArrayInfo_t &info, int nCount, StudioArrayInstanceData_t *pInstances, int nStride, int flags ):
		// the info is StudioModelArrayInfo2_t (flashlight count, flashlights) then studiohdr_t *, studiohwdata_t *
		const int *info = (const int *)a[0];
		const unsigned char *inst = (const unsigned char *)a[2];
		SetArrayFlashlights( info );
		for ( int i = 0; i < a[1]; i++ )
			DrawInstance( (studiohdr_t *)info[2], (studiohwdata_t *)info[3], inst + i * a[3], a[4] );
		return 0;
	}
	case 47:
	{
		// DrawModelShadowArray( int nCount, StudioArrayData_t *pShadowData, int nInstanceStride, int flags ): flashlight depth maps and
		// render-to-texture shadows
		const int *arrays = (const int *)a[1];
		for ( int k = 0; k < a[0]; k++ )
		{
			const int *d = arrays + k * 4;
			const unsigned char *inst = (const unsigned char *)d[2];
			for ( int i = 0; i < d[3]; i++ )
				DrawShadowInstance( (studiohdr_t *)d[0], (studiohwdata_t *)d[1], inst + i * a[2], a[3] );
			s_nShadowFlags = a[3];
		}
		return 0;
	}
	case -10: return s_nShadowDraws;
	case 48:
	{
		// DrawModelArray( const StudioModelArrayInfo2_t &info, int nCount, StudioArrayData_t *pArrays, int nInstanceStride, int flags ):
		// StudioArrayData_t is studiohdr_t * 0, studiohwdata_t * 4, instances 8, instance count 12
		const int *arrays = (const int *)a[2];
		SetArrayFlashlights( (const int *)a[0] );
		for ( int k = 0; k < a[1]; k++ )
		{
			const int *d = arrays + k * 4;
			const unsigned char *inst = (const unsigned char *)d[2];
			for ( int i = 0; i < d[3]; i++ )
				DrawInstance( (studiohdr_t *)d[0], (studiohwdata_t *)d[1], inst + i * a[3], a[4] );
		}
		return 0;
	}
	}
	return 0;
}

// Native 38, VEngineModel016 (no IAppSystem slots).
double LiftedModelRender( int slot, int *a )
{
	switch ( slot )
	{
	case 26:
	{
		// ComputeLightingState( int nCount, const LightingQuery_t *pQuery, MaterialLightingState_t *pState, ITexture **ppEnvCubemap ):
		// LightingQuery_t is 16 bytes (origin, instance handle, ambient boost)
		const unsigned char *q = (const unsigned char *)a[1];
		unsigned char *state = (unsigned char *)a[2];
		ITexture **env = (ITexture **)a[3];
		for ( int i = 0; i < a[0]; i++ )
		{
			ITexture *cube = ComputeGuestLightingState( *(const Vector *)( q + i * 16 ), state + i * ( 88 + kMaxLights * kLightDescSize ) );
			if ( env )
				env[i] = cube; // a native texture: the client only hands it back in the instance data (DrawInstance binds it)
		}
		return 0;
	}
	case 27:
	{
		// GetModelDecalHandles( StudioDecalHandle_t *pDecals, int nDecalStride, int nCount, const ModelInstanceHandle_t *pHandles )
		unsigned char *out = (unsigned char *)a[0];
		for ( int i = 0; i < a[2]; i++ )
			*(StudioDecalHandle_t *)( out + i * a[1] ) = STUDIORENDER_DECAL_INVALID;
		return 0;
	}
	case 28:
	{
		// ComputeStaticLightingState( nCount, const StaticLightingQuery_t *pQuery (20 bytes: LightingQuery_t, renderable), pState,
		// pDecalState, ColorMeshInfo_t **ppStaticLighting, ITexture **ppEnvCubemap, DataCacheHandle_t *pColorMeshHandles )
		const unsigned char *q = (const unsigned char *)a[1];
		const int stateSize = 88 + kMaxLights * kLightDescSize;
		for ( int i = 0; i < a[0]; i++ )
		{
			const Vector &origin = *(const Vector *)( q + i * 20 );
			ComputeGuestLightingState( origin, (unsigned char *)a[2] + i * stateSize );
			if ( a[3] )
				ComputeGuestLightingState( origin, (unsigned char *)a[3] + i * stateSize );
			if ( a[4] )
				( (void **)a[4] )[i] = NULL;
			if ( a[5] )
				( (void **)a[5] )[i] = NULL;
			if ( a[6] )
				( (int *)a[6] )[i] = 0;
		}
		return 0;
	}
	case 29: return 0; // CleanupStaticLightingState: nothing was cached
	case 1:
		// ForcedMaterialOverride( material, type ): the engine's own forwards to studiorender. Render-to-texture shadows set the
		// shadow-build material here before drawing; as a stub the props drew their own materials into the shadow texture.
		if ( a[0] && s_ForcedNames.Count() < 8 )
		{
			CUtlString n( CFmtStr( "mr:%s/%d", ( (IMaterial *)a[0] )->GetName(), a[1] ).Get() );
			if ( s_ForcedNames.Find( n ) < 0 )
				s_ForcedNames.AddToTail( n );
		}
		if ( g_pStudioRender )
			g_pStudioRender->ForcedMaterialOverride( (IMaterial *)a[0], (OverrideType_t)a[1] );
		return 0;
	case -22:
	{
		// For DrawModelShadowSetup (the page calls the guest renderable): a[0] model_t *, a[1] out: studiohdr_t *, studiohwdata_t *,
		// bone count, the shadow LOD (USESHADOWLOD / last LOD as the fork's, else LOD count - 2, at least the root LOD)
		const model_t *model = (const model_t *)a[0];
		int *out = (int *)a[1];
		memset( out, 0, 16 );
		if ( !model || model->type != mod_studio )
			return 0;
		studiohdr_t *hdr = g_pMDLCache->GetStudioHdr( model->studio );
		studiohwdata_t *hw = g_pMDLCache->GetHardwareData( model->studio );
		if ( !hdr || !hw || !hdr->numbodyparts || !hw->m_NumLODs )
			return 0;
		int lod = ( hdr->flags & STUDIOHDR_FLAGS_HASSHADOWLOD ) ? hw->m_NumLODs - 1 : MAX( hw->m_NumLODs - 2, 0 );
		out[0] = (int)hdr;
		out[1] = (int)hw;
		out[2] = hdr->numbones;
		out[3] = MAX( lod, hw->m_RootLOD );
		return 1;
	}
	case -23:
	{
		// DrawModelShadow( renderable, const DrawModelInfo_t &info, bone-to-world ) as the fork's CModelRender does: the shadow-build
		// material, white, no flexes. a[0] Portal 2's DrawModelInfo_t (studiohdr 0, hardware data 4, skin 12, body 16, LOD 28),
		// a[1] the bones, a[2] the render origin.
		const int *gi = (const int *)a[0];
		DrawModelInfo_t info;
		memset( &info, 0, sizeof( info ) );
		info.m_pStudioHdr = (studiohdr_t *)gi[0];
		info.m_pHardwareData = (studiohwdata_t *)gi[1];
		info.m_Decals = STUDIORENDER_DECAL_INVALID;
		info.m_Skin = gi[3];
		info.m_Body = gi[4];
		info.m_Lod = gi[7];
		if ( !info.m_pStudioHdr || !info.m_pHardwareData || !a[1] )
			return 0;
		g_pStudioRender->SetEyeViewTarget( info.m_pStudioHdr, info.m_Body, vec3_origin );
		const float white[3] = { 1, 1, 1 };
		g_pStudioRender->SetColorModulation( white );
		g_pStudioRender->SetAlphaModulation( 1.0f );
		if ( !( info.m_pStudioHdr->flags & STUDIOHDR_FLAGS_USE_SHADOWLOD_MATERIALS ) )
			g_pStudioRender->ForcedMaterialOverride( g_pMaterialShadowBuild, OVERRIDE_BUILD_SHADOWS );
		g_pStudioRender->DrawModel( NULL, info, (matrix3x4_t *)a[1], NULL, NULL, *(const Vector *)a[2],
			STUDIORENDER_DRAW_NO_SHADOWS | STUDIORENDER_DRAW_ENTIRE_MODEL | STUDIORENDER_DRAW_NO_FLEXES );
		g_pStudioRender->ForcedMaterialOverride( 0 );
		s_nRttShadowDraws++;
		return 0;
	}
	case -24: return s_nRttShadowDraws; // tests
	case -25:
	{
		// DrawModelExecute for one model the client draws by itself (NPCs, flexed and translucent models: everything outside the batched
		// arrays), as the fork's CModelRender does: a[0] studiohdr_t *, a[1] studiohwdata_t *, a[2] skin, a[3] body, a[4] LOD, a[5]
		// bone-to-world matrices from the guest's SetupBones, a[6] the lighting origin, a[7] Portal 2's STUDIO_ draw flags. Lighting comes
		// from the fork's lighting at that origin; colour and alpha from the render view's current modulation.
		DrawModelInfo_t info;
		memset( &info, 0, sizeof( info ) );
		info.m_pStudioHdr = (studiohdr_t *)a[0];
		info.m_pHardwareData = (studiohwdata_t *)a[1];
		info.m_Decals = STUDIORENDER_DECAL_INVALID;
		info.m_Skin = a[2];
		info.m_Body = a[3];
		if ( !info.m_pStudioHdr || !info.m_pHardwareData || !info.m_pHardwareData->m_NumLODs || !a[5] )
			return 0;
		info.m_Lod = clamp( a[4], info.m_pHardwareData->m_RootLOD, info.m_pHardwareData->m_NumLODs - 1 );
		const Vector &origin = *(const Vector *)a[6];
		ITexture *cube = NULL;
		info.m_nLocalLightCount = GetLightingConditions( origin, info.m_vecAmbientCube, 4, info.m_LocalLightDescs, cube );
		g_pStudioRender->SetAmbientLightColors( info.m_vecAmbientCube );
		g_pStudioRender->SetLocalLights( info.m_nLocalLightCount, info.m_LocalLightDescs );
		if ( cube )
		{
			CMatRenderContextPtr pRenderContext( materials );
			pRenderContext->BindLocalCubemap( cube );
		}
		// The client sets the render view's blend only for its translucent pass (STUDIO_TRANSPARENCY); the opaque pass keeps whatever
		// the last draw left (a glow sprite's 0.5). Studiorender then took every material as translucent and drew nothing in the opaque
		// pass, so the opaque pass draws unfaded.
		unsigned int studioFlags = (unsigned int)a[7];
		extern float r_blend;
		extern float r_colormod[3];
		g_pStudioRender->SetColorModulation( r_colormod );
		g_pStudioRender->SetAlphaModulation( ( studioFlags & STUDIO_TRANSPARENCY ) ? r_blend : 1.0f );
		g_pStudioRender->SetEyeViewTarget( info.m_pStudioHdr, info.m_Body, CurrentViewOrigin() );
		// STUDIO_TWOPASS (8): the opaque pass, or with STUDIO_TRANSPARENCY (0x80000000) the translucent one, as the engine's own
		// DrawModelSetup picks. Testing STUDIO_DRAWTRANSLUCENTSUBMODELS (4) instead drew both passes opaque-only, so two-pass models
		// lost their translucent parts (the portal emitters' lit strips beside each portal).
		int flags = !( studioFlags & STUDIO_TWOPASS ) ? STUDIORENDER_DRAW_ENTIRE_MODEL
			: ( studioFlags & STUDIO_TRANSPARENCY ) ? STUDIORENDER_DRAW_TRANSLUCENT_ONLY : STUDIORENDER_DRAW_OPAQUE_ONLY;
		g_pStudioRender->DrawModel( NULL, info, (matrix3x4_t *)a[5], NULL, NULL, origin, flags | STUDIORENDER_DRAW_NO_FLEXES );
		s_nDrawn++;
		s_nSingleDraws++;
		return 1;
	}
	case -26: return s_nSingleDraws; // tests
	case -27: memcpy( (void *)a[0], s_LightLog, sizeof( s_LightLog ) ); return s_nLightLog; // tests
	case -28:
	{
		// tests: the fork's lighting at a point (a[0] -> 3 floats); writes the 6 ambient cube colours and the local light count to a[1]
		Vector colors[6];
		LightDesc_t lights[kMaxLights];
		ITexture *env = NULL;
		int n = GetLightingConditions( *(const Vector *)a[0], colors, kMaxLights, lights, env );
		memcpy( (void *)a[1], colors, sizeof( colors ) );
		*(int *)( a[1] + 72 ) = n;
		return n;
	}
	case -21:
	{
		// IVModelInfo::UsesEnvCubemap( model ): persisted from the studio header at load
		const model_t *model = (const model_t *)a[0];
		return model && ( model->flags & MODELFLAG_STUDIOHDR_USES_ENV_CUBEMAP ) ? 1 : 0;
	}
	case -20:
	{
		// IVModelInfo::ComputeTranslucencyType( model, skin, body ), which the fork's model info lacks: RENDERABLE_IS_OPAQUE 0,
		// RENDERABLE_IS_TRANSLUCENT 1, RENDERABLE_IS_TWO_PASS 2, from the flags the fork computes at load (default skin and body).
		// Answered 0, every brush entity and model was opaque, so translucent ones (the fizzler field) drew in the opaque pass and the
		// models drawn after them covered them.
		const model_t *model = (const model_t *)a[0];
		if ( !model || !( model->flags & MODELFLAG_TRANSLUCENT ) )
			return 0;
		return ( model->flags & MODELFLAG_TRANSLUCENT_TWOPASS ) ? 2 : 1;
	}
	}
	return 0;
}
