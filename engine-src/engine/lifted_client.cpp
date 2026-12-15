//========= Port code, not Valve's ============//
// Portal 2's client library is not linked here: the page lifts the player's own client.so to wasm, and this file gives it
// the engine's vgui. lifted_client_gen.inc has the wrappers lifted code uses to call native interfaces.
//=============================================//
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include <vgui/VGUI.h>
#include <vgui/ISurface.h>
#include <vgui/IPanel.h>
#include <vgui/IVGui.h>
#include <vgui/IInput.h>
#include <vgui/ISystem.h>
#include <vgui/IScheme.h>
#include <vgui/IClientPanel.h>
#include <vgui/IBorder.h>
#include <vgui/IImage.h>
#include "../vgui2/src/VPanel.h"
#include <Color.h>
#include "tier1/KeyValues.h"
#include "tier1/ilocalize.h"
#include "tier3/tier3.h"
#include <vgui/ILocalize.h>
#include "filesystem.h"
#include "filesystem_engine.h"
#include "ienginevgui.h"
#include "vgui_baseui_interface.h"
#include "materialsystem/imaterialsystem.h"
#include "materialsystem/imaterial.h"
#include "materialsystem/itexture.h"
#include "materialsystem/imaterialvar.h"
#include "materialsystem/imesh.h"
#include "cdll_int.h"
#include "icvar.h"
#include "eiface.h"
#include "vengineserver_impl.h"
#include "vphysics_interface.h"
#include "vphysics/constraints.h"
#include "vphysics/friction.h"
#include "vphysics/player_controller.h"
#include "vphysics/object_hash.h"
#include "vphysics/collision_set.h"
#include "engine/ivmodelinfo.h"
#include "datacache/imdlcache.h"
#include "cmodel_engine.h"
#include "cmodel_private.h"
#include "gl_model_private.h"
#include "igameevents.h"
#include "networkstringtabledefs.h"
#include "inetchannelinfo.h"
#include "tier0/icommandline.h"
#include "ivrenderview.h"
#include "bsptreedata.h"
#include "engine/IEngineTrace.h"
#include "engine/IEngineSound.h"
extern IEngineSound *EngineSoundServer(); // lifted_server.cpp
#include "enginetrace.h"
#include "ispatialpartitioninternal.h"
#include "staticpropmgr.h"
#include "tier1/convar.h"
#include "SoundEmitterSystem/isoundemittersystembase.h"
#include <GameUI/IGameUI.h>
#include <vgui_controls/Controls.h>
#include "tier0/memdbgon.h"

using namespace vgui;

extern IVEngineClient *engineClient;

// The generated wrappers call IMaterialVar's protected accessors, which the guest's inline code also uses
class LiftedVarAccess : public IMaterialVar
{
public:
	using IMaterialVar::GetIntValueInternal;
	using IMaterialVar::GetFloatValueInternal;
	using IMaterialVar::GetVecValueInternal;
	using IMaterialVar::VectorSizeInternal;
};

#include "lifted_client_gen.inc"

EM_JS(void, lifted_client_js_bind, (void *const *wrappers, int n, void *const *natives), { Module.p2client.bind(wrappers, n, natives); });

EM_JS(int, lifted_client_js_panel, (void *guest, int slot, int a, int b, int c, int d), { return Module.p2client.panelCall(guest, slot, a, b, c, d); });

// A panel the lifted client created, as native vgui sees it. Slot numbers are IClientPanel's declaration order, which matches the client's headers.
class CLiftedClientPanel : public IClientPanel
{
public:
	explicit CLiftedClientPanel(void *guest) : m_guest(guest) {}
	VPANEL GetVPanel() { return (VPANEL)Call(0); }
	void Think() { Call(1); }
	void PerformApplySchemeSettings() { Call(2); }
	void PaintTraverse(bool forceRepaint, bool allowForce) { Call(3, forceRepaint, allowForce); }
	void Repaint() { Call(4); }
	VPANEL IsWithinTraverse(int x, int y, bool traversePopups) { return (VPANEL)Call(5, x, y, traversePopups); }
	void GetInset(int &top, int &left, int &right, int &bottom) { Call(6, (int)&top, (int)&left, (int)&right, (int)&bottom); }
	void GetClipRect(int &x0, int &y0, int &x1, int &y1) { Call(7, (int)&x0, (int)&y0, (int)&x1, (int)&y1); }
	void OnChildAdded(VPANEL child) { Call(8, (int)child); }
	void OnSizeChanged(int newWide, int newTall) { Call(9, newWide, newTall); }
	void InternalFocusChanged(bool lost) { Call(10, lost); }
	bool RequestInfo(KeyValues *outputData) { return (Call(11, (int)outputData) & 0xff) != 0; }
	void RequestFocus(int direction) { Call(12, direction); }
	bool RequestFocusPrev(VPANEL existingPanel) { return (Call(13, (int)existingPanel) & 0xff) != 0; }
	bool RequestFocusNext(VPANEL existingPanel) { return (Call(14, (int)existingPanel) & 0xff) != 0; }
	void OnMessage(const KeyValues *params, VPANEL ifromPanel) { Call(15, (int)params, (int)ifromPanel); }
	VPANEL GetCurrentKeyFocus() { return (VPANEL)Call(16); }
	int GetTabPosition() { return Call(17); }
	const char *GetName() { return (const char *)Call(18); }
	const char *GetClassName() { return (const char *)Call(19); }
	HScheme GetScheme() { return (HScheme)Call(20); }
	bool IsProportional() { return (Call(21) & 0xff) != 0; }
	bool IsAutoDeleteSet() { return (Call(22) & 0xff) != 0; }
	void DeletePanel() { Call(23); }
	void *QueryInterface(EInterfaceID id) { return (void *)Call(24, id); }
	Panel *GetPanel() { return (Panel *)Call(25); }
	const char *GetModuleName() { return (const char *)Call(26); }
	void OnTick() { Call(27); }
private:
	int Call(int slot, int a = 0, int b = 0, int c = 0, int d = 0) { return lifted_client_js_panel(m_guest, slot, a, b, c, d); }
	void *m_guest;
};

EM_JS(int, lifted_client_js_client, (int slot, int a), { return Module.p2client.clientCall(slot, a); });
EM_JS(int, lifted_client_js_client2, (int slot, int a, int b), { return Module.p2client.clientCall(slot, a, b); });

// Portal 2's IBaseClientDLL, as client.so's CHLClient vtable has it (87 slots, the private SDK's order). With ?clientframe the page turns these on
// after Init, and the engine then makes its frame calls to the lifted client too: HudProcessInput 10, HudUpdate 11, FrameStageNotify 35.
// The fork's own client still runs the game; this only exercises the lifted client's frame code.
static bool s_bLiftedClientFrames = false;
static void LiftedClient_EnableFrames() { s_bLiftedClientFrames = true; }
void LiftedClient_Frame(int slot, int arg)
{
	if (s_bLiftedClientFrames)
		lifted_client_js_client(slot, arg);
}

