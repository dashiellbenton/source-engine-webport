// Differential test cases for the lifter: every function is plain C so the same source runs natively
// (gcc -m32) and lifted, and the printed results must match. No libc in the lifted build.
#define NOINLINE __attribute__((noinline))

NOINLINE int t_add(int a, int b) { return a + b; }
NOINLINE int t_sub_flags(int a, int b) { return a < b ? a - b : b - a; }
NOINLINE unsigned t_unsigned(unsigned a, unsigned b) { return a < b ? 1 : (a == b ? 2 : 3); }
NOINLINE int t_mul(int a, int b) { return a * b; }
NOINLINE int t_div(int a, int b) { return b ? a / b : -1; }
NOINLINE int t_mod(int a, int b) { return b ? a % b : -1; }
NOINLINE unsigned t_udiv(unsigned a, unsigned b) { return b ? a / b : 7; }
NOINLINE long long t_mul64(int a, int b) { return (long long)a * b; }
NOINLINE long long t_add64(long long a, long long b) { return a + b; }
NOINLINE long long t_sub64(long long a, long long b) { return a - b; }
NOINLINE int t_shift(int a, int c) { return (a << (c & 7)) ^ (a >> (c & 3)) ^ ((unsigned)a >> (c & 5)); }
NOINLINE signed char t_char(signed char a, signed char b) { return (signed char)(a + b); }
NOINLINE short t_short(short a, short b) { return (short)(a * b - a); }
NOINLINE unsigned char t_uchar(unsigned char a) { return (unsigned char)(a * 3 + 1); }
NOINLINE int t_loop(int n) { int s = 0; for (int i = 0; i < n; i++) s += i * i; return s; }
NOINLINE int t_fib(int n) { return n < 2 ? n : t_fib(n - 1) + t_fib(n - 2); }
NOINLINE int t_switch(int v) {
  switch (v) { case 0: return 11; case 1: return 22; case 2: return 33; case 3: return 44; case 4: return 55; case 5: return 66; case 6: return 77; default: return -1; }
}
NOINLINE int t_mem(int *p, int n) { int s = 0; for (int i = 0; i < n; i++) { p[i] = i * 2; s += p[i]; } return s; }
NOINLINE int t_copy(char *d, const char *s, int n) { for (int i = 0; i < n; i++) d[i] = s[i]; return d[n - 1]; }

typedef int (*fn_t)(int);
NOINLINE int t_inc(int a) { return a + 1; }
NOINLINE int t_dbl(int a) { return a * 2; }
NOINLINE int t_indirect(int w, int a) { fn_t f = w ? t_inc : t_dbl; return f(a); }

struct V { int (**vt)(struct V *, int); int base; };
NOINLINE int v_a(struct V *t, int x) { return t->base + x; }
NOINLINE int v_b(struct V *t, int x) { return t->base * x; }
int (*g_vt[2])(struct V *, int) = { v_a, v_b };
NOINLINE int t_virtual(int slot, int base, int x) { struct V o; o.vt = g_vt; o.base = base; return o.vt[slot](&o, x); }

