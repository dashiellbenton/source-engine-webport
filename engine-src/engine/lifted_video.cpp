//===== Port: Portal 2's Bink interface (VBik001) for the lifted client ======//
//
// Portal 2's client plays its .bik movies (elevator and in-world screens, the BaseModUI menu background) through VBik001, a short-handle
// interface the fork's engine does not have. webtest/client_lift.js provides VBik001 to the client and forwards each slot here; these
// put the fork's IVideoServices (video_bink, ffmpeg's Bink decoder) behind the same handles.
//
// Slots the client calls (byte offsets in its vtable): 0x20 Create(material name, file, path ID, flags) -> handle (0xffff for none),
// 0x24 Destroy, 0x28 Update, 0x30 GetMaterial, 0x34 GetTexCoordRange, 0x38 GetFrameSize, 0x40 GetFrameCount, 0x48 SetFrame.
//
//===========================================================================//

#ifdef __EMSCRIPTEN__
#include "tier1/utlvector.h"
#include "tier1/strtools.h"
#include "tier3/tier3.h"
#include "video/ivideoservices.h"
#include "materialsystem/imaterial.h"
#include "materialsystem/imaterialvar.h"
#include "materialsystem/itexture.h"
#include "VGuiMatSurface/IMatSystemSurface.h"
#include <emscripten.h>
#include "tier0/memdbgon.h"

// Portal 2's Bink flags: loop and preload. The movies play without sound here.
enum { P2BIK_LOOP = 1, P2BIK_PRELOAD = 2 };

static CUtlVector< IVideoMaterial * > s_Movies;

static IVideoMaterial *Movie( int h )
{
	return ( h >= 0 && h < s_Movies.Count() ) ? s_Movies[h] : NULL;
}

extern "C" EMSCRIPTEN_KEEPALIVE int p2_bik_create( const char *pMaterialName, const char *pFileName, const char *pPathID, int nFlags )
{
	if ( !g_pVideo || !pMaterialName || !pFileName )
		return 0xffff;
	// Textures the movie's own size: the elevator screens show parts of one movie through custom UVs, fractions of the frame, and on
	// a power-of-two texture they sampled its unused border (the material system's error pattern)
	int nPlayback = VideoPlaybackFlags::NO_AUDIO | VideoPlaybackFlags::TEXTURES_ACTUAL_SIZE;
	if ( nFlags & P2BIK_LOOP )
		nPlayback |= VideoPlaybackFlags::LOOP_VIDEO;
	// The client names the material after the movie (media\\bluescreen.bik_arrival_signs). The material system cuts names at the
	// extension, so the procedural texture's name and the material's $basetexture stopped matching and the screens drew the error
	// texture: anything but letters and digits becomes an underscore.
	char szName[256];
	V_strncpy( szName, pMaterialName, sizeof( szName ) );
	for ( char *p = szName; *p; p++ )
	{
		if ( !V_isalnum( *p ) )
			*p = '_';
	}
	IVideoMaterial *pMovie = g_pVideo->CreateVideoMaterial( szName, pFileName, pPathID ? pPathID : "GAME", (VideoPlaybackFlags_t)nPlayback );
	if ( !pMovie )
	{
		Warning( "VBik: couldn't open %s\n", pFileName );
		return 0xffff;
	}
	int h = s_Movies.Find( NULL );
	if ( h < 0 )
		h = s_Movies.AddToTail( NULL );
	s_Movies[h] = pMovie;
	return h;
}

extern "C" EMSCRIPTEN_KEEPALIVE void p2_bik_destroy( int h )
{
	IVideoMaterial *pMovie = Movie( h );
	if ( pMovie )
	{
		g_pVideo->DestroyVideoMaterial( pMovie );
		s_Movies[h] = NULL;
	}
}

// True while the movie has frames to show; a finished, non-looping movie keeps its last frame
extern "C" EMSCRIPTEN_KEEPALIVE int p2_bik_update( int h )
{
	IVideoMaterial *pMovie = Movie( h );
	if ( !pMovie || !pMovie->IsVideoPlaying() )
		return 0;
	return pMovie->Update() ? 1 : 0;
}

extern "C" EMSCRIPTEN_KEEPALIVE IMaterial *p2_bik_material( int h )
{
	IVideoMaterial *pMovie = Movie( h );
	return pMovie ? pMovie->GetMaterial() : NULL;
}

extern "C" EMSCRIPTEN_KEEPALIVE void p2_bik_texcoords( int h, float *pMaxU, float *pMaxV )
{
	IVideoMaterial *pMovie = Movie( h );
	*pMaxU = *pMaxV = 1.0f;
	if ( pMovie )
		pMovie->GetVideoTexCoordRange( pMaxU, pMaxV );
}

extern "C" EMSCRIPTEN_KEEPALIVE void p2_bik_framesize( int h, int *pWidth, int *pHeight )
{
	IVideoMaterial *pMovie = Movie( h );
	*pWidth = *pHeight = 0;
	if ( pMovie )
		pMovie->GetVideoImageSize( pWidth, pHeight );
}

extern "C" EMSCRIPTEN_KEEPALIVE int p2_bik_framecount( int h )
{
	IVideoMaterial *pMovie = Movie( h );
	return pMovie ? pMovie->GetFrameCount() : 0;
}

// IMatSystemSurface::DrawSetTextureMaterial (Portal 2's MatSystemSurface006 slot 165), which the movie screens use to put their movie on
// a surface texture ID
extern IMatSystemSurface *g_pMatSystemSurface;
extern "C" EMSCRIPTEN_KEEPALIVE void p2_surface_texture_material( int nTextureId, IMaterial *pMaterial )
{
	if ( g_pMatSystemSurface )
		g_pMatSystemSurface->DrawSetTextureMaterial( nTextureId, pMaterial );
}

// Tests: what a movie's material shows (its name, whether it or its $basetexture is the error one, the texture's name)
extern "C" EMSCRIPTEN_KEEPALIVE void p2_bik_debug( int h )
{
	IVideoMaterial *pMovie = Movie( h );
	IMaterial *pMat = pMovie ? pMovie->GetMaterial() : NULL;
	if ( !pMat )
	{
		Msg( "p2_bik_debug %d: no material\n", h );
		return;
	}
	bool bFound = false;
	IMaterialVar *pVar = pMat->FindVar( "$basetexture", &bFound );
	ITexture *pTex = bFound && pVar->IsTexture() ? pVar->GetTextureValue() : NULL;
	Msg( "p2_bik_debug %d: material %s error %d shader %s texture %s error %d %dx%d\n", h, pMat->GetName(), pMat->IsErrorMaterial(), pMat->GetShaderName(),
		pTex ? pTex->GetName() : "-", pTex ? pTex->IsError() : -1, pTex ? pTex->GetActualWidth() : 0, pTex ? pTex->GetActualHeight() : 0 );
}
#endif
