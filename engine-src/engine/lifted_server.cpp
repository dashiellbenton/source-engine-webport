// Portal 2's lifted server.so as the engine's game DLL, behind -liftedserver (the page passes it with ?server). The fork's own server.so is
// still loaded at startup, so its server classes, user messages, send proxies and network string tables keep the engine's networking set
// up; everything that would run the fork's game is muted. The lifted server's level, frames and edicts are driven from the page
// (webtest/server_move.js) through the hooks in sv_plugin.cpp, and the engine's client calls go to the lifted server here.
#include <emscripten.h>
#include "eiface.h"
#include "vengineserver_impl.h"
#include "tier1/convar.h"
#include "tier0/icommandline.h"
#include "tier1/bitbuf.h"
#include "dt_send.h"
#include "server_class.h"
#include "sv_main.h"
#include "server.h"
#include "tier1/checksum_md5.h"
#include "vphysics_interface.h"
#include "scenefilecache/ISceneFileCache.h"
#include "engine/IEngineSound.h"
#include "tier1/utlmap.h"
#include <unordered_map>
#include "tier0/memdbgon.h"

// ---- Physics callbacks into the lifted server ----
// The fork's vphysics calls an IMotionEvent each simulation step (CGrabController holding a cube, CPhysicsShadowController
// users and other motion controllers). The guest's handler is an x86 object, so the page hands vphysics one of these instead, which
// calls the guest's Simulate (its slot 0) through server_move.js. Made once per guest handler and never freed: few exist.
// side: 0 the lifted server, 1 the lifted client (Module.p2physicsBridge in server_move.js).
EM_JS(int, lifted_server_js_motion, (int side, int guest, int controller, int object, float dt, int linear, int angular), {
	return Module.p2phys[side].motion(guest, controller, object, dt, linear, angular);
});
class CLiftedMotionEvent : public IMotionEvent
{
public:
	int m_Side, m_Guest;
	simresult_e Simulate(IPhysicsMotionController *pController, IPhysicsObject *pObject, float deltaTime, Vector &linear, AngularImpulse &angular)
	{
		return (simresult_e)lifted_server_js_motion(m_Side, m_Guest, (int)pController, (int)pObject, deltaTime, (int)&linear, (int)&angular);
	}
};
// ---- Scenes for the lifted server ----
// Portal 2's server asks for SceneFileCache002 (choreographed scenes: the announcer and the map events chained on their completion).
// The engine loads that app system only for a game DLL that lists it, which the lifted one can't, so it's loaded here on first use and
// answered for the page's SceneFileCache002 (server_move.js): op 0 GetSceneBufferSize(name), 1 GetSceneData(name, buf, size),
// 2 GetSceneCachedData(name, data), 3 GetSceneCachedSound(scene, sound), 4 GetSceneString(id), 5 Reload.
extern CreateInterfaceFn g_AppSystemFactory;
extern "C" EMSCRIPTEN_KEEPALIVE int LiftedServer_SceneCache(int op, int a, int b, int c)
{
	static ISceneFileCache *s_pCache;
	static bool s_bTried;
	if (!s_bTried)
	{
		s_bTried = true;
		CSysModule *pModule = Sys_LoadModule("scenefilecache" DLL_EXT_STRING);
		CreateInterfaceFn factory = pModule ? Sys_GetFactory(pModule) : NULL;
		ISceneFileCache *pCache = factory ? (ISceneFileCache *)factory(SCENE_FILE_CACHE_INTERFACE_VERSION, NULL) : NULL;
		if (pCache && pCache->Connect(g_AppSystemFactory) && pCache->Init() == INIT_OK)
			s_pCache = pCache;
		else
			Warning("Lifted server: no scene file cache (scenefilecache%s)\n", DLL_EXT_STRING);
	}
	if (!s_pCache)
		return op == 3 ? -1 : 0;
	switch (op)
	{
	case 0: return (int)s_pCache->GetSceneBufferSize((const char *)a);
	case 1: return s_pCache->GetSceneData((const char *)a, (byte *)b, (size_t)c);
	case 2: return s_pCache->GetSceneCachedData((const char *)a, (SceneCachedData_t *)b);
	case 3: return s_pCache->GetSceneCachedSound(a, b);
	case 4: return (int)s_pCache->GetSceneString((short)a);
	case 5: s_pCache->Reload(); return 0;
	}
	return 0;
}

// The game's IPhysicsCollisionSolver (CCollisionSolver: which pairs collide, which penetrations to solve, when to freeze), the same
// way: SetCollisionSolver had been dropped, so vphysics treated every pair as colliding and kept resolving penetrations between doors,
// brushes and bone followers that the game filters out, about a third of each frame. Slots 0-4 in the header's order.
EM_JS(int, lifted_server_js_solver, (int side, int guest, int slot, int a, int b, int c, int d, float e), {
	return Module.p2phys[side].solver(guest, slot, a, b, c, d, e);
});
class CLiftedCollisionSolver : public IPhysicsCollisionSolver
{
public:
	int m_Side, m_Guest;
	int ShouldCollide(IPhysicsObject *pObj0, IPhysicsObject *pObj1, void *pGameData0, void *pGameData1)
	{
		return lifted_server_js_solver(m_Side, m_Guest, 0, (int)pObj0, (int)pObj1, (int)pGameData0, (int)pGameData1, 0);
	}
	int ShouldSolvePenetration(IPhysicsObject *pObj0, IPhysicsObject *pObj1, void *pGameData0, void *pGameData1, float dt)
	{
		return lifted_server_js_solver(m_Side, m_Guest, 1, (int)pObj0, (int)pObj1, (int)pGameData0, (int)pGameData1, dt);
	}
	bool ShouldFreezeObject(IPhysicsObject *pObject) { return lifted_server_js_solver(m_Side, m_Guest, 2, (int)pObject, 0, 0, 0, 0) & 0xff; }
	int AdditionalCollisionChecksThisTick(int currentChecksDone) { return lifted_server_js_solver(m_Side, m_Guest, 3, currentChecksDone, 0, 0, 0, 0); }
	bool ShouldFreezeContacts(IPhysicsObject **pObjectList, int objectCount)
	{
		return lifted_server_js_solver(m_Side, m_Guest, 4, (int)pObjectList, objectCount, 0, 0, 0) & 0xff;
	}
};
// One stand-in per side and guest handler, made on first use and never freed: few exist
template <class T> static T *LiftedPhysicsHandler(int side, int guest)
{
	static std::unordered_map<int, T *> s_Handlers[2];
	if (!guest)
		return NULL;
	T *&h = s_Handlers[side][guest];
	if (!h)
	{
		h = new T;
		h->m_Side = side;
		h->m_Guest = guest;
	}
	return h;
}
extern "C" EMSCRIPTEN_KEEPALIVE IPhysicsCollisionSolver *LiftedServer_CollisionSolver(int guest) { return LiftedPhysicsHandler<CLiftedCollisionSolver>(0, guest); }
extern "C" EMSCRIPTEN_KEEPALIVE IPhysicsCollisionSolver *LiftedClient_CollisionSolver(int guest) { return LiftedPhysicsHandler<CLiftedCollisionSolver>(1, guest); }

