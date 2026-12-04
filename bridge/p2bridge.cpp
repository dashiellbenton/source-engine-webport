// Native side of the bridge: the fork's real tier0, tier1 and vstdlib, reachable from the JS host that runs lifted code.
// Guest objects use MSVC layouts and x86 vtables, so nothing here touches one: the host reads their fields and passes plain values.
#include "tier0/platform.h"
#include "tier0/dbg.h"
#include "tier1/tier1.h"
#include "tier1/convar.h"
#include "vstdlib/cvar.h"
#include "vstdlib/random.h"
#include "vstdlib/IKeyValuesSystem.h"
#include <emscripten.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include "appframework/IAppSystem.h"

extern "C" {
EMSCRIPTEN_KEEPALIVE void *br_alloc(int size, int align) {
	void *p = 0;
	return posix_memalign(&p, align, size) ? 0 : p;
}
}
static SpewRetval_t BridgeSpew(SpewType_t type, const char *msg) { printf("%s", msg); return SPEW_CONTINUE; }
extern "C" {
EMSCRIPTEN_KEEPALIVE int br_init() {
	SpewOutputFunc(BridgeSpew); // tier0's default trapped with a null function here; not looked into
	CreateInterfaceFn f = VStdLib_GetICVarFactory();
	ConnectTier1Libraries(&f, 1);
	ConVar_Register(0);
	return g_pCVar != 0;
}
// Mirrors a ConVar the lifted DLL registered. The name, default and help strings live in guest memory for the process lifetime.
EMSCRIPTEN_KEEPALIVE int br_cvar_register(const char *name, const char *def, const char *help, int flags) {
	if (g_pCVar->FindCommandBase(name)) return 0;
	new ConVar(name, def, flags, help);
	return 1;
}
EMSCRIPTEN_KEEPALIVE const char *br_cvar_string(const char *name) {
	ConVar *v = g_pCVar->FindVar(name);
	return v ? v->GetString() : 0;
}
EMSCRIPTEN_KEEPALIVE int br_cvar_count() {
	int n = 0;
	for (ConCommandBase *c = g_pCVar->GetCommands(); c; c = c->GetNext()) n++;
	return n;
}
EMSCRIPTEN_KEEPALIVE int br_random_int(int lo, int hi) { return RandomInt(lo, hi); }
EMSCRIPTEN_KEEPALIVE float br_random_float(float lo, float hi) { return RandomFloat(lo, hi); }
EMSCRIPTEN_KEEPALIVE void br_random_seed(int s) { RandomSeed(s); }
EMSCRIPTEN_KEEPALIVE int br_kv_symbol(const char *name, int create) { return KeyValuesSystem()->GetSymbolForString(name, create != 0); }
EMSCRIPTEN_KEEPALIVE const char *br_kv_string(int sym) { return KeyValuesSystem()->GetStringForSymbol(sym); }
}
#include <dlfcn.h>
// A side module's own CreateInterface: the libraries all export one, so it has to be looked up per module.
extern "C" EMSCRIPTEN_KEEPALIVE void *br_factory(const char *lib, const char *iface) {
	void *h = dlopen(lib, RTLD_NOW);
	if (!h) { printf("dlopen %s: %s\n", lib, dlerror()); return 0; }
	CreateInterfaceFn f = (CreateInterfaceFn)dlsym(h, "CreateInterface");
	return f ? f(iface, 0) : 0;
}
extern "C" EMSCRIPTEN_KEEPALIVE void br_test() { printf("spew fn %p bridge %p\n", GetSpewOutputFunc(), BridgeSpew); DevWarning("hello from bridge\n"); printf("ok\n"); }
extern "C" EMSCRIPTEN_KEEPALIVE int br_appsystem_init(IAppSystem *s) {
	// Connect is skipped: its ConVar_Register traps in vstdlib on a ConVar whose IsRegistered slot is bad, cause not found. Physics ConVars keep their defaults.
	return s->Init() == INIT_OK;
}
int main() { return 0; }
