// Second differential test: x87, packed SSE and the rarer integer instructions, forced with inline asm and intrinsics.
// The x87 runs with a 53-bit control word on both sides (the Win32 default), so basic arithmetic must match bit for bit.
// Transcendental results come from different math libraries, so they are compared after rounding to 5 decimals.
#include <emmintrin.h>
#define NOINLINE __attribute__((noinline))

#ifdef NATIVE
#include <stdio.h>
#endif

static unsigned long long g_hash = 14695981039346656037ULL;
int g_out[200000]; int g_n;
static void rec(unsigned v) { g_out[g_n++] = (int)v; g_hash = (g_hash ^ v) * 1099511628211ULL; }
static void recd(double d) { union { double d; unsigned u[2]; } x; x.d = d; rec(x.u[0]); rec(x.u[1]); }
static void recf(float f) { union { float f; unsigned u; } x; x.f = f; rec(x.u); }
static void recv(__m128i v) { union { __m128i v; unsigned u[4]; } x; x.v = v; for (int k = 0; k < 4; k++) rec(x.u[k]); }
static void recps(__m128 v) { recv(_mm_castps_si128(v)); }
static void recpd(__m128d v) { recv(_mm_castpd_si128(v)); }

double g_a[] = { 0.0, 1.0, -1.0, 0.5, 3.25, -1000.5, 1e6, 1.5, 2.5, -2.5, 0.1, 123456.789 };
#define NA 12
int g_i[] = { 0, 1, -1, 7, -100, 65535, 2147483647, -2147483647 - 1, 0x12345678, 0x80, 0x7f };
#define NI 11
float g_vf[8] = { 1.5f, -2.25f, 3.0f, 1000.5f, 0.25f, -7.0f, 2.0f, -0.0f };
double g_vd[4] = { 1.5, -2.25, 1e10, -0.125 };
int g_vi[8] = { 1, -2, 0x7fffffff, -2147483647 - 1, 100, 200, -300, 0x01020304 };