// The game's IPhysicsCollisionEvent (CPortal_CollisionEvent), the same way: SetCollisionEventHandler had been dropped, so no
// vphysics trigger ever told its entity that something entered (excursion funnels let the player fall through) and no impact or friction
// event reached the game. Slots 0-9 in the header's order, which Portal 2's vtable keeps (slot 8, ObjectEnterTrigger, calls the
// trigger entity's StartTouch). Events carrying an IPhysicsCollisionData pass it as a native pointer: the page answers the guest's
// calls on it through LiftedServer_CollisionData.
EM_JS(int, lifted_server_js_collision, (int side, int guest, int slot, int a, int b, int c, int d, float e, int f), {
	return Module.p2phys[side].collision(guest, slot, a, b, c, d, e);
});
class CLiftedCollisionEvent : public IPhysicsCollisionEvent
{
public:
	int m_Side, m_Guest;
	void PreCollision(vcollisionevent_t *pEvent) { lifted_server_js_collision(m_Side, m_Guest, 0, (int)pEvent, 0, 0, 0, 0, 0); }
	void PostCollision(vcollisionevent_t *pEvent) { lifted_server_js_collision(m_Side, m_Guest, 1, (int)pEvent, 0, 0, 0, 0, 0); }
	void Friction(IPhysicsObject *pObject, float energy, int surfaceProps, int surfacePropsHit, IPhysicsCollisionData *pData)
	{
		lifted_server_js_collision(m_Side, m_Guest, 2, (int)pObject, surfaceProps, surfacePropsHit, (int)pData, energy, 0);
	}
	void StartTouch(IPhysicsObject *p1, IPhysicsObject *p2, IPhysicsCollisionData *pData) { lifted_server_js_collision(m_Side, m_Guest, 3, (int)p1, (int)p2, (int)pData, 0, 0, 0); }
	void EndTouch(IPhysicsObject *p1, IPhysicsObject *p2, IPhysicsCollisionData *pData) { lifted_server_js_collision(m_Side, m_Guest, 4, (int)p1, (int)p2, (int)pData, 0, 0, 0); }
	void FluidStartTouch(IPhysicsObject *pObject, IPhysicsFluidController *pFluid) { lifted_server_js_collision(m_Side, m_Guest, 5, (int)pObject, (int)pFluid, 0, 0, 0, 0); }
	void FluidEndTouch(IPhysicsObject *pObject, IPhysicsFluidController *pFluid) { lifted_server_js_collision(m_Side, m_Guest, 6, (int)pObject, (int)pFluid, 0, 0, 0, 0); }
	void PostSimulationFrame() { lifted_server_js_collision(m_Side, m_Guest, 7, 0, 0, 0, 0, 0, 0); }
	void ObjectEnterTrigger(IPhysicsObject *pTrigger, IPhysicsObject *pObject) { lifted_server_js_collision(m_Side, m_Guest, 8, (int)pTrigger, (int)pObject, 0, 0, 0, 0); }
	void ObjectLeaveTrigger(IPhysicsObject *pTrigger, IPhysicsObject *pObject) { lifted_server_js_collision(m_Side, m_Guest, 9, (int)pTrigger, (int)pObject, 0, 0, 0, 0); }
};
extern "C" EMSCRIPTEN_KEEPALIVE IPhysicsCollisionEvent *LiftedServer_CollisionEvent(int guest) { return LiftedPhysicsHandler<CLiftedCollisionEvent>(0, guest); }
extern "C" EMSCRIPTEN_KEEPALIVE IPhysicsCollisionEvent *LiftedClient_CollisionEvent(int guest) { return LiftedPhysicsHandler<CLiftedCollisionEvent>(1, guest); }
// IPhysicsCollisionData for the page: which 0 surface normal, 1 contact point, 2 contact speed
extern "C" EMSCRIPTEN_KEEPALIVE void LiftedServer_CollisionData(IPhysicsCollisionData *pData, int which, Vector *pOut)
{
	if (!pData)
	{
		pOut->Init();
		return;
	}
	if (which == 0)
		pData->GetSurfaceNormal(*pOut);
	else if (which == 1)
		pData->GetContactPoint(*pOut);
	else
		pData->GetContactSpeed(*pOut);
}

extern "C" EMSCRIPTEN_KEEPALIVE IMotionEvent *LiftedServer_MotionEvent(int guest) { return LiftedPhysicsHandler<CLiftedMotionEvent>(0, guest); }
extern "C" EMSCRIPTEN_KEEPALIVE IMotionEvent *LiftedClient_MotionEvent(int guest) { return LiftedPhysicsHandler<CLiftedMotionEvent>(1, guest); }

// The page's ServerGameClients004 call: slot is the fork's IServerGameClients slot, edicts cross as indices (-1 for none).
// Returns a double so ProcessUsercmds' float comes back.
EM_JS(double, lifted_server_js_clients, (int slot, int a, int b, int c, int d, int e, int f, int g), {
	return Module.p2move && Module.p2move.serverClients ? Module.p2move.serverClients(slot, a, b, c, d, e, f, g) : 0;
});

// The lifted server's CreateNetworkStringTables, from the engine's SV_CreateNetworkStringTables; 0 when the page couldn't run it
EM_JS(int, lifted_server_js_msginfo, (int type, int name, int maxlen, int size), { return Module.p2move.userMessageInfo(type, name, maxlen, size); });
EM_JS(int, lifted_server_js_tables, (void), { return Module.p2move && Module.p2move.serverTables ? Module.p2move.serverTables() : 0; });

static int EdictIndex(const edict_t *e) { return e ? g_pVEngineServer->IndexOfEdict(e) : -1; }

// The fork's server for what keeps the engine's networking set up; the game itself is the lifted one
class CLiftedServerGameDLL : public IServerGameDLL
{
public:
	IServerGameDLL *m_pFork;
	ServerClass *m_pClasses = NULL; // the lifted server's classes in the fork's layout, once LiftedServer_UseClasses has made them