// User messages go to the lifted client (it owns the HUD: captions, hints, fades, text) once its frames run: its DispatchUserMessage is
// binary slot 36 (FrameStageNotify is 35; the private SDK header is one lower). Returns false when the lifted client isn't the one in
// charge, so the engine's own client gets it as before.
// Portal 2's bf_read is CBitRead, not the fork's old_bf_read: {debug name, overflow, data bits, data bytes, cached word, bits left in it,
// next word, end, data}, read a 32-bit word at a time with inlined readers. Handing over the fork's object made every handler read garbage
// (the caption hash was never the one sent). The unread part is copied to bit 0 of a word-aligned buffer, padded to whole words, and the
// reader is set up as CBitRead::StartReading does for such a buffer.
struct P2BitRead
{
	const char *m_pDebugName;
	bool m_bOverflow;
	int m_nDataBits;
	size_t m_nDataBytes;
	uint32 m_nInBufWord;
	int m_nBitsAvail;
	const uint32 *m_pDataIn;
	const uint32 *m_pBufferEnd;
	const uint32 *m_pData;
};
static void LiftedClient_P2BitRead(P2BitRead &out, bf_read *msg, uint32 *words, int maxWords)
{
	int bits = msg->GetNumBitsLeft();
	if (bits > maxWords * 32)
		bits = maxWords * 32;
	int nWords = (bits + 31) / 32;
	memset(words, 0, nWords * 4);
	for (int k = 0; k < bits; k += 32)
		words[k / 32] = msg->ReadUBitLong(MIN(32, bits - k));
	out.m_pDebugName = "LiftedUserMessage";
	out.m_bOverflow = false;
	out.m_nDataBits = bits;
	out.m_nDataBytes = nWords * 4;
	out.m_pData = words;
	out.m_pBufferEnd = words + nWords;
	out.m_pDataIn = words;
	out.m_nBitsAvail = 32;
	if (out.m_pDataIn == out.m_pBufferEnd)
	{
		out.m_nBitsAvail = 1;
		out.m_nInBufWord = 0;
		out.m_pDataIn++;
	}
	else
		out.m_nInBufWord = *out.m_pDataIn++;
}
bool LiftedClient_DispatchUserMessage(int type, bf_read *msg)
{
	if (!s_bLiftedClientFrames)
		return false;
	static uint32 s_Words[MAX_USER_MSG_DATA / 4 + 2];
	static P2BitRead s_Read;
	LiftedClient_P2BitRead(s_Read, msg, s_Words, ARRAYSIZE(s_Words));
	lifted_client_js_client2(36, type, (int)&s_Read);
	return true;
}

// Once the lifted client's classes are the engine's (lifted_client_classes.cpp), its level calls come with the fork client's:
// LevelInitPreEntity 5 (map name), LevelInitPostEntity 6, LevelShutdown 7, InstallStringTableCallback 34 (table name, client.cpp)
EM_JS(void, lifted_client_js_level, (int slot, int a), { Module.p2client.clientLevel(slot, a); });
extern ClientClass *g_pLiftedClientClasses;
// Whether the lifted client has a level: from its LevelInitPostEntity (6) to its LevelShutdown (7). Its view is only drawn then. Between a
// LevelShutdown and the next level's LevelInitPostEntity its systems are torn down (the pixel visibility system has purged its query lists
// and dropped its proxy materials), and a View_Render in that gap, as the engine's loading frames asked for, walked the freed lists forever.
static bool s_bLiftedClientLevel, s_bLiftedClientPreEntity;
void LiftedClient_Level(int slot, int arg)
{
	if (!g_pLiftedClientClasses)
		return;
	lifted_client_js_level(slot, arg);
	if (slot == 5)
		s_bLiftedClientPreEntity = true;
	else if (slot == 6)
		s_bLiftedClientLevel = true;
	else if (slot == 7)
		s_bLiftedClientLevel = s_bLiftedClientPreEntity = false;
}
// Whether the lifted client had its LevelInitPreEntity since its last LevelShutdown (cl_main.cpp checks before LevelInitPostEntity)
bool LiftedClient_HadPreEntity() { return !g_pLiftedClientClasses || s_bLiftedClientPreEntity; }

// With -liftedview, View_Render (IBaseClientDLL slot 26) goes to the lifted client instead of the fork's; vrect_t is the same.
// Returns false when the fork's client should draw.
bool LiftedClient_View(vrect_t *rect)
{
	static int s_nView = -1;
	if (s_nView < 0)
		s_nView = CommandLine()->FindParm("-liftedview") ? 1 : 0;
	if (!s_nView || !g_pLiftedClientClasses || !s_bLiftedClientLevel)
		return false;
	lifted_client_js_level(26, (int)rect);
	return true;
}

EM_JS(int, lifted_client_js_gameui, (int slot, int a, int b, int c, int d), { return Module.p2client.gameUICall(slot, a, b, c, d); });

// Portal 2's own GameUI (BaseModUI), inside the lifted client.so, as the engine sees it. Slot numbers are client.so's CGameUI vtable: 0-24 match the
// private SDK's IGameUI (UpdateProgressBar's float at 12, SetLoadingBackgroundDialog's store at 15, OnConnectToServer2's fields at 16, SetProgressOnStart's
// flag at 17); 25-29 differ from the header and aren't used. The fork's calls with no Portal 2 counterpart do nothing. The factories the client gets
// are the page's, so the factory arguments are ignored.
class CLiftedGameUI : public IGameUI
{
public:
	void Initialize(CreateInterfaceFn) { Call(0); }
	void PostInit() { Call(1); }
	void Connect(CreateInterfaceFn) { Call(2); }
	void Start() { Call(3); }
	void Shutdown() { Call(4); }
	void RunFrame() { Call(5); }
	void OnGameUIActivated() { Call(6); }
	void OnGameUIHidden() { Call(7); }
	void OLD_OnConnectToServer(const char *game, int IP, int port) { Call(8, (int)game, IP, port); }
	void OnDisconnectFromServer_OLD(uint8 eSteamLoginFailure, const char *username) { Call(9, eSteamLoginFailure, (int)username); }
	void OnLevelLoadingStarted(bool bShowProgressDialog) { Call(10, (int)"", bShowProgressDialog); }
	void OnLevelLoadingFinished(bool bError, const char *failureReason, const char *extendedReason) { Call(11, bError, (int)failureReason, (int)extendedReason); }
	bool UpdateProgressBar(float progress, const char *statusText) { int bits; memcpy(&bits, &progress, 4); return (Call(12, bits, (int)statusText) & 0xff) != 0; }
	bool SetShowProgressText(bool show) { return (Call(13, show) & 0xff) != 0; }
	void ShowNewGameDialog(int) {}
	void SessionNotification(const int, const int) {}
	void SystemNotification(const int) {}
	void ShowMessageDialog(const uint, vgui::Panel *) {}
	void UpdatePlayerInfo(uint64, const char *, int, byte, int, bool) {}
	void SessionSearchResult(int, void *, XSESSION_SEARCHRESULT *, int) {}
	void OnCreditsFinished(void) {}
	void SetLoadingBackgroundDialog(vgui::VPANEL panel) { Call(15, (int)panel); }
	void BonusMapUnlock(const char *, const char *) {}
	void BonusMapComplete(const char *, const char *) {}
	void BonusMapChallengeUpdate(const char *, const char *, const char *, int) {}
	void BonusMapChallengeNames(char *, char *, char *) {}
	void BonusMapChallengeObjectives(int &, int &, int &) {}
	void BonusMapDatabaseSave(void) {}
	int BonusMapNumAdvancedCompleted(void) { return 0; }
	void BonusMapNumMedals(int piNumMedals[3]) { piNumMedals[0] = piNumMedals[1] = piNumMedals[2] = 0; }
	void OnConnectToServer2(const char *game, int IP, int connectionPort, int queryPort) { Call(16, (int)game, IP, connectionPort, queryPort); }
	bool ValidateStorageDevice(int *pStorageDeviceValidated) { if (pStorageDeviceValidated) *pStorageDeviceValidated = 1; return true; }
	void SetProgressOnStart() { Call(17); }
	void OnDisconnectFromServer(uint8 eSteamLoginFailure) { Call(18, eSteamLoginFailure); }
	void OnConfirmQuit(void) { Call(19); }
	bool IsMainMenuVisible(void) { return (Call(20) & 0xff) != 0; }
	void SetMainMenuOverride(vgui::VPANEL panel) { Call(21, (int)panel); }
	void SendMainMenuCommand(const char *pszCommand) { Call(22, (int)pszCommand); }

private:
	int Call(int slot, int a = 0, int b = 0, int c = 0, int d = 0) { return lifted_client_js_gameui(slot, a, b, c, d); }
};