// ---- x87 arithmetic, every form
NOINLINE void x_ops(double *o, double a, double b, float f, int n, short h) {
  __asm__ volatile("fldl %1\n fldl %2\n faddp\n fstpl 0(%0)\n"
                   "fldl %1\n fldl %2\n fsubp\n fstpl 8(%0)\n"
                   "fldl %1\n fldl %2\n fsubrp\n fstpl 16(%0)\n"
                   "fldl %1\n fldl %2\n fmulp\n fstpl 24(%0)\n"
                   "fldl %1\n fldl %2\n fld %%st(1)\n fadd %%st(1), %%st\n fstpl 32(%0)\n fstp %%st(0)\n fstp %%st(0)\n"
                   "fldl %1\n fadds %3\n fstpl 40(%0)\n"
                   "fldl %1\n fsubs %3\n fstpl 48(%0)\n"
                   "fldl %1\n fsubrs %3\n fstpl 56(%0)\n"
                   "fldl %1\n fmull %2\n fstpl 64(%0)\n"
                   "fldl %1\n fiaddl %4\n fstpl 72(%0)\n"
                   "fldl %1\n fisubl %4\n fstpl 80(%0)\n"
                   "fldl %1\n fisubrl %4\n fstpl 88(%0)\n"
                   "fldl %1\n fimull %4\n fstpl 96(%0)\n"
                   "fldl %1\n fimuls %5\n fstpl 104(%0)\n"
                   "fldl %1\n fchs\n fstpl 112(%0)\n"
                   "fldl %1\n fabs\n fstpl 120(%0)\n"
                   "fldl %1\n fldl %2\n fxch %%st(1)\n fstpl 128(%0)\n fstpl 136(%0)\n"
                   "filds %5\n fstpl 144(%0)\n"
                   "fildl %4\n fstpl 152(%0)\n"
                   "fld1\n fstpl 160(%0)\n fldz\n fstpl 168(%0)\n fldpi\n fstpl 176(%0)\n"
                   : : "r"(o), "m"(a), "m"(b), "m"(f), "m"(n), "m"(h) : "memory", "st", "st(1)", "st(2)", "st(3)");
}
NOINLINE void x_div(double *o, double a, double b, int n) {
  __asm__ volatile("fldl %1\n fldl %2\n fdivp\n fstpl 0(%0)\n"
                   "fldl %1\n fldl %2\n fdivrp\n fstpl 8(%0)\n"
                   "fldl %1\n fidivl %3\n fstpl 16(%0)\n"
                   "fldl %1\n fidivrl %3\n fstpl 24(%0)\n"
                   : : "r"(o), "m"(a), "m"(b), "m"(n) : "memory", "st", "st(1)");
}
NOINLINE void x_sqrt(double *o, double a) { __asm__ volatile("fldl %1\n fsqrt\n fstpl 0(%0)\n" : : "r"(o), "m"(a) : "memory", "st"); }
// fnstsw C3 C2 C0 with fcom, fcomp, fcompp, fucom*, ficom, then sahf
NOINLINE unsigned x_cmp(double a, double b, int n) {
  unsigned short s1, s2, s3, s4, s5, s6; unsigned char r;
  __asm__ volatile("fldl %6\n fldl %7\n fcom %%st(1)\n fnstsw %0\n fstp %%st(0)\n fstp %%st(0)\n"
                   "fldl %6\n fcompl %7\n fnstsw %1\n"
                   "fldl %6\n fldl %7\n fcompp\n fnstsw %2\n"
                   "fldl %6\n fldl %7\n fucompp\n fnstsw %3\n"
                   "fldl %6\n fldl %7\n fucomp %%st(1)\n fnstsw %4\n fstp %%st(0)\n"
                   "fldl %6\n ficoml %8\n fnstsw %5\n fstp %%st(0)\n"
                   : "=m"(s1), "=m"(s2), "=m"(s3), "=m"(s4), "=m"(s5), "=m"(s6)
                   : "m"(a), "m"(b), "m"(n) : "st", "st(1)", "st(2)");
  __asm__ volatile("mov %1, %%ax\n sahf\n setb %0\n" : "=q"(r) : "m"(s1) : "ax");
  return ((s1 & 0x4500u) | (s2 & 0x4500u) >> 1 | (s3 & 0x4500u) >> 2 | (s4 & 0x4500u) >> 3) ^ ((unsigned)(s5 & 0x4500u) << 3) ^ ((unsigned)(s6 & 0x4500u) << 6) ^ ((unsigned)r << 30);
}
NOINLINE unsigned x_comi(double a, double b) {
  unsigned char c, z, p;
  __asm__ volatile("fldl %4\n fldl %3\n fcomip %%st(1)\n setb %0\n sete %1\n setp %2\n fstp %%st(0)\n" : "=q"(c), "=q"(z), "=q"(p) : "m"(a), "m"(b) : "st", "st(1)");
  return c | z << 1 | p << 2;
}
// fcmovcc after fucomip: each of the 8 conditions picks a (moved) or b (kept), packed into one bit per condition
NOINLINE unsigned x_fcmov(double a, double b) {
  unsigned r = 0; double v;
#define FCM(op, k) __asm__ volatile("fldl %2\n fldl %1\n fucomi %%st(1)\n fxch\n " op " %%st(1), %%st\n fstpl %0\n fstp %%st(0)\n" : "=m"(v) : "m"(a), "m"(b) : "st", "st(1)", "cc"); r |= (v == a) << k;
  FCM("fcmovb", 0) FCM("fcmove", 1) FCM("fcmovbe", 2) FCM("fcmovu", 3) FCM("fcmovnb", 4) FCM("fcmovne", 5) FCM("fcmovnbe", 6) FCM("fcmovnu", 7)
#undef FCM
  return r;
}
// rounding: fistp in each mode, frndint, fist 16/32/64, fisttp 32/64
NOINLINE void x_round(int *o, double a) {
  unsigned short cw, m[4] = { 0x27f, 0x67f, 0xa7f, 0xe7f };
  long long q; double d; short h;
  __asm__ volatile("fnstcw %0" : "=m"(cw));
  for (int k = 0; k < 4; k++) {
    __asm__ volatile("fldcw %0" : : "m"(m[k]));
    __asm__ volatile("fldl %1\n fistpl %0\n" : "=m"(o[k]) : "m"(a) : "st");
    __asm__ volatile("fldl %1\n frndint\n fstpl %0\n" : "=m"(d) : "m"(a) : "st");
    o[4 + k] = (int)(d * 16.0);
    __asm__ volatile("fldl %1\n fistpll %0\n" : "=m"(q) : "m"(a) : "st");
    o[8 + k] = (int)q; o[12 + k] = (int)(q >> 32);
    __asm__ volatile("fldl %1\n fists %0\n fstp %%st(0)\n" : "=m"(h) : "m"(a) : "st");
    o[16 + k] = h;
    // fisttp truncates whatever the mode
    __asm__ volatile("fldl %1\n fisttpl %0\n" : "=m"(o[20 + k]) : "m"(a) : "st");
    __asm__ volatile("fldl %1\n fisttpll %0\n" : "=m"(q) : "m"(a) : "st");
    o[24 + k] = (int)q;
  }
  __asm__ volatile("fldcw %0" : : "m"(cw));
}
NOINLINE int rnd5(double d) { return (int)(d * 100000.0); }
NOINLINE void x_trig(int *o, double a, double b) {
  double t[12];
  __asm__ volatile("fldl %1\n fsin\n fstpl 0(%0)\n"
                   "fldl %1\n fcos\n fstpl 8(%0)\n"
                   "fldl %1\n fsincos\n fstpl 16(%0)\n fstpl 24(%0)\n"
                   "fldl %1\n fptan\n fstp %%st(0)\n fstpl 32(%0)\n"
                   "fldl %1\n fldl %2\n fpatan\n fstpl 40(%0)\n"
                   : : "r"(t), "m"(a), "m"(b) : "memory", "st", "st(1)");
  for (int k = 0; k < 6; k++) o[k] = rnd5(t[k]);
}
NOINLINE void x_exp(double *o, double a, double b) {
  __asm__ volatile("fldl %2\n fldl %1\n fyl2x\n fstpl 0(%0)\n"
                   "fldl %2\n fldl %1\n fscale\n fstpl 8(%0)\n fstp %%st(0)\n"
                   "fldln2\n fstpl 16(%0)\n fldl2e\n fstpl 24(%0)\n fldlg2\n fstpl 32(%0)\n fldl2t\n fstpl 40(%0)\n"
                   : : "r"(o), "m"(a), "m"(b) : "memory", "st", "st(1)");
}
NOINLINE double x_f2xm1(double a) { double r; __asm__ volatile("fldl %1\n f2xm1\n fstpl %0\n" : "=m"(r) : "m"(a) : "st"); return r; }
NOINLINE double x_prem(double a, double b) { double r; unsigned short s; __asm__ volatile("fldl %3\n fldl %2\n 1: fprem\n fnstsw %%ax\n sahf\n jp 1b\n fstpl %0\n fstp %%st(0)\n" : "=m"(r), "=m"(s) : "m"(a), "m"(b) : "ax", "st", "st(1)", "cc"); return r; }
NOINLINE unsigned x_fxam(double a) { unsigned short s; __asm__ volatile("fldl %1\n fxam\n fnstsw %0\n fstp %%st(0)\n" : "=m"(s) : "m"(a) : "st"); return s & 0x4700; }
NOINLINE void x_tbyte(double *o, double a) { unsigned char b[12]; __asm__ volatile("fldl %2\n fstpt %1\n fldt %1\n fstpl %0\n" : "=m"(*o), "=m"(b) : "m"(a) : "st"); }

