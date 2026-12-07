//========= Port code, not Valve's ============//
// Portal 2's lifted client.so classes in the engine's receive tables, beside the lifted server's send tables (lifted_server.cpp), so the
// engine's networking links the two. Behind -liftedserver: without the lifted server the fork's own classes stay.
//=============================================//
#include <emscripten.h>
#include "dt_recv.h"
#include "client_class.h"
#include "cdll_int.h"
#include "iclientnetworkable.h"
#include "basehandle.h"
#include "icliententitylist.h"
#include "tier1/bitbuf.h"
#include <unordered_map>
#include "tier0/memdbgon.h"

extern IBaseClientDLL *g_ClientDLL;
bool LiftedServer_IsTakeover();
int LiftedForkFlags(int f);
void ClientDLL_ResetRecvTables();
ClientClass *g_pLiftedClientClasses;

// Portal 2's RecvProp (GCC i386, same fields as the fork's): m_pVarName 0, m_RecvType 4, m_Flags 8, m_StringBufferSize 12,
// m_bInsideArray 16, m_pExtraData 20, m_pArrayProp 24, m_ArrayLengthProxy 28, m_ProxyFn 32, m_DataTableProxyFn 36, m_pDataTable 40,
// m_Offset 44, m_ElementStride 48, m_nElements 52, m_pParentArrayPropName 56; 60 bytes. RecvTable: m_pProps 0, m_nProps 4,
// m_pNetTableName 12. ClientClass: m_pCreateFn 0, m_pCreateEventFn 4, m_pNetworkName 8, m_pRecvTable 12, m_pNext 16.
enum { GRECV_SIZE = 60 };
static inline int G32(int a, int o) { return *(int *)(a + o); }

struct GuestRecvs { int prop, varFn, tableFn, lenFn; };
static std::unordered_map<const void *, GuestRecvs> s_GuestRecvOf;
EM_JS(void, lifted_client_js_proxy, (int fn, int a, int b, int c, int d), { Module.p2client.recvProxy(fn, a, b, c, d); });

// Portal 2's CRecvProxyData: m_pRecvProp 0, m_Value 4 (union 16 bytes, m_Type 20), m_iElement 24, m_ObjectID 28. Here DVariant's int64
// aligns the value to 8, so the thunk writes the guest's layout.
static void GuestRecvVar(const CRecvProxyData *pData, void *pStruct, void *pOut)
{
	const GuestRecvs &g = s_GuestRecvOf[pData->m_pRecvProp];
	int d[8];
	d[0] = g.prop;
	memcpy(&d[1], &pData->m_Value, 16);
	d[5] = pData->m_Value.m_Type;
	d[6] = pData->m_iElement;
	d[7] = pData->m_ObjectID;
	lifted_client_js_proxy(g.varFn, (int)d, (int)pStruct, (int)pOut, 0);
}
static void GuestRecvTable(const RecvProp *pProp, void **pOut, void *pData, int objectID)
{
	const GuestRecvs &g = s_GuestRecvOf[pProp];
	lifted_client_js_proxy(g.tableFn, g.prop, (int)pOut, (int)pData, objectID);
}
// Length proxies get no prop: dt_encode.cpp records it in g_pLiftedRecvLengthProp first
const RecvProp *g_pLiftedRecvLengthProp;
static void GuestRecvLength(void *pStruct, int objectID, int currentArrayLength)
{
	auto it = s_GuestRecvOf.find(g_pLiftedRecvLengthProp);
	if (it != s_GuestRecvOf.end())
		lifted_client_js_proxy(it->second.lenFn, (int)pStruct, objectID, currentArrayLength, 0);
}

// The guest's six standard proxies, matched to the fork client's: those props skip the page entirely
static std::unordered_map<int, RecvVarProxyFn> s_Standard;

// ---- The lifted client's entities ----
// The guest's IClientNetworkable, for the engine: Portal 2 adds OnDataUnchangedInPVS at slot 8, so the slots after it are one higher than
// the fork's. Calls go through the page (`clientMethod`), which counts failures instead of throwing into the engine.
EM_JS(int, lifted_client_js_method, (int obj, int slot, int a, int b), { return Module.p2client.clientMethod(obj, slot, a, b); });
EM_JS(int, lifted_client_js_create, (int fn, int a, int b, int n), { return Module.p2client.clientCreate(fn, a, b, n); });