extern IGameUI *staticGameUIFuncs;

// Called by the page once the lifted client's Init has returned, behind ?clientui. The fork's GameUI stops getting calls and its panels under
// the GameUI root are hidden; the client's GameUI then starts the way the engine starts one (CEngineVGui::Init and Connect).
static void LiftedClient_UseGameUI()
{
	static CLiftedGameUI s_GameUI;
	VPANEL root = EngineVGui()->GetPanel(PANEL_GAMEUIDLL);
	for (int i = vgui::ipanel()->GetChildCount(root) - 1; i >= 0; i--)
		vgui::ipanel()->SetVisible(vgui::ipanel()->GetChild(root, i), false);
	staticGameUIFuncs = &s_GameUI;
	s_GameUI.Initialize(NULL);
	s_GameUI.Start();
	s_GameUI.PostInit();
	s_GameUI.Connect(NULL);
	if (EngineVGui()->IsGameUIVisible())
		s_GameUI.OnGameUIActivated();
}

// Color crosses by value, which the generator doesn't wrap: four bytes on the stack, and returned through a hidden pointer.
static void LiftedClient_SchemeColor(IScheme *self, Color *out, const char *name, unsigned int fallback)
{
	Color def;
	def.SetRawColor((int)fallback);
	*out = self->GetColor(name, def);
}
static void LiftedClient_SetColor(ISurface *self, unsigned int raw) { Color c; c.SetRawColor((int)raw); self->DrawSetColor(c); }
static void LiftedClient_SetTextColor(ISurface *self, unsigned int raw) { Color c; c.SetRawColor((int)raw); self->DrawSetTextColor(c); }

// IEngineVGui::GetPanel, slot 2 after GCC's destructor pair
static VPANEL LiftedClient_EnginePanel(int type) { return EngineVGui()->GetPanel((VGuiPanel_t)type); }
// IEngineVGui's other two (IsGameUIVisible 3, ActivateGameUI 4), and the console's state, which the page's input contexts need: 0, 1 or 2
static int LiftedClient_EngineUIState(int which)
{
	if (which == 2)
	{
		EngineVGui()->ActivateGameUI();
		return 0;
	}
	return which ? EngineVGui()->IsConsoleVisible() : EngineVGui()->IsGameUIVisible();
}

// KeyValues cross as copies: the client's are Portal 2's layout with names in the page's symbol table, the engine's are the fork's.
// The page walks a client tree and builds the engine's copy one key at a time with KVNode, and reads an engine tree back with KVInfo.
static KeyValues *LiftedClient_KVNode(KeyValues *parent, const char *name, int type, int lo, int hi)
{
	KeyValues *kv = new KeyValues(name);
	switch (type)
	{
	case KeyValues::TYPE_STRING: kv->SetStringValue(lo ? (const char *)lo : ""); break;
	case KeyValues::TYPE_INT: kv->SetInt(NULL, lo); break;
	case KeyValues::TYPE_FLOAT: { float f; memcpy(&f, &lo, 4); kv->SetFloat(NULL, f); break; }
	case KeyValues::TYPE_PTR: kv->SetPtr(NULL, (void *)lo); break;
	case KeyValues::TYPE_WSTRING: kv->SetWString(NULL, lo ? (const wchar_t *)lo : L""); break;
	case KeyValues::TYPE_COLOR: { Color c; c.SetRawColor(lo); kv->SetColor(NULL, c); break; }
	case KeyValues::TYPE_UINT64: kv->SetUint64(NULL, ((uint64)(unsigned)hi << 32) | (unsigned)lo); break;
	}
	if (parent)
		parent->AddSubKey(kv);
	return kv;
}

// out: name, type, value (low word), value (high word, uint64 only), first subkey, next key
static void LiftedClient_KVInfo(KeyValues *kv, int *out)
{
	int type = kv->GetDataType();
	out[0] = (int)kv->GetName();
	out[1] = type;
	out[2] = out[3] = 0;
	switch (type)
	{
	case KeyValues::TYPE_STRING: out[2] = (int)kv->GetString(); break;
	case KeyValues::TYPE_INT: out[2] = kv->GetInt(); break;
	case KeyValues::TYPE_FLOAT: { float f = kv->GetFloat(); memcpy(&out[2], &f, 4); break; }
	case KeyValues::TYPE_PTR: out[2] = (int)kv->GetPtr(); break;
	case KeyValues::TYPE_WSTRING: out[2] = (int)kv->GetWString(); break;
	case KeyValues::TYPE_COLOR: out[2] = kv->GetColor().GetRawColor(); break;
	case KeyValues::TYPE_UINT64: { uint64 v = kv->GetUint64(); out[2] = (int)(unsigned)v; out[3] = (int)(unsigned)(v >> 32); break; }
	}
	out[4] = (int)kv->GetFirstSubKey();
	out[5] = (int)kv->GetNextKey();
}
static void LiftedClient_KVDelete(KeyValues *kv) { kv->deleteThis(); }
static void LiftedClient_KVClear(KeyValues *kv) { kv->Clear(); }

