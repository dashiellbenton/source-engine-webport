//========= Port code, not Valve's ============//
// Portal 2's IShadowMgr (VEngineShadowMgr002) onto the fork's, for the lifted client. Portal 2's client projects its flashlights
// (env_projectedtexture, the intro's room and track lights) through this interface; the fork's shadow manager then lights the world
// surfaces they touch while the world lists draw (gl_rsurf.cpp, RenderFlashlights). The page (client_lift.js) passes each slot here with
// its guest arguments, materials and textures already unwrapped. Portal 2's FlashlightState_t and Frustum_t differ from the fork's and are
// converted; bind proxies, model instances and the single-pass and volumetric paths are left out.
//=============================================//
#include "render_pch.h"
#include "shadowmgr.h"
#include "materialsystem/imaterialsystem.h"
#include <unordered_map>
#include <vector>
#include "tier0/memdbgon.h"

// Portal 2's FlashlightState_t (private SDK imaterialsystem.h): origin 0, orientation 12, near 28, far 32, horizontal FOV 36, vertical FOV
// 40, m_bOrtho 44, ortho left/right/top/bottom 48-60, quadratic/linear/constant attenuation 64-72, m_FarZAtten 76, colour 80-92,
// m_fBrightnessScale 96, m_pSpotlightTexture 100, m_pProjectedMaterial 104, m_nSpotlightTextureFrame 108, m_bEnableShadows 112,
// m_bDrawShadowFrustum 113, shadow map resolution 116, filter size 120, slope-scale depth bias 124, depth bias 128, jitter seed 132,
// shadow attenuation 136, ambient occlusion 140, shadow quality 144.
void LiftedFlashlightFromGuest( const unsigned char *g, FlashlightState_t &s )
{
	const float *f = (const float *)g;
	s.m_vecLightOrigin.Init( f[0], f[1], f[2] );
	s.m_quatOrientation.Init( f[3], f[4], f[5], f[6] );
	s.m_NearZ = f[7];
	s.m_FarZ = f[8];
	s.m_fHorizontalFOVDegrees = f[9];
	s.m_fVerticalFOVDegrees = f[10];
	s.m_fQuadraticAtten = f[16];
	s.m_fLinearAtten = f[17];
	s.m_fConstantAtten = f[18];
	for ( int i = 0; i < 4; i++ )
		s.m_Color[i] = f[20 + i] * ( i < 3 ? f[24] : 1.0f ); // the brightness scale folds into the colour
	s.m_pSpotlightTexture = *(ITexture *const *)( g + 100 );
	s.m_nSpotlightTextureFrame = *(const int *)( g + 108 );
	s.m_bEnableShadows = g[112] != 0; // the client renders the depth map (SetFlashlightDepthTexture) when this is set
	s.m_bDrawShadowFrustum = g[113] != 0;
	s.m_flShadowMapResolution = f[29];
	s.m_flShadowFilterSize = f[30];
	s.m_flShadowSlopeScaleDepthBias = f[31];
	s.m_flShadowDepthBias = f[32];
	s.m_flShadowJitterSeed = f[33];
	s.m_flShadowAtten = f[34];
	s.m_nShadowQuality = *(const int *)( g + 144 );
}

// GetFlashlightState gives the client back each light's state as it last sent it. Portal 2's FlashlightState_t is 252 bytes (uberlight
// state 164-208, volumetric fields to 232, scissor bounds 236-252); 320 are kept.
static const int kGuestStateSize = 320, kGuestStateBytes = 252;
// Portal 2's FlashlightInstance_t: debug material 0, FlashlightState_t 4, m_WorldToTexture 256, depth texture 320
static const int kInstanceSize = 324, kMaxModelFlashlights = 4;
static CUtlVector<ShadowHandle_t> s_Flashlights; // lights with a state, enabled
static std::unordered_map<ShadowHandle_t, std::vector<unsigned char> > s_GuestStates;
static unsigned char s_LastRaw[160];
static int s_nLastDepthTexture;
static std::unordered_map<ShadowHandle_t, ITexture *> s_DepthTextures; // each light's shadow depth map, for models (slot 31) // tests: the last state the client sent (slot -1)