	bool DLLInit(CreateInterfaceFn engineFactory, CreateInterfaceFn physicsFactory, CreateInterfaceFn fileSystemFactory, CGlobalVars *pGlobals) { return m_pFork->DLLInit(engineFactory, physicsFactory, fileSystemFactory, pGlobals); }
	bool ReplayInit(CreateInterfaceFn fnReplayFactory) { return m_pFork->ReplayInit(fnReplayFactory); }
	bool GameInit(void) { return m_pFork->GameInit(); }
	// The lifted server's level, activation and frames come through the hooks in sv_plugin.cpp
	bool LevelInit(char const *, char const *, char const *, char const *, bool, bool) { return true; }
	void ServerActivate(edict_t *, int, int) {}
	void GameFrame(bool) {}
	void PreClientUpdate(bool) {}
	void LevelShutdown(void) {}
	void GameShutdown(void) { m_pFork->GameShutdown(); }
	void DLLShutdown(void) { m_pFork->DLLShutdown(); }
	// Portal 2 runs at 60 ticks a second (its DEFAULT_TICK_INTERVAL); the fork's game DLL answered 0.015 (66.7), so every timer and
	// physics step ran on a different clock than the desktop game, and recorded inputs couldn't be replayed tick for tick
	float GetTickInterval(void) const { return 1.0f / 60.0f; }
	ServerClass *GetAllServerClasses(void) { return m_pClasses ? m_pClasses : m_pFork->GetAllServerClasses(); }
	const char *GetGameDescription(void) { return "Portal 2"; }
	// The lifted server makes its own tables in the engine's container (VguiScreen, GameRulesCreation, Scenes and the rest the client looks up),
	// inside the engine's creation window; the fork's game tables only if the page can't run the lifted server
	void CreateNetworkStringTables(void)
	{
		if (!lifted_server_js_tables())
			m_pFork->CreateNetworkStringTables();
	}
	CSaveRestoreData *SaveInit(int size) { return m_pFork->SaveInit(size); }
	void SaveWriteFields(CSaveRestoreData *a, const char *b, void *c, datamap_t *d, typedescription_t *e, int f) { m_pFork->SaveWriteFields(a, b, c, d, e, f); }
	void SaveReadFields(CSaveRestoreData *a, const char *b, void *c, datamap_t *d, typedescription_t *e, int f) { m_pFork->SaveReadFields(a, b, c, d, e, f); }
	void SaveGlobalState(CSaveRestoreData *a) { m_pFork->SaveGlobalState(a); }
	void RestoreGlobalState(CSaveRestoreData *a) { m_pFork->RestoreGlobalState(a); }
	void PreSave(CSaveRestoreData *a) { m_pFork->PreSave(a); }
	void Save(CSaveRestoreData *a) { m_pFork->Save(a); }
	void GetSaveComment(char *comment, int maxlength, float flMinutes, float flSeconds, bool bNoTime) { m_pFork->GetSaveComment(comment, maxlength, flMinutes, flSeconds, bNoTime); }
	void WriteSaveHeaders(CSaveRestoreData *a) { m_pFork->WriteSaveHeaders(a); }
	void ReadRestoreHeaders(CSaveRestoreData *a) { m_pFork->ReadRestoreHeaders(a); }
	void Restore(CSaveRestoreData *a, bool b) { m_pFork->Restore(a, b); }
	bool IsRestoring() { return m_pFork->IsRestoring(); }
	int CreateEntityTransitionList(CSaveRestoreData *a, int b) { return m_pFork->CreateEntityTransitionList(a, b); }
	void BuildAdjacentMapList(void) { m_pFork->BuildAdjacentMapList(); }
	// The user message list is the lifted server's (its numbers are what goes on the wire and what the lifted client dispatches by)
	bool GetUserMessageInfo(int msg_type, char *name, int maxnamelength, int &size) { return lifted_server_js_msginfo(msg_type, (int)name, maxnamelength, (int)&size) != 0; }
	CStandardSendProxies *GetStandardSendProxies() { return m_pFork->GetStandardSendProxies(); }
	void PostInit() { m_pFork->PostInit(); }
	void Think(bool) {}
	void PreSaveGameLoaded(char const *pSaveName, bool bCurrentlyInGame) { m_pFork->PreSaveGameLoaded(pSaveName, bCurrentlyInGame); }
	bool ShouldHideServer(void) { return m_pFork->ShouldHideServer(); }
	void InvalidateMdlCache() { m_pFork->InvalidateMdlCache(); }
	void OnQueryCvarValueFinished(QueryCvarCookie_t a, edict_t *b, EQueryCvarValueStatus c, const char *d, const char *e) {}
	void GameServerSteamAPIActivated(void) { m_pFork->GameServerSteamAPIActivated(); }
	void GameServerSteamAPIShutdown(void) { m_pFork->GameServerSteamAPIShutdown(); }
	void SetServerHibernation(bool b) { m_pFork->SetServerHibernation(b); }
	IServerGCLobby *GetServerGCLobby() { return m_pFork->GetServerGCLobby(); }
	const char *GetServerBrowserMapOverride() { return m_pFork->GetServerBrowserMapOverride(); }
	const char *GetServerBrowserGameData() { return m_pFork->GetServerBrowserGameData(); }
	void Status(void (*print)(const char *fmt, ...)) { m_pFork->Status(print); }
	void PrepareLevelResources(char *pszMapName, size_t nMapNameSize, char *pszMapFile, size_t nMapFileSize) { m_pFork->PrepareLevelResources(pszMapName, nMapNameSize, pszMapFile, nMapFileSize); }
	ePrepareLevelResourcesResult AsyncPrepareLevelResources(char *pszMapName, size_t nMapNameSize, char *pszMapFile, size_t nMapFileSize, float *flProgress) { return m_pFork->AsyncPrepareLevelResources(pszMapName, nMapNameSize, pszMapFile, nMapFileSize, flProgress); }
	eCanProvideLevelResult CanProvideLevel(char *pMapName, int nMapNameMax) { return m_pFork->CanProvideLevel(pMapName, nMapNameMax); }
	bool IsManualMapChangeOkay(const char **pszReason) { return m_pFork->IsManualMapChangeOkay(pszReason); }
};

// The fork's game owns no entities now (its level never starts), so touching and transmit questions have nothing to act on here: the
// lifted server's touches are marked in the page.
class CLiftedServerGameEnts : public IServerGameEnts
{
public:
	void SetDebugEdictBase(edict_t *) {}
	void MarkEntitiesAsTouching(edict_t *, edict_t *) {}
	void FreeContainingEntity(edict_t *) {}
	edict_t *BaseEntityToEdict(CBaseEntity *) { return NULL; }
	CBaseEntity *EdictToBaseEntity(edict_t *) { return NULL; }
	void CheckTransmit(CCheckTransmitInfo *pInfo, const unsigned short *pEdictIndices, int nEdicts);
};