// Portal 2's ILocalize, served by the engine's. The page passes the client's slot number (its SDK order, checked against the install's
// localize.so vtable) with the arguments; KeyValues arguments arrive as engine copies. va_list is a pointer to 4-byte arguments on both sides.
static int LiftedClient_Localize(int slot, int a, int b, int c, int d)
{
	::ILocalize *l = static_cast<::ILocalize *>(g_pVGuiLocalize);
	switch (slot)
	{
	case 8: return l->AddFile((const char *)a, (const char *)b, (c & 0xff) != 0);
	case 9: l->RemoveAll(); return 0;
	case 10: return (int)l->Find((const char *)a);
	case 11: { const wchar_t *w = l->Find((const char *)a); return (int)(w ? w : L""); }
	case 12: return ::ILocalize::ConvertANSIToUnicode((const char *)a, (wchar_t *)b, c);
	case 13: return ::ILocalize::ConvertUnicodeToANSI((const wchar_t *)a, (char *)b, c);
	case 14: return (int)l->FindIndex((const char *)a);
	case 15: return (int)l->GetNameByIndex((StringIndex_t)a);
	case 16: return (int)l->GetValueByIndex((StringIndex_t)a);
	case 17: return (int)l->GetFirstStringIndex();
	case 18: return (int)l->GetNextStringIndex((StringIndex_t)a);
	case 19: l->AddString((const char *)a, (wchar_t *)b, (const char *)c); return 0;
	case 20: l->SetValueByIndex((StringIndex_t)a, (wchar_t *)b); return 0;
	case 21: return l->SaveToFile((const char *)a);
	case 22: return l->GetLocalizationFileCount();
	case 23: return (int)l->GetLocalizationFileName(a);
	case 24: return (int)l->GetFileNameByIndex((StringIndex_t)a);
	case 25: l->ReloadLocalizationFiles(); return 0;
	case 26: l->ConstructString((wchar_t *)a, b, (const char *)c, (KeyValues *)d); return 0;
	case 27: l->ConstructString((wchar_t *)a, b, (StringIndex_t)c, (KeyValues *)d); return 0;
	case 32: return (int)l->FindAsUTF8((const char *)a);
	}
	return 0;
}
// 33-36: the format forms. The fifth argument (count, or KeyValues for 35 and 36) comes in d, the va_list in e.
static void LiftedClient_LocalizeFormat(int slot, int a, int b, int c, int d, int e)
{
	if (slot == 33) ::ILocalize::ConstructStringVArgs((char *)a, b, (const char *)c, d, (va_list)e);
	else if (slot == 34) ::ILocalize::ConstructStringVArgs((wchar_t *)a, b, (const wchar_t *)c, d, (va_list)e);
	else if (slot == 35) ::ILocalize::ConstructString((char *)a, b, (const char *)c, (KeyValues *)d);
	else if (slot == 36) ::ILocalize::ConstructString((wchar_t *)a, b, (const wchar_t *)c, (KeyValues *)d);
}

// Whether a VPANEL's client is one of the lifted client's panels right now. VPANELs are reused after a panel is deleted, so the page can't keep a list.
// IPanel gives no way to the client object, so this reads it from vgui2's VPanel (a VPANEL is one) and compares vtables with a CLiftedClientPanel.
static int LiftedClient_IsGuestPanel(VPANEL vp)
{
	static CLiftedClientPanel s_probe(NULL);
	IClientPanel *client = vp ? ((vgui::VPanel *)vp)->Client() : NULL;
	return client && *(void **)client == *(void **)&s_probe;
}

static IClientPanel *LiftedClient_MakePanel(void *guest) { return guest ? new CLiftedClientPanel(guest) : NULL; }

static const char *LiftedServer_CvarString(const char *name, int *flags);
// The fork's own interface by version name (VPhysics031 and the like), from the engine's app system factory: native 27
extern CreateInterfaceFn g_AppSystemFactory;
static void *LiftedServer_Interface(const char *name) { return g_AppSystemFactory ? g_AppSystemFactory(name, NULL) : NULL; }
// The world half of the lifted server's engine trace: native 29, through the fork's server trace. The fork's entities belong to its own
// server, so traces here are world only and the page adds the lifted server's entities. Portal 2's trace_t has the fork's layout (its
// worldSurfaceIndex sits in the fork's padding after physicsbone), but its Ray_t has m_pWorldAxisTransform at 64, moving m_IsRay and
// m_IsSwept to 68 and 69: read as they were, every ray was unswept (no hit), and the fixed portals "couldn't fit" on their walls. op 0: TraceRay(ray, mask, trace),
// returning 1 if the world was hit; 1: point contents of the world at a Vector; 2: PointOutsideWorld; 3: GetLeafContainingPoint.
void CM_BoxTrace(const Ray_t &ray, int headnode, int brushmask, bool computeEndpt, trace_t &tr);

struct GuestRay_t
{
	VectorAligned m_Start, m_Delta, m_StartOffset, m_Extents;
	const matrix3x4_t *m_pWorldAxisTransform;
	bool m_IsRay, m_IsSwept;
};
static Ray_t ForkRay(const void *guest)
{
	const GuestRay_t &g = *(const GuestRay_t *)guest;
	Ray_t ray;
	ray.m_Start = g.m_Start;
	ray.m_Delta = g.m_Delta;
	ray.m_StartOffset = g.m_StartOffset;
	ray.m_Extents = g.m_Extents;
	ray.m_IsRay = g.m_IsRay;
	ray.m_IsSwept = g.m_IsSwept;
	return ray;
}

// Static props along a ray, clipped by their own collision models; the nearest hit (or one starting in solid) replaces *tr
class CLiftedStaticPropEnum : public IPartitionEnumerator
{
public:
	CUtlVector<IHandleEntity *> m_Props;
	IterationRetval_t EnumElement(IHandleEntity *pHandleEntity)
	{
		if (StaticPropMgr()->IsStaticProp(pHandleEntity))
			m_Props.AddToTail(pHandleEntity);
		return ITERATION_CONTINUE;
	}
};
// Debug switch for the page (Module._g_liftedSkipStaticProps): 1 leaves static props out of the server's world trace, to compare
extern "C" { EMSCRIPTEN_KEEPALIVE int g_liftedSkipStaticProps = 0; }
static void LiftedStaticPropsAlongRay(const Ray_t &ray, unsigned int mask, trace_t *tr)
{
	if (g_liftedSkipStaticProps)
		return;
	CLiftedStaticPropEnum props;
	SpatialPartition()->EnumerateElementsAlongRay(PARTITION_ENGINE_STATIC_PROPS, ray, false, &props);
	for (int i = 0; i < props.m_Props.Count(); i++)
	{
		ICollideable *pCollide = StaticPropMgr()->GetStaticProp(props.m_Props[i]);
		if (!pCollide || pCollide->GetSolid() == SOLID_NONE || (pCollide->GetSolidFlags() & FSOLID_NOT_SOLID))
			continue;
		trace_t propTrace;
		g_pEngineTraceServer->ClipRayToCollideable(ray, mask, pCollide, &propTrace);
		if (propTrace.startsolid ? !tr->startsolid : propTrace.fraction < tr->fraction)
		{
			bool bStartSolid = tr->startsolid || propTrace.startsolid, bAllSolid = tr->allsolid || propTrace.allsolid;
			*tr = propTrace;
			tr->startsolid = bStartSolid;
			tr->allsolid = bAllSolid;
		}
	}
}