static std::unordered_map<int, ClientClass *> s_ClientClassOf; // guest ClientClass -> converted

class CLiftedClientNetworkable : public IClientNetworkable
{
public:
	int m_Guest;
	int m_Index; // -1 for temp entity event objects, which the engine never releases
	int m_Serial;
	ClientClass *m_pClass;
	void *m_pBase;

	IClientUnknown *GetIClientUnknown() { return NULL; } // a guest object; nothing native may call it yet
	void Release();
	ClientClass *GetClientClass() { return m_pClass; }
	void NotifyShouldTransmit(ShouldTransmitState_t state) { lifted_client_js_method(m_Guest, 3, state, 0); }
	void OnPreDataChanged(DataUpdateType_t t) { lifted_client_js_method(m_Guest, 4, t, 0); }
	void OnDataChanged(DataUpdateType_t t) { lifted_client_js_method(m_Guest, 5, t, 0); }
	void PreDataUpdate(DataUpdateType_t t) { lifted_client_js_method(m_Guest, 6, t, 0); }
	void PostDataUpdate(DataUpdateType_t t) { lifted_client_js_method(m_Guest, 7, t, 0); }
	bool IsDormant(void) { return lifted_client_js_method(m_Guest, 9, 0, 0) & 0xff; }
	int entindex(void) const { return lifted_client_js_method(m_Guest, 10, 0, 0); }
	void ReceiveMessage(int classID, bf_read &msg) { lifted_client_js_method(m_Guest, 11, classID, (int)&msg); } // bf_read matches
	void *GetDataTableBasePtr() { return m_pBase; }
	void SetDestroyedOnRecreateEntities(void) { lifted_client_js_method(m_Guest, 13, 0, 0); }
};

static CLiftedClientNetworkable *s_pClientNet[MAX_EDICTS];
static int s_nClientEnts, s_nHighest = -1;

void CLiftedClientNetworkable::Release()
{
	lifted_client_js_method(m_Guest, 1, 0, 0);
	if (m_Index >= 0 && m_Index < MAX_EDICTS && s_pClientNet[m_Index] == this)
	{
		s_pClientNet[m_Index] = NULL;
		s_nClientEnts--;
	}
	delete this;
}

// The guest client's LevelShutdown releases every networked entity itself (its CClientEntityList::Release). In the real engine that list
// is the engine's too, so nothing is left to delete; here the engine keeps its own, so forget those proxies without calling the guest
// again. Otherwise the next map deletes "existing" entities at reused indices, a second Release on freed guest memory.
void LiftedClient_ForgetEntities()
{
	for (int i = 0; i < MAX_EDICTS; i++)
	{
		if (s_pClientNet[i])
		{
			delete s_pClientNet[i];
			s_pClientNet[i] = NULL;
		}
	}
	s_nClientEnts = 0;
	s_nHighest = -1;
}

static CLiftedClientNetworkable *Wrap(int guest, int index)
{
	CLiftedClientNetworkable *n = new CLiftedClientNetworkable;
	n->m_Guest = guest;
	n->m_Index = index;
	n->m_Serial = 0;
	auto it = s_ClientClassOf.find(lifted_client_js_method(guest, 2, 0, 0));
	n->m_pClass = it != s_ClientClassOf.end() ? it->second : NULL;
	n->m_pBase = (void *)lifted_client_js_method(guest, 12, 0, 0);
	return n;
}

// m_pCreateFn and m_pCreateEventFn carry no class, so each converted class gets its own pair of thunks, by its position in the list
enum { MAX_LIFTED_CLASSES = 400 };
static int s_CreateOf[MAX_LIFTED_CLASSES], s_EventOf[MAX_LIFTED_CLASSES];
static std::unordered_map<int, CLiftedClientNetworkable *> s_EventObjects; // guest event object -> its proxy (static objects, reused)