// Portal 2's Frustum_t (ssemath.h): two fourplanes_t of 160 bytes, each four planes as structures of arrays: nX 0, nY 16, nZ 32, dist 48,
// sign masks of x, y, z 64-112 (all ones where the normal's component is negative), |nX|, |nY|, |nZ| 112-160. The fork's six planes fill
// lanes 0-5; lanes 6 and 7 hold a plane nothing is behind.
static float ALIGN16 s_GuestFrustum[80];
static const float *ToGuestFrustum( const Frustum_t &fork )
{
	memset( s_GuestFrustum, 0, sizeof( s_GuestFrustum ) );
	for ( int i = 0; i < 8; i++ )
	{
		float *four = s_GuestFrustum + ( i / 4 ) * 40;
		int lane = i & 3;
		Vector n( 0, 0, 0 );
		float dist = -FLT_MAX;
		if ( i < FRUSTUM_NUMPLANES )
		{
			n = fork.GetPlane( i )->normal;
			dist = fork.GetPlane( i )->dist;
		}
		for ( int k = 0; k < 3; k++ )
		{
			four[k * 4 + lane] = n[k];
			*(unsigned int *)&four[16 + k * 4 + lane] = n[k] < 0 ? 0xffffffffu : 0;
			four[28 + k * 4 + lane] = fabsf( n[k] );
		}
		four[12 + lane] = dist;
	}
	return s_GuestFrustum;
}