static int LiftedServer_Trace(int op, void *a, unsigned int mask, void *b)
{
	switch (op)
	{
	case 0:
	{
		// The world's collision model directly: the engine trace's SetTraceEntity would ask the fork server's world entity, which never
		// exists under -liftedserver. The page fills m_pEnt with the lifted server's world.
		trace_t *tr = (trace_t *)b;
		const Ray_t ray = ForkRay(a);
		CM_BoxTrace(ray, 0, mask, true, *tr);
		// Static props are part of the world to the game (a hit points at the world entity, as in CEngineTraceServer::SetTraceEntity),
		// but CM_BoxTrace has only brushes: without them the player fell through every prop floor (sp_a2_bts2's walkways).
		LiftedStaticPropsAlongRay(ray, mask, tr);
		tr->m_pEnt = NULL;
		return tr->fraction < 1.0f || tr->startsolid ? 1 : 0;
	}
	case 1: return g_pEngineTraceServer->GetPointContents(*(const Vector *)a);
	case 2: return g_pEngineTraceServer->PointOutsideWorld(*(const Vector *)a);
	case 3: return g_pEngineTraceServer->GetLeafContainingPoint(*(const Vector *)a);
	case 4:
	{
		// A ray against one lifted entity's own collision model, as the engine's ClipRayToCollideable: a[0] the Ray_t, a[1] model_t *,
		// origin a[2..4], angles a[5..7] (floats), a[8] the solid type (SOLID_BSP 1, SOLID_VPHYSICS 6), a[9] the only solid to trace or -1. Brush models trace their BSP
		// hull, studio models their VCollide solids (none: a miss). Returns 1 if hit, 0 if not, -1 for other kinds (the page keeps its box).
		const int *in = (const int *)a;
		const model_t *model = (const model_t *)in[1];
		const float *f = (const float *)in;
		Vector origin(f[2], f[3], f[4]);
		QAngle angles(f[5], f[6], f[7]);
		trace_t *tr = (trace_t *)b;
		const Ray_t ray = ForkRay((const void *)in[0]);
		if (!model)
			return -1;
		if (model->type == mod_brush && model->strName[0] == '*')
		{
			int inlineIndex = atoi(model->strName.String() + 1);
			cmodel_t *cm = CM_InlineModelNumber(inlineIndex);
			if (!cm)
				return -1;
			CM_TransformedBoxTrace(ray, cm->headnode, mask, origin, angles, *tr);
			// SOLID_VPHYSICS brush entities (func_tracktrain, func_brush, ...) collide with their physics model, as the engine's
			// ClipRayToVPhysics (solids[0] at the collision origin and angles), not their BSP brushes. The physics hulls sit a little inside
			// the brushes: the arrival elevator's floor is at 703.53 where its brush top is 704, so on the brush the player stood inside the
			// floor, every trace started solid, it had no ground entity and the elevator left without it. The brush trace stays for the
			// surface (friction and sounds); its geometry is replaced.
			// Line traces stay on the brushes, as the engine's ClipRayToVPhysics ("use the regular code for raytraces against brushes"):
			// the hull trace ignores contents, so a playerclip func_brush stopped portal shots (sp_a4_finale1's backstop2, 0x8030000,
			// stood in front of the funnel wall and every blue shot fizzled on it).
			vcollide_t *vc = in[8] == SOLID_VPHYSICS && !ray.m_IsRay ? CM_GetVCollide(inlineIndex) : NULL;
			if (vc && vc->solidCount)
			{
				trace_t brush, t;
				brush = *tr;
				memset(&t, 0, sizeof(t));
				physcollision->TraceBox(ray, mask, NULL, vc->solids[0], origin, angles, &t);
				*tr = t;
				tr->contents = brush.contents ? brush.contents : CONTENTS_SOLID;
				tr->surface = brush.surface;
				if (!tr->surface.name) // the brush trace missed where the hull hit: no surface of its own
				{
					tr->surface.name = "**studio**";
					tr->surface.flags = 0;
					tr->surface.surfaceProps = 0;
				}
			}
		}
		else if (model->type == mod_studio && in[8] == SOLID_VPHYSICS)
		{
			// No collision model: nothing to hit (the engine never had a physics object for it), not its box
			vcollide_t *vc = g_pMDLCache->GetVCollide(model->studio);
			if (!vc || !vc->solidCount)
				return 0;
			// a[9]: one solid of the model only (a phys_bone_follower's piece, at the bone's transform), or -1 for all of them
			int only = in[9];
			for (int i = 0; i < vc->solidCount; i++)
			{
				if (only >= 0 && i != only)
					continue;
				trace_t t;
				memset(&t, 0, sizeof(t));
				physcollision->TraceBox(ray, mask, NULL, vc->solids[i], origin, angles, &t);
				if (i == (only >= 0 ? only : 0) || t.fraction < tr->fraction || (t.startsolid && !tr->startsolid))
					*tr = t;
			}
			// As the engine's ClipRayToCollideable: a studio hit has the model's contents and surface property. Left as TraceBox
			// leaves them, the player standing on a prop read a garbage surface and got no friction, so it never accelerated.
			studiohdr_t *hdr = g_pMDLCache->GetStudioHdr(model->studio);
			if (hdr && (tr->fraction < 1.0f || tr->startsolid))
			{
				tr->contents = hdr->contents;
				tr->surface.name = "**studio**";
				tr->surface.flags = 0;
				tr->surface.surfaceProps = physprop->GetSurfaceIndex(hdr->pszSurfaceProp());
			}
		}
		else
			return -1;
		tr->m_pEnt = NULL;
		return tr->fraction < 1.0f || tr->startsolid ? 1 : 0;
	}
	// The portal simulator's local copy of the world around a portal. server.so's IEngineTrace takes CS:GO's forms here, not the private
	// SDK's: GetBrushesInAABB fills a CBrushQuery and GetBrushInfo copies into a caller's array of BrushSideInfo_t (cplane_t, bevel,
	// thin: 24 bytes) and returns the side count. op 5: brushes in the box a[0..5] (floats) with contents mask; count to b[0], the most
	// sides of any of them to b[1]; returns the ints. op 6: brush (int)a's sides in that layout, contents to b[0], count to b[1];
	// returns them, or NULL for no such brush. op 7: the displacements in the box a[0..5] as one CPhysCollide (or NULL).
	case 5:
	{
		static CUtlVector<int> brushes;
		const float *f = (const float *)a;
		CCollisionBSPData *bsp = GetCollisionBSPData();
		brushes.RemoveAll();
		g_pEngineTraceServer->GetBrushesInAABB(Vector(f[0], f[1], f[2]), Vector(f[3], f[4], f[5]), &brushes, mask);
		int most = 0;
		for (int i = 0; i < brushes.Count(); i++)
		{
			cbrush_t *pBrush = &bsp->map_brushes[brushes[i]];
			most = MAX(most, pBrush->IsBox() ? 6 : (int)pBrush->numsides);
		}
		((int *)b)[0] = brushes.Count();
		((int *)b)[1] = most;
		return (int)brushes.Base();
	}
	case 6:
	{
		struct GuestBrushSide { Vector normal; float dist; unsigned char type, signbits, pad[2]; unsigned short bevel, thin; };
		COMPILE_TIME_ASSERT(sizeof(GuestBrushSide) == 24);
		static CUtlVector<GuestBrushSide> sides;
		CCollisionBSPData *bsp = GetCollisionBSPData();
		int brush = (int)a, *out = (int *)b;
		if (brush < 0 || brush >= bsp->numbrushes)
			return 0;
		cbrush_t *pBrush = &bsp->map_brushes[brush];
		sides.RemoveAll();
		if (pBrush->IsBox())
		{
			cboxbrush_t *box = &bsp->map_boxbrushes[pBrush->GetBox()];
			for (int i = 0; i < 6; i++)
			{
				GuestBrushSide side = {};
				side.normal[i % 3] = i < 3 ? 1.0f : -1.0f;
				side.dist = i < 3 ? box->maxs[i] : -box->mins[i - 3];
				side.type = i % 3;
				side.signbits = i < 3 ? 0 : 1 << (i % 3);
				sides.AddToTail(side);
			}
		}
		else
		{
			for (int i = 0; i < pBrush->numsides; i++)
			{
				cbrushside_t *bs = &bsp->map_brushsides[pBrush->firstbrushside + i];
				GuestBrushSide side = {};
				side.normal = bs->plane->normal;
				side.dist = bs->plane->dist;
				side.type = bs->plane->type;
				side.signbits = bs->plane->signbits;
				side.bevel = bs->bBevel;
				side.thin = bs->bThin;
				sides.AddToTail(side);
			}
		}
		out[0] = pBrush->contents;
		out[1] = sides.Count();
		return (int)sides.Base();
	}
	case 7:
	{
		const float *f = (const float *)a;
		return (int)g_pEngineTraceServer->GetCollidableFromDisplacementsInAABB(Vector(f[0], f[1], f[2]), Vector(f[3], f[4], f[5]));
	}
	}
	return 0;
}