static IClientNetworkable *LiftedCreate(int k, int entnum, int serialNum)
{
	int g = lifted_client_js_create(s_CreateOf[k], entnum, serialNum, 2);
	if (!g || entnum < 0 || entnum >= MAX_EDICTS)
		return NULL;
	CLiftedClientNetworkable *n = Wrap(g, entnum);
	n->m_Serial = serialNum;
	if (s_pClientNet[entnum])
		Warning("Lifted client: entity %d created over a live one\n", entnum);
	else
		s_nClientEnts++;
	s_pClientNet[entnum] = n;
	if (entnum > s_nHighest)
		s_nHighest = entnum;
	return n;
}
// The serial number a lifted entity was created with, or -1 if the networkable isn't one: the engine's re-enter-PVS check reads it through
// GetIClientUnknown()->GetRefEHandle(), which a lifted entity can't answer natively (cl_ents_parse.cpp)
int LiftedClient_SerialOf(int entnum, IClientNetworkable *ent)
{
	return entnum >= 0 && entnum < MAX_EDICTS && ent && s_pClientNet[entnum] == ent ? s_pClientNet[entnum]->m_Serial : -1;
}
static IClientNetworkable *LiftedCreateEvent(int k)
{
	int g = lifted_client_js_create(s_EventOf[k], 0, 0, 0);
	if (!g)
		return NULL;
	auto it = s_EventObjects.find(g);
	if (it != s_EventObjects.end())
		return it->second;
	return s_EventObjects[g] = Wrap(g, -1);
}
template <int K> static IClientNetworkable *CreateThunk(int entnum, int serialNum) { return LiftedCreate(K, entnum, serialNum); }
template <int K> static IClientNetworkable *CreateEventThunk() { return LiftedCreateEvent(K); }
template <int N> struct FillThunks
{
	static void Do(CreateClientClassFn *c, CreateEventFn *e)
	{
		c[N - 1] = CreateThunk<N - 1>;
		e[N - 1] = CreateEventThunk<N - 1>;
		FillThunks<N - 1>::Do(c, e);
	}
};
template <> struct FillThunks<0> { static void Do(CreateClientClassFn *, CreateEventFn *) {} };

// The engine's entity list: networkables come from the proxies above; anything else (rendering, the fork client's own entities) is still
// the fork client's list, which holds none of the lifted client's entities
class CLiftedClientEntityList : public IClientEntityList
{
public:
	IClientEntityList *m_pFork;
	IClientNetworkable *GetClientNetworkable(int entnum) { return entnum >= 0 && entnum < MAX_EDICTS ? s_pClientNet[entnum] : NULL; }
	IClientNetworkable *GetClientNetworkableFromHandle(CBaseHandle hEnt) { return GetClientNetworkable(hEnt.GetEntryIndex()); }
	IClientUnknown *GetClientUnknownFromHandle(CBaseHandle hEnt) { return m_pFork->GetClientUnknownFromHandle(hEnt); }
	IClientEntity *GetClientEntity(int entnum) { return m_pFork->GetClientEntity(entnum); }
	IClientEntity *GetClientEntityFromHandle(CBaseHandle hEnt) { return m_pFork->GetClientEntityFromHandle(hEnt); }
	int NumberOfEntities(bool bIncludeNonNetworkable) { return s_nClientEnts; }
	int GetHighestEntityIndex(void) { return s_nHighest; }
	void SetMaxEntities(int maxents) { m_pFork->SetMaxEntities(maxents); }
	int GetMaxEntities() { return m_pFork->GetMaxEntities(); }
};
static CLiftedClientEntityList s_EntityList;
extern IClientEntityList *entitylist;

static std::unordered_map<int, RecvTable *> s_RecvTableOf;
static std::unordered_map<int, RecvProp *> s_RecvPropOf;
static int s_nProps, s_nTables, s_nStandard;