// The engine's client calls, to the lifted server's ServerGameClients004 in the page. Edicts cross as indices; CCommand, bf_read and the
// out parameters are passed as they are (same memory). The page maps the fork's slots to Portal 2's.
class CLiftedServerGameClients : public IServerGameClients
{
public:
	int Call(int slot, int a = 0, int b = 0, int c = 0, int d = 0, int e = 0, int f = 0, int g = 0) { return (int)lifted_server_js_clients(slot, a, b, c, d, e, f, g); }
	void GetPlayerLimits(int &minplayers, int &maxplayers, int &defaultMaxPlayers) const { lifted_server_js_clients(0, (int)&minplayers, (int)&maxplayers, (int)&defaultMaxPlayers, 0, 0, 0, 0); }
	bool ClientConnect(edict_t *pEntity, const char *pszName, const char *pszAddress, char *reject, int maxrejectlen) { return Call(1, EdictIndex(pEntity), (int)pszName, (int)pszAddress, (int)reject, maxrejectlen) != 0; }
	void ClientActive(edict_t *pEntity, bool bLoadGame) { Call(2, EdictIndex(pEntity), bLoadGame); }
	void ClientDisconnect(edict_t *pEntity) { Call(3, EdictIndex(pEntity)); }
	void ClientPutInServer(edict_t *pEntity, char const *playername) { Call(4, EdictIndex(pEntity), (int)playername); }
	void ClientCommand(edict_t *pEntity, const CCommand &args) { Call(5, EdictIndex(pEntity), (int)&args); }
	void SetCommandClient(int index) { Call(6, index); }
	void ClientSettingsChanged(edict_t *pEdict) { Call(7, EdictIndex(pEdict)); }
	void ClientSetupVisibility(edict_t *pViewEntity, edict_t *pClient, unsigned char *pvs, int pvssize) { Call(8, EdictIndex(pViewEntity), EdictIndex(pClient), (int)pvs, pvssize); }
	// The fork's client writes usercmds in the stock format (its build has no HL2_DLL ground-contact field). Portal 2's ReadUsercmd reads
	// more optional fields after mousedy (CUserCmd 0x3e, 0x42, 0x44 and on), so it can't read them: the engine decodes them here and the
	// page (server_move.js) builds Portal 2 CUserCmds and calls the player's own ProcessUsercmds (CBasePlayer vtable slot 453), as
	// Portal 2's CServerGameClients::ProcessUsercmds does after decoding. sv_client.cpp then skips to the message's end.
	struct DecodedCmd
	{
		int command_number, tick_count;
		float viewangles[3], forwardmove, sidemove, upmove;
		int buttons, impulse, weaponselect, weaponsubtype, random_seed;
		short mousedx, mousedy;
	};
	static void ReadForkUsercmd(bf_read *buf, DecodedCmd *move, const DecodedCmd *from)
	{
		*move = *from;
		move->command_number = buf->ReadOneBit() ? buf->ReadUBitLong(32) : from->command_number + 1;
		move->tick_count = buf->ReadOneBit() ? buf->ReadUBitLong(32) : from->tick_count + 1;
		for (int i = 0; i < 3; i++)
			if (buf->ReadOneBit())
				move->viewangles[i] = buf->ReadFloat();
		if (buf->ReadOneBit()) move->forwardmove = buf->ReadFloat();
		if (buf->ReadOneBit()) move->sidemove = buf->ReadFloat();
		if (buf->ReadOneBit()) move->upmove = buf->ReadFloat();
		if (buf->ReadOneBit()) move->buttons = buf->ReadUBitLong(32);
		if (buf->ReadOneBit()) move->impulse = buf->ReadUBitLong(8);
		if (buf->ReadOneBit())
		{
			move->weaponselect = buf->ReadUBitLong(MAX_EDICT_BITS);
			if (buf->ReadOneBit())
				move->weaponsubtype = buf->ReadUBitLong(6); // WEAPON_SUBTYPE_BITS
		}
		move->random_seed = MD5_PseudoRandom(move->command_number) & 0x7fffffff;
		if (buf->ReadOneBit()) move->mousedx = buf->ReadShort();
		if (buf->ReadOneBit()) move->mousedy = buf->ReadShort();
		// The fork's client is built for HL2 (HL2_CLIENT_DLL), whose WriteUsercmd ends with the entity ground contact list: a bit, and
		// when set a count and per entry an entity index and two coords. Left unread, every later command in the packet was read one bit
		// off: view angles landed in forwardmove, so turning the mouse walked the player and walls made it jitter.
		if (buf->ReadOneBit())
		{
			int n = buf->ReadShort();
			for (int i = 0; i < n; i++)
			{
				buf->ReadUBitLong(MAX_EDICT_BITS);
				buf->ReadBitCoord();
				buf->ReadBitCoord();
			}
		}
	}
	float ProcessUsercmds(edict_t *player, bf_read *buf, int numcmds, int totalcmds, int dropped_packets, bool ignore, bool paused)
	{
		// Newest first, each against the one after it, from a zeroed command (as CServerGameClients::ProcessUsercmds)
		static DecodedCmd cmds[64];
		totalcmds = clamp(totalcmds, 0, 62);
		DecodedCmd nullcmd;
		memset(&nullcmd, 0, sizeof(nullcmd));
		const DecodedCmd *from = &nullcmd;
		for (int i = totalcmds - 1; i >= 0; i--)
		{
			ReadForkUsercmd(buf, &cmds[i], from);
			from = &cmds[i];
		}
		COMPILE_TIME_ASSERT(sizeof(DecodedCmd) == 56);
		return (float)lifted_server_js_clients(9, EdictIndex(player), (int)cmds, clamp(numcmds, 0, totalcmds), totalcmds, dropped_packets, ignore, paused);
	}
	void PostClientMessagesSent_DEPRECIATED(void) {}
	// Portal 2's CPlayerState has the fork's fields at the fork's offsets (vtable, deadflag 4, v_angle 8, netname 20, fixangle 24,
	// anglechange 28, hltv 40, frags 44; its added replay flag sits in hltv's padding), so the engine uses the game's own. With NULL the
	// engine never sent a fixangle: the server kept ignoring the client's view angles after the intro camera snapped them (aiming, use
	// and portals went where the camera had left the player looking) and the client's view never took the snap.
	CPlayerState *GetPlayerState(edict_t *player) { return (CPlayerState *)Call(11, EdictIndex(player)); }
	void ClientEarPosition(edict_t *pEntity, Vector *pEarOrigin) { Call(12, EdictIndex(pEntity), (int)pEarOrigin); }
	int GetReplayDelay(edict_t *player, int &entity) { return Call(13, EdictIndex(player), (int)&entity); }
	void GetBugReportInfo(char *buf, int buflen) { if (buflen) buf[0] = 0; }
	void NetworkIDValidated(const char *pszUserName, const char *pszNetworkID) { Call(15, (int)pszUserName, (int)pszNetworkID); }
	void ClientCommandKeyValues(edict_t *, KeyValues *) {} // KeyValues would need a guest copy
	void ClientSpawned(edict_t *) {}
};