// ---- Game event listeners for the lifted libraries (LiftedEventListener, by symbol) ----
// Portal 2's code registers its own IGameEventListener2 objects (the instructor's hints, HUD elements, achievements) with the engine's
// event manager. Those are x86 objects, so each gets a native listener here that hands the event to the page (Module.p2client /
// Module.p2move eventCall), which calls the guest's FireGameEvent (slot 2, after the destructor pair) with a proxy of the event. The
// registration used to be dropped: no game event reached either library, so instructor hints like the intro's "LOOK UP" never showed.
EM_JS(void, lifted_js_event, (int server, int guest, int event, int name), {
	var m = server ? Module.p2move : Module.p2client;
	if (m && m.eventCall) m.eventCall(guest, event, name);
});
class CLiftedEventListener : public IGameEventListener2
{
public:
	int m_Guest, m_Server;
	void FireGameEvent(IGameEvent *event) { lifted_js_event(m_Server, m_Guest, (int)event, (int)event->GetName()); }
};
extern "C" EMSCRIPTEN_KEEPALIVE int LiftedEventListener(int server, int guest)
{
	static CUtlMap<int64, CLiftedEventListener *> s_Listeners(DefLessFunc(int64));
	int64 key = ((int64)(server != 0) << 32) | (unsigned int)guest;
	unsigned short i = s_Listeners.Find(key);
	if (s_Listeners.IsValidIndex(i))
		return (int)s_Listeners[i];
	CLiftedEventListener *l = new CLiftedEventListener;
	l->m_Guest = guest;
	l->m_Server = server != 0;
	s_Listeners.Insert(key, l);
	return (int)l;
}

// ---- IFileSystem (VFileSystem017) slots the page doesn't answer itself, for the lifted libraries (LiftedFileSystem, by symbol) ----
// Portal 2's IFileSystem keeps the fork's method order from its IAppSystem part (8 slots) through AsyncReadMultiple; TRACK_BLOCKING_IO
// is off in the binary, so from ReadEx (72) on it runs ReadEx, ReadFileEx 73, FindFileName 74, ... LoadKeyValues 78, GetOptimalIOConstraints
// 85. These were stand-ins answering 0: GetSearchPath left the server's caption dictionary (resource/closecaption_english.dat, opened
// once per search path) unread, so no line had a caption. ReadFileEx reads into a buffer here; the page copies it into the guest's
// heap (op 1000 gives the buffer, 1001 frees it), since the guest frees what it gets with its own allocator. Op 1002 reads a range of a
// file into that buffer, for the page's AsyncReadMultiple.
extern "C" EMSCRIPTEN_KEEPALIVE int LiftedFileSystem(int slot, int args)
{
	static void *s_pRead;
	const int *a = (const int *)args;
	IFileSystem *fs = g_pFullFileSystem;
	if (!fs)
		return 0;
	switch (slot)
	{
	case 15: return (int)fs->RelativePathToFullPath((const char *)a[0], (const char *)a[1], (char *)a[2], a[3], (PathTypeFilter_t)a[4], (PathTypeQuery_t *)a[5]);
	case 16: return fs->GetSearchPath((const char *)a[0], (a[1] & 0xff) != 0, (char *)a[2], a[3]);
	case 17: return fs->AddPackFile((const char *)a[0], (const char *)a[1]);
	case 18: fs->RemoveFile((const char *)a[0], (const char *)a[1]); return 0;
	case 19: return fs->RenameFile((const char *)a[0], (const char *)a[1], (const char *)a[2]);
	case 20: fs->CreateDirHierarchy((const char *)a[0], (const char *)a[1]); return 0;
	case 21: return fs->IsDirectory((const char *)a[0], (const char *)a[1]);
	case 30: return (int)fs->FindFirst((const char *)a[0], (FileFindHandle_t *)a[1]);
	case 31: return (int)fs->FindNext(a[0]);
	case 32: return fs->FindIsDirectory(a[0]);
	case 33: fs->FindClose(a[0]); return 0;
	case 34: return (int)fs->FindFirstEx((const char *)a[0], (const char *)a[1], (FileFindHandle_t *)a[2]);
	case 36: return (int)fs->GetLocalPath((const char *)a[0], (char *)a[1], a[2]);
	case 37: return fs->FullPathToRelativePath((const char *)a[0], (char *)a[1], a[2]);
	case 38: return fs->GetCurrentDirectory((char *)a[0], a[1]);
	case 39: return (int)fs->FindOrAddFileName((const char *)a[0]);
	case 40: return fs->String(*(const FileNameHandle_t *)a[0], (char *)a[1], a[2]);
	case 73:
	{
		// ReadFileEx(file, path, &buffer, null terminate, optimal alloc, max bytes, starting byte, alloc func): the guest's buffer, when it
		// passes one, is filled by the page
		if (s_pRead)
			free(s_pRead);
		s_pRead = NULL;
		return fs->ReadFileEx((const char *)a[0], (const char *)a[1], &s_pRead, (a[3] & 0xff) != 0, false, a[5], a[6]);
	}
	case 74: return (int)fs->FindFileName((const char *)a[0]);
	case 1002:
	{
		// A range of a file, for the page's AsyncReadMultiple: (file, path ID, offset, bytes (0 = to the end)) -> bytes read, -1 if it
		// isn't there; the data is in buffer 1000
		if (s_pRead)
			free(s_pRead);
		s_pRead = NULL;
		FileHandle_t fh = fs->Open((const char *)a[0], "rb", (const char *)a[1]);
		if (!fh)
			return -1;
		int size = (int)fs->Size(fh), n = a[3] > 0 ? MIN(a[3], size - a[2]) : size - a[2];
		if (n < 0)
			n = 0;
		s_pRead = malloc(n + 1);
		fs->Seek(fh, a[2], FILESYSTEM_SEEK_HEAD);
		n = fs->Read(s_pRead, n, fh);
		fs->Close(fh);
		return n;
	}
	case 1000: return (int)s_pRead;
	case 1001: if (s_pRead) free(s_pRead); s_pRead = NULL; return 0;
	}
	return 0;
}