// floats go out through a pointer so the result does not depend on the x87 return convention
NOINLINE void f_arith(float *o, float a, float b) { o[0] = a + b; o[1] = a - b; o[2] = a * b; o[3] = b != 0 ? a / b : 0; }
NOINLINE void d_arith(double *o, double a, double b) { o[0] = a + b; o[1] = a - b; o[2] = a * b; o[3] = b != 0 ? a / b : 0; }
NOINLINE int f_cmp(float a, float b) { return (a < b ? 1 : 0) | (a > b ? 2 : 0) | (a == b ? 4 : 0) | (a != a ? 8 : 0); }
NOINLINE int d_cmp(double a, double b) { return (a < b ? 1 : 0) | (a > b ? 2 : 0) | (a == b ? 4 : 0); }
NOINLINE int f_toint(float a) { return (int)a; }
NOINLINE void i_tof(float *o, double *p, int a) { *o = (float)a; *p = (double)a; }
NOINLINE void f_dot(float *o, const float *a, const float *b) { *o = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
NOINLINE void f_conv(double *o, float *p, float a, double b) { *o = a; *p = (float)b; }

#ifdef NATIVE
#include <stdio.h>
#include <string.h>
#define SYM(x) x
#else
#define SYM(x) x
#endif

// Everything is driven from one entry so the same results are produced on both sides.
static unsigned long long g_hash = 14695981039346656037ULL;
int g_out[200000]; int g_n;
static void rec(unsigned v) { g_out[g_n++] = (int)v; g_hash = (g_hash ^ v) * 1099511628211ULL; }
static unsigned bits(float f) { union { float f; unsigned u; } x; x.f = f; return x.u; }
static void recd(double d) { union { double d; unsigned u[2]; } x; x.d = d; rec(x.u[0]); rec(x.u[1]); }

int g_vals[] = { 0, 1, -1, 2, -2, 7, 100, -100, 65535, -65536, 2147483647, -2147483647 - 1, 0x12345678 };
float g_fvals[] = { 0.0f, 1.0f, -1.0f, 0.5f, 3.25f, -1000.5f, 1e6f };
#define NV 13
#define NF 7
int g_buf[64]; char g_s[32], g_d[32];

NOINLINE unsigned run_all(void) {
  for (int i = 0; i < NV; i++) for (int j = 0; j < NV; j++) {
    int a = g_vals[i], b = g_vals[j];
    rec(t_add(a, b)); rec(t_sub_flags(a, b)); rec(t_unsigned(a, b)); rec(t_mul(a, b));
    if (!(a == -2147483647 - 1 && b == -1)) { rec(t_div(a, b)); rec(t_mod(a, b)); }
    rec(t_udiv(a, b));
    long long m = t_mul64(a, b); rec((unsigned)m); rec((unsigned)(m >> 32));
    long long p = t_add64(((long long)a << 32) | (unsigned)b, ((long long)b << 32) | (unsigned)a); rec((unsigned)p); rec((unsigned)(p >> 32));
    long long q = t_sub64(((long long)a << 32) | (unsigned)b, ((long long)b << 32) | (unsigned)a); rec((unsigned)q); rec((unsigned)(q >> 32));
    rec(t_shift(a, b)); rec(t_char((signed char)a, (signed char)b)); rec(t_short((short)a, (short)b)); rec(t_uchar((unsigned char)a));
    rec(t_indirect(i & 1, a)); rec(t_virtual(j & 1, a, b));
  }
  for (int i = 0; i < 40; i++) rec(t_loop(i));
  for (int i = 0; i < 15; i++) rec(t_fib(i));
  for (int i = -1; i < 9; i++) rec(t_switch(i));
  rec(t_mem(g_buf, 64));
  for (int i = 0; i < 32; i++) g_s[i] = (char)(i * 5);
  rec(t_copy(g_d, g_s, 32));
  float fo[4]; double dO[4]; float v1[3] = {1.5f, -2.0f, 3.0f}, v2[3] = {4.0f, 5.5f, -6.25f};
  for (int i = 0; i < NF; i++) for (int j = 0; j < NF; j++) {
    float a = g_fvals[i], b = g_fvals[j];
    f_arith(fo, a, b); for (int k = 0; k < 4; k++) rec(bits(fo[k]));
    d_arith(dO, a, b); for (int k = 0; k < 4; k++) recd(dO[k]);
    rec(f_cmp(a, b)); rec(d_cmp(a, b)); rec(f_toint(a));
    float o; double d; i_tof(&o, &d, (int)a * 3); rec(bits(o)); recd(d);
    f_conv(&d, &o, a, (double)b * 1.5); recd(d); rec(bits(o));
  }
  rec(f_toint(3e9f)); rec(f_toint(-3e9f)); rec(f_toint(g_fvals[0] / g_fvals[0])); rec(f_toint(-2147483648.0f));
  f_dot(fo, v1, v2); rec(bits(fo[0]));
  return (unsigned)(g_hash ^ (g_hash >> 32));
}

#ifdef NATIVE
int main(void) { unsigned h = run_all(); printf("%u\n", h); FILE *f = fopen("out/native.log", "wb"); fwrite(g_out, 4, g_n, f); fclose(f); return 0; }
#else
void _start(void) { run_all(); for (;;) {} }
#endif