static CLiftedServerGameDLL s_LiftedGameDLL;
static CLiftedServerGameEnts s_LiftedGameEnts;
static CLiftedServerGameClients s_LiftedGameClients;
static bool s_bTakeover = false;

extern IServerGameDLL *serverGameDLL;
extern IServerGameEnts *serverGameEnts;
extern IServerGameClients *serverGameClients;

// After the fork's server.so is loaded: the engine's three game interfaces become these, with the fork's game DLL kept underneath
void LiftedServer_TakeOver()
{
	if (!serverGameDLL || !CommandLine()->FindParm("-liftedserver"))
		return;
	s_LiftedGameDLL.m_pFork = serverGameDLL;
	serverGameDLL = &s_LiftedGameDLL;
	serverGameEnts = &s_LiftedGameEnts;
	serverGameClients = &s_LiftedGameClients;
	s_bTakeover = true;
	Msg("Lifted server takes over the game DLL (-liftedserver)\n");
}

bool LiftedServer_IsTakeover() { return s_bTakeover; }

// Native 30: the fork's edict for an index, for page edicts handed to the fork's IVEngineServer
edict_t *LiftedServer_EdictOf(int index) { return index >= 0 ? g_pVEngineServer->PEntityOfEntIndex(index) : NULL; }

// ---- The lifted server's classes in the fork's layout (native 31) ----
// Portal 2's SendProp (GCC, from the lifted server's own tables): vptr 0, m_pMatchingRecvProp 4, m_Type 8, m_nBits 12, m_fLowValue 16,
// m_fHighValue 20, m_pArrayProp 24, m_ArrayLengthProxy 28, m_nElements 32, m_ElementStride 36, m_pExcludeDTName 40,
// m_pParentArrayPropName 44, m_pVarName 48, m_fHighLowMul 52, m_priority 56 (a byte the fork lacks), m_Flags 60, m_ProxyFn 64,
// m_DataTableProxyFn 68, m_pDataTable 72, m_Offset 76 (networkvar flags above bit 20), m_pExtraData 80; 84 bytes. SendTable: m_pProps 0,
// m_nProps 4, m_pNetTableName 8. ServerClass: m_pNetworkName 0, m_pTable 4, m_pNext 8.
enum { GPROP_SIZE = 84, GOFFSET_MASK = (1 << 20) - 1 };
static inline int G32(int a, int o) { return *(int *)(a + o); }
static inline float GF(int a, int o) { return *(float *)(a + o); }

// Portal 2's SPROP_ bits to the fork's: 0-9 match; vector elem 10 -> 11, collapsible 11 -> 12, coord MP 12-14 -> 13-15, changes often
// 18 -> 10, encoded against tickcount 19 -> 16. Portal 2's cell coords (15-17) have no fork encoder and are sent unscaled; the client's
// tables get the same rule, so both ends of the engine agree.
static int ForkFlags(int f)
{
	int r = f & 0x3ff;
	if (f & (1 << 10)) r |= 1 << 11;
	if (f & (1 << 11)) r |= 1 << 12;
	if (f & (1 << 12)) r |= 1 << 13;
	if (f & (1 << 13)) r |= 1 << 14;
	if (f & (1 << 14)) r |= 1 << 15;
	if (f & (7 << 15)) r |= SPROP_NOSCALE;
	if (f & (1 << 18)) r |= 1 << 10;
	if (f & (1 << 19)) r |= 1 << 16;
	return r;
}
int LiftedForkFlags(int f) { return ForkFlags(f); } // the client's receive tables, lifted_client_classes.cpp

// The guest functions behind a native prop: the page calls them with the guest's own prop (proxies read it)
struct GuestProps { int prop, varFn, tableFn, lenFn; };
static std::unordered_map<const void *, GuestProps> s_GuestOf;
EM_JS(int, lifted_server_js_proxy, (int fn, int a, int b, int c, int d, int e, int f), { return Module.p2move.serverProxy(fn, a, b, c, d, e, f); });

static void GuestVarProxy(const SendProp *pProp, const void *pStructBase, const void *pData, DVariant *pOut, int iElement, int objectID)
{
	const GuestProps &g = s_GuestOf[pProp];
	lifted_server_js_proxy(g.varFn, g.prop, (int)pStructBase, (int)pData, (int)pOut, iElement, objectID);
}
static void *GuestTableProxy(const SendProp *pProp, const void *pStructBase, const void *pData, CSendProxyRecipients *pRecipients, int objectID)
{
	const GuestProps &g = s_GuestOf[pProp];
	return (void *)lifted_server_js_proxy(g.tableFn, g.prop, (int)pStructBase, (int)pData, (int)pRecipients, objectID, 0);
}
// Array length proxies get no prop: the guest function per native array prop, found through g_pLiftedLengthProp
static std::unordered_map<int, int> s_LenFnOfThunk;
static int GuestArrayLength(const void *pStruct, int objectID);

static std::unordered_map<int, SendTable *> s_TableOf;
static std::unordered_map<int, ServerClass *> s_ClassOf; // guest ServerClass -> converted, for the networkables below
static std::unordered_map<int, SendProp *> s_PropOf;
static int s_nProps, s_nTables;

