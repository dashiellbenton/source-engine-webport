// VScript on open-source Squirrel (MIT, recon/squirrel, fetched at build time). Game bindings stay in the lifted DLL: a Squirrel call
// converts arguments to ScriptVariant_t in guest layout and the host calls the binding. HSCRIPT is a pointer to a kept HSQOBJECT.
#include <emscripten.h>
#include <squirrel.h>
#include <sqstdmath.h>
#include <sqstdstring.h>
#include <stdio.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>

enum { F_VOID = 0, F_FLOAT = 1, F_STRING = 2, F_VECTOR = 3, F_INT = 5, F_BOOL = 6, F_CHAR = 8 };
static int F_CSTRING, F_HSCRIPT, F_VARIANT;
struct Vec { float x, y, z; };
struct Variant { union { int i; float f; const char *s; Vec *v; char c; bool b; HSQOBJECT *h; }; short type, flags; };
struct UtlVec { void *mem; int alloc, grow, size; void *elems; };
struct Binding { const char *script, *func, *descr; int ret; UtlVec params; void *pfn, *fn; unsigned flags; };
struct ClassDesc { const char *script, *cls, *descr; ClassDesc *base; UtlVec funcs; void *construct, *destruct, *helper; };

static HSQUIRRELVM v;
EM_JS(int, p2_bind, (void *pfn, void *fn, void *ctx, Variant *a, int n, Variant *ret), { return Module.p2bind(pfn, fn, ctx, a, n, ret); });
EM_JS(void, p2_print, (const char *s), { Module.p2print(UTF8ToString(s)); });

static void sq_print(HSQUIRRELVM, const SQChar *fmt, ...) { char b[2048]; va_list a; va_start(a, fmt); vsnprintf(b, sizeof b, fmt, a); va_end(a); p2_print(b); }
static void compile_err(HSQUIRRELVM, const SQChar *desc, const SQChar *src, SQInteger line, SQInteger col) { char b[1024]; snprintf(b, sizeof b, "COMPILE ERROR %s:%d:%d %s\n", src, (int)line, (int)col, desc); p2_print(b); }
static SQInteger runtime_err(HSQUIRRELVM vm) {
	const SQChar *m = "?"; if (sq_gettop(vm) >= 1) sq_getstring(vm, 2, &m);
	char b[1024]; snprintf(b, sizeof b, "SCRIPT ERROR %s\n", m); p2_print(b);
	SQStackInfos si; for (int lv = 1; lv < 4 && SQ_SUCCEEDED(sq_stackinfos(vm, lv, &si)); lv++) { snprintf(b, sizeof b, "  at %s %s:%d\n", si.funcname ? si.funcname : "?", si.source ? si.source : "?", (int)si.line); p2_print(b); }
	return 0;
}
static HSQOBJECT *keep(int idx) { HSQOBJECT *o = (HSQOBJECT *)malloc(sizeof(HSQOBJECT)); sq_resetobject(o); sq_getstackobj(v, idx, o); sq_addref(v, o); return o; }
static void push_scope(HSQOBJECT *s) { if (s) sq_pushobject(v, *s); else sq_pushroottable(v); }