// ---- VSoundEmitter003 for the lifted libraries ----
// Portal 2's server and client ask for VSoundEmitter003; the fork has VSoundEmitter002. The private SDK's 003 keeps 002's methods in
// order (ModInit/ModShutdown become unused, slots 8 and 9 after IAppSystem's 8), swaps the 16-bit script handles for 32-bit hashes
// and adds operator and hash queries; the binary calls two more past the header (52, 54), answered 0. InternalGetParametersForSound (25)
// answers 0 too: the binary's CSoundParametersInternal isn't the header's, and handing it the fork's crashed LevelInit. A hash is the fork's sound
// index. CSoundParameters gains four fields after 002's (hash, entry version, operators, random seed). Without this every sound
// script entry was missing, which also left the server's choreographed scenes without speech durations. The page passes the guest's
// slot and arguments (LiftedSoundEmitter, found by symbol).
extern "C" EMSCRIPTEN_KEEPALIVE int LiftedSoundEmitter(int slot, int a, int b, int c, int d, int e)
{
	static ISoundEmitterSystemBase *s_pEmitter;
	static bool s_bTried;
	if (!s_bTried)
	{
		s_bTried = true;
		s_pEmitter = g_AppSystemFactory ? (ISoundEmitterSystemBase *)g_AppSystemFactory(SOUNDEMITTERSYSTEM_INTERFACE_VERSION, NULL) : NULL;
		if (!s_pEmitter)
		{
			CSysModule *pModule = Sys_LoadModule("soundemittersystem" DLL_EXT_STRING);
			CreateInterfaceFn factory = pModule ? Sys_GetFactory(pModule) : NULL;
			s_pEmitter = factory ? (ISoundEmitterSystemBase *)factory(SOUNDEMITTERSYSTEM_INTERFACE_VERSION, NULL) : NULL;
			if (s_pEmitter && !(s_pEmitter->Connect(g_AppSystemFactory) && s_pEmitter->Init() == INIT_OK))
				s_pEmitter = NULL;
		}
		if (s_pEmitter && !s_pEmitter->GetSoundCount())
			s_pEmitter->ModInit();
		if (!s_pEmitter)
			Warning("Lifted libraries: no sound emitter system (%s)\n", SOUNDEMITTERSYSTEM_INTERFACE_VERSION);
	}
	ISoundEmitterSystemBase *se = s_pEmitter;
	if (!se)
		return slot == 24 || slot == 47 ? -1 : 0;
	// Portal 2's CSoundParameters past the fork's: m_hSoundScriptHash, m_nSoundEntryVersion, m_pOperatorsKV, m_nRandomSeed
	struct GuestTail { unsigned int hash; int version; void *operators; int seed; };
	auto tail = [](void *params, int index) {
		GuestTail *t = (GuestTail *)((byte *)params + sizeof(CSoundParameters));
		t->hash = (unsigned int)index;
		t->version = 1;
		t->operators = NULL;
		t->seed = -1;
	};
	switch (slot)
	{
	case 10: return se->GetSoundIndex((const char *)a);
	case 11: return se->IsValidIndex(a);
	case 12: return se->GetSoundCount();
	case 13: return (int)se->GetSoundName(a);
	case 14:
	{
		bool ok = se->GetParametersForSound((const char *)a, *(CSoundParameters *)b, (gender_t)c, (d & 0xff) != 0);
		tail((void *)b, se->GetSoundIndex((const char *)a));
		return ok;
	}
	case 15: return (int)se->GetWaveName(*(CUtlSymbol *)a);
	case 17: return se->LookupSoundLevel((const char *)a);
	case 18: return (int)se->GetWavFileForSound((const char *)a, (const char *)b);
	case 19: return (int)se->GetWavFileForSound((const char *)a, (gender_t)b);
	case 20: return se->CheckForMissingWavFiles((a & 0xff) != 0);
	case 21: return (int)se->GetSourceFileForSound(a);
	case 22: return se->First();
	case 23: return se->Next(a);
	case 24: return se->InvalidIndex();
	case 25:
	{
		// The guest asks for a script entry's parameters to precache its waves (CBaseEntity::PrecacheScriptSound). It still gets 0 (the
		// struct differs), so the waves are precached here, while the level loads: sounds an ambient_generic plays by script name
		// ("Announcer.OpeningCourtesy01") otherwise reached EmitAmbientSound unprecached, past the point the engine still takes precaches.
		CSoundParametersInternal *params = se->IsValidIndex(a) ? se->InternalGetParametersForSound(a) : NULL;
		IEngineSound *server = EngineSoundServer();
		if (params && server)
			for (int i = 0; i < params->NumSoundNames(); i++)
			{
				const char *wave = se->GetWaveName(params->GetSoundNames()[i].symbol);
				if (wave && *wave)
					server->PrecacheSound(wave, true);
			}
		return 0;
	}
	case 31: return se->GetNumSoundScripts();
	case 32: return (int)se->GetSoundScriptName(a);
	case 33: return se->IsSoundScriptDirty(a);
	case 34: return se->FindSoundScript((const char *)a);
	case 37: return se->GetActorGender((const char *)a);
	case 38: se->GenderExpandString((const char *)a, (const char *)b, (char *)c, d); return 0;
	case 39: se->GenderExpandString((gender_t)a, (const char *)b, (char *)c, d); return 0;
	case 40: return se->IsUsingGenderToken((const char *)a);
	case 41: return se->GetManifestFileTimeChecksum();
	case 42:
	{
		HSOUNDSCRIPTHANDLE h = SOUNDEMITTER_INVALID_HANDLE;
		bool ok = se->GetParametersForSoundEx((const char *)a, h, *(CSoundParameters *)c, (gender_t)d, (e & 0xff) != 0);
		int index = se->GetSoundIndex((const char *)a);
		*(unsigned int *)b = se->IsValidIndex(index) ? (unsigned int)index : 0xffffffffu;
		tail((void *)c, index);
		return ok;
	}
	case 43:
	{
		int index = se->GetSoundIndex((const char *)a);
		*(unsigned int *)b = se->IsValidIndex(index) ? (unsigned int)index : 0xffffffffu;
		return se->LookupSoundLevel((const char *)a);
	}
	case 45: return se->IsValidIndex(a) ? (int)se->GetSoundName(a) : 0;
	case 46: return se->IsValidIndex(a) ? a : se->InvalidIndex();
	case 47: { int index = se->GetSoundIndex((const char *)a); return se->IsValidIndex(index) ? index : -1; }
	case 48: return se->IsValidIndex(a);
	case 50: se->Flush(); return 0;
	case 51: se->AddSoundOverrides((const char *)a, (b & 0xff) != 0); return 0;
	}
	return 0;
}

// IVModelInfo::GetModelKeyValue writes into a CUtlBuffer, whose grow functions a guest buffer can't take from native code. The fork's runs
// into this buffer instead and the page copies the bytes into the guest's: native 28. Returns the text (NULL if none) and its length.
static const char *LiftedServer_ModelKeyValue(IVModelInfo *info, const model_t *model, int *size)
{
	static CUtlBuffer buf(0, 0, CUtlBuffer::TEXT_BUFFER);
	buf.Clear();
	if (!info->GetModelKeyValue(model, buf))
		return NULL;
	*size = buf.TellPut();
	return (const char *)buf.Base();
}

edict_t *LiftedServer_EdictOf(int index);
int LiftedServer_UseClasses(int guestHead);
int LiftedServer_SyncEdicts(int pageEdicts, int count);
double LiftedRenderView(int slot, int *a);
double LiftedRenderView_List(int op, IWorldRenderList *list);
double LiftedStudioRender(int slot, int *a); // lifted_model_render.cpp
double LiftedModelRender(int slot, int *a);
double LiftedShadowMgr(int slot, int *a); // lifted_shadow_mgr.cpp