static SendTable *ConvertTable(int gt)
{
	if (!gt)
		return NULL;
	auto it = s_TableOf.find(gt);
	if (it != s_TableOf.end())
		return it->second;
	int n = G32(gt, 4), gp = G32(gt, 0);
	SendProp *props = new SendProp[n ? n : 1];
	SendTable *t = new SendTable(props, n, (const char *)G32(gt, 8));
	s_TableOf[gt] = t;
	s_nTables++;
	for (int k = 0; k < n; k++)
		s_PropOf[gp + k * GPROP_SIZE] = &props[k];
	for (int k = 0; k < n; k++)
	{
		int g = gp + k * GPROP_SIZE;
		SendProp &p = props[k];
		p.m_Type = (SendPropType)G32(g, 8);
		p.m_nBits = G32(g, 12);
		p.m_fLowValue = GF(g, 16);
		p.m_fHighValue = GF(g, 20);
		p.m_nElements = G32(g, 32);
		p.m_ElementStride = G32(g, 36);
		p.m_pExcludeDTName = (const char *)G32(g, 40);
		p.m_pParentArrayPropName = (const char *)G32(g, 44);
		p.m_pVarName = (const char *)G32(g, 48);
		p.m_fHighLowMul = GF(g, 52);
		p.SetFlags(ForkFlags(G32(g, 60)));
		p.SetOffset(G32(g, 76) & GOFFSET_MASK);
		p.SetExtraData((const void *)G32(g, 80));
		GuestProps gps = { g, G32(g, 64), G32(g, 68), G32(g, 28) };
		s_GuestOf[&p] = gps;
		if (gps.varFn)
			p.SetProxyFn(GuestVarProxy);
		if (gps.tableFn)
			p.SetDataTableProxyFn(GuestTableProxy);
		if (G32(g, 72))
			p.SetDataTable(ConvertTable(G32(g, 72)));
		s_nProps++;
	}
	// Array props point at another prop of the same table (the element), which exists now
	for (int k = 0; k < n; k++)
	{
		int g = gp + k * GPROP_SIZE;
		if (G32(g, 24) && s_PropOf.count(G32(g, 24)))
			props[k].SetArrayProp(s_PropOf[G32(g, 24)]);
		if (G32(g, 28))
		{
			// All length proxies share one thunk, which finds the guest function from the prop Array_GetLength records
			props[k].SetArrayLengthProxy(GuestArrayLength);
			s_LenFnOfThunk[(int)&props[k]] = G32(g, 28);
		}
	}
	return t;
}

// The engine calls an array length proxy with only the struct; Array_GetLength (dt_encode.cpp) records the prop just before
const SendProp *g_pLiftedLengthProp;
static int GuestArrayLength(const void *pStruct, int objectID)
{
	auto it = s_LenFnOfThunk.find((int)g_pLiftedLengthProp);
	return it != s_LenFnOfThunk.end() ? lifted_server_js_proxy(it->second, (int)pStruct, objectID, 0, 0, 0, 0) : 0;
}

// Native 31: convert the lifted server's ServerClass list (guest head) and make it the engine's: the fork's send tables are released and
// the engine sets its own up again from these. Returns the number of classes.
int LiftedServer_UseClasses(int guestHead)
{
	if (!s_bTakeover || !guestHead)
		return 0;
	ServerClass *head = NULL, *tail = NULL;
	int count = 0;
	for (int g = guestHead; g; g = G32(g, 8))
	{
		ServerClass *c = (ServerClass *)calloc(1, sizeof(ServerClass)); // not the constructor: that would link it into the fork's own list
		c->m_pNetworkName = (const char *)G32(g, 0);
		c->m_pTable = ConvertTable(G32(g, 4));
		c->m_InstanceBaselineIndex = INVALID_STRING_INDEX;
		c->m_ClassID = 0;
		s_ClassOf[g] = c;
		if (tail) tail->m_pNext = c; else head = c;
		tail = c;
		count++;
	}
	SV_TermSendTables(s_LiftedGameDLL.m_pFork->GetAllServerClasses());
	s_LiftedGameDLL.m_pClasses = head;
	SV_InitSendTables(head);
	sv.LiftedAssignClassIds(); // already ran at spawn, on the fork's classes: the page converts these during the engine's LevelInit
	Msg("Lifted server classes: %d classes, %d tables, %d props\n", count, s_nTables, s_nProps);
	return count;
}

// ---- The lifted server's entities on the engine's edicts (native 33) ----
// The page keeps the lifted server's edicts in Portal 2's layout (int m_fStateFlags 0, int serial 4, m_pNetworkable 8, m_pUnk 12; same
// FL_EDICT_ values as the fork's). Each frame they are copied onto the engine's edicts of the same index: m_pUnk is the guest entity
// itself, because the encoder takes it as the struct base and the guest send proxies read it; m_pNetworkable is a native reverse proxy for
// the guest's IServerNetworkable (same slot order). FL_EDICT_FULL stays off, so the engine never reaches the guest's IServerEntity or
// ICollideable as native objects.
EM_JS(int, lifted_server_js_method, (int obj, int slot), { return Module.p2move.serverMethod(obj, slot); });

class CLiftedNetworkable : public IServerNetworkable
{
public:
	int m_Guest;
	edict_t *m_pEdict;
	ServerClass *m_pClass;
	PVSInfo_t *m_pPVS;

	IHandleEntity *GetEntityHandle() { return (IHandleEntity *)lifted_server_js_method(m_Guest, 0); }
	ServerClass *GetServerClass() { return m_pClass; }
	edict_t *GetEdict() const { return m_pEdict; }
	const char *GetClassName() const { return (const char *)lifted_server_js_method(m_Guest, 3); }
	void Release() {} // the lifted server frees its own entities
	int AreaNum() const { return lifted_server_js_method(m_Guest, 5); }
	CBaseNetworkable *GetBaseNetworkable() { return (CBaseNetworkable *)lifted_server_js_method(m_Guest, 6); }
	CBaseEntity *GetBaseEntity() { return (CBaseEntity *)lifted_server_js_method(m_Guest, 7); }
	PVSInfo_t *GetPVSInfo() { return m_pPVS; } // Portal 2's PVSInfo_t has the fork's layout and lives as long as the entity
};

static CLiftedNetworkable *s_pNetOf[MAX_EDICTS];

// m_pUnk is protected; SetEdict would ask the guest object for its networkable natively
struct LiftedEdictAccess : public edict_t
{
	using CBaseEdict::m_pUnk;
};
static IServerUnknown *&UnkOf(edict_t *e) { return static_cast<LiftedEdictAccess *>(e)->m_pUnk; }
static int s_nMirrored;

static void FreeMirror(int i)
{
	edict_t *e = &sv.edicts[i];
	e->m_pNetworkable = NULL;
	UnkOf(e) = NULL;
	e->m_fStateFlags = FL_EDICT_FREE;
	delete s_pNetOf[i];
	s_pNetOf[i] = NULL;
	s_nMirrored--;
}

// At the end of a level, after the lifted server's LevelShutdown deleted its entities: the mirrors go with them. The engine's edicts are
// only unhooked from the deleted guest objects, not marked free: the engine sets up its edicts for the next level itself, and freeing a
// kept mirror there later marked the new level's player edict free (PEntityOfEntIndex(1) was NULL in ClientActive).
void LiftedServer_DropMirrors()
{
	for (int i = 0; i < MAX_EDICTS; i++)
	{
		if (!s_pNetOf[i])
			continue;
		if (sv.edicts && i < sv.max_edicts && sv.edicts[i].m_pNetworkable == s_pNetOf[i])
		{
			sv.edicts[i].m_pNetworkable = NULL;
			UnkOf(&sv.edicts[i]) = NULL;
		}
		delete s_pNetOf[i];
		s_pNetOf[i] = NULL;
	}
	s_nMirrored = 0;
}