static RecvTable *ConvertRecvTable(int gt)
{
	if (!gt)
		return NULL;
	auto it = s_RecvTableOf.find(gt);
	if (it != s_RecvTableOf.end())
		return it->second;
	int n = G32(gt, 4), gp = G32(gt, 0);
	RecvProp *props = new RecvProp[n ? n : 1];
	RecvTable *t = new RecvTable(props, n, (const char *)G32(gt, 12));
	s_RecvTableOf[gt] = t;
	s_nTables++;
	for (int k = 0; k < n; k++)
		s_RecvPropOf[gp + k * GRECV_SIZE] = &props[k];
	for (int k = 0; k < n; k++)
	{
		int g = gp + k * GRECV_SIZE;
		RecvProp &p = props[k];
		p.m_pVarName = (const char *)G32(g, 0);
		p.m_RecvType = (SendPropType)G32(g, 4);
		p.m_Flags = LiftedForkFlags(G32(g, 8));
		p.m_StringBufferSize = G32(g, 12);
		if (*(unsigned char *)(g + 16))
			p.SetInsideArray();
		p.SetExtraData((const void *)G32(g, 20));
		p.SetOffset(G32(g, 44));
		p.SetElementStride(G32(g, 48));
		p.SetNumElements(G32(g, 52));
		p.SetParentArrayPropName((const char *)G32(g, 56));
		GuestRecvs gr = { g, G32(g, 32), G32(g, 36), G32(g, 28) };
		s_GuestRecvOf[&p] = gr;
		auto std = s_Standard.find(gr.varFn);
		if (std != s_Standard.end()) { p.SetProxyFn(std->second); s_nStandard++; }
		else if (gr.varFn) p.SetProxyFn(GuestRecvVar);
		if (gr.tableFn)
			p.SetDataTableProxyFn(GuestRecvTable);
		if (gr.lenFn)
			p.SetArrayLengthProxy(GuestRecvLength);
		if (G32(g, 40))
			p.SetDataTable(ConvertRecvTable(G32(g, 40)));
		s_nProps++;
	}
	for (int k = 0; k < n; k++)
	{
		int g = gp + k * GRECV_SIZE;
		if (G32(g, 24) && s_RecvPropOf.count(G32(g, 24)))
			props[k].SetArrayProp(s_RecvPropOf[G32(g, 24)]);
	}
	return t;
}

// The converter's counts and the guest's six standard proxies, for the page's report
EM_JS(void, lifted_client_js_stats, (int classes, int tables, int props, int standard, int std), {
	var r = Module.p2client.report, w = function (k) { return (HEAPU32[(std >>> 2) + k] >>> 0).toString(16); };
	r.recvTables = { classes: classes, tables: tables, props: props, standard: standard, std: std ? [0, 1, 2, 3, 4, 5].map(w) : [] };
});

// Native 32: convert the lifted client's ClientClass list (guest head, from its GetAllClasses) and make it the engine's; guestStd is its
// CStandardRecvProxies (Int8, Int16, Int32, Int64, Float, Vector in Portal 2's order). Returns the number of classes.
int LiftedClient_UseClasses(int guestHead, int guestStd)
{
	if (!LiftedServer_IsTakeover() || !guestHead)
		return 0;
	const CStandardRecvProxies *fork = g_ClientDLL ? g_ClientDLL->GetStandardRecvProxies() : NULL;
	if (guestStd && fork)
	{
		s_Standard[G32(guestStd, 0)] = fork->m_Int32ToInt8;
		s_Standard[G32(guestStd, 4)] = fork->m_Int32ToInt16;
		s_Standard[G32(guestStd, 8)] = fork->m_Int32ToInt32;
		s_Standard[G32(guestStd, 16)] = fork->m_FloatToFloat;
		s_Standard[G32(guestStd, 20)] = fork->m_VectorToVector;
	}
	static CreateClientClassFn s_CreateThunks[MAX_LIFTED_CLASSES];
	static CreateEventFn s_EventThunks[MAX_LIFTED_CLASSES];
	FillThunks<MAX_LIFTED_CLASSES>::Do(s_CreateThunks, s_EventThunks);
	ClientClass *head = NULL, *tail = NULL;
	int count = 0;
	for (int g = guestHead; g && count < MAX_LIFTED_CLASSES; g = G32(g, 16))
	{
		ClientClass *c = (ClientClass *)calloc(1, sizeof(ClientClass)); // not the constructor: that would link it into the fork's own list
		c->m_pNetworkName = (const char *)G32(g, 8);
		c->m_pRecvTable = ConvertRecvTable(G32(g, 12));
		s_CreateOf[count] = G32(g, 0);
		s_EventOf[count] = G32(g, 4);
		c->m_pCreateFn = G32(g, 0) ? s_CreateThunks[count] : NULL;
		c->m_pCreateEventFn = G32(g, 4) ? s_EventThunks[count] : NULL;
		s_ClientClassOf[g] = c;
		if (tail) tail->m_pNext = c; else head = c;
		tail = c;
		count++;
	}
	g_pLiftedClientClasses = head;
	ClientDLL_ResetRecvTables();
	if (entitylist && entitylist != &s_EntityList)
	{
		s_EntityList.m_pFork = entitylist;
		entitylist = &s_EntityList;
	}
	Msg("Lifted client classes: %d classes, %d tables, %d props (%d standard proxies)\n", count, s_nTables, s_nProps, s_nStandard);
	lifted_client_js_stats(count, s_nTables, s_nProps, s_nStandard, guestStd);
	return count;
}