// ---- integer
NOINLINE unsigned i_xadd(unsigned a, unsigned b) { unsigned m = a, r = b; unsigned char c; __asm__ volatile("lock xadd %1, %0\n setc %2" : "+m"(m), "+r"(r), "=q"(c) : : "cc"); return m ^ (r * 3) ^ ((unsigned)c << 31); }
NOINLINE unsigned i_cmpxchg(unsigned m, unsigned acc, unsigned s) { unsigned char z; __asm__ volatile("lock cmpxchg %3, %0\n sete %1" : "+m"(m), "=q"(z), "+a"(acc) : "r"(s) : "cc"); return m ^ (acc * 5) ^ ((unsigned)z << 31); }
NOINLINE unsigned i_cmpxchg8(unsigned char m, unsigned acc, unsigned char s) { __asm__ volatile("cmpxchg %2, %0" : "+m"(m), "+a"(acc) : "q"(s) : "cc"); return m | acc << 8; }
NOINLINE unsigned i_bsf(unsigned a) { unsigned r = 99; unsigned char z; __asm__ volatile("bsf %2, %0\n setz %1" : "+r"(r), "=q"(z) : "r"(a) : "cc"); return r | (unsigned)z << 16; }
NOINLINE unsigned i_bsr(unsigned a) { unsigned r = 99; unsigned char z; __asm__ volatile("bsr %2, %0\n setz %1" : "+r"(r), "=q"(z) : "r"(a) : "cc"); return r | (unsigned)z << 16; }
NOINLINE unsigned i_bt(unsigned a, unsigned n) {
  unsigned s = a, r = a, c = a; unsigned char c1, c2, c3, c4;
  __asm__ volatile("bt %5, %4\n setc %0\n" : "=q"(c1) : [d]"r"(a), [e]"r"(a), [g]"r"(a), "r"(a), "r"(n) : "cc");
  __asm__ volatile("bts %2, %0\n setc %1" : "+r"(s), "=q"(c2) : "r"(n) : "cc");
  __asm__ volatile("btr %2, %0\n setc %1" : "+r"(r), "=q"(c3) : "r"(n) : "cc");
  __asm__ volatile("btc $5, %0\n setc %1" : "+r"(c), "=q"(c4) : : "cc");
  return s ^ (r * 3) ^ (c * 7) ^ ((unsigned)c1 | c2 << 1 | c3 << 2 | c4 << 3) << 28;
}
NOINLINE unsigned i_shld(unsigned a, unsigned b, unsigned n) { unsigned char z, s, c; unsigned x = a; __asm__ volatile("cmp %%esp, %%esp\n shld %%cl, %2, %0\n setz %1\n" : "+r"(x), "=q"(z) : "r"(b), "c"(n) : "cc"); (void)s; (void)c; return x ^ (unsigned)z << 31; }
NOINLINE unsigned i_shrd(unsigned a, unsigned b, unsigned n) { unsigned char z; unsigned x = a; __asm__ volatile("cmp %%esp, %%esp\n shrd %%cl, %2, %0\n setz %1\n" : "+r"(x), "=q"(z) : "r"(b), "c"(n) : "cc"); return x ^ (unsigned)z << 31; }
NOINLINE unsigned i_shldc(unsigned a, unsigned b) { unsigned char c; unsigned x = a; __asm__ volatile("shld $1, %2, %0\n setc %1" : "+r"(x), "=q"(c) : "r"(b) : "cc"); return x ^ (unsigned)c << 30; }
NOINLINE unsigned i_rcr(unsigned a, unsigned c0) { unsigned char c; unsigned x = a; __asm__ volatile("clc\n test %2, %2\n jz 1f\n stc\n 1: rcr $3, %0\n setc %1" : "+r"(x), "=q"(c) : "r"(c0) : "cc"); return x ^ (unsigned)c << 29; }
NOINLINE unsigned i_rcl(unsigned a, unsigned c0) { unsigned char c; unsigned x = a; __asm__ volatile("clc\n test %2, %2\n jz 1f\n stc\n 1: rcl $5, %0\n setc %1" : "+r"(x), "=q"(c) : "r"(c0) : "cc"); return x ^ (unsigned)c << 29; }
NOINLINE unsigned i_rot8(unsigned a) { unsigned char l = a, r = a; unsigned short w = a, v = a; __asm__ volatile("rolb $3, %0\n rorb $2, %1\n rolw $5, %2\n rorw $7, %3" : "+q"(l), "+q"(r), "+r"(w), "+r"(v) : : "cc"); return l | r << 8 | (unsigned)(w ^ v) << 16; }
NOINLINE unsigned i_rot32(unsigned a) { unsigned l = a, r = a; unsigned char c; __asm__ volatile("roll $9, %0\n rorl $4, %1\n setc %2" : "+r"(l), "+r"(r), "=q"(c) : : "cc"); return l ^ (r * 3) ^ (unsigned)c << 31; }
char g_str[32] = "hello, lifted world"; char g_dst[32];
NOINLINE unsigned i_scas(void) { unsigned c = 32; char *d = g_str; __asm__ volatile("cld\n xor %%eax, %%eax\n repne scasb" : "+c"(c), "+D"(d) : : "eax", "memory", "cc"); return (32 - c - 1) | (unsigned)(d - g_str) << 8; }
NOINLINE unsigned i_cmps(const char *a, const char *b, unsigned n) { unsigned char e; __asm__ volatile("cld\n repe cmpsb\n sete %0" : "=q"(e), "+S"(a), "+D"(b), "+c"(n) : : "memory", "cc"); return e | n << 8; }
NOINLINE unsigned i_lods(void) { unsigned r = 0; const char *s = g_str; __asm__ volatile("cld\n lodsb\n lodsb\n lodsl" : "+a"(r), "+S"(s) : : "memory"); return r ^ (unsigned)(s - g_str); }
NOINLINE unsigned i_std(void) { char *d = g_dst + 15; const char *s = g_str + 15; unsigned c = 16; __asm__ volatile("std\n rep movsb\n cld" : "+D"(d), "+S"(s), "+c"(c) : : "memory"); return g_dst[0] | g_dst[15] << 8 | (unsigned)(d - g_dst + 1) << 16; }
NOINLINE unsigned i_movs(void) { char *d = g_dst; const char *s = g_str; unsigned c = 4; __asm__ volatile("cld\n rep movsl" : "+D"(d), "+S"(s), "+c"(c) : : "memory"); return g_dst[0] | g_dst[15] << 8; }
NOINLINE unsigned i_stos(void) { char *d = g_dst; unsigned c = 3; __asm__ volatile("cld\n rep stosl" : "+D"(d), "+c"(c) : "a"(0x41424344) : "memory"); return g_dst[0] | g_dst[11] << 8; }
NOINLINE unsigned i_xlat(unsigned a) { unsigned r = a; __asm__ volatile("xlatb" : "+a"(r) : "b"(g_str) : "memory"); return r; }
NOINLINE unsigned i_flags(unsigned a, unsigned b) { unsigned f, g; __asm__ volatile("cmp %3, %2\n pushf\n pop %0\n push %0\n popf\n pushf\n pop %1" : "=r"(f), "=r"(g) : "r"(a), "r"(b) : "cc"); return (f & 0x8c5) | (g & 0x8c5) << 16; }