// Copies the page's edicts [0, count) onto the engine's. A guest change bit moves over (both cleared in the page) and asks the engine for a
// full compare, since change offsets are recorded in the page's accessors. Returns the number of mirrored entities.
int LiftedServer_SyncEdicts(int pageEdicts, int count)
{
	if (!s_bTakeover || !sv.edicts)
		return 0;
	if (count > sv.max_edicts)
		count = sv.max_edicts;
	for (int i = 0; i < count; i++)
	{
		int pe = pageEdicts + i * 16, flags = G32(pe, 0), net = G32(pe, 8), unk = G32(pe, 12);
		CLiftedNetworkable *n = s_pNetOf[i];
		if ((flags & FL_EDICT_FREE) || !net || !unk)
		{
			if (n)
				FreeMirror(i);
			continue;
		}
		edict_t *e = &sv.edicts[i];
		if (n && (n->m_Guest != net || (int)UnkOf(e) != unk))
		{
			FreeMirror(i);
			n = NULL;
		}
		if (!n)
		{
			auto it = s_ClassOf.find(lifted_server_js_method(net, 1));
			if (it == s_ClassOf.end())
				continue; // no network class: not a networked entity
			n = new CLiftedNetworkable;
			n->m_Guest = net;
			n->m_pEdict = e;
			n->m_pClass = it->second;
			n->m_pPVS = (PVSInfo_t *)lifted_server_js_method(net, 8);
			s_pNetOf[i] = n;
			s_nMirrored++;
			e->m_pNetworkable = n;
			UnkOf(e) = (IServerUnknown *)unk;
			flags |= FL_EDICT_CHANGED | FL_FULL_EDICT_CHANGED;
		}
		int keep = e->m_fStateFlags & (FL_EDICT_CHANGED | FL_FULL_EDICT_CHANGED);
		int bits = flags & ~(FL_EDICT_FREE | FL_EDICT_FULL);
		if (flags & FL_EDICT_CHANGED)
			bits |= FL_FULL_EDICT_CHANGED;
		e->m_fStateFlags = (unsigned short)(bits | keep);
		e->m_NetworkSerialNumber = (short)G32(pe, 4);
		// Both change bits go back to the game once they're the engine's: StateChanged returns early while FL_FULL_EDICT_CHANGED is set,
		// so leaving it on stopped all later change reports, and the engine saw an entity's moves only on its periodic full checks (about
		// once a second: the player's position and view reached the client that often, and the "ENTITY_CHANGE_NONE but ... changed" warnings).
		*(int *)pe = flags & ~(FL_EDICT_CHANGED | FL_FULL_EDICT_CHANGED);
	}
	if (count > sv.num_edicts)
		sv.num_edicts = count;
	return s_nMirrored;
}

// ---- User messages, entity messages and temp entities from the lifted server (LiftedServer_Message, by symbol) ----
// The game's IRecipientFilter is an x86 object, so the page reads it (reliable, init, recipients) and the engine gets this copy; it
// stays alive until MessageEnd, which reads it. Send tables and server classes are the converted ones (ConvertTable, s_ClassOf).
// op 0 UserMessageBegin(type, filter) -> bf_write*; 1 EntityMessageBegin(ent, guest ServerClass, reliable) -> bf_write*; 2 MessageEnd;
// 3 PlaybackTempEntity(filter, delay bits, data, guest SendTable, class id). A filter is {reliable, init, count, indices[count]}.
class CLiftedRecipientFilter : public IRecipientFilter
{
public:
	bool m_bReliable, m_bInit;
	CUtlVector<int> m_Players;
	bool IsReliable() const { return m_bReliable; }
	bool IsInitMessage() const { return m_bInit; }
	int GetRecipientCount() const { return m_Players.Count(); }
	int GetRecipientIndex(int slot) const { return slot >= 0 && slot < m_Players.Count() ? m_Players[slot] : -1; }
	void Read(int info)
	{
		const int *f = (const int *)info;
		m_bReliable = f[0] != 0;
		m_bInit = f[1] != 0;
		m_Players.RemoveAll();
		for (int k = 0; k < f[2]; k++)
			m_Players.AddToTail(f[3 + k]);
	}
};
extern "C" EMSCRIPTEN_KEEPALIVE int LiftedServer_Message(int op, int a, int b, int c, int d, int e)
{
	static CLiftedRecipientFilter s_UserFilter, s_TempFilter;
	switch (op)
	{
	case 0:
		s_UserFilter.Read(b);
		return (int)g_pVEngineServer->UserMessageBegin(&s_UserFilter, a);
	case 1:
	{
		auto it = s_ClassOf.find(b);
		if (it == s_ClassOf.end())
			return 0;
		return (int)g_pVEngineServer->EntityMessageBegin(a, it->second, c != 0);
	}
	case 2:
		g_pVEngineServer->MessageEnd();
		return 0;
	case 3:
	{
		auto it = s_TableOf.find(d);
		if (it == s_TableOf.end())
			return 0;
		// The class id the game passes is its own ServerClass's m_ClassID, which only the converted class gets from the engine
		// (the guest copy stays 0, so every temp entity went out as class 1 and the client decoded it with the wrong table)
		int classID = -1;
		for (auto &cls : s_ClassOf)
			if (cls.second->m_pTable == it->second)
			{
				classID = cls.second->m_ClassID;
				break;
			}
		if (classID < 0)
			return 0;
		s_TempFilter.Read(a);
		float delay;
		memcpy(&delay, &b, 4);
		g_pVEngineServer->PlaybackTempEntity(s_TempFilter, delay, (const void *)c, it->second, classID);
		return 1;
	}
	}
	return 0;
}