// Native 39. a: the guest's arguments after `this`, Portal 2's slot order.
double LiftedShadowMgr( int slot, int *a )
{
	IShadowMgr *mgr = g_pShadowMgr;
	if ( !mgr )
		return 0;
	const float *fa = (const float *)a;
	switch ( slot )
	{
	case -1: memcpy( (void *)a[0], s_LastRaw, sizeof( s_LastRaw ) ); return 0;
	// The bind proxy data is the client's shadow handle (an integer); the engine hands it back to the material proxies (Portal 2's
	// "Shadow" proxy picks the shadow's region of the texture atlas with it). Passed as NULL, render-to-texture shadows drew empty.
	case 0: return mgr->CreateShadow( (IMaterial *)a[0], (IMaterial *)a[1], (void *)a[2], a[3] );
	case 1: s_GuestStates.erase( a[0] ); s_DepthTextures.erase( a[0] ); s_Flashlights.FindAndRemove( a[0] ); mgr->DestroyShadow( a[0] ); return 0;
	case 2: mgr->SetShadowMaterial( a[0], (IMaterial *)a[1], (IMaterial *)a[2], (void *)a[3] ); return 0;
	case 3:
		mgr->ProjectShadow( a[0], *(const Vector *)a[1], *(const Vector *)a[2], *(const VMatrix *)a[3], *(const Vector2D *)a[4], a[5],
			(const int *)a[6], fa[7], fa[8], fa[9], *(const Vector *)a[10] );
		return 0;
	case 4: mgr->ProjectFlashlight( a[0], *(const VMatrix *)a[1], a[2], (const int *)a[3] ); return 0;
	case 5: return (int)&mgr->GetInfo( a[0] ); // same ShadowInfo_t
	case 6: return (int)ToGuestFrustum( mgr->GetFlashlightFrustum( a[0] ) );
	case 7: mgr->AddShadowToBrushModel( a[0], (model_t *)a[1], *(const Vector *)a[2], *(const QAngle *)a[3] ); return 0;
	case 8: mgr->RemoveAllShadowsFromBrushModel( (model_t *)a[0] ); return 0;
	case 9: mgr->SetShadowTexCoord( a[0], fa[1], fa[2], fa[3], fa[4] ); return 0;
	case 12: mgr->ClearExtraClipPlanes( a[0] ); return 0;
	case 13: mgr->AddExtraClipPlane( a[0], *(const Vector *)a[1], fa[2] ); return 0;
	case 14:
		mgr->EnableShadow( a[0], ( a[1] & 0xff ) != 0 );
		if ( !( a[1] & 0xff ) )
			s_Flashlights.FindAndRemove( a[0] );
		else if ( s_GuestStates.count( a[0] ) && s_Flashlights.Find( a[0] ) < 0 )
			s_Flashlights.AddToTail( a[0] );
		return 0;
	case 15: mgr->SetFalloffBias( a[0], (unsigned char)a[1] ); return 0;
	case 16:
	{
		FlashlightState_t s;
		memcpy( s_LastRaw, (const void *)a[1], sizeof( s_LastRaw ) );
		std::vector<unsigned char> &kept = s_GuestStates[a[0]];
		kept.assign( (const unsigned char *)a[1], (const unsigned char *)a[1] + kGuestStateSize );
		if ( s_Flashlights.Find( a[0] ) < 0 )
			s_Flashlights.AddToTail( a[0] );
		LiftedFlashlightFromGuest( (const unsigned char *)a[1], s );
		mgr->UpdateFlashlightState( a[0], s );
		return 0;
	}
	case 17: mgr->DrawFlashlightDepthTexture(); return 0;
	case 18: return mgr->CreateShadowEx( (IMaterial *)a[0], (IMaterial *)a[1], (void *)a[2], a[3] ); // the entity index (a[4]) is dropped
	case 19: s_nLastDepthTexture = a[1]; s_DepthTextures[a[0]] = (ITexture *)a[1]; mgr->SetFlashlightDepthTexture( a[0], (ITexture *)a[1], (unsigned char)a[2] ); return 0;
	case -2: return s_nLastDepthTexture; // tests
	case 20:
	{
		static unsigned char empty[kGuestStateSize];
		auto it = s_GuestStates.find( a[0] );
		return (int)( it == s_GuestStates.end() ? empty : it->second.data() );
	}
	case 21: mgr->SetFlashlightRenderState( a[0] ); return 0;
	case 30:
	{
		// SetupFlashlightRenderInstanceInfo( pUniqueFlashlights, pModelUsageMask, nUsageStride, nInstanceCount, pInstance ): the lifted
		// client's model instances aren't the engine's, so every model gets every enabled light (up to 4); the flashlight shaders clip
		// to each light's frustum and range
		int n = MIN( s_Flashlights.Count(), kMaxModelFlashlights );
		for ( int i = 0; i < n; i++ )
			( (ShadowHandle_t *)a[0] )[i] = s_Flashlights[i];
		for ( int i = 0; i < a[3]; i++ )
			*(unsigned int *)( (char *)a[1] + i * a[2] ) = ( 1u << n ) - 1;
		return n;
	}
	case 31:
	{
		// GetFlashlightRenderInfo( FlashlightInstance_t *pOut, nCount, const ShadowHandle_t *pHandles ): the state as the client sent it,
		// the light's world-to-texture matrix, its depth map
		unsigned char *out = (unsigned char *)a[0];
		for ( int i = 0; i < a[1]; i++, out += kInstanceSize )
		{
			ShadowHandle_t h = ( (const ShadowHandle_t *)a[2] )[i];
			memset( out, 0, kInstanceSize );
			auto it = s_GuestStates.find( h );
			if ( it != s_GuestStates.end() )
				memcpy( out + 4, it->second.data(), kGuestStateBytes );
			memcpy( out + 256, &mgr->GetInfo( h ).m_WorldToShadow, sizeof( VMatrix ) );
			auto dt = s_DepthTextures.find( h );
			*(ITexture **)( out + 320 ) = dt == s_DepthTextures.end() ? NULL : dt->second; // native: only DrawModelArray reads it
		}
		return 0;
	}
	}
	// 10, 11 model instances (the lifted client's aren't the engine's), 22 volumetrics, 23-24 shadows on models, 25 the draw callback,
	// 26-29 single-pass flashlights (off), 32 shadow decals (the fork has no such call), 33-36 entity skips, scissor bounds, drop
	// shadows: nothing
	return 0;
}