static void push_variant(const Variant &a) {
	if (a.type == F_FLOAT) sq_pushfloat(v, a.f);
	else if (a.type == F_INT) sq_pushinteger(v, a.i);
	else if (a.type == F_BOOL) sq_pushbool(v, a.b);
	else if (a.type == F_CHAR) sq_pushinteger(v, a.c);
	else if (a.type == F_STRING || a.type == F_CSTRING) { if (a.s) sq_pushstring(v, a.s, -1); else sq_pushnull(v); }
	else if (a.type == F_HSCRIPT) { if (a.h) sq_pushobject(v, *a.h); else sq_pushnull(v); }
	else if (a.type == F_VECTOR) {
		sq_pushroottable(v); sq_pushstring(v, "Vector", -1); sq_get(v, -2); sq_remove(v, -2);
		sq_pushroottable(v);
		Vec z = {0, 0, 0}; const Vec *p = a.v ? a.v : &z;
		sq_pushfloat(v, p->x); sq_pushfloat(v, p->y); sq_pushfloat(v, p->z);
		sq_call(v, 4, SQTrue, SQTrue);
		sq_remove(v, -2);
	} else sq_pushnull(v);
}
// Value at idx into a variant. Strings and vectors point at storage that lives until the next call at this depth.
static char strbuf[64][1024]; static Vec vecbuf[64]; static int bufn;
static void read_variant(int idx, Variant &o, int want) {
	SQObjectType t = sq_gettype(v, idx); o.flags = 0; o.i = 0;
	SQFloat f; SQInteger n; SQBool b; const SQChar *s;
	switch (t) {
	case OT_FLOAT: sq_getfloat(v, idx, &f); if (want == F_INT || want == F_BOOL) { o.type = want; o.i = (int)f; } else { o.type = F_FLOAT; o.f = f; } return;
	case OT_INTEGER: sq_getinteger(v, idx, &n); if (want == F_FLOAT) { o.type = F_FLOAT; o.f = (float)n; } else if (want == F_BOOL) { o.type = F_BOOL; o.b = n != 0; } else { o.type = F_INT; o.i = (int)n; } return;
	case OT_BOOL: sq_getbool(v, idx, &b); if (want == F_INT) { o.type = F_INT; o.i = b; } else { o.type = F_BOOL; o.b = b != 0; } return;
	case OT_STRING: { sq_getstring(v, idx, &s); char *d = strbuf[bufn++ & 63]; strncpy(d, s, 1023); d[1023] = 0; o.type = F_CSTRING; o.s = d; return; }
	// null for a script handle parameter is a null handle: Portal 2's bindings check each argument's type, and a void there made them refuse
	// the call (DoEntFire / EntFireByHandle with no activator: every scene GladosPlayVcd starts, the intro's whole Wheatley sequence)
	case OT_NULL: o.type = want == F_HSCRIPT ? F_HSCRIPT : F_VOID; o.h = 0; return;
	default: break;
	}
	if (t == OT_INSTANCE && (want == F_VECTOR || want == F_VARIANT)) {
		Vec *d = &vecbuf[bufn++ & 63]; const char *k[3] = {"x", "y", "z"}; float *p[3] = {&d->x, &d->y, &d->z}; bool ok = true;
		for (int a = 0; a < 3; a++) { sq_pushstring(v, k[a], -1); if (SQ_SUCCEEDED(sq_get(v, idx < 0 ? idx - 1 : idx))) { if (SQ_FAILED(sq_getfloat(v, -1, &f))) ok = false; else *p[a] = f; sq_pop(v, 1); } else ok = false; }
		if (ok) { o.type = F_VECTOR; o.v = d; return; }
	}
	o.type = F_HSCRIPT; o.h = keep(idx);
}
static SQInteger native(HSQUIRRELVM vm) {
	SQUserPointer bp; sq_getuserpointer(vm, -1, &bp); Binding *b = (Binding *)bp;
	int top = sq_gettop(vm) - 1, np = b->params.size; int *types = (int *)b->params.elems;
	if (!types) types = (int *)b->params.mem;
	void *ctx = 0;
	if (b->flags & 1) sq_getinstanceup(vm, 1, &ctx, 0, SQFalse);
	Variant args[16]; memset(args, 0, sizeof args);
	int n = top - 1; if (n > np) n = np; if (n > 16) n = 16;
	for (int a = 0; a < n; a++) read_variant(a + 2, args[a], types[a]);
	Variant ret; memset(&ret, 0, sizeof ret);
	// A void binding must get no return slot: Portal 2's binding thunks refuse the call when one is passed (pReturn | pContext must be 0)
	p2_bind(b->pfn, b->fn, ctx, args, n, b->ret == F_VOID ? NULL : &ret);
	if (b->ret == F_VOID) return 0;
	push_variant(ret);
	return 1;
}
static void reg_func(Binding *b) {
	sq_pushstring(v, b->script, -1);
	sq_pushuserpointer(v, b);
	sq_newclosure(v, native, 1);
	sq_setnativeclosurename(v, -1, b->script);
	sq_newslot(v, -3, SQFalse);
}
#define K extern "C" EMSCRIPTEN_KEEPALIVE
K int br_sq_init(int typeCount, const char *prelude) {
	F_CSTRING = typeCount + 1; F_HSCRIPT = typeCount + 2; F_VARIANT = typeCount + 3;
	v = sq_open(4096);
	sq_setprintfunc(v, sq_print, sq_print);
	sq_setcompilererrorhandler(v, compile_err);
	sq_newclosure(v, runtime_err, 0); sq_seterrorhandler(v);
	sq_pushroottable(v);
	sqstd_register_mathlib(v); sqstd_register_stringlib(v);
	sq_pop(v, 1);
	sq_enabledebuginfo(v, SQTrue);
	if (SQ_FAILED(sq_compilebuffer(v, prelude, strlen(prelude), "p2_prelude", SQTrue))) return 0;
	sq_pushroottable(v);
	int r = SQ_SUCCEEDED(sq_call(v, 1, SQFalse, SQTrue));
	sq_pop(v, 1);
	return r;
}
K HSQOBJECT *br_sq_compile(const char *src, const char *name) {
	if (SQ_FAILED(sq_compilebuffer(v, src, strlen(src), name ? name : "script", SQTrue))) return 0;
	HSQOBJECT *o = keep(-1); sq_pop(v, 1); return o;
}
K int br_sq_run(HSQOBJECT *fn, HSQOBJECT *scope) {
	sq_pushobject(v, *fn); push_scope(scope);
	int r = SQ_SUCCEEDED(sq_call(v, 1, SQFalse, SQTrue));
	sq_pop(v, 1);
	return r;
}
K HSQOBJECT *br_sq_scope(const char *name, HSQOBJECT *parent) {
	push_scope(parent);
	sq_pushstring(v, name, -1);
	sq_newtable(v);
	sq_pushroottable(v); sq_setdelegate(v, -2);
	HSQOBJECT *o = keep(-1);
	sq_newslot(v, -3, SQFalse);
	sq_pop(v, 1);
	return o;
}
K void br_sq_release(HSQOBJECT *o) { if (o) { sq_release(v, o); free(o); } }
K HSQOBJECT *br_sq_lookup(const char *name, HSQOBJECT *scope) {
	push_scope(scope); sq_pushstring(v, name, -1);
	HSQOBJECT *o = 0;
	if (SQ_SUCCEEDED(sq_get(v, -2))) { if (sq_gettype(v, -1) & (_RT_CLOSURE | _RT_NATIVECLOSURE)) o = keep(-1); sq_pop(v, 1); }
	sq_pop(v, 1);
	return o;
}
K int br_sq_call(HSQOBJECT *fn, HSQOBJECT *scope, Variant *a, int n, Variant *ret) {
	sq_pushobject(v, *fn); push_scope(scope);
	for (int k = 0; k < n; k++) push_variant(a[k]);
	int want = ret != 0;
	if (SQ_FAILED(sq_call(v, n + 1, want ? SQTrue : SQFalse, SQTrue))) { sq_pop(v, 1); return 1; }
	if (want) { read_variant(-1, *ret, F_VARIANT); sq_pop(v, 1); }
	sq_pop(v, 1);
	return 0;
}
K void br_sq_regfunc(Binding *b) { sq_pushroottable(v); reg_func(b); sq_pop(v, 1); }
static void push_class(ClassDesc *d);
static HSQOBJECT *classes[1024]; static ClassDesc *descs[1024]; static int nclasses;
static HSQOBJECT *class_of(ClassDesc *d) {
	for (int k = 0; k < nclasses; k++) if (descs[k] == d) return classes[k];
	if (d->base) { sq_pushobject(v, *class_of(d->base)); sq_newclass(v, SQTrue); } else sq_newclass(v, SQFalse);
	sq_settypetag(v, -1, d);
	Binding *b = (Binding *)(d->funcs.elems ? d->funcs.elems : d->funcs.mem);
	for (int k = 0; k < d->funcs.size; k++) reg_func(&b[k]);
	HSQOBJECT *o = keep(-1);
	sq_pop(v, 1);
	descs[nclasses] = d; classes[nclasses++] = o;
	return o;
}
K int br_sq_regclass(ClassDesc *d) {
	HSQOBJECT *c = class_of(d);
	sq_pushroottable(v); sq_pushstring(v, d->script, -1); sq_pushobject(v, *c); sq_newslot(v, -3, SQFalse); sq_pop(v, 1);
	return 1;
}
K HSQOBJECT *br_sq_instance(ClassDesc *d, void *p) {
	sq_pushobject(v, *class_of(d));
	sq_createinstance(v, -1);
	sq_setinstanceup(v, -1, p);
	HSQOBJECT *o = keep(-1);
	sq_pop(v, 2);
	return o;
}
K void *br_sq_instance_value(HSQOBJECT *h, ClassDesc *d) {
	if (!h) return 0;
	SQUserPointer up = 0, tag = 0;
	sq_pushobject(v, *h);
	if (SQ_FAILED(sq_getinstanceup(v, -1, &up, 0, SQFalse))) up = 0;
	if (up && d) { sq_gettypetag(v, -1, &tag); ClassDesc *c = (ClassDesc *)tag; while (c && c != d) c = c->base; if (!c) up = 0; }
	sq_pop(v, 1);
	return up;
}
K void br_sq_clear_instance(HSQOBJECT *h) { if (!h) return; sq_pushobject(v, *h); sq_setinstanceup(v, -1, 0); sq_pop(v, 1); }
K int br_sq_exists(HSQOBJECT *scope, const char *key) {
	push_scope(scope); sq_pushstring(v, key, -1);
	int r = SQ_SUCCEEDED(sq_get(v, -2)); if (r) sq_pop(v, 1);
	sq_pop(v, 1); return r;
}
K void br_sq_setvalue(HSQOBJECT *scope, const char *key, Variant *val) {
	push_scope(scope); sq_pushstring(v, key, -1); push_variant(*val); sq_newslot(v, -3, SQFalse); sq_pop(v, 1);
}
K void br_sq_setstring(HSQOBJECT *scope, const char *key, const char *val) {
	push_scope(scope); sq_pushstring(v, key, -1); sq_pushstring(v, val, -1); sq_newslot(v, -3, SQFalse); sq_pop(v, 1);
}
K int br_sq_getvalue(HSQOBJECT *scope, const char *key, Variant *o) {
	push_scope(scope); sq_pushstring(v, key, -1); int r = 0;
	if (SQ_SUCCEEDED(sq_get(v, -2))) { read_variant(-1, *o, F_VARIANT); sq_pop(v, 1); r = 1; }
	sq_pop(v, 1); return r;
}
K int br_sq_clear(HSQOBJECT *scope, const char *key) {
	push_scope(scope); sq_pushstring(v, key, -1);
	int r = SQ_SUCCEEDED(sq_deleteslot(v, -2, SQFalse));
	sq_pop(v, 1); return r;
}
K HSQOBJECT *br_sq_newtable() { sq_newtable(v); HSQOBJECT *o = keep(-1); sq_pop(v, 1); return o; }
K int br_sq_tablecount(HSQOBJECT *t) { sq_pushobject(v, *t); int n = sq_getsize(v, -1); sq_pop(v, 1); return n; }