// Native 36, the BSP tree query for the lifted client's ISpatialQuery (client_lift.js): op 0 LeafCount, op 1 the leaves in the box
// (mins, maxs) into out (at most max), returning the count. Portal 2's query adds ListLeavesInBox and the flag-set sphere forms, which the
// fork's lacks, and its enumerators are guest objects, so the page lists leaves here and enumerates them itself.
class CLiftedLeafCollector : public ISpatialLeafEnumerator
{
public:
	unsigned short *m_pOut;
	int m_nCount, m_nMax;
	bool EnumerateLeaf(int leaf, intp context)
	{
		if (m_nCount < m_nMax)
			m_pOut[m_nCount++] = (unsigned short)leaf;
		return m_nCount < m_nMax;
	}
};
static int LiftedClient_Spatial(int op, const Vector *mins, const Vector *maxs, unsigned short *out, int max)
{
	ISpatialQuery *query = engineClient ? engineClient->GetBSPTreeQuery() : NULL;
	if (!query)
		return 0;
	if (op == 0)
		return query->LeafCount();
	CLiftedLeafCollector c;
	c.m_pOut = out;
	c.m_nCount = 0;
	c.m_nMax = max;
	query->EnumerateLeavesInBox(*mins, *maxs, &c, 0);
	return c.m_nCount;
}

// The fork's IVRenderView, for lifted_render_view.cpp
IVRenderView *LiftedRenderView_Fork()
{
	static IVRenderView *s_pRenderView;
	if (!s_pRenderView && g_AppSystemFactory)
		s_pRenderView = (IVRenderView *)g_AppSystemFactory(VENGINE_RENDERVIEW_INTERFACE_VERSION, NULL);
	return s_pRenderView;
}
int LiftedClient_UseClasses(int guestHead, int guestStd);

void LiftedClient_Bind()
{
	static void *natives[40];
	natives[0] = vgui::surface();
	natives[1] = vgui::ipanel();
	natives[2] = vgui::ivgui();
	natives[3] = vgui::input();
	natives[4] = vgui::system();
	natives[5] = vgui::scheme();
	natives[6] = (void *)LiftedClient_MakePanel;
	natives[7] = (void *)LiftedClient_SchemeColor;
	natives[8] = (void *)LiftedClient_SetColor;
	natives[9] = (void *)LiftedClient_SetTextColor;
	natives[10] = (IBaseFileSystem *)g_pFileSystem;
	natives[11] = materials;
	natives[12] = (void *)LiftedClient_EnginePanel;
	natives[13] = (void *)LiftedClient_KVNode;
	natives[14] = (void *)LiftedClient_KVInfo;
	natives[15] = (void *)LiftedClient_KVDelete;
	natives[16] = (void *)LiftedClient_KVClear;
	natives[17] = (void *)LiftedClient_Localize;
	natives[18] = (void *)LiftedClient_LocalizeFormat;
	natives[19] = engineClient;
	natives[20] = (void *)LiftedClient_UseGameUI;
	natives[22] = (void *)LiftedClient_IsGuestPanel;
	natives[23] = (void *)LiftedClient_EngineUIState;
	natives[24] = (void *)LiftedClient_EnableFrames;
	natives[25] = (void *)LiftedServer_CvarString;
	natives[26] = g_pVEngineServer; // lifted server.so's VEngineServer022, through the generated IVEngineServer wrappers
	natives[27] = (void *)LiftedServer_Interface;
	natives[28] = (void *)LiftedServer_ModelKeyValue;
	natives[29] = (void *)LiftedServer_Trace;
	natives[30] = (void *)LiftedServer_EdictOf; // lifted_server.cpp
	natives[31] = (void *)LiftedServer_UseClasses;
	natives[32] = (void *)LiftedClient_UseClasses; // lifted_client_classes.cpp
	natives[33] = (void *)LiftedServer_SyncEdicts; // lifted_server.cpp
	natives[34] = (void *)LiftedRenderView; // lifted_render_view.cpp
	natives[35] = (void *)LiftedRenderView_List;
	natives[36] = (void *)LiftedClient_Spatial;
	natives[37] = (void *)LiftedStudioRender; // lifted_model_render.cpp
	natives[38] = (void *)LiftedModelRender;
	natives[39] = (void *)LiftedShadowMgr; // lifted_shadow_mgr.cpp
	natives[21] = (void *)sizeof(MeshDesc_t); // same layout as Portal 2's, except IndexDesc_t::m_nIndexSize: one byte here, four there
	lifted_client_js_bind(g_LiftedWrappers, ARRAYSIZE(g_LiftedWrappers), natives);
}
#endif

// Lifted server.so asks the engine's ICvar for the engine's own variables (sv_cheats and others in DLLInit). The page mirrors each one as a guest
// ConVar and reads its value here, through native 25. Returns NULL if the fork has no such variable; *flags gets its flags.
static const char *LiftedServer_CvarString(const char *name, int *flags)
{
	ConVar *var = g_pCVar ? g_pCVar->FindVar(name) : NULL;
	if (!var)
		return NULL;
	*flags = 0;
	for (int bit = 0; bit < 31; bit++)
		if (var->IsFlagSet(1 << bit))
			*flags |= 1 << bit;
	return var->GetString();
}

EM_JS(void, lifted_server_js_level, (const char *map, const char *entities, const char *oldLevel, const char *landmark, int loadGame, int background), {
	if (Module.p2move && Module.p2move.serverLevel) Module.p2move.serverLevel(map, entities, oldLevel, landmark, loadGame, background);
});

// The engine's LevelInit, passed on to the lifted server when the page has started it (?server). The strings stay the engine's.
void LiftedServer_LevelInit(const char *map, const char *entities, const char *oldLevel, const char *landmark, bool loadGame, bool background)
{
	lifted_server_js_level(map, entities, oldLevel, landmark, loadGame, background);
}

EM_JS(void, lifted_server_js_activate, (int clientMax), { if (Module.p2move && Module.p2move.serverActivate) Module.p2move.serverActivate(clientMax); });
EM_JS(void, lifted_server_js_frame, (int simulating, float realtime, int framecount, float curtime, float frametime, int tickcount, float interval), {
	if (Module.p2move && Module.p2move.serverFrame) Module.p2move.serverFrame(simulating, realtime, framecount, curtime, frametime, tickcount, interval);
});

// The engine's ServerActivate and GameFrame, passed on to the lifted server once its LevelInit has succeeded (the page checks)
void LiftedServer_Activate(int clientMax) { lifted_server_js_activate(clientMax); }
// The engine's LevelShutdown, before it frees the level's models: the lifted server deletes its entities and its physics environment there.
// Without it the old level's physics objects lived on over freed collision models, and the next level hung in the collision solver.
EM_JS(void, lifted_server_js_shutdown, (void), { if (Module.p2move && Module.p2move.serverShutdown) Module.p2move.serverShutdown(); });
void LiftedServer_DropMirrors(); // lifted_server.cpp
void LiftedServer_LevelShutdown()
{
	lifted_server_js_shutdown();
	LiftedServer_DropMirrors();
}
void LiftedServer_GameFrame(bool simulating, float realtime, int framecount, float curtime, float frametime, int tickcount, float interval)
{
	lifted_server_js_frame(simulating, realtime, framecount, curtime, frametime, tickcount, interval);
}
