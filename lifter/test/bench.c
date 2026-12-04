// Speed comparison, native vs lifted, on workloads shaped like game code. Own code only.
#define NOINLINE __attribute__((noinline))
typedef struct { float x, y, z; } Vec;
#define N 4096
Vec g_a[N], g_b[N], g_c[N];
int g_arr[N * 4];
char g_s1[4096], g_s2[4096];
float sqrtf_(float v) { float r; __asm__("sqrtss %1, %0" : "=x"(r) : "x"(v)); return r; }

// float math: dot, cross, normalize over arrays, as in physics and movement code
NOINLINE float w_vector(int rounds) {
  float acc = 0;
  for (int r = 0; r < rounds; r++)
    for (int i = 0; i < N; i++) {
      Vec a = g_a[i], b = g_b[i], c;
      c.x = a.y * b.z - a.z * b.y; c.y = a.z * b.x - a.x * b.z; c.z = a.x * b.y - a.y * b.x;
      float l = sqrtf_(c.x * c.x + c.y * c.y + c.z * c.z) + 1.0f;
      c.x /= l; c.y /= l; c.z /= l;
      g_c[i] = c;
      acc += c.x * a.x + c.y * a.y + c.z * a.z;
    }
  return acc;
}
// branchy integers and memory: quicksort
NOINLINE void qs(int *v, int lo, int hi) {
  while (lo < hi) {
    int p = v[(lo + hi) / 2], i = lo, j = hi;
    while (i <= j) { while (v[i] < p) i++; while (v[j] > p) j--; if (i <= j) { int t = v[i]; v[i] = v[j]; v[j] = t; i++; j--; } }
    if (j - lo < hi - i) { qs(v, lo, j); lo = i; } else { qs(v, i, hi); hi = j; }
  }
}
NOINLINE unsigned w_sort(int rounds) {
  unsigned s = 0, x = 12345;
  for (int r = 0; r < rounds; r++) {
    for (int i = 0; i < N * 4; i++) { x = x * 1103515245u + 12345u; g_arr[i] = (int)(x >> 8); }
    qs(g_arr, 0, N * 4 - 1);
    s += g_arr[N];
  }
  return s;
}
// virtual calls through a vtable, the dominant call form in the game
struct Obj; typedef int (*vfn)(struct Obj *, int);
struct Obj { vfn *vt; int v; };
NOINLINE int m_add(struct Obj *o, int a) { return o->v + a; }
NOINLINE int m_xor(struct Obj *o, int a) { return o->v ^ a; }
NOINLINE int m_sub(struct Obj *o, int a) { return a - o->v; }
vfn g_vt1[2] = { m_add, m_xor }, g_vt2[2] = { m_sub, m_add };
struct Obj g_objs[16];
NOINLINE int w_virtual(int rounds) {
  int a = 1;
  for (int r = 0; r < rounds; r++) for (int i = 0; i < 1000000; i++) { struct Obj *o = &g_objs[i & 15]; a = o->vt[i & 1](o, a); }
  return a;
}
// direct calls
NOINLINE int leaf(int a, int b) { return a + b * 3; }
NOINLINE int w_calls(int rounds) { int a = 1; for (int r = 0; r < rounds; r++) for (int i = 0; i < 1000000; i++) a = leaf(a, i); return a; }
// strings: hashing and comparing, as in name lookups
NOINLINE unsigned w_string(int rounds) {
  unsigned h = 0;
  for (int r = 0; r < rounds; r++) {
    for (int i = 0; i < 4095; i++) { h = h * 31 + (unsigned char)g_s1[i]; if (g_s1[i] != g_s2[i]) h++; }
  }
  return h;
}
// x87: double math the way old CRT paths do it
NOINLINE double w_x87(int rounds) {
  double r = 0;
  for (int n = 0; n < rounds * 1000000; n++) __asm__ volatile("fldl %1\n fmull %1\n fld1\n faddp\n fsqrt\n fstpl %0" : "=m"(r) : "m"(r));
  return r;
}
NOINLINE void setup(void) {
  for (int i = 0; i < N; i++) { g_a[i].x = (float)(i % 7) + 0.5f; g_a[i].y = (float)(i % 11) - 3.0f; g_a[i].z = (float)(i % 3) * 2.0f; g_b[i].x = (float)(i % 5) - 1.5f; g_b[i].y = (float)(i % 13); g_b[i].z = 1.25f; }
  for (int i = 0; i < 16; i++) { g_objs[i].vt = i & 1 ? g_vt1 : g_vt2; g_objs[i].v = i * 3; }
  for (int i = 0; i < 4096; i++) { g_s1[i] = (char)(i * 7); g_s2[i] = (char)(i * 7 + (i % 100 == 0)); }
}
#ifdef NATIVE
#include <stdio.h>
#include <time.h>
#define RUN(f, n) do { struct timespec a, b; clock_gettime(CLOCK_MONOTONIC, &a); volatile double v = (double)f(n); clock_gettime(CLOCK_MONOTONIC, &b); printf("%s %.1f %.6g\n", #f, (b.tv_sec - a.tv_sec) * 1e3 + (b.tv_nsec - a.tv_nsec) / 1e6, v); } while (0)
int main(void) { setup(); RUN(w_vector, 2000); RUN(w_sort, 20); RUN(w_virtual, 100); RUN(w_calls, 200); RUN(w_string, 20000); RUN(w_x87, 20); return 0; }
#else
void _start(void) { for (;;) {} }
#endif