// ---- packed SSE
NOINLINE void s_all(float *f, double *d, int *n) {
  __m128 a = _mm_loadu_ps(f), b = _mm_loadu_ps(f + 4);
  __m128d x = _mm_loadu_pd(d), y = _mm_loadu_pd(d + 2);
  __m128i p = _mm_loadu_si128((__m128i *)n), q = _mm_loadu_si128((__m128i *)(n + 4));
  recpd(_mm_cvtps_pd(a)); recpd(_mm_cvtps_pd(b)); recps(_mm_cvtpd_ps(x)); recps(_mm_cvtpd_ps(y));
  recps(_mm_cvtepi32_ps(p)); recpd(_mm_cvtepi32_pd(q));
  recps(_mm_shuffle_ps(a, b, 0x1b)); recps(_mm_shuffle_ps(a, b, 0xe4)); recps(_mm_shuffle_ps(a, a, 0x00));
  recv(_mm_shuffle_epi32(p, 0x4e)); recv(_mm_shuffle_epi32(q, 0x39));
  recps(_mm_unpacklo_ps(a, b)); recps(_mm_unpackhi_ps(a, b)); recpd(_mm_unpacklo_pd(x, y)); recpd(_mm_unpackhi_pd(x, y));
  recv(_mm_unpacklo_epi32(p, q)); recv(_mm_unpackhi_epi32(p, q)); recv(_mm_unpacklo_epi64(p, q)); recv(_mm_unpackhi_epi64(p, q));
  recps(_mm_movelh_ps(a, b)); recps(_mm_movehl_ps(a, b));
  __m128 l = a; l = _mm_loadl_pi(l, (__m64 *)f); recps(l); l = _mm_loadh_pi(l, (__m64 *)(f + 4)); recps(l);
  double sd[2]; __m128d l2 = _mm_loadl_pd(x, d + 2); recpd(l2); l2 = _mm_loadh_pd(l2, d + 3); recpd(l2);
  _mm_storel_pd(sd, y); _mm_storeh_pd(sd + 1, y); recd(sd[0]); recd(sd[1]);
  float sf[4]; _mm_storel_pi((__m64 *)sf, a); _mm_storeh_pi((__m64 *)(sf + 2), a); for (int k = 0; k < 4; k++) recf(sf[k]);
  rec(_mm_extract_epi16(p, 0)); rec(_mm_extract_epi16(p, 5)); recv(_mm_insert_epi16(p, 0x7777, 3));
  recps(_mm_cmpeq_ps(a, b)); recps(_mm_cmplt_ps(a, b)); recps(_mm_cmple_ps(a, b)); recps(_mm_cmpunord_ps(a, b)); recps(_mm_cmpneq_ps(a, b)); recps(_mm_cmpnlt_ps(a, b)); recps(_mm_cmpnle_ps(a, b)); recps(_mm_cmpord_ps(a, b));
  recps(_mm_cmplt_ss(a, b)); recps(_mm_cmpnle_ss(a, b)); recpd(_mm_cmplt_sd(x, y)); recpd(_mm_cmpneq_sd(x, y)); recpd(_mm_cmplt_pd(x, y)); recpd(_mm_cmpord_pd(x, y));
  recv(_mm_slli_epi64(p, 7)); recv(_mm_srli_epi64(p, 7)); recv(_mm_slli_epi32(p, 3)); recv(_mm_srli_epi32(p, 3)); recv(_mm_srai_epi32(p, 3)); recv(_mm_srai_epi32(p, 40));
  recv(_mm_slli_epi16(p, 2)); recv(_mm_srli_epi16(p, 2)); recv(_mm_srai_epi16(p, 2)); recv(_mm_slli_si128(p, 3)); recv(_mm_srli_si128(p, 5));
  __m128i c1 = _mm_cvtsi32_si128(9), c2 = _mm_cvtsi32_si128(70);
  recv(_mm_sll_epi64(p, c1)); recv(_mm_srl_epi64(p, c1)); recv(_mm_sll_epi64(p, c2)); recv(_mm_sra_epi32(p, c2)); recv(_mm_sll_epi32(p, c1));
  recv(_mm_cmpeq_epi32(p, q)); recv(_mm_cmpeq_epi32(p, p)); recv(_mm_cmpeq_epi8(p, q)); recv(_mm_cmpeq_epi16(p, q)); recv(_mm_cmpgt_epi32(p, q)); recv(_mm_cmpgt_epi8(p, q)); recv(_mm_cmpgt_epi16(p, q));
  recv(_mm_add_epi8(p, q)); recv(_mm_add_epi16(p, q)); recv(_mm_add_epi32(p, q)); recv(_mm_add_epi64(p, q)); recv(_mm_sub_epi8(p, q)); recv(_mm_sub_epi16(p, q)); recv(_mm_sub_epi32(p, q)); recv(_mm_sub_epi64(p, q));
  recv(_mm_mullo_epi16(p, q)); recv(_mm_min_epi16(p, q)); recv(_mm_max_epi16(p, q));
  recv(_mm_and_si128(p, q)); recv(_mm_or_si128(p, q)); recv(_mm_xor_si128(p, q)); recv(_mm_andnot_si128(p, q));
  rec(_mm_movemask_epi8(p)); rec(_mm_movemask_ps(a)); rec(_mm_movemask_pd(x));
  recps(_mm_add_ps(a, b)); recps(_mm_sub_ps(a, b)); recps(_mm_mul_ps(a, b)); recps(_mm_div_ps(a, b)); recpd(_mm_add_pd(x, y)); recpd(_mm_sub_pd(x, y)); recpd(_mm_mul_pd(x, y)); recpd(_mm_div_pd(x, y));
  recps(_mm_sqrt_ps(_mm_mul_ps(a, a))); recpd(_mm_sqrt_pd(_mm_mul_pd(x, x)));
  recps(_mm_and_ps(a, b)); recps(_mm_or_ps(a, b)); recps(_mm_xor_ps(a, b)); recps(_mm_andnot_ps(a, b));
  recps(_mm_min_ps(a, b)); recps(_mm_max_ps(a, b)); recpd(_mm_min_pd(x, y)); recpd(_mm_max_pd(x, y));
  recps(_mm_min_ss(a, b)); recps(_mm_max_ss(a, b)); recpd(_mm_min_sd(x, y)); recpd(_mm_max_sd(x, y));
  __m128 nz = _mm_setr_ps(-0.0f, 0.0f, 1.0f, 2.0f), pz = _mm_setr_ps(0.0f, -0.0f, 1.0f, 3.0f);
  recps(_mm_min_ps(nz, pz)); recps(_mm_max_ps(nz, pz));
  rec(_mm_cvtss_si32(a)); rec(_mm_cvtss_si32(b)); rec(_mm_cvtsd_si32(x)); rec(_mm_cvtsd_si32(y));
  rec(_mm_getcsr() & 0xffc0); _mm_setcsr(_mm_getcsr());
  // estimates: hardware gives 12 bits, compare only to 3 decimals
  float e[4]; _mm_storeu_ps(e, _mm_rcp_ps(_mm_setr_ps(1, 2, 4, 8))); for (int k = 0; k < 4; k++) rec((int)(e[k] * 1000 + 0.5f));
  _mm_storeu_ps(e, _mm_rsqrt_ps(_mm_setr_ps(1, 4, 16, 64))); for (int k = 0; k < 4; k++) rec((int)(e[k] * 1000 + 0.5f));
  _mm_store_ss(e, _mm_rcp_ss(_mm_set_ss(4))); rec((int)(e[0] * 1000 + 0.5f));
  _mm_store_ss(e, _mm_rsqrt_ss(_mm_set_ss(4))); rec((int)(e[0] * 1000 + 0.5f));
}