// ---- IEngineSoundServer003 / IEngineSoundClient003 for the lifted libraries (LiftedEngineSound, by symbol) ----
// Portal 2's IEngineSound keeps the fork's order but adds IsLoopingSound (3), passes the sound script entry, its hash and a random seed to
// EmitSound (no special DSP) and returns a guid from it, and StopSound takes the hash. The page passes the guest's arguments as an array,
// the recipient filter already read into {reliable, init, count, indices} (as for LiftedServer_Message). A float result comes back as its
// bits. The server's speech checks EmitSound's guid: with the old stand-in (0) every line warned "Could not play sound" and no caption went out.
// Slots: 0 PrecacheSound, 1 IsSoundPrecached, 2 PrefetchSound, 3 IsLoopingSound, 4 GetSoundDuration, 5 EmitSound(attenuation),
// 6 EmitSound(soundlevel), 7 EmitSentenceByIndex, 8 StopSound, 9 StopAllSounds, 10 SetRoomType, 11 SetPlayerDSP, 12 EmitAmbientSound,
// 13 GetDistGainFromSoundLevel, 14 GetGuidForLastSoundEmitted, 15 IsSoundStillPlaying, 16 StopSoundByGuid, 17 SetVolumeByGuid,
// 18 GetActiveSounds, 19 PrecacheSentenceGroup, 20/21 movie playback, 22 GetSoundChannelVolume, 23 GetElapsedTimeByGuid.
extern IEngineSound *EngineSoundServer();
extern IEngineSound *EngineSoundClient();
extern "C" EMSCRIPTEN_KEEPALIVE int LiftedEngineSound(int client, int slot, int args)
{
	static CLiftedRecipientFilter s_Filter;
	static int s_nServerGuid;
	// The client's sounds with no audio device (-nosound) get no guid, and the game's music and soundscapes then restart every frame
	// because nothing is "still playing": such a sound gets a guid here that plays for the sample's duration (a minute when unknown)
	static CUtlMap<int, double> s_SilentEnd(DefLessFunc(int));
	static int s_nSilentGuid = 0x40000000, s_nLastClientGuid;
	IEngineSound *es = client ? EngineSoundClient() : EngineSoundServer();
	auto silent = [es](const char *sample) {
		float duration = sample ? es->GetSoundDuration(sample) : 0;
		s_SilentEnd.InsertOrReplace(++s_nSilentGuid, Plat_FloatTime() + (duration > 0 ? duration : 60));
		return s_nSilentGuid;
	};
	const int *a = (const int *)args;
	auto f = [a](int k) { float v; memcpy(&v, &a[k], 4); return v; };
	auto bits = [](float v) { int i; memcpy(&i, &v, 4); return i; };
	if (!es)
		return 0;
	switch (slot)
	{
	case 0: return es->PrecacheSound((const char *)a[0], (a[1] & 0xff) != 0, (a[2] & 0xff) != 0);
	case 1: return es->IsSoundPrecached((const char *)a[0]);
	case 2: es->PrefetchSound((const char *)a[0]); return 0;
	case 3: return 0;
	case 4: return bits(es->GetSoundDuration((const char *)a[0]));
	case 5:
	case 6:
	{
		// filter, ent, channel, entry, hash, sample, volume, attenuation|soundlevel, seed, flags, pitch, origin, direction, origins,
		// update positions, sound time, speaker
		const char *sample = a[5] ? (const char *)a[5] : (const char *)a[3];
		if (!sample || !*sample)
			return 0;
		// Portal 2 precaches a scene's lines through the scene cache, which never reached the fork's sound list: precache on use (finds the
		// existing entry when there is one; the fork's IsSoundPrecached can't tell, its lookup answers 0, not -1, for a missing sound)
		if (!client)
			es->PrecacheSound(sample);
		s_Filter.Read(a[0]);
		if (slot == 5)
			es->EmitSound(s_Filter, a[1], a[2], sample, f(6), f(7), a[9], a[10], 0, (const Vector *)a[11], (const Vector *)a[12], NULL, (a[14] & 0xff) != 0, f(15), a[16]);
		else
			es->EmitSound(s_Filter, a[1], a[2], sample, f(6), (soundlevel_t)a[7], a[9], a[10], 0, (const Vector *)a[11], (const Vector *)a[12], NULL, (a[14] & 0xff) != 0, f(15), a[16]);
		if (!client)
			return ++s_nServerGuid;
		int guid = es->GetGuidForLastSoundEmitted();
		return s_nLastClientGuid = guid ? guid : silent(sample);
	}
	case 7:
		s_Filter.Read(a[0]);
		es->EmitSentenceByIndex(s_Filter, a[1], a[2], a[3], f(4), (soundlevel_t)a[5], a[7], a[8], 0, (const Vector *)a[9], (const Vector *)a[10], NULL, (a[12] & 0xff) != 0, f(13), a[14]);
		return 0;
	case 8: es->StopSound(a[0], a[1], (const char *)a[2]); return 0;
	case 9: es->StopAllSounds((a[0] & 0xff) != 0); return 0;
	case 10: s_Filter.Read(a[0]); es->SetRoomType(s_Filter, a[1]); return 0;
	case 11: s_Filter.Read(a[0]); es->SetPlayerDSP(s_Filter, a[1], (a[2] & 0xff) != 0); return 0;
	case 12:
		if (!client)
			es->PrecacheSound((const char *)a[0]);
		es->EmitAmbientSound((const char *)a[0], f(1), a[2], a[3], f(4));
		if (!client)
			return ++s_nServerGuid;
		{
			int guid = es->GetGuidForLastSoundEmitted();
			return s_nLastClientGuid = guid ? guid : silent((const char *)a[0]);
		}
	case 13: return bits(es->GetDistGainFromSoundLevel((soundlevel_t)a[0], f(1)));
	case 14: return client ? s_nLastClientGuid : s_nServerGuid;
	case 15:
	{
		unsigned short i = s_SilentEnd.Find(a[0]);
		if (s_SilentEnd.IsValidIndex(i))
			return Plat_FloatTime() < s_SilentEnd[i];
		return client ? es->IsSoundStillPlaying(a[0]) : 0;
	}
	case 16: s_SilentEnd.Remove(a[0]); if (client) es->StopSoundByGuid(a[0]); return 0;
	case 17: if (client) es->SetVolumeByGuid(a[0], f(1)); return 0;
	case 19: es->PrecacheSentenceGroup((const char *)a[0]); return 0;
	case 20: es->NotifyBeginMoviePlayback(); return 0;
	case 21: es->NotifyEndMoviePlayback(); return 0;
	}
	return 0;
}

// Every mirrored entity goes to every client unless the guest marked it FL_EDICT_DONTSEND: no PVS culling yet (Portal 2's own
// CheckTransmit takes its CCheckTransmitInfo, which isn't checked against the fork's).
void CLiftedServerGameEnts::CheckTransmit(CCheckTransmitInfo *pInfo, const unsigned short *pEdictIndices, int nEdicts)
{
	for (int k = 0; k < nEdicts; k++)
	{
		int i = pEdictIndices[k];
		if (s_pNetOf[i] && !(sv.edicts[i].m_fStateFlags & FL_EDICT_DONTSEND))
			pInfo->m_pTransmitEdict->Set(i);
	}
}