NOINLINE unsigned run_all(void) {
  unsigned short pc = 0x27f; __asm__ volatile("fldcw %0" : : "m"(pc));
  double o[32]; int n[32];
  for (int i = 0; i < NA; i++) for (int j = 0; j < NA; j++) {
    double a = g_a[i], b = g_a[j];
    x_ops(o, a, b, (float)b, g_i[j % NI], (short)g_i[j % NI]); for (int k = 0; k < 23; k++) recd(o[k]);
    if (b != 0 && g_i[j % NI] != 0) { x_div(o, a, b, g_i[j % NI]); for (int k = 0; k < 4; k++) recd(o[k]); }
    rec(x_cmp(a, b, g_i[j % NI])); rec(x_comi(a, b)); rec(x_fcmov(a, b));
  }
  double nan = g_a[0] / g_a[0];
  rec(x_comi(nan, 1.0)); rec(x_fcmov(nan, 1.0)); rec(x_fcmov(1.0, nan)); rec(x_cmp(nan, 1.0, 1)); rec(x_fxam(nan));
  for (int i = 0; i < NA; i++) {
    double a = g_a[i];
    x_sqrt(o, a < 0 ? -a : a); recd(o[0]);
    x_round(n, a); for (int k = 0; k < 28; k++) if (a > -30000 && a < 30000) rec(n[k]);
    rec(x_fxam(a));
    x_tbyte(o, a); recd(o[0]);
    x_trig(n, a < 100 && a > -100 ? a : 0.5, g_a[(i + 1) % NA]); for (int k = 0; k < 6; k++) rec(n[k]);
    rec(rnd5(x_f2xm1(a > -1 && a < 1 ? a : 0.25)));
    if (a > 0) { x_exp(o, 2.5, a); rec(rnd5(o[0])); }
    x_exp(o, 3.0, 2.0); recd(o[1]); for (int k = 2; k < 6; k++) recd(o[k]);
    rec(rnd5(x_prem(a, 0.75)));
  }
  x_round(n, 1e30); rec(n[0]); rec(n[8]); rec(n[12]); rec(n[16]);
  for (int i = 0; i < NI; i++) for (int j = 0; j < NI; j++) {
    unsigned a = g_i[i], b = g_i[j];
    rec(i_xadd(a, b)); rec(i_cmpxchg(a, a, b)); rec(i_cmpxchg(a, b, a)); rec(i_cmpxchg8(a, a, b)); rec(i_cmpxchg8(a, b, a));
    rec(i_bt(a, b & 31)); rec(i_shld(a, b, (j * 3) & 31)); rec(i_shrd(a, b, (j * 3) & 31)); rec(i_shldc(a, b)); rec(i_rcr(a, b)); rec(i_rcl(a, b));
    rec(i_flags(a, b));
  }
  for (int i = 0; i < NI; i++) { rec(i_bsf(g_i[i])); rec(i_bsr(g_i[i])); rec(i_rot8(g_i[i])); rec(i_rot32(g_i[i])); rec(i_xlat(i)); }
  rec(i_scas()); rec(i_cmps("abcdef", "abcxef", 6)); rec(i_cmps("abc", "abc", 3)); rec(i_lods()); rec(i_std()); rec(i_movs()); rec(i_stos());
  s_all(g_vf, g_vd, g_vi);
  return (unsigned)(g_hash ^ (g_hash >> 32));
}

#ifdef NATIVE
int main(void) { unsigned h = run_all(); printf("%u\n", h); FILE *f = fopen("out/native.log", "wb"); fwrite(g_out, 4, g_n, f); fclose(f); return 0; }
#else
void _start(void) { run_all(); for (;;) {} }
#endif
