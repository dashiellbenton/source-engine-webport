// x86-32 -> WebAssembly static translator. Runs in the browser or node, and takes the code bytes as input, so a
// release ships this translator and never its output.
//
// Model: guest registers live in wasm globals at call boundaries and in wasm locals inside a function, guest memory is
// the wasm linear memory at the image's own addresses, and each guest function becomes one wasm function ()->() with a
// br_table dispatcher over its basic blocks. Each flag is computed only where function-wide liveness says it can be
// read. Anything not handled becomes a call to the `unimpl` import naming the mnemonic, so a gap aborts loudly when it
// is reached.
'use strict';
const { Decoder, DecoderOptions, Mnemonic, OpKind, Register, MemorySize, FlowControl } = require('iced-x86');
const { picTargets } = require('./discover.js');

// ---- wasm encoding
const uleb = (v) => { const o = []; v >>>= 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; o.push(b); } while (v); return o; };
const sleb = (v) => { const o = []; v |= 0; for (;;) { const b = v & 0x7f; v >>= 7; if ((v === 0 && !(b & 0x40)) || (v === -1 && (b & 0x40))) { o.push(b); return o; } o.push(b | 0x80); } };
const str = (s) => { const b = [...new TextEncoder().encode(s)]; return [...uleb(b.length), ...b]; };
const I32 = 0x7f, I64 = 0x7e, F32 = 0x7d, F64 = 0x7c, V128 = 0x7b;
const OP = {
  block: 0x02, loop: 0x03, if: 0x04, else: 0x05, end: 0x0b, br: 0x0c, br_if: 0x0d, br_table: 0x0e, ret: 0x0f, call: 0x10,
  call_indirect: 0x11, return_call: 0x12, return_call_indirect: 0x13, drop: 0x1a, select: 0x1b, lget: 0x20, lset: 0x21, ltee: 0x22, gget: 0x23, gset: 0x24,
  i32load: 0x28, i64load: 0x29, f32load: 0x2a, f64load: 0x2b, i32load8u: 0x2d, i32load8s: 0x2c, i32load16s: 0x2e, i32load16u: 0x2f,
  i32store: 0x36, i64store: 0x37, f32store: 0x38, f64store: 0x39, i32store8: 0x3a, i32store16: 0x3b,
  i32const: 0x41, i64const: 0x42, f32const: 0x43, f64const: 0x44,
  i32eqz: 0x45, i32eq: 0x46, i32ne: 0x47, i32lts: 0x48, i32ltu: 0x49, i32gts: 0x4a, i32gtu: 0x4b, i32les: 0x4c, i32leu: 0x4d, i32ges: 0x4e, i32geu: 0x4f,
  i64eqz: 0x50, i64ne: 0x52, i64gtu: 0x56,
  f32eq: 0x5b, f32ne: 0x5c, f32lt: 0x5d, f32gt: 0x5e, f64eq: 0x61, f64ne: 0x62, f64lt: 0x63, f64gt: 0x64,
  i32clz: 0x67, i32ctz: 0x68, i32popcnt: 0x69, i32add: 0x6a, i32sub: 0x6b, i32mul: 0x6c, i32divs: 0x6d, i32divu: 0x6e, i32rems: 0x6f, i32remu: 0x70,
  i32and: 0x71, i32or: 0x72, i32xor: 0x73, i32shl: 0x74, i32shrs: 0x75, i32shru: 0x76, i32rotl: 0x77, i32rotr: 0x78,
  i64add: 0x7c, i64mul: 0x7e, i64and: 0x83, i64divs: 0x7f, i64divu: 0x80, i64rems: 0x81, i64remu: 0x82, i64shl: 0x86, i64shrs: 0x87, i64shru: 0x88, i64or: 0x84,
  f32abs: 0x8b, f32neg: 0x8c, f32sqrt: 0x91, f32add: 0x92, f32sub: 0x93, f32mul: 0x94, f32div: 0x95, f32min: 0x96, f32max: 0x97,
  f64abs: 0x99, f64neg: 0x9a, f64ceil: 0x9b, f64floor: 0x9c, f64trunc: 0x9d, f64nearest: 0x9e, f64sqrt: 0x9f, f64add: 0xa0, f64sub: 0xa1, f64mul: 0xa2, f64div: 0xa3, f64min: 0xa4, f64max: 0xa5,
  i32wrapi64: 0xa7, i32truncf32s: 0xa8, i32truncf64s: 0xaa, i64extendi32s: 0xac, i64extendi32u: 0xad,
  f32converti32s: 0xb2, f32demotef64: 0xb6, f64converti32s: 0xb7, f64promotef32: 0xbb, i32reinterpf32: 0xbc, f32reinterpi32: 0xbe,
  i32extend8s: 0xc0, i32extend16s: 0xc1,
};
const SIMD = {
  load: 0x00, store: 0x0b, const: 0x0c, i32x4splat: 0x11, i32x4extract: 0x1b, i32x4replace: 0x1c, i64x2extract: 0x1d, i64x2replace: 0x1e,
  f32x4extract: 0x1f, f32x4replace: 0x20, f64x2extract: 0x21, f64x2replace: 0x22,
  not: 0x4d, and: 0x4e, andnot: 0x4f, or: 0x50, xor: 0x51,
  f32x4add: 0xe4, f32x4sub: 0xe5, f32x4mul: 0xe6, f32x4div: 0xe7, f32x4min: 0xe8, f32x4max: 0xe9, f32x4sqrt: 0xe3,
  f64x2add: 0xf0, f64x2sub: 0xf1, f64x2mul: 0xf2, f64x2div: 0xf3, f64x2sqrt: 0xef,
  i32x4add: 0xae, i32x4sub: 0xb1, i64x2add: 0xce, i64x2sub: 0xd1,
  f32x4lt: 0x43, f32x4eq: 0x41,
  i32x4truncf32x4s: 0xf8, f32x4converti32x4s: 0xfa,
};
const simd = (op, ...rest) => [0xfd, ...uleb(op), ...rest];
const memarg = (align = 0) => [align, 0];
// storeWatch (debug): the value type of each scalar store opcode
const STORE_TYPES = { 0x36: 0x7f, 0x37: 0x7e, 0x38: 0x7d, 0x39: 0x7c, 0x3a: 0x7f, 0x3b: 0x7f, 0x3c: 0x7e, 0x3d: 0x7e, 0x3e: 0x7e };

// ---- guest state: one global per register
const G = { eax: 0, ecx: 1, edx: 2, ebx: 3, esp: 4, ebp: 5, esi: 6, edi: 7, cf: 8, zf: 9, sf: 10, of: 11, pf: 12, df: 13, fsbase: 14, ftop: 15, fcw: 16, mxcsr: 17, fsw: 18 };
const XMM0 = 19; // 8 v128 globals follow
const GPR32 = { [Register.EAX]: G.eax, [Register.ECX]: G.ecx, [Register.EDX]: G.edx, [Register.EBX]: G.ebx, [Register.ESP]: G.esp, [Register.EBP]: G.ebp, [Register.ESI]: G.esi, [Register.EDI]: G.edi };
const GPR16 = { [Register.AX]: G.eax, [Register.CX]: G.ecx, [Register.DX]: G.edx, [Register.BX]: G.ebx, [Register.SP]: G.esp, [Register.BP]: G.ebp, [Register.SI]: G.esi, [Register.DI]: G.edi };
const GPR8L = { [Register.AL]: G.eax, [Register.CL]: G.ecx, [Register.DL]: G.edx, [Register.BL]: G.ebx };
const GPR8H = { [Register.AH]: G.eax, [Register.CH]: G.ecx, [Register.DH]: G.edx, [Register.BH]: G.ebx };
const xmmIndex = (r) => r - Register.XMM0;

const IMPORT_UNIMPL = 0, IMPORT_UNRESOLVED = 1, IMPORT_MATH = 2, IMPORT_FLD80 = 3, IMPORT_FST80 = 4; // math(op, x, y) for FSIN and friends
const N_IMPORTS = 5;
const MATH = { sin: 0, cos: 1, tan: 2, atan2: 3, yl2x: 4, f2xm1: 5, scale: 6, prem: 7, rdtsc: 100, fxam: 101, pause: 102 };

// x87 register file lives in guest memory at a fixed scratch address, one f64 per slot.
const X87_BASE = 0x1000;
const LOOKUP_BASE_DEFAULT = 0x2000;

const FLAG_BIT = { [G.of]: 1, [G.sf]: 2, [G.zf]: 4, [G.cf]: 0x10, [G.pf]: 0x20 }, ALL_FLAGS = 0x37; // iced's RflagsBits values

// Live flags after each instruction. Flags count as dead across calls and returns, true of compiled code in general.
function flagLiveness(insns) {
  const n = insns.length, index = new Map(insns.map((x, k) => [x.ip, k]));
  const read = new Uint8Array(n), kill = new Uint8Array(n), liveIn = new Uint8Array(n), liveOut = new Uint8Array(n);
  insns.forEach((x, k) => {
    const i = x.i, name = Mnemonic[i.mnemonic];
    read[k] = i.rflagsRead & ALL_FLAGS;
    // A shift by cl leaves flags alone when the count is 0, so it can't be relied on to overwrite them.
    const maybe = /^(Shl|Shr|Sar|Rol|Ror|Rcl|Rcr|Shld|Shrd)$/.test(name) && i.opKind(i.opCount - 1) === OpKind.Register;
    kill[k] = maybe ? 0 : (i.rflagsWritten | i.rflagsCleared | i.rflagsSet | i.rflagsUndefined) & ALL_FLAGS;
  });
  for (let changed = true; changed;) {
    changed = false;
    for (let k = n - 1; k >= 0; k--) {
      const x = insns[k], i = x.i;
      let out = 0;
      if (!i.isCallNear && !i.isCallNearIndirect) {
        if (!x.term && k + 1 < n) out |= liveIn[k + 1];
        if (x.branch !== undefined && index.has(x.branch)) out |= liveIn[index.get(x.branch)];
        if (x.table) for (const t of x.table) if (index.has(t)) out |= liveIn[index.get(t)];
      }
      const inn = read[k] | (out & ~kill[k]);
      if (out !== liveOut[k] || inn !== liveIn[k]) { liveOut[k] = out; liveIn[k] = inn; changed = true; }
    }
  }
  return liveOut;
}

const FLUSH = { flush: true }, RELOAD = { reload: true };
class FnLifter {
  constructor(mod, addr, insns) { this.m = mod; this.addr = addr; this.insns = insns; this.c = []; this.gaps = mod.gaps; this.locals = []; this.regs = new Map(); this.written = new Set(); this.liveFlags = ALL_FLAGS; }
  local(t) { this.locals.push(t); return this.locals.length - 1; }
  e(...b) {
    // Debug (storeWatch, with entryWord): before every scalar store, an address in [entryWord+12 word, + entryWord+16 word), set at run
    // time, records the instruction's address at entryWord + 8 and the address written at entryWord + 20.
    const vt = this.m.storeWatch && this.m.entryWord && b.length === 3 ? STORE_TYPES[b[0]] : 0;
    if (vt) {
      const W = this.m.entryWord, v = this.local(vt), a = this.local(I32), c = this.c, i32 = (x) => { c.push(OP.i32const, ...sleb(x | 0)); }, ld = (x) => { i32(x); c.push(OP.i32load, 0, 0); };
      c.push(OP.lset, ...uleb(v), OP.ltee, ...uleb(a));
      c.push(OP.lget, ...uleb(a)); ld(W + 12); c.push(OP.i32sub); ld(W + 16); c.push(OP.i32ltu, OP.if, 0x40);
      i32(W + 8); i32(this.curIp); c.push(OP.i32store, 2, 0); i32(W + 20); c.push(OP.lget, ...uleb(a), OP.i32store, 2, 0); c.push(OP.end);
      c.push(OP.lget, ...uleb(v));
    }
    for (const x of b) this.c.push(x);
  }
  i32c(v) { this.e(OP.i32const, ...sleb(v | 0)); }
  // Guest registers are cached in locals; placeholders in the code stream become the moves once the function's full set is known.
  regLocal(g) { let l = this.regs.get(g); if (l === undefined) { l = this.local(g >= XMM0 ? V128 : I32); this.regs.set(g, l); } return l; }
  gg(g) { this.e(OP.lget, ...uleb(this.regLocal(g))); }
  gs(g) {
    const bit = FLAG_BIT[g];
    if (bit && !(this.liveFlags & bit)) return this.e(OP.drop);
    this.written.add(g); this.e(OP.lset, ...uleb(this.regLocal(g)));
  }
  flush() { this.c.push(FLUSH); }
  reload() { this.c.push(RELOAD); }
  expand() {
    const out = [];
    const load = () => { for (const [g, l] of this.regs) out.push(OP.gget, ...uleb(g), OP.lset, ...uleb(l)); };
    load();
    for (const x of this.c) {
      if (x === FLUSH) { for (const g of this.written) out.push(OP.lget, ...uleb(this.regs.get(g)), OP.gset, ...uleb(g)); } else if (x === RELOAD) load();
      else out.push(x);
    }
    return out;
  }
  lg(l) { this.e(OP.lget, ...uleb(l)); }
  ls(l) { this.e(OP.lset, ...uleb(l)); }
  op(n) { this.e(OP[n]); }

  ea(i) { // effective address of the memory operand
    let has = false;
    if (i.memoryBase !== Register.None) { this.gg(GPR32[i.memoryBase]); has = true; }
    if (i.memoryIndex !== Register.None) {
      this.gg(GPR32[i.memoryIndex]);
      if (i.memoryIndexScale > 1) { this.i32c(Math.log2(i.memoryIndexScale)); this.op('i32shl'); }
      if (has) this.op('i32add');
      has = true;
    }
    const d = Number(i.memoryDisplacement) | 0;
    if (d || !has) { this.i32c(d); if (has) this.op('i32add'); }
    if (i.memorySegment === Register.FS) { this.gg(G.fsbase); this.op('i32add'); }
  }
  opKind(i, n) { return [i.op0Kind, i.op1Kind, i.op2Kind][n]; }
  opReg(i, n) { return [i.op0Register, i.op1Register, i.op2Register][n]; }
  width(i, n) {
    const k = this.opKind(i, n);
    if (k === OpKind.Memory) return MemorySize_bytes(i.memorySize) * 8;
    if (k === OpKind.Register) { const r = this.opReg(i, n); if (r in GPR32) return 32; if (r in GPR16) return 16; return 8; }
    return 32;
  }
  get(i, n) { // push operand n zero-extended to i32
    const k = this.opKind(i, n);
    if (k === OpKind.Register) {
      const r = this.opReg(i, n);
      if (r in GPR32) return this.gg(GPR32[r]);
      if (r in GPR16) { this.gg(GPR16[r]); this.i32c(0xffff); return this.op('i32and'); }
      if (r in GPR8L) { this.gg(GPR8L[r]); this.i32c(0xff); return this.op('i32and'); }
      if (r in GPR8H) { this.gg(GPR8H[r]); this.i32c(8); this.op('i32shru'); this.i32c(0xff); return this.op('i32and'); }
      throw new Unsupported('reg ' + Register[r]);
    }
    if (k === OpKind.Memory) {
      this.ea(i);
      const w = MemorySize_bytes(i.memorySize);
      return this.e(w === 1 ? OP.i32load8u : w === 2 ? OP.i32load16u : OP.i32load, ...memarg());
    }
    const imm = i.immediate(n);
    this.i32c(Number(BigInt.asIntN(32, BigInt(imm))));
  }
  set(i, n, pushVal) { // pushVal pushes an i32; only the low bits of the operand width are kept
    const k = this.opKind(i, n);
    if (k === OpKind.Register) {
      const r = this.opReg(i, n);
      if (r in GPR32) { pushVal(); return this.gs(GPR32[r]); }
      if (r in GPR16) { const g = GPR16[r]; this.gg(g); this.i32c(~0xffff); this.op('i32and'); pushVal(); this.i32c(0xffff); this.op('i32and'); this.op('i32or'); return this.gs(g); }
      if (r in GPR8L) { const g = GPR8L[r]; this.gg(g); this.i32c(~0xff); this.op('i32and'); pushVal(); this.i32c(0xff); this.op('i32and'); this.op('i32or'); return this.gs(g); }
      if (r in GPR8H) { const g = GPR8H[r]; this.gg(g); this.i32c(~0xff00); this.op('i32and'); pushVal(); this.i32c(0xff); this.op('i32and'); this.i32c(8); this.op('i32shl'); this.op('i32or'); return this.gs(g); }
      throw new Unsupported('reg ' + Register[r]);
    }
    if (k === OpKind.Memory) {
      this.ea(i); pushVal();
      const w = MemorySize_bytes(i.memorySize);
      return this.e(w === 1 ? OP.i32store8 : w === 2 ? OP.i32store16 : OP.i32store, ...memarg());
    }
    throw new Unsupported('set kind');
  }
  // zf/sf/pf from the result held in local r, for width w
  szp(r, w) {
    const mask = w === 32 ? -1 : (1 << w) - 1;
    this.lg(r); if (w !== 32) { this.i32c(mask); this.op('i32and'); } this.op('i32eqz'); this.gs(G.zf);
    this.lg(r); this.i32c(w - 1); this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gs(G.sf);
    this.lg(r); this.i32c(0xff); this.op('i32and'); this.op('i32popcnt'); this.i32c(1); this.op('i32and'); this.op('i32eqz'); this.gs(G.pf);
  }
  cond(cc) { // push 0/1 for a condition code name
    const g = (x) => this.gg(x);
    switch (cc) {
      case 'o': return g(G.of);
      case 'no': g(G.of); return this.op('i32eqz');
      case 'b': return g(G.cf);
      case 'ae': g(G.cf); return this.op('i32eqz');
      case 'e': return g(G.zf);
      case 'ne': g(G.zf); return this.op('i32eqz');
      case 'be': g(G.cf); g(G.zf); return this.op('i32or');
      case 'a': g(G.cf); g(G.zf); this.op('i32or'); return this.op('i32eqz');
      case 's': return g(G.sf);
      case 'ns': g(G.sf); return this.op('i32eqz');
      case 'p': return g(G.pf);
      case 'np': g(G.pf); return this.op('i32eqz');
      case 'l': g(G.sf); g(G.of); return this.op('i32ne');
      case 'ge': g(G.sf); g(G.of); return this.op('i32eq');
      case 'le': g(G.zf); g(G.sf); g(G.of); this.op('i32ne'); return this.op('i32or');
      case 'g': g(G.zf); g(G.sf); g(G.of); this.op('i32ne'); this.op('i32or'); return this.op('i32eqz');
    }
    throw new Unsupported('cc ' + cc);
  }
  push32(pushVal) {
    // The operand is read before esp moves: `push [esp+8]` and `push esp` both use the old value.
    const t = this.local(I32); pushVal(); this.ls(t);
    this.gg(G.esp); this.i32c(4); this.op('i32sub'); this.gs(G.esp);
    this.gg(G.esp); this.lg(t); this.e(OP.i32store, ...memarg());
  }
  callGuest(target) {
    const idx = this.m.funcIndex.get(target);
    this.flush();
    const saved = this.saveRegs();
    if (idx !== undefined) this.e(OP.call, ...uleb(idx));
    else { this.i32c(target); this.e(OP.call, ...uleb(IMPORT_UNRESOLVED)); }
    this.reload();
    this.checkRegs(saved);
  }
  callDynamic(pushAddr) { this.flush(); const saved = this.saveRegs(); pushAddr(); this.e(OP.call, ...uleb(this.m.dispatchIndex)); this.reload(); this.checkRegs(saved); }
  // Debug mode: after each call, compare the callee-saved registers. A mismatch means a callee (often a stub with the wrong signature) unbalanced the stack.
  saveRegs() { if (!this.m.checkSaved) return null; const l = [G.ebx, G.esi, G.edi].map((g) => [g, this.local(I32)]); for (const [g, t] of l) { this.gg(g); this.ls(t); } return l; }
  checkRegs(l) {
    if (!l) return;
    for (const [g, t] of l) { this.gg(g); this.lg(t); this.op('i32ne'); this.e(OP.if, 0x40); this.i32c(1001); this.e(OP.f64const, ...f64bytes(this.curIp)); this.e(OP.f64const, ...f64bytes(g)); this.e(OP.call, ...uleb(IMPORT_MATH), OP.drop); this.e(OP.end); }
  }
  // ---- xmm
  xg(r) { this.gg(XMM0 + xmmIndex(r)); }
  xs(r) { this.gs(XMM0 + xmmIndex(r)); }
  isXmm(i, n) { return this.opKind(i, n) === OpKind.Register && this.opReg(i, n) >= Register.XMM0 && this.opReg(i, n) <= Register.XMM7; }
  f32src(i, n) { if (this.isXmm(i, n)) { this.xg(this.opReg(i, n)); this.e(...simd(SIMD.f32x4extract, 0)); } else { this.ea(i); this.e(OP.f32load, ...memarg()); } }
  f64src(i, n) { if (this.isXmm(i, n)) { this.xg(this.opReg(i, n)); this.e(...simd(SIMD.f64x2extract, 0)); } else { this.ea(i); this.e(OP.f64load, ...memarg()); } }
  v128src(i, n) { if (this.isXmm(i, n)) this.xg(this.opReg(i, n)); else { this.ea(i); this.e(...simd(SIMD.load, ...memarg())); } }
  scalar32(i, opname) { const d = this.opReg(i, 0); this.xg(d); this.xg(d); this.e(...simd(SIMD.f32x4extract, 0)); this.f32src(i, 1); if (opname) this.op(opname); this.e(...simd(SIMD.f32x4replace, 0)); this.xs(d); }
  scalar64(i, opname) { const d = this.opReg(i, 0); this.xg(d); this.xg(d); this.e(...simd(SIMD.f64x2extract, 0)); this.f64src(i, 1); if (opname) this.op(opname); this.e(...simd(SIMD.f64x2replace, 0)); this.xs(d); }
  packed(i, sop) { const d = this.opReg(i, 0); this.xg(d); this.v128src(i, 1); this.e(...simd(sop)); this.xs(d); }
  comi(i, isF64) { // sets zf,pf,cf as x86 does: unordered -> all 1
    const t = isF64 ? F64 : F32, a = this.local(t), b = this.local(t), src = isF64 ? 'f64src' : 'f32src';
    this.xg(this.opReg(i, 0)); this.e(...simd(isF64 ? SIMD.f64x2extract : SIMD.f32x4extract, 0)); this.ls(a);
    this[src](i, 1); this.ls(b);
    const P = isF64 ? 'f64' : 'f32';
    this.lg(a); this.lg(a); this.op(P + 'ne'); this.lg(b); this.lg(b); this.op(P + 'ne'); this.op('i32or'); const un = this.local(I32); this.ls(un);
    this.lg(un); this.gs(G.pf);
    this.lg(un); this.lg(a); this.lg(b); this.op(P + 'eq'); this.op('i32or'); this.gs(G.zf);
    this.lg(un); this.lg(a); this.lg(b); this.op(P + 'lt'); this.op('i32or'); this.gs(G.cf);
    this.i32c(0); this.gs(G.of); this.i32c(0); this.gs(G.sf);
  }
  // f64 on the wasm stack -> i32 as x86 truncates: out of range or NaN gives 0x80000000, where wasm would trap or saturate
  truncX86() {
    const f = this.local(F64); this.ls(f);
    this.lg(f); this.e(0xfc, 0x02); // i32.trunc_sat_f64_s
    this.i32c(-2147483648);
    this.lg(f); this.e(OP.f64const, ...f64bytes(-2147483649)); this.op('f64gt');
    this.lg(f); this.e(OP.f64const, ...f64bytes(2147483648)); this.op('f64lt');
    this.op('i32and');
    this.op('select');
  }
  // ---- x87: a stack of f64 in guest memory; 80-bit precision is not kept
  stAddr(n) { this.gg(G.ftop); this.i32c(n); this.op('i32add'); this.i32c(7); this.op('i32and'); this.i32c(3); this.op('i32shl'); this.i32c(this.m.x87Base); this.op('i32add'); }
  stGet(n) { this.stAddr(n); this.e(OP.f64load, ...memarg()); }
  stSet(n, pushF64) { this.stAddr(n); pushF64(); this.e(OP.f64store, ...memarg()); }
  fpush(pushF64) {
    const t = this.local(F64); pushF64(); this.ls(t);
    this.gg(G.ftop); this.i32c(7); this.op('i32add'); this.i32c(7); this.op('i32and'); this.gs(G.ftop);
    this.stSet(0, () => this.lg(t));
  }
  fpop() { this.gg(G.ftop); this.i32c(1); this.op('i32add'); this.i32c(7); this.op('i32and'); this.gs(G.ftop); }
  fmem(i) { // push the f64 value of a float memory operand
    this.ea(i);
    const w = MemorySize_bytes(i.memorySize);
    if (w === 4) { this.e(OP.f32load, ...memarg()); this.op('f64promotef32'); }
    else if (w === 8) this.e(OP.f64load, ...memarg());
    else throw new Unsupported('x87 mem size ' + w);
  }
  stReg(r) { return r - Register.ST0; }
  farith(i, opname, reverse, pop) {
    const a = this.local(F64);
    if (i.opCount === 1 && i.op0Kind === OpKind.Memory) {
      // st0 = st0 op mem
      const m = this.local(F64); this.fmem(i); this.ls(m);
      this.stSet(0, () => { if (reverse) { this.lg(m); this.stGet(0); } else { this.stGet(0); this.lg(m); } this.op(opname); });
      return;
    }
    const d = this.stReg(i.op0Register), s = this.stReg(i.op1Register);
    this.stGet(s); this.ls(a);
    this.stSet(d, () => { if (reverse) { this.lg(a); this.stGet(d); } else { this.stGet(d); this.lg(a); } this.op(opname); });
    if (pop) this.fpop();
  }
  fcomi(i, pop) {
    const a = this.local(F64), b = this.local(F64), un = this.local(I32);
    this.stGet(0); this.ls(a); this.stGet(this.stReg(i.op1Register)); this.ls(b);
    this.lg(a); this.lg(a); this.op('f64ne'); this.lg(b); this.lg(b); this.op('f64ne'); this.op('i32or'); this.ls(un);
    this.lg(un); this.gs(G.pf);
    this.lg(un); this.lg(a); this.lg(b); this.op('f64eq'); this.op('i32or'); this.gs(G.zf);
    this.lg(un); this.lg(a); this.lg(b); this.op('f64lt'); this.op('i32or'); this.gs(G.cf);
    this.i32c(0); this.gs(G.of); this.i32c(0); this.gs(G.sf);
    if (pop) this.fpop();
  }

  arith(i, name, f) { // binary ALU op with flags
    const w = this.width(i, 0), a = this.local(I32), b = this.local(I32), r = this.local(I32);
    this.get(i, 0); this.ls(a); this.get(i, 1); this.ls(b);
    f(a, b, r);
    if (name !== 'cmp' && name !== 'test') this.set(i, 0, () => this.lg(r));
    if (!this.flagsLive) return;
    const hi = w - 1;
    const bit = () => { this.i32c(hi); this.op('i32shru'); this.i32c(1); this.op('i32and'); };
    const msk = (l) => { this.lg(l); if (w !== 32) { this.i32c((1 << w) - 1); this.op('i32and'); } };
    if (name === 'add') {
      msk(r); msk(a); this.op('i32ltu'); this.gs(G.cf);
      this.lg(a); this.lg(r); this.op('i32xor'); this.lg(b); this.lg(r); this.op('i32xor'); this.op('i32and'); bit(); this.gs(G.of);
    } else if (name === 'sub' || name === 'cmp') {
      msk(a); msk(b); this.op('i32ltu'); this.gs(G.cf);
      this.lg(a); this.lg(b); this.op('i32xor'); this.lg(a); this.lg(r); this.op('i32xor'); this.op('i32and'); bit(); this.gs(G.of);
    } else { this.i32c(0); this.gs(G.cf); this.i32c(0); this.gs(G.of); }
    this.szp(r, w);
  }
  adcSbb(i, isAdc) {
    const w = this.width(i, 0), a = this.local(I32), b = this.local(I32), r = this.local(I32), cin = this.local(I32);
    this.gg(G.cf); this.ls(cin);
    this.get(i, 0); this.ls(a); this.get(i, 1); this.ls(b);
    this.lg(a); this.lg(b); this.op(isAdc ? 'i32add' : 'i32sub'); this.lg(cin); this.op(isAdc ? 'i32add' : 'i32sub'); this.ls(r);
    this.set(i, 0, () => this.lg(r));
    if (!this.flagsLive) return;
    const ext = (l) => { this.lg(l); if (w !== 32) { this.i32c((1 << w) - 1); this.op('i32and'); } this.op('i64extendi32u'); };
    const bit = () => { this.i32c(w - 1); this.op('i32shru'); this.i32c(1); this.op('i32and'); };
    if (isAdc) {
      ext(a); ext(b); this.op('i64add'); ext(cin); this.op('i64add'); this.e(OP.i64const, ...sleb64(w === 32 ? 0xffffffffn : BigInt((1 << w) - 1))); this.op('i64gtu'); this.gs(G.cf);
      this.lg(a); this.lg(r); this.op('i32xor'); this.lg(b); this.lg(r); this.op('i32xor'); this.op('i32and'); bit(); this.gs(G.of);
    } else {
      ext(b); ext(cin); this.op('i64add'); ext(a); this.op('i64gtu'); this.gs(G.cf);
      this.lg(a); this.lg(b); this.op('i32xor'); this.lg(a); this.lg(r); this.op('i32xor'); this.op('i32and'); bit(); this.gs(G.of);
    }
    this.szp(r, w);
  }
  incDec(i, isInc) { // leaves cf alone
    const w = this.width(i, 0), a = this.local(I32), r = this.local(I32);
    this.get(i, 0); this.ls(a); this.lg(a); this.i32c(1); this.op(isInc ? 'i32add' : 'i32sub'); this.ls(r);
    this.set(i, 0, () => this.lg(r));
    if (!this.flagsLive) return;
    const edge = isInc ? (1 << (w - 1)) : (w === 32 ? (1 << 31) - 1 : (1 << (w - 1)) - 1);
    this.lg(r); if (w !== 32) { this.i32c((1 << w) - 1); this.op('i32and'); } this.i32c(edge); this.op('i32eq'); this.gs(G.of);
    this.szp(r, w);
  }
  shift(i, kind) {
    const w = this.width(i, 0), a = this.local(I32), c = this.local(I32), r = this.local(I32);
    this.get(i, 0); this.ls(a);
    if (i.opCount < 2) this.i32c(1); else this.get(i, 1);
    this.i32c(31); this.op('i32and'); this.ls(c);
    // A zero count changes nothing, flags included.
    this.lg(c); this.e(OP.if, 0x40);
    if (kind === 'shl') { this.lg(a); this.lg(c); this.op('i32shl'); this.ls(r); }
    else if (kind === 'shr') { this.lg(a); this.lg(c); this.op('i32shru'); this.ls(r); }
    else { this.lg(a); if (w === 8) this.op('i32extend8s'); else if (w === 16) this.op('i32extend16s'); this.lg(c); this.op('i32shrs'); this.ls(r); }
    this.set(i, 0, () => this.lg(r));
    if (this.flagsLive) {
      if (kind === 'shl') { this.lg(a); this.i32c(w); this.lg(c); this.op('i32sub'); this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gs(G.cf); }
      else { this.lg(a); if (kind === 'sar') { if (w === 8) this.op('i32extend8s'); else if (w === 16) this.op('i32extend16s'); } this.lg(c); this.i32c(1); this.op('i32sub'); this.op(kind === 'sar' ? 'i32shrs' : 'i32shru'); this.i32c(1); this.op('i32and'); this.gs(G.cf); }
      if (kind === 'shl') { this.lg(r); this.i32c(w - 1); this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gg(G.cf); this.op('i32xor'); this.gs(G.of); }
      else if (kind === 'shr') { this.lg(a); this.i32c(w - 1); this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gs(G.of); }
      else { this.i32c(0); this.gs(G.of); }
      this.szp(r, w);
    }
    this.e(OP.end);
  }
  rot(i, left) {
    const w = this.width(i, 0), c = this.local(I32), a = this.local(I32), r = this.local(I32), mask = w === 32 ? -1 : (1 << w) - 1;
    if (i.opCount < 2) this.i32c(1); else this.get(i, 1); this.i32c(31); this.op('i32and'); this.ls(c);
    this.lg(c); this.e(OP.if, 0x40);
    this.lg(c); this.i32c(w - 1); this.op('i32and'); this.ls(c);
    this.get(i, 0); this.ls(a);
    this.lg(a); this.lg(c); this.op(left ? 'i32shl' : 'i32shru');
    this.lg(a); this.i32c(w); this.lg(c); this.op('i32sub'); this.i32c(31); this.op('i32and'); this.op(left ? 'i32shru' : 'i32shl');
    if (w === 32) { this.lg(c); this.op('i32eqz'); this.e(OP.if, I32); this.i32c(0); this.e(OP.else); this.i32c(-1); this.e(OP.end); this.op('i32and'); }
    this.op('i32or'); this.i32c(mask); this.op('i32and'); this.ls(r);
    this.set(i, 0, () => this.lg(r));
    const bit = (n) => { this.lg(r); this.i32c(n); this.op('i32shru'); this.i32c(1); this.op('i32and'); };
    if (left) { bit(0); this.gs(G.cf); bit(w - 1); this.gg(G.cf); this.op('i32xor'); this.gs(G.of); }
    else { bit(w - 1); this.gs(G.cf); bit(w - 1); bit(w - 2); this.op('i32xor'); this.gs(G.of); }
    this.e(OP.end);
  }
  // rcl/rcr through a w+1 bit value held in an i64
  rotCarry(i, left) {
    const w = this.width(i, 0), c = this.local(I32), v = this.local(I64), t = this.local(I64), r = this.local(I32);
    const X = (l) => this.e(OP.lget, ...uleb(l)), XS = (l) => this.e(OP.lset, ...uleb(l));
    if (i.opCount < 2) this.i32c(1); else this.get(i, 1); this.i32c(31); this.op('i32and'); this.i32c(w + 1); this.op('i32remu'); this.ls(c);
    this.lg(c); this.e(OP.if, 0x40);
    this.gg(G.cf); this.op('i64extendi32u'); this.e(OP.i64const, ...sleb64(BigInt(w))); this.op('i64shl'); this.get(i, 0); this.op('i64extendi32u'); this.op('i64or'); XS(v);
    const cnt = (f) => { f(); this.op('i64extendi32u'); };
    X(v); cnt(() => this.lg(c)); this.op(left ? 'i64shl' : 'i64shru');
    X(v); cnt(() => { this.i32c(w + 1); this.lg(c); this.op('i32sub'); }); this.op(left ? 'i64shru' : 'i64shl');
    this.op('i64or'); this.e(OP.i64const, ...sleb64((1n << BigInt(w + 1)) - 1n)); this.op('i64and'); XS(t);
    X(t); this.op('i32wrapi64'); if (w !== 32) { this.i32c((1 << w) - 1); this.op('i32and'); } this.ls(r);
    this.set(i, 0, () => this.lg(r));
    X(t); this.e(OP.i64const, ...sleb64(BigInt(w))); this.op('i64shru'); this.op('i32wrapi64'); this.gs(G.cf);
    const bit = (n) => { this.lg(r); this.i32c(n); this.op('i32shru'); this.i32c(1); this.op('i32and'); };
    if (left) { bit(w - 1); this.gg(G.cf); this.op('i32xor'); this.gs(G.of); } else { bit(w - 1); bit(w - 2); this.op('i32xor'); this.gs(G.of); }
    this.e(OP.end);
  }
  mulDiv(i, name) {
    const w = this.width(i, 0);
    if (w !== 32) throw new Unsupported(name + ' width ' + w);
    const signed = name === 'imul' || name === 'idiv';
    const ext = signed ? 'i64extendi32s' : 'i64extendi32u';
    if (name === 'imul' || name === 'mul') {
      const t = this.local(I64);
      this.gg(G.eax); this.op(ext); this.get(i, 0); this.op(ext); this.op('i64mul'); this.e(OP.lset, ...uleb(t));
      this.lg(t); this.op('i32wrapi64'); this.gs(G.eax);
      this.lg(t); this.e(OP.i64const, 32); this.op('i64shru'); this.op('i32wrapi64'); this.gs(G.edx);
      if (this.flagsLive) { const o = this.local(I32); this.gg(G.edx); if (signed) { this.gg(G.eax); this.i32c(31); this.op('i32shrs'); this.op('i32ne'); } else { this.i32c(0); this.op('i32ne'); } this.ls(o); this.lg(o); this.gs(G.cf); this.lg(o); this.gs(G.of); }
      return;
    }
    const n = this.local(I64), dv = this.local(I64);
    this.gg(G.edx); this.op('i64extendi32u'); this.e(OP.i64const, 32); this.op('i64shl'); this.gg(G.eax); this.op('i64extendi32u'); this.op('i64or'); this.e(OP.lset, ...uleb(n));
    this.get(i, 0); this.op(ext); this.e(OP.lset, ...uleb(dv));
    this.lg(n); this.lg(dv); this.op(signed ? 'i64divs' : 'i64divu'); this.op('i32wrapi64'); this.gs(G.eax);
    this.lg(n); this.lg(dv); this.op(signed ? 'i64rems' : 'i64remu'); this.op('i32wrapi64'); this.gs(G.edx);
  }
  imul23(i) {
    const w = this.width(i, 0);
    if (w !== 32 && w !== 16) throw new Unsupported('imul width ' + w);
    const a = this.local(I32), b = this.local(I32), r = this.local(I32);
    if (i.opCount === 2) { this.get(i, 0); this.ls(a); this.get(i, 1); this.ls(b); } else { this.get(i, 1); this.ls(a); this.get(i, 2); this.ls(b); }
    if (w === 16) { this.lg(a); this.op('i32extend16s'); this.ls(a); this.lg(b); this.op('i32extend16s'); this.ls(b); }
    this.lg(a); this.lg(b); this.op('i32mul'); this.ls(r);
    this.set(i, 0, () => this.lg(r));
    if (!this.flagsLive) return;
    const o = this.local(I32);
    if (w === 16) { this.lg(r); this.lg(r); this.op('i32extend16s'); this.op('i32ne'); this.ls(o); this.lg(o); this.gs(G.cf); this.lg(o); this.gs(G.of); return; }
    this.lg(a); this.op('i64extendi32s'); this.lg(b); this.op('i64extendi32s'); this.op('i64mul'); this.e(OP.i64const, 32); this.op('i64shrs'); this.op('i32wrapi64'); this.lg(r); this.i32c(31); this.op('i32shrs'); this.op('i32ne'); this.ls(o);
    this.lg(o); this.gs(G.cf); this.lg(o); this.gs(G.of);
  }
  stepReg(g, sz) { this.gg(g); this.i32c(-sz); this.i32c(sz); this.gg(G.df); this.op('select'); this.op('i32add'); this.gs(g); }
  // String instructions, element size from the mnemonic. Segment overrides are ignored.
  stringOp(i, kind, sz) {
    const load = { 1: OP.i32load8u, 2: OP.i32load16u, 4: OP.i32load }[sz], store = { 1: OP.i32store8, 2: OP.i32store16, 4: OP.i32store }[sz];
    const rep = i.hasRepePrefix || i.hasRepnePrefix, cmp = kind === 'cmps' || kind === 'scas';
    if (rep && cmp) this.liveFlags |= 4; // the loop itself reads ZF
    const mask = sz === 4 ? -1 : (1 << (sz * 8)) - 1, a = this.local(I32), b = this.local(I32), r = this.local(I32);
    this.e(OP.block, 0x40, OP.loop, 0x40);
    if (rep) { this.gg(G.ecx); this.op('i32eqz'); this.e(OP.br_if, 1); }
    if (kind === 'movs') { this.gg(G.edi); this.gg(G.esi); this.e(load, ...memarg()); this.e(store, ...memarg()); this.stepReg(G.edi, sz); this.stepReg(G.esi, sz); }
    else if (kind === 'stos') { this.gg(G.edi); this.gg(G.eax); this.e(store, ...memarg()); this.stepReg(G.edi, sz); }
    else if (kind === 'lods') { this.setAcc(sz, () => { this.gg(G.esi); this.e(load, ...memarg()); }); this.stepReg(G.esi, sz); }
    else {
      if (kind === 'scas') { this.gg(G.eax); this.i32c(mask); this.op('i32and'); } else { this.gg(G.esi); this.e(load, ...memarg()); this.stepReg(G.esi, sz); }
      this.ls(a);
      this.gg(G.edi); this.e(load, ...memarg()); this.ls(b); this.stepReg(G.edi, sz);
      this.lg(a); this.lg(b); this.op('i32sub'); this.ls(r);
      this.subFlags(a, b, r, sz * 8);
    }
    if (rep) {
      this.gg(G.ecx); this.i32c(1); this.op('i32sub'); this.gs(G.ecx);
      if (cmp) { this.gg(G.zf); if (i.hasRepePrefix) this.op('i32eqz'); this.e(OP.br_if, 1); }
      this.e(OP.br, 0);
    }
    this.e(OP.end, OP.end);
  }
  setAcc(sz, pushVal) {
    if (sz === 4) { pushVal(); return this.gs(G.eax); }
    const mask = (1 << (sz * 8)) - 1;
    this.gg(G.eax); this.i32c(~mask); this.op('i32and'); pushVal(); this.i32c(mask); this.op('i32and'); this.op('i32or'); this.gs(G.eax);
  }
  subFlags(a, b, r, w) {
    const msk = (l) => { this.lg(l); if (w !== 32) { this.i32c((1 << w) - 1); this.op('i32and'); } };
    msk(a); msk(b); this.op('i32ltu'); this.gs(G.cf);
    this.lg(a); this.lg(b); this.op('i32xor'); this.lg(a); this.lg(r); this.op('i32xor'); this.op('i32and'); this.i32c(w - 1); this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gs(G.of);
    this.szp(r, w);
  }
  cmpxchg(i) {
    const w = this.width(i, 0), sz = w / 8, mask = w === 32 ? -1 : (1 << w) - 1, acc = this.local(I32), a = this.local(I32), s = this.local(I32), r = this.local(I32);
    this.gg(G.eax); this.i32c(mask); this.op('i32and'); this.ls(acc);
    this.get(i, 0); this.ls(a); this.get(i, 1); this.ls(s);
    this.lg(acc); this.lg(a); this.op('i32sub'); this.ls(r);
    this.subFlags(acc, a, r, w);
    this.lg(acc); this.lg(a); this.op('i32eq'); this.e(OP.if, 0x40);
    this.set(i, 0, () => this.lg(s));
    this.e(OP.else);
    this.setAcc(sz, () => this.lg(a));
    this.e(OP.end);
  }
  bitScan(i, reverse) {
    const s = this.local(I32);
    this.get(i, 1); this.ls(s);
    this.lg(s); this.op('i32eqz'); this.gs(G.zf);
    this.lg(s); this.e(OP.if, 0x40);
    this.set(i, 0, () => { if (reverse) { this.i32c(31); this.lg(s); this.op('i32clz'); this.op('i32sub'); } else { this.lg(s); this.op('i32ctz'); } });
    this.e(OP.end);
  }
  bitTest(i, kind) {
    const w = this.width(i, 0);
    if (this.opKind(i, 0) === OpKind.Memory && this.opKind(i, 1) === OpKind.Register) throw new Unsupported(kind + ' mem,reg');
    const a = this.local(I32), c = this.local(I32);
    this.get(i, 0); this.ls(a);
    this.get(i, 1); this.i32c(w - 1); this.op('i32and'); this.ls(c);
    this.lg(a); this.lg(c); this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gs(G.cf);
    if (kind === 'bt') return;
    const bit = () => { this.i32c(1); this.lg(c); this.op('i32shl'); };
    this.set(i, 0, () => {
      this.lg(a);
      if (kind === 'bts') { bit(); this.op('i32or'); } else if (kind === 'btr') { bit(); this.i32c(-1); this.op('i32xor'); this.op('i32and'); } else { bit(); this.op('i32xor'); }
    });
  }
  shiftDouble(i, left) {
    if (this.width(i, 0) !== 32) throw new Unsupported('shld width');
    const a = this.local(I32), b = this.local(I32), c = this.local(I32), r = this.local(I32);
    this.get(i, 0); this.ls(a); this.get(i, 1); this.ls(b); this.get(i, 2); this.i32c(31); this.op('i32and'); this.ls(c);
    this.lg(c); this.e(OP.if, 0x40);
    const inv = () => { this.i32c(32); this.lg(c); this.op('i32sub'); };
    this.lg(a); this.lg(c); this.op(left ? 'i32shl' : 'i32shru'); this.lg(b); inv(); this.op(left ? 'i32shru' : 'i32shl'); this.op('i32or'); this.ls(r);
    this.set(i, 0, () => this.lg(r));
    this.lg(a); if (left) inv(); else { this.lg(c); this.i32c(1); this.op('i32sub'); } this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gs(G.cf);
    this.lg(a); this.lg(r); this.op('i32xor'); this.i32c(31); this.op('i32shru'); this.gs(G.of);
    this.szp(r, 32);
    this.e(OP.end);
  }
  packEflags() {
    this.i32c(2);
    for (const [g, b] of [[G.cf, 0], [G.pf, 2], [G.zf, 6], [G.sf, 7], [G.df, 10], [G.of, 11]]) { this.gg(g); this.i32c(b); this.op('i32shl'); this.op('i32or'); }
  }
  // ---- SSE helpers
  shuffle(pushA, pushB, bytes) { pushA(); pushB(); this.e(...simd(0x0d, ...bytes)); }
  lanes32(l) { return l.flatMap((n) => [n * 4, n * 4 + 1, n * 4 + 2, n * 4 + 3]); }
  lanes64(l) { return l.flatMap((n) => [n * 8, n * 8 + 1, n * 8 + 2, n * 8 + 3, n * 8 + 4, n * 8 + 5, n * 8 + 6, n * 8 + 7]); }
  shuffleOps(i, bytes) { const d = this.opReg(i, 0); this.shuffle(() => this.xg(d), () => this.v128src(i, 1), bytes); this.xs(d); }
  // low 64 bits of an xmm or m64, upper half zero: memory must not be read past 8 bytes
  v64src(i, n) { if (this.isXmm(i, n)) this.xg(this.opReg(i, n)); else { this.ea(i); this.e(...simd(0x5d, ...memarg())); } }
  v32src(i, n) { if (this.isXmm(i, n)) this.xg(this.opReg(i, n)); else { this.ea(i); this.e(...simd(0x5c, ...memarg())); } }
  zeroV() { this.i32c(0); this.e(...simd(SIMD.i32x4splat)); }
  unaryV(i, f) { this.v128src(i, 1); f(); this.xs(this.opReg(i, 0)); }
  // pcmp-style compare: dest,src -> mask in dest. scalar 0: packed, 4: low f32, 8: low f64.
  cmpFloat(i, isF64, scalar) {
    const ops = isF64 ? { eq: 0x47, ne: 0x48, lt: 0x49, le: 0x4b } : { eq: 0x41, ne: 0x42, lt: 0x43, le: 0x45 };
    const d = this.opReg(i, 0), a = this.local(V128), b = this.local(V128), pred = Number(i.immediate(2)) & 7;
    this.xg(d); this.ls(a);
    if (scalar === 4) this.v32src(i, 1); else if (scalar === 8) this.v64src(i, 1); else this.v128src(i, 1);
    this.ls(b);
    const bin = (o) => { this.lg(a); this.lg(b); this.e(...simd(o)); };
    const notNaN = () => { this.lg(a); this.lg(a); this.e(...simd(ops.eq)); this.lg(b); this.lg(b); this.e(...simd(ops.eq)); this.e(...simd(SIMD.and)); };
    const not = () => this.e(...simd(SIMD.not));
    switch (pred) {
      case 0: bin(ops.eq); break;
      case 1: bin(ops.lt); break;
      case 2: bin(ops.le); break;
      case 3: notNaN(); not(); break;
      case 4: bin(ops.ne); break;
      case 5: bin(ops.lt); not(); break;
      case 6: bin(ops.le); not(); break;
      case 7: notNaN(); break;
    }
    if (scalar === 4) { const t = this.local(V128); this.ls(t); this.xg(d); this.lg(t); this.e(...simd(SIMD.i32x4extract, 0), ...simd(SIMD.i32x4replace, 0)); }
    else if (scalar === 8) { const t = this.local(V128); this.ls(t); this.xg(d); this.lg(t); this.e(...simd(SIMD.i64x2extract, 0), ...simd(SIMD.i64x2replace, 0)); }
    this.xs(d);
  }
  // x86 min/max return the second operand on NaN or equal; wasm pmin/pmax with swapped operands do the same
  minmaxP(i, sop) { const d = this.opReg(i, 0); this.v128src(i, 1); this.xg(d); this.e(...simd(sop)); this.xs(d); }
  minmaxS(i, isF64, isMin) {
    const t = isF64 ? F64 : F32, P = isF64 ? 'f64' : 'f32', d = this.opReg(i, 0), a = this.local(t), b = this.local(t);
    this.xg(d); this.e(...simd(isF64 ? SIMD.f64x2extract : SIMD.f32x4extract, 0)); this.ls(a);
    this[isF64 ? 'f64src' : 'f32src'](i, 1); this.ls(b);
    this.xg(d); this.lg(a); this.lg(b); this.lg(a); this.lg(b); this.op(P + (isMin ? 'lt' : 'gt')); this.op('select');
    this.e(...simd(isF64 ? SIMD.f64x2replace : SIMD.f32x4replace, 0)); this.xs(d);
  }
  // shift each lane; counts at or past the lane width clear it (or fill with the sign for arithmetic shifts)
  packedShift(i, bits, sop, arith) {
    const d = this.opReg(i, 0);
    if (this.opKind(i, 1) !== OpKind.Register && this.opKind(i, 1) !== OpKind.Memory) {
      const c = Number(i.immediate(1)) & 0xff;
      if (c >= bits && !arith) { this.zeroV(); return this.xs(d); }
      this.xg(d); this.i32c(Math.min(c, bits - 1)); this.e(...simd(sop)); return this.xs(d);
    }
    const c = this.local(I64);
    if (this.isXmm(i, 1)) { this.xg(this.opReg(i, 1)); this.e(...simd(SIMD.i64x2extract, 0)); } else { this.ea(i); this.e(OP.i64load, ...memarg()); }
    this.e(OP.lset, ...uleb(c));
    this.lg(c); this.e(OP.i64const, ...sleb64(BigInt(bits - 1))); this.op('i64gtu'); this.e(OP.if, V128);
    if (arith) { this.xg(d); this.i32c(bits - 1); this.e(...simd(sop)); } else this.zeroV();
    this.e(OP.else);
    this.xg(d); this.lg(c); this.op('i32wrapi64'); this.e(...simd(sop));
    this.e(OP.end); this.xs(d);
  }
  byteShift(i, left) {
    const d = this.opReg(i, 0), n = Math.min(Number(i.immediate(1)) & 0xff, 16), bytes = [];
    for (let k = 0; k < 16; k++) bytes.push(left ? (k < n ? 16 : k - n) : (k + n < 16 ? k + n : 16));
    this.shuffle(() => this.xg(d), () => this.zeroV(), bytes); this.xs(d);
  }
  loadLane64(i, lane) { const d = this.opReg(i, 0); this.ea(i); this.xg(d); this.e(...simd(0x57, ...memarg(), lane)); this.xs(d); }
  storeLane64(i, lane) { this.ea(i); this.xg(this.opReg(i, 1)); this.e(...simd(SIMD.i64x2extract, lane)); this.e(OP.i64store, ...memarg()); }
  // ---- more x87
  mathc(op, pushX, pushY) { this.i32c(op); pushX(); if (pushY) pushY(); else this.e(OP.f64const, ...f64bytes(0)); this.e(OP.call, ...uleb(IMPORT_MATH)); }
  fimem(i) { // integer memory operand as f64
    this.ea(i);
    const w = MemorySize_bytes(i.memorySize);
    if (w === 2) this.e(OP.i32load16s, ...memarg()); else if (w === 4) this.e(OP.i32load, ...memarg()); else throw new Unsupported('x87 int size ' + w);
    this.op('f64converti32s');
  }
  fiarith(i, opname, reverse) { const m = this.local(F64); this.fimem(i); this.ls(m); this.stSet(0, () => { if (reverse) { this.lg(m); this.stGet(0); } else { this.stGet(0); this.lg(m); } this.op(opname); }); }
  // C3,C2,C0 of the status word from comparing a with b; unordered sets all three
  fcmpSw(a, b) {
    const un = this.local(I32);
    this.lg(a); this.lg(a); this.op('f64ne'); this.lg(b); this.lg(b); this.op('f64ne'); this.op('i32or'); this.ls(un);
    this.gg(G.fsw); this.i32c(~0x4500); this.op('i32and');
    this.lg(un); this.lg(a); this.lg(b); this.op('f64lt'); this.op('i32or'); this.i32c(8); this.op('i32shl'); this.op('i32or');
    this.lg(un); this.i32c(10); this.op('i32shl'); this.op('i32or');
    this.lg(un); this.lg(a); this.lg(b); this.op('f64eq'); this.op('i32or'); this.i32c(14); this.op('i32shl'); this.op('i32or');
    this.gs(G.fsw);
  }
  fcomSw(i, pops, isInt) {
    const a = this.local(F64), b = this.local(F64);
    this.stGet(0); this.ls(a);
    if (i.opCount === 0) this.stGet(1);
    else if (this.opKind(i, 0) === OpKind.Memory) { if (isInt) this.fimem(i); else this.fmem(i); }
    else this.stGet(this.stReg(i.opCount > 1 ? i.op1Register : i.op0Register));
    this.ls(b);
    this.fcmpSw(a, b);
    for (let n = 0; n < pops; n++) this.fpop();
  }
  roundFcw() { // f64 -> f64 rounded as the control word says
    const f = this.local(F64), c = this.local(I32);
    this.ls(f);
    this.gg(G.fcw); this.i32c(10); this.op('i32shru'); this.i32c(3); this.op('i32and'); this.ls(c);
    this.lg(c); this.i32c(3); this.op('i32eq'); this.e(OP.if, F64); this.lg(f); this.op('f64trunc'); this.e(OP.else);
    this.lg(c); this.i32c(1); this.op('i32eq'); this.e(OP.if, F64); this.lg(f); this.op('f64floor'); this.e(OP.else);
    this.lg(c); this.i32c(2); this.op('i32eq'); this.e(OP.if, F64); this.lg(f); this.op('f64ceil'); this.e(OP.else);
    this.lg(f); this.op('f64nearest');
    this.e(OP.end, OP.end, OP.end);
  }
  // fisttp (SSE3) is fistp that always truncates toward zero, whatever the control word's rounding mode.
  fist(i, pop, trunc) {
    const w = MemorySize_bytes(i.memorySize);
    this.ea(i); this.stGet(0); if (trunc) this.op('f64trunc'); else this.roundFcw();
    if (w === 8) {
      const f = this.local(F64); this.ls(f);
      this.lg(f); this.e(0xfc, 0x06); // i64.trunc_sat_f64_s
      this.e(OP.i64const, ...sleb64(-(1n << 63n)));
      this.lg(f); this.e(OP.f64const, ...f64bytes(-9223372036854775808)); this.e(0x66); // f64.ge
      this.lg(f); this.e(OP.f64const, ...f64bytes(9223372036854775808)); this.op('f64lt');
      this.op('i32and'); this.op('select');
      this.e(OP.i64store, ...memarg());
    } else if (w === 4) { this.truncX86(); this.e(OP.i32store, ...memarg()); }
    else if (w === 2) {
      const t = this.local(I32); this.truncX86(); this.ls(t);
      this.lg(t); this.i32c(0x8000); this.lg(t); this.lg(t); this.op('i32extend16s'); this.op('i32eq'); this.op('select');
      this.e(OP.i32store16, ...memarg());
    } else throw new Unsupported('fist size ' + w);
    if (pop) this.fpop();
  }
  // Second part of the instruction table; returns false when the mnemonic is not handled here.
  more(i, m) {
    const M = Mnemonic, d = this.opReg(i, 0), r = Number;
    switch (m) {
      case M.Cvtps2pd: this.v64src(i, 1); this.e(...simd(0x5f)); return this.xs(d) || true;
      case M.Cvtpd2ps: this.v128src(i, 1); this.e(...simd(0x5e)); return this.xs(d) || true;
      case M.Cvtdq2ps: this.v128src(i, 1); this.e(...simd(SIMD.f32x4converti32x4s)); return this.xs(d) || true;
      case M.Cvtdq2pd: this.v64src(i, 1); this.e(...simd(0xfe)); return this.xs(d) || true;
      // Out of range saturates here where x86 gives 0x80000000.
      case M.Cvttpd2dq: this.v128src(i, 1); this.e(...simd(0xfc)); return this.xs(d) || true;
      case M.Cvttps2dq: this.v128src(i, 1); this.e(...simd(0xf8)); return this.xs(d) || true;
      case M.Cvtss2si: this.set(i, 0, () => { this.f32src(i, 1); this.op('f64promotef32'); this.op('f64nearest'); this.truncX86(); }); return true;
      case M.Cvtsd2si: this.set(i, 0, () => { this.f64src(i, 1); this.op('f64nearest'); this.truncX86(); }); return true;
      case M.Shufps: { const c = r(i.immediate(2)); this.shuffleOps(i, this.lanes32([c & 3, (c >> 2) & 3, ((c >> 4) & 3) + 4, ((c >> 6) & 3) + 4])); return true; }
      case M.Pshufd: { const c = r(i.immediate(2)), t = this.local(V128); this.v128src(i, 1); this.ls(t); this.shuffle(() => this.lg(t), () => this.lg(t), this.lanes32([c & 3, (c >> 2) & 3, (c >> 4) & 3, (c >> 6) & 3])); this.xs(d); return true; }
      case M.Unpcklps: case M.Punpckldq: this.shuffleOps(i, this.lanes32([0, 4, 1, 5])); return true;
      case M.Unpckhps: case M.Punpckhdq: this.shuffleOps(i, this.lanes32([2, 6, 3, 7])); return true;
      case M.Unpcklpd: case M.Punpcklqdq: this.shuffleOps(i, this.lanes64([0, 2])); return true;
      case M.Unpckhpd: case M.Punpckhqdq: this.shuffleOps(i, this.lanes64([1, 3])); return true;
      case M.Movlhps: this.shuffleOps(i, this.lanes64([0, 2])); return true;
      case M.Movhlps: this.shuffleOps(i, this.lanes64([3, 1])); return true;
      case M.Movlps: case M.Movlpd: if (this.isXmm(i, 0)) this.loadLane64(i, 0); else this.storeLane64(i, 0); return true;
      case M.Movhps: case M.Movhpd: if (this.isXmm(i, 0)) this.loadLane64(i, 1); else this.storeLane64(i, 1); return true;
      case M.Pextrw: this.set(i, 0, () => { this.xg(this.opReg(i, 1)); this.e(...simd(0x19, r(i.immediate(2)) & 7)); }); return true;
      case M.Pinsrw: this.xg(d); this.get(i, 1); this.e(...simd(0x1a, r(i.immediate(2)) & 7)); this.xs(d); return true;
      case M.Cmpps: this.cmpFloat(i, false, 0); return true;
      case M.Cmppd: this.cmpFloat(i, true, 0); return true;
      case M.Cmpss: this.cmpFloat(i, false, 4); return true;
      case M.Cmpsd: if (!this.isXmm(i, 0)) { this.stringOp(i, 'cmps', 4); return true; } this.cmpFloat(i, true, 8); return true;
      case M.Psllq: this.packedShift(i, 64, 0xcb); return true;
      case M.Psrlq: this.packedShift(i, 64, 0xcd); return true;
      case M.Pslld: this.packedShift(i, 32, 0xab); return true;
      case M.Psrld: this.packedShift(i, 32, 0xad); return true;
      case M.Psrad: this.packedShift(i, 32, 0xac, true); return true;
      case M.Psllw: this.packedShift(i, 16, 0x8b); return true;
      case M.Psrlw: this.packedShift(i, 16, 0x8d); return true;
      case M.Psraw: this.packedShift(i, 16, 0x8c, true); return true;
      case M.Pslldq: this.byteShift(i, true); return true;
      case M.Psrldq: this.byteShift(i, false); return true;
      case M.Pcmpeqb: this.packed(i, 0x23); return true;
      case M.Pcmpeqw: this.packed(i, 0x2d); return true;
      case M.Pcmpeqd: this.packed(i, 0x37); return true;
      case M.Pcmpgtb: this.packed(i, 0x27); return true;
      case M.Pcmpgtw: this.packed(i, 0x31); return true;
      case M.Pcmpgtd: this.packed(i, 0x3b); return true;
      case M.Paddb: this.packed(i, 0x6e); return true;
      case M.Paddw: this.packed(i, 0x8e); return true;
      case M.Psubb: this.packed(i, 0x71); return true;
      case M.Psubw: this.packed(i, 0x91); return true;
      case M.Pmullw: this.packed(i, 0x95); return true;
      case M.Pminsw: this.packed(i, 0x96); return true;
      case M.Pmaxsw: this.packed(i, 0x98); return true;
      case M.Pmovmskb: this.set(i, 0, () => { this.xg(this.opReg(i, 1)); this.e(...simd(0x64)); }); return true;
      case M.Movmskps: this.set(i, 0, () => { this.xg(this.opReg(i, 1)); this.e(...simd(0xa4)); }); return true;
      case M.Movmskpd: this.set(i, 0, () => { this.xg(this.opReg(i, 1)); this.e(...simd(0xc4)); }); return true;
      case M.Divpd: this.packed(i, SIMD.f64x2div); return true;
      case M.Sqrtps: this.unaryV(i, () => this.e(...simd(SIMD.f32x4sqrt))); return true;
      case M.Sqrtpd: this.unaryV(i, () => this.e(...simd(SIMD.f64x2sqrt))); return true;
      // rcp and rsqrt are exact here where hardware gives a 12-bit estimate, so bits can differ from native
      case M.Rcpps: { const t = this.local(V128); this.v128src(i, 1); this.ls(t); this.e(OP.f32const, ...f32bytes(1)); this.e(...simd(0x13)); this.lg(t); this.e(...simd(SIMD.f32x4div)); this.xs(d); return true; }
      case M.Rsqrtps: { const t = this.local(V128); this.v128src(i, 1); this.ls(t); this.e(OP.f32const, ...f32bytes(1)); this.e(...simd(0x13)); this.lg(t); this.e(...simd(SIMD.f32x4sqrt)); this.e(...simd(SIMD.f32x4div)); this.xs(d); return true; }
      case M.Rcpss: { this.xg(d); this.e(OP.f32const, ...f32bytes(1)); this.f32src(i, 1); this.op('f32div'); this.e(...simd(SIMD.f32x4replace, 0)); this.xs(d); return true; }
      case M.Rsqrtss: { this.xg(d); this.e(OP.f32const, ...f32bytes(1)); this.f32src(i, 1); this.op('f32sqrt'); this.op('f32div'); this.e(...simd(SIMD.f32x4replace, 0)); this.xs(d); return true; }
      case M.Minps: this.minmaxP(i, 0xea); return true;
      case M.Maxps: this.minmaxP(i, 0xeb); return true;
      case M.Minpd: this.minmaxP(i, 0xf6); return true;
      case M.Maxpd: this.minmaxP(i, 0xf7); return true;
      case M.Minss: this.minmaxS(i, false, true); return true;
      case M.Maxss: this.minmaxS(i, false, false); return true;
      case M.Minsd: this.minmaxS(i, true, true); return true;
      case M.Maxsd: this.minmaxS(i, true, false); return true;
      // mxcsr is stored only: rounding modes and exception masks have no effect
      case M.Stmxcsr: this.ea(i); this.gg(G.mxcsr); this.e(OP.i32store, ...memarg()); return true;
      case M.Ldmxcsr: this.ea(i); this.e(OP.i32load, ...memarg()); this.gs(G.mxcsr); return true;
      // ---- integer
      case M.Xadd: this.arith(i, 'add', (a, b, res) => { this.lg(a); this.lg(b); this.op('i32add'); this.ls(res); this.set(i, 1, () => this.lg(a)); }); return true;
      case M.Cmpxchg: this.cmpxchg(i); return true;
      case M.Bsf: this.bitScan(i, false); return true;
      case M.Bsr: this.bitScan(i, true); return true;
      case M.Bt: this.bitTest(i, 'bt'); return true;
      case M.Bts: this.bitTest(i, 'bts'); return true;
      case M.Btr: this.bitTest(i, 'btr'); return true;
      case M.Btc: this.bitTest(i, 'btc'); return true;
      case M.Shld: this.shiftDouble(i, true); return true;
      case M.Shrd: this.shiftDouble(i, false); return true;
      case M.Rcl: this.rotCarry(i, true); return true;
      case M.Rcr: this.rotCarry(i, false); return true;
      case M.Rdtsc: {
        const t = this.local(I64);
        this.mathc(MATH.rdtsc, () => this.e(OP.f64const, ...f64bytes(0))); this.e(0xfc, 0x07); this.e(OP.lset, ...uleb(t)); // i64.trunc_sat_f64_u
        this.lg(t); this.op('i32wrapi64'); this.gs(G.eax);
        this.lg(t); this.e(OP.i64const, 32); this.op('i64shru'); this.op('i32wrapi64'); this.gs(G.edx);
        return true;
      }
      case M.Lodsb: this.stringOp(i, 'lods', 1); return true;
      case M.Lodsw: this.stringOp(i, 'lods', 2); return true;
      case M.Lodsd: this.stringOp(i, 'lods', 4); return true;
      case M.Scasb: this.stringOp(i, 'scas', 1); return true;
      case M.Scasw: this.stringOp(i, 'scas', 2); return true;
      case M.Scasd: this.stringOp(i, 'scas', 4); return true;
      case M.Cmpsb: this.stringOp(i, 'cmps', 1); return true;
      case M.Cmpsw: this.stringOp(i, 'cmps', 2); return true;
      case M.Xlatb: this.setAcc(1, () => { this.gg(G.ebx); this.gg(G.eax); this.i32c(0xff); this.op('i32and'); this.op('i32add'); this.e(OP.i32load8u, ...memarg()); }); return true;
      case M.Pushfd: this.push32(() => this.packEflags()); return true;
      case M.Popfd: {
        const t = this.local(I32); this.gg(G.esp); this.e(OP.i32load, ...memarg()); this.ls(t); this.gg(G.esp); this.i32c(4); this.op('i32add'); this.gs(G.esp);
        for (const [g, b] of [[G.cf, 0], [G.pf, 2], [G.zf, 6], [G.sf, 7], [G.df, 10], [G.of, 11]]) { this.lg(t); this.i32c(b); this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gs(g); }
        return true;
      }
      // ---- x87
      case M.Fiadd: this.fiarith(i, 'f64add'); return true;
      case M.Fisub: this.fiarith(i, 'f64sub'); return true;
      case M.Fisubr: this.fiarith(i, 'f64sub', true); return true;
      case M.Fimul: this.fiarith(i, 'f64mul'); return true;
      case M.Fidiv: this.fiarith(i, 'f64div'); return true;
      case M.Fidivr: this.fiarith(i, 'f64div', true); return true;
      case M.Fcom: case M.Fucom: this.fcomSw(i, 0); return true;
      case M.Fcomp: case M.Fucomp: this.fcomSw(i, 1); return true;
      case M.Fcompp: case M.Fucompp: this.fcomSw(i, 2); return true;
      case M.Ficom: this.fcomSw(i, 0, true); return true;
      case M.Ficomp: this.fcomSw(i, 1, true); return true;
      case M.Fnstsw: this.set(i, 0, () => { this.gg(G.fsw); this.i32c(~0x3800); this.op('i32and'); this.gg(G.ftop); this.i32c(11); this.op('i32shl'); this.op('i32or'); }); return true;
      case M.Fist: this.fist(i, false); return true;
      case M.Fistp: this.fist(i, true); return true;
      case M.Fisttp: this.fist(i, true, true); return true;
      case M.Frndint: this.stSet(0, () => { this.stGet(0); this.roundFcw(); }); return true;
      case M.Fsin: this.stSet(0, () => this.mathc(MATH.sin, () => this.stGet(0))); return true;
      case M.Fcos: this.stSet(0, () => this.mathc(MATH.cos, () => this.stGet(0))); return true;
      case M.Fsincos: { const c = this.local(F64); this.mathc(MATH.cos, () => this.stGet(0)); this.ls(c); this.stSet(0, () => this.mathc(MATH.sin, () => this.stGet(0))); this.fpush(() => this.lg(c)); return true; }
      case M.Fptan: this.stSet(0, () => this.mathc(MATH.tan, () => this.stGet(0))); this.fpush(() => this.e(OP.f64const, ...f64bytes(1))); return true;
      case M.Fpatan: this.stSet(1, () => this.mathc(MATH.atan2, () => this.stGet(1), () => this.stGet(0))); this.fpop(); return true;
      case M.Fyl2x: this.stSet(1, () => this.mathc(MATH.yl2x, () => this.stGet(1), () => this.stGet(0))); this.fpop(); return true;
      case M.F2xm1: this.stSet(0, () => this.mathc(MATH.f2xm1, () => this.stGet(0))); return true;
      case M.Fscale: this.stSet(0, () => this.mathc(MATH.scale, () => this.stGet(0), () => this.stGet(1))); return true;
      case M.Fprem: case M.Fprem1:
        if (m === M.Fprem1) throw new Unsupported('Fprem1');
        this.stSet(0, () => this.mathc(MATH.prem, () => this.stGet(0), () => this.stGet(1)));
        this.gg(G.fsw); this.i32c(~0x400); this.op('i32and'); this.gs(G.fsw); return true;
      case M.Fxam:
        this.gg(G.fsw); this.i32c(~0x4700); this.op('i32and');
        this.mathc(MATH.fxam, () => this.stGet(0), () => { this.e(OP.f64const, ...f64bytes(1)); this.stGet(0); this.e(0xa6); }); this.op('i32truncf64s'); this.op('i32or'); this.gs(G.fsw); return true;
      case M.Fldln2: this.fpush(() => this.e(OP.f64const, ...f64bytes(Math.LN2))); return true;
      case M.Fldlg2: this.fpush(() => this.e(OP.f64const, ...f64bytes(Math.log10(2)))); return true;
      case M.Fldl2e: this.fpush(() => this.e(OP.f64const, ...f64bytes(Math.LOG2E))); return true;
      case M.Fldl2t: this.fpush(() => this.e(OP.f64const, ...f64bytes(Math.log2(10)))); return true;
    }
    return false;
  }
  gap(name) {
    this.gaps.set(name, (this.gaps.get(name) || 0) + 1);
    const id = this.m.gapId(name);
    this.flush();
    this.i32c(id); this.e(OP.call, ...uleb(IMPORT_UNIMPL));
  }
  one(i, jump) {
    const M = Mnemonic, m = i.mnemonic;
    for (let n = 0; n < i.opCount; n++) if (this.opKind(i, n) === OpKind.Register && this.opReg(i, n) >= Register.MM0 && this.opReg(i, n) <= Register.MM7) throw new Unsupported('MMX ' + Mnemonic[m]);
    switch (m) {
      // pause marks a spin-wait. The port has one thread, so a spin that doesn't end at once waits on work nothing will do: the host
      // (hostMath) throws once one address has spun for 10 s, so the page reports where instead of hanging.
      case M.Pause: this.mathc(MATH.pause, () => this.e(OP.f64const, ...f64bytes(this.addr >>> 0))); this.e(OP.drop); return;
      case M.Nop: case M.Wait: case M.Fnclex: case M.Fninit: return;
      case M.Cld: this.i32c(0); return this.gs(G.df);
      case M.Std: this.i32c(1); return this.gs(G.df);
      case M.Mov:
        if (this.opKind(i, 0) === OpKind.Register && this.opReg(i, 0) >= Register.ES && this.opReg(i, 0) <= Register.GS) throw new Unsupported('segment mov');
        return this.set(i, 0, () => this.get(i, 1));
      case M.Lea: return this.set(i, 0, () => { const seg = i.memorySegment; this.ea(i); void seg; });
      case M.Push: return this.push32(() => this.get(i, 0));
      case M.Pop: { const t = this.local(I32); this.gg(G.esp); this.e(OP.i32load, ...memarg()); this.ls(t); this.gg(G.esp); this.i32c(4); this.op('i32add'); this.gs(G.esp); return this.set(i, 0, () => this.lg(t)); }
      case M.Leave: this.gg(G.ebp); this.gs(G.esp); this.gg(G.esp); this.e(OP.i32load, ...memarg()); this.gs(G.ebp); this.gg(G.esp); this.i32c(4); this.op('i32add'); this.gs(G.esp); return;
      case M.Xchg: { const a = this.local(I32), b = this.local(I32); this.get(i, 0); this.ls(a); this.get(i, 1); this.ls(b); this.set(i, 0, () => this.lg(b)); return this.set(i, 1, () => this.lg(a)); }
      case M.Movzx: return this.set(i, 0, () => this.get(i, 1));
      case M.Movsx: return this.set(i, 0, () => { this.get(i, 1); this.op(this.width(i, 1) === 8 ? 'i32extend8s' : 'i32extend16s'); });
      case M.Add: return this.arith(i, 'add', (a, b, r) => { this.lg(a); this.lg(b); this.op('i32add'); this.ls(r); });
      case M.Sub: return this.arith(i, 'sub', (a, b, r) => { this.lg(a); this.lg(b); this.op('i32sub'); this.ls(r); });
      case M.Cmp: return this.arith(i, 'cmp', (a, b, r) => { this.lg(a); this.lg(b); this.op('i32sub'); this.ls(r); });
      case M.And: return this.arith(i, 'and', (a, b, r) => { this.lg(a); this.lg(b); this.op('i32and'); this.ls(r); });
      case M.Test: return this.arith(i, 'test', (a, b, r) => { this.lg(a); this.lg(b); this.op('i32and'); this.ls(r); });
      case M.Or: return this.arith(i, 'or', (a, b, r) => { this.lg(a); this.lg(b); this.op('i32or'); this.ls(r); });
      case M.Xor: return this.arith(i, 'xor', (a, b, r) => { this.lg(a); this.lg(b); this.op('i32xor'); this.ls(r); });
      case M.Adc: return this.adcSbb(i, true);
      case M.Sbb: return this.adcSbb(i, false);
      case M.Inc: return this.incDec(i, true);
      case M.Dec: return this.incDec(i, false);
      case M.Not: return this.set(i, 0, () => { this.get(i, 0); this.i32c(-1); this.op('i32xor'); });
      case M.Neg: {
        const w = this.width(i, 0), a = this.local(I32), r = this.local(I32);
        this.get(i, 0); this.ls(a); this.i32c(0); this.lg(a); this.op('i32sub'); this.ls(r);
        this.set(i, 0, () => this.lg(r));
        if (this.flagsLive) { this.lg(a); if (w !== 32) { this.i32c((1 << w) - 1); this.op('i32and'); } this.i32c(0); this.op('i32ne'); this.gs(G.cf); this.lg(a); this.lg(r); this.op('i32and'); this.i32c(w - 1); this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gs(G.of); this.szp(r, w); }
        return;
      }
      case M.Shl: return this.shift(i, 'shl');
      case M.Shr: return this.shift(i, 'shr');
      case M.Sar: return this.shift(i, 'sar');
      case M.Bswap: { const a = this.local(I32); this.get(i, 0); this.ls(a); this.set(i, 0, () => { this.lg(a); this.i32c(8); this.op('i32rotr'); this.i32c(0xff00ff00 | 0); this.op('i32and'); this.lg(a); this.i32c(8); this.op('i32rotl'); this.i32c(0x00ff00ff); this.op('i32and'); this.op('i32or'); }); return; }
      case M.Rol: return this.rot(i, true);
      case M.Ror: return this.rot(i, false);
      case M.Mul: return this.mulDiv(i, 'mul');
      case M.Div: return this.mulDiv(i, 'div');
      case M.Idiv: return this.mulDiv(i, 'idiv');
      case M.Imul: return i.opCount === 1 ? this.mulDiv(i, 'imul') : this.imul23(i);
      case M.Cdq: this.gg(G.eax); this.i32c(31); this.op('i32shrs'); return this.gs(G.edx);
      case M.Cwde: this.gg(G.eax); this.op('i32extend16s'); return this.gs(G.eax);
      case M.Lahf: { // SF ZF 0 AF 0 PF 1 CF into AH
        this.gg(G.eax); this.i32c(~0xff00); this.op('i32and');
        this.gg(G.sf); this.i32c(7); this.op('i32shl'); this.gg(G.zf); this.i32c(6); this.op('i32shl'); this.op('i32or');
        this.gg(G.pf); this.i32c(2); this.op('i32shl'); this.op('i32or'); this.i32c(2); this.op('i32or'); this.gg(G.cf); this.op('i32or');
        this.i32c(8); this.op('i32shl'); this.op('i32or'); return this.gs(G.eax);
      }
      case M.Sahf: {
        const a = this.local(I32); this.gg(G.eax); this.i32c(8); this.op('i32shru'); this.ls(a);
        const f = (b, g) => { this.lg(a); this.i32c(b); this.op('i32shru'); this.i32c(1); this.op('i32and'); this.gs(g); };
        f(7, G.sf); f(6, G.zf); f(2, G.pf); f(0, G.cf); return;
      }
      case M.Movsd: if (i.opCount === 0 || this.opKind(i, 0) === OpKind.MemoryESEDI) return this.stringOp(i, 'movs', 4); return this.movsdSSE(i);
      case M.Movsb: return this.stringOp(i, 'movs', 1);
      case M.Movsw: return this.stringOp(i, 'movs', 2);
      case M.Stosd: return this.stringOp(i, 'stos', 4);
      case M.Stosw: return this.stringOp(i, 'stos', 2);
      case M.Stosb: return this.stringOp(i, 'stos', 1);
      // ---- SSE
      case M.Movss:
        if (this.isXmm(i, 0)) {
          if (this.isXmm(i, 1)) { const d = this.opReg(i, 0); this.xg(d); this.f32src(i, 1); this.e(...simd(SIMD.f32x4replace, 0)); return this.xs(d); }
          this.ea(i); this.e(...simd(0x5c /* v128.load32_zero */, ...memarg())); return this.xs(this.opReg(i, 0));
        }
        this.ea(i); this.f32src(i, 1); return this.e(OP.f32store, ...memarg());
      case M.Movaps: case M.Movups: case M.Movapd: case M.Movupd: case M.Movdqa: case M.Movdqu:
        if (this.isXmm(i, 0)) { this.v128src(i, 1); return this.xs(this.opReg(i, 0)); }
        this.ea(i); this.xg(this.opReg(i, 1)); return this.e(...simd(SIMD.store, ...memarg()));
      case M.Movq:
        if (this.isXmm(i, 0)) {
          if (this.isXmm(i, 1)) { this.i32c(0); this.e(...simd(SIMD.i32x4splat)); this.xg(this.opReg(i, 1)); this.e(...simd(SIMD.i64x2extract, 0), ...simd(SIMD.i64x2replace, 0)); return this.xs(this.opReg(i, 0)); }
          this.ea(i); this.e(...simd(0x5d /* v128.load64_zero */, ...memarg())); return this.xs(this.opReg(i, 0));
        }
        this.ea(i); this.xg(this.opReg(i, 1)); this.e(...simd(SIMD.i64x2extract, 0)); return this.e(OP.i64store, ...memarg());
      case M.Movd:
        if (this.isXmm(i, 0)) { this.i32c(0); this.e(...simd(SIMD.i32x4splat)); this.get(i, 1); this.e(...simd(SIMD.i32x4replace, 0)); return this.xs(this.opReg(i, 0)); }
        return this.set(i, 0, () => { this.xg(this.opReg(i, 1)); this.e(...simd(SIMD.i32x4extract, 0)); });
      case M.Addss: return this.scalar32(i, 'f32add');
      case M.Subss: return this.scalar32(i, 'f32sub');
      case M.Mulss: return this.scalar32(i, 'f32mul');
      case M.Divss: return this.scalar32(i, 'f32div');
      case M.Sqrtss: { const d = this.opReg(i, 0); this.xg(d); this.f32src(i, 1); this.op('f32sqrt'); this.e(...simd(SIMD.f32x4replace, 0)); return this.xs(d); }
      case M.Addsd: return this.scalar64(i, 'f64add');
      case M.Subsd: return this.scalar64(i, 'f64sub');
      case M.Mulsd: return this.scalar64(i, 'f64mul');
      case M.Divsd: return this.scalar64(i, 'f64div');
      case M.Sqrtsd: { const d = this.opReg(i, 0); this.xg(d); this.f64src(i, 1); this.op('f64sqrt'); this.e(...simd(SIMD.f64x2replace, 0)); return this.xs(d); }
      case M.Xorps: case M.Xorpd: case M.Pxor: return this.packed(i, SIMD.xor);
      case M.Andps: case M.Andpd: case M.Pand: return this.packed(i, SIMD.and);
      case M.Orps: case M.Orpd: case M.Por: return this.packed(i, SIMD.or);
      case M.Clc: this.i32c(0); return this.gs(G.cf);
      case M.Stc: this.i32c(1); return this.gs(G.cf);
      case M.Cmc: this.gg(G.cf); this.op('i32eqz'); return this.gs(G.cf);
      case M.Andnps: case M.Andnpd: case M.Pandn: { const d = this.opReg(i, 0); this.v128src(i, 1); this.xg(d); this.e(...simd(SIMD.andnot)); return this.xs(d); }
      case M.Addps: return this.packed(i, SIMD.f32x4add);
      case M.Subps: return this.packed(i, SIMD.f32x4sub);
      case M.Mulps: return this.packed(i, SIMD.f32x4mul);
      case M.Divps: return this.packed(i, SIMD.f32x4div);
      case M.Addpd: return this.packed(i, SIMD.f64x2add);
      case M.Subpd: return this.packed(i, SIMD.f64x2sub);
      case M.Mulpd: return this.packed(i, SIMD.f64x2mul);
      case M.Paddd: return this.packed(i, SIMD.i32x4add);
      case M.Psubd: return this.packed(i, SIMD.i32x4sub);
      case M.Paddq: return this.packed(i, SIMD.i64x2add);
      case M.Psubq: return this.packed(i, SIMD.i64x2sub);
      case M.Comiss: case M.Ucomiss: return this.comi(i, false);
      case M.Comisd: case M.Ucomisd: return this.comi(i, true);
      case M.Cvtss2sd: { const d = this.opReg(i, 0); this.xg(d); this.f32src(i, 1); this.op('f64promotef32'); this.e(...simd(SIMD.f64x2replace, 0)); return this.xs(d); }
      case M.Cvtsd2ss: { const d = this.opReg(i, 0); this.xg(d); this.f64src(i, 1); this.op('f32demotef64'); this.e(...simd(SIMD.f32x4replace, 0)); return this.xs(d); }
      case M.Cvtsi2ss: { const d = this.opReg(i, 0); this.xg(d); this.get(i, 1); this.op('f32converti32s'); this.e(...simd(SIMD.f32x4replace, 0)); return this.xs(d); }
      case M.Cvtsi2sd: { const d = this.opReg(i, 0); this.xg(d); this.get(i, 1); this.op('f64converti32s'); this.e(...simd(SIMD.f64x2replace, 0)); return this.xs(d); }
      case M.Cvttss2si: return this.set(i, 0, () => { this.f32src(i, 1); this.op('f64promotef32'); this.truncX86(); });
      case M.Cvttsd2si: return this.set(i, 0, () => { this.f64src(i, 1); this.truncX86(); });
      // ---- x87
      case M.Fld:
        if (i.op0Kind === OpKind.Memory) return this.fpush(() => { if (MemorySize_bytes(i.memorySize) === 10) { this.ea(i); this.e(OP.call, ...uleb(IMPORT_FLD80)); } else this.fmem(i); });
        { const s = this.stReg(i.op0Register); return this.fpush(() => this.stGet(s)); }
      case M.Fld1: return this.fpush(() => this.e(OP.f64const, ...f64bytes(1)));
      case M.Fldz: return this.fpush(() => this.e(OP.f64const, ...f64bytes(0)));
      case M.Fldpi: return this.fpush(() => this.e(OP.f64const, ...f64bytes(Math.PI)));
      case M.Fild: {
        const w = MemorySize_bytes(i.memorySize);
        if (w === 4) return this.fpush(() => { this.ea(i); this.e(OP.i32load, ...memarg()); this.op('f64converti32s'); });
        if (w === 8) return this.fpush(() => { this.ea(i); this.e(OP.i64load, ...memarg(), 0xb9); });
        if (w === 2) return this.fpush(() => { this.ea(i); this.e(OP.i32load16s, ...memarg()); this.op('f64converti32s'); });
        throw new Unsupported('fild size');
      }
      case M.Fst: case M.Fstp: {
        const pop = m === M.Fstp;
        if (i.op0Kind === OpKind.Memory) {
          const w = MemorySize_bytes(i.memorySize);
          this.ea(i); this.stGet(0);
          if (w === 4) { this.op('f32demotef64'); this.e(OP.f32store, ...memarg()); }
          else if (w === 8) this.e(OP.f64store, ...memarg());
          else if (w === 10) this.e(OP.call, ...uleb(IMPORT_FST80));
          else throw new Unsupported('fst size ' + w);
        } else { const d = this.stReg(i.op0Register); this.stSet(d, () => this.stGet(0)); }
        if (pop) this.fpop();
        return;
      }
      case M.Fadd: return this.farith(i, 'f64add');
      case M.Faddp: return this.farith(i, 'f64add', false, true);
      case M.Fmul: return this.farith(i, 'f64mul');
      case M.Fmulp: return this.farith(i, 'f64mul', false, true);
      case M.Fsub: return this.farith(i, 'f64sub');
      case M.Fsubp: return this.farith(i, 'f64sub', false, true);
      case M.Fsubr: return this.farith(i, 'f64sub', true);
      case M.Fsubrp: return this.farith(i, 'f64sub', true, true);
      case M.Fdiv: return this.farith(i, 'f64div');
      case M.Fdivp: return this.farith(i, 'f64div', false, true);
      case M.Fdivr: return this.farith(i, 'f64div', true);
      case M.Fdivrp: return this.farith(i, 'f64div', true, true);
      case M.Fchs: return this.stSet(0, () => { this.stGet(0); this.op('f64neg'); });
      case M.Fabs: return this.stSet(0, () => { this.stGet(0); this.op('f64abs'); });
      case M.Fsqrt: return this.stSet(0, () => { this.stGet(0); this.op('f64sqrt'); });
      case M.Fxch: { const s = this.stReg(i.op1Register), t = this.local(F64); this.stGet(0); this.ls(t); this.stSet(0, () => this.stGet(s)); return this.stSet(s, () => this.lg(t)); }
      case M.Fcomi: case M.Fucomi: return this.fcomi(i, false);
      case M.Fcomip: case M.Fucomip: return this.fcomi(i, true);
      case M.Fnstcw: return this.set(i, 0, () => this.gg(G.fcw));
      case M.Fldcw: this.get(i, 0); return this.gs(G.fcw);
    }
    if (this.more(i, m)) return;
    const name = Mnemonic[m];
    const cc = /^Set(.+)$/.exec(name);
    if (cc) return this.set(i, 0, () => this.cond(cc[1].toLowerCase()));
    // FCMOVcc ST(0), ST(i): x87 conditional move on the integer flags (the unordered forms test PF). Portal 2's client View_Render
    // reaches an fcmovbe; without it most frames threw partway, skipped their views' releases and leaked a world list each.
    const fc = /^Fcmov(n?)(b|e|be|u)$/.exec(name);
    if (fc) {
      const c = fc[1] ? { b: 'ae', e: 'ne', be: 'a', u: 'np' }[fc[2]] : { b: 'b', e: 'e', be: 'be', u: 'p' }[fc[2]];
      const t = this.local(F64); this.stGet(this.stReg(i.op1Register)); this.ls(t);
      this.cond(c); this.e(OP.if, 0x40); this.stSet(0, () => this.lg(t)); this.e(OP.end);
      return;
    }
    const cm = /^Cmov(.+)$/.exec(name);
    if (cm) {
      const t = this.local(I32); this.get(i, 1); this.ls(t);
      this.cond(cm[1].toLowerCase()); this.e(OP.if, 0x40); this.set(i, 0, () => this.lg(t)); this.e(OP.end);
      return;
    }
    throw new Unsupported(name);
  }
  movsdSSE(i) {
    if (this.isXmm(i, 0)) {
      if (this.isXmm(i, 1)) { const d = this.opReg(i, 0); this.xg(d); this.f64src(i, 1); this.e(...simd(SIMD.f64x2replace, 0)); return this.xs(d); }
      this.ea(i); this.e(...simd(0x5d, ...memarg())); return this.xs(this.opReg(i, 0));
    }
    this.ea(i); this.f64src(i, 1); return this.e(OP.f64store, ...memarg());
  }
  // A control transfer out of the current block; block labels sit in the dispatcher's loop.
  jumpTo(target, labels, depth) {
    const l = labels.get(target);
    if (l !== undefined) { this.i32c(l); this.ls(this.pc); this.e(OP.br, ...uleb(depth)); return; }
    // Tail jump out of this function: behave as call-and-return with the caller's return address still on the stack.
    this.callTail(target);
    this.e(OP.ret);
  }
  callTail(target) {
    const idx = this.m.funcIndex.get(target);
    this.flush();
    if (idx !== undefined && this.m.tailCalls) this.e(OP.return_call, ...uleb(idx)); // the guest's frame is replaced, so loops through split pieces don't grow the wasm stack
    else if (idx !== undefined) this.e(OP.call, ...uleb(idx));
    else { this.i32c(target); this.e(OP.call, ...uleb(IMPORT_UNRESOLVED)); }
  }
  lift() {
    const insns = this.insns;
    const set = new Set(insns.map((x) => x.ip));
    const starts = new Set([this.addr]);
    insns.forEach((x, n) => {
      if (x.branch !== undefined && set.has(x.branch)) starts.add(x.branch);
      if (x.term && n + 1 < insns.length) starts.add(insns[n + 1].ip);
      if (x.table) for (const t of x.table) if (set.has(t)) starts.add(t);
    });
    const order = [...starts].filter((a) => set.has(a)).sort((a, b) => a - b);
    const labels = new Map(order.map((a, n) => [a, n]));
    this.pc = this.local(I32);
    const liveOut = flagLiveness(insns);
    // Debug: the last function entered goes to a memory word another thread can read, for hangs with no calls out
    if (this.m.entryWord) { this.i32c(this.m.entryWord); this.i32c(this.addr | 0); this.e(OP.i32store, ...memarg()); this.i32c(this.m.entryWord + 4); this.gg(G.esp); this.e(OP.i32store, ...memarg()); }
    if (this.m.traceFns && this.m.traceFns.has(this.addr)) { this.i32c(1000); this.e(OP.f64const, ...f64bytes(this.addr)); this.e(OP.f64const, ...f64bytes(0)); this.e(OP.call, ...uleb(IMPORT_MATH), OP.drop); }
    const N = order.length;
    // loop { block*N { br_table } case0 ... caseN-1 }
    this.e(OP.loop, 0x40);
    for (let n = 0; n < N; n++) this.e(OP.block, 0x40);
    this.lg(this.pc); this.e(OP.br_table, ...uleb(N - 1)); for (let n = 0; n < N - 1; n++) this.e(...uleb(n)); this.e(...uleb(N - 1));
    this.e(OP.end);
    let cur = 0;
    for (let n = 0; n < insns.length; n++) {
      const x = insns[n], i = x.i;
      const depth = N - 1 - cur; // from inside case `cur` out to the loop: remaining blocks + loop itself
      let live = liveOut[n];
      // These compute OF from the new CF, which must then be written even if nothing reads it later.
      if ((live & 1) && (i.mnemonic === Mnemonic.Shl || i.mnemonic === Mnemonic.Rol || i.mnemonic === Mnemonic.Rcl)) live |= 0x10;
      this.liveFlags = live;
      this.flagsLive = live !== 0;
      this.curIp = x.ip;
      const save = this.c.length;
      try {
        if (i.isCallNear) {
          this.push32(() => this.i32c(x.next));
          this.callGuest(i.nearBranch32 >>> 0 | 0 ? i.nearBranch32 : i.nearBranch32);
        } else if (i.isCallNearIndirect) {
          const t = this.local(I32); this.get(i, 0); this.ls(t);
          this.push32(() => this.i32c(x.next));
          this.callDynamic(() => this.lg(t));
        } else if (i.isJccShortOrNear) {
          const cc = Mnemonic[i.mnemonic].slice(1).toLowerCase();
          this.cond(cc); this.e(OP.if, 0x40);
          this.jumpInIf(i.nearBranch32, labels, depth);
          this.e(OP.end);
        } else if (i.isJmpShortOrNear) {
          this.jumpTo(i.nearBranch32, labels, depth);
        } else if (i.isJmpNearIndirect) {
          const t = this.local(I32); this.get(i, 0); this.ls(t);
          for (const tgt of (x.table || [])) {
            const l = labels.get(tgt);
            if (l === undefined) continue;
            this.lg(t); this.i32c(tgt); this.op('i32eq'); this.e(OP.if, 0x40); this.i32c(l); this.ls(this.pc); this.e(OP.br, ...uleb(depth + 1)); this.e(OP.end);
          }
          if (this.m.tailCalls) { this.flush(); this.lg(t); this.e(OP.return_call, ...uleb(this.m.dispatchIndex)); } else { this.callDynamic(() => this.lg(t)); this.e(OP.ret); }
        } else if (i.mnemonic === Mnemonic.Ret) {
          const adj = i.opCount ? Number(i.immediate(0)) : 0;
          this.gg(G.esp); this.i32c(4 + adj); this.op('i32add'); this.gs(G.esp); this.flush(); this.e(OP.ret);
        } else if (i.mnemonic === Mnemonic.Int3 || i.mnemonic === Mnemonic.Ud2) {
          this.gap(Mnemonic[i.mnemonic]);
        } else {
          this.one(i);
        }
      } catch (err) {
        if (!(err instanceof Unsupported)) throw err;
        this.c.length = save;
        this.gap(err.message);
      }
      const next = insns[n + 1];
      if (next && starts.has(next.ip)) {
        // Fall through into the next case: close the block this case sits in only when it is reachable that way.
        cur++;
        if (cur < N) this.e(OP.end);
        if (!x.term) { /* structural fall-through into the next case */ }
      }
    }
    const last = insns[insns.length - 1];
    if (last && !last.term) { this.callTail(last.next); this.e(OP.ret); }
    while (cur < N - 1) { cur++; this.e(OP.end); }
    this.e(OP.end); // loop
    this.flush();
    this.i32c(this.addr); this.e(OP.call, ...uleb(IMPORT_UNRESOLVED)); // ran off the end
    this.e(OP.end);
    const groups = [];
    for (const t of this.locals) { if (groups.length && groups[groups.length - 1][1] === t) groups[groups.length - 1][0]++; else groups.push([1, t]); }
    const body = [...uleb(groups.length)];
    for (const [n, t] of groups) body.push(...uleb(n), t);
    return body.concat(this.expand());
  }
  jumpInIf(target, labels, depth) {
    const l = labels.get(target);
    if (l !== undefined) { this.i32c(l); this.ls(this.pc); this.e(OP.br, ...uleb(depth + 1)); return; }
    this.callTail(target); this.e(OP.ret);
  }
}
class Unsupported extends Error {}

function MemorySize_bytes(ms) {
  const n = MemorySize[ms];
  if (/^(UInt8|Int8|Packed.*8)$/.test(n)) return 1;
  if (/^(UInt16|Int16|WordOffset|Fpu.*16|FpuEnv14|Int16)$/.test(n) || n === 'SegPtr16') return 2;
  if (/^(UInt32|Int32|Float32|DwordOffset|SegPtr32)$/.test(n)) return 4;
  if (/^(UInt64|Int64|Float64|QwordOffset)$/.test(n)) return 8;
  if (/(128|Packed128|Float128|Int128)/.test(n)) return 16;
  if (/Float80|Bcd/.test(n)) return 10;
  return 4;
}
const f32bytes = (v) => [...new Uint8Array(new Float32Array([v]).buffer)];
// Whether this engine runs wasm tail calls (return_call): Chrome 112, Firefox 121, Safari 18.2, Node 20.
const TAIL_CALLS = typeof WebAssembly !== 'undefined' && WebAssembly.validate(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 10, 6, 1, 4, 0, 0x12, 0, 0x0b]));
const f64bytes = (v) => [...new Uint8Array(new Float64Array([v]).buffer)];
function sleb64(v) { const o = []; v = BigInt.asIntN(64, v); for (;;) { const b = Number(v & 0x7fn); v >>= 7n; if ((v === 0n && !(b & 0x40)) || (v === -1n && (b & 0x40))) { o.push(b); return o; } o.push(b | 0x80); } }

// Decode one function: linear sweep from its entry over [addr, addr+size), noting branch targets and jump tables.
function decodeFunction(image, addr, size, ranges) {
  const out = [];
  for (const [lo, hi] of ranges || [[addr, addr + size]]) {
    const dec = new Decoder(32, image.read(lo, hi - lo), DecoderOptions.None);
    dec.ip = BigInt(lo);
    while (dec.canDecode) {
      const i = dec.decode();
      const ip = Number(i.ip), next = ip + i.length;
      const x = { i, ip, next, term: false };
      if (i.isJccShortOrNear) x.branch = i.nearBranch32;
      else if (i.isJmpShortOrNear) { x.branch = i.nearBranch32; x.term = true; }
      else if (i.isJmpNearIndirect) {
        x.term = true;
        if (i.op0Kind === OpKind.Memory && i.memoryBase === Register.None && i.memoryIndexScale === 4) {
          x.table = [];
          const t = Number(i.memoryDisplacement);
          for (let k = 0; k < 2048; k++) { const v = image.u32(t + 4 * k); if (v === undefined || v < addr || v >= addr + size) { if (k === 0) continue; break; } x.table.push(v); }
          for (let k = -1; k >= -8; k--) { const v = image.u32(t + 4 * k); if (v === undefined || v < addr || v >= addr + size) break; x.table.push(v); }
        }
        // PIC switch (see picTargets in discover.js): mov reg, tab@GOTOFF(%got,%idx,4); add reg, %got; jmp *reg
        const p1 = out[out.length - 1], p2 = out[out.length - 2];
        if (image.gotBase && i.op0Kind === OpKind.Register && p1 && p2 && p1.i.mnemonic === Mnemonic.Add && p1.i.op0Kind === OpKind.Register && p1.i.op1Kind === OpKind.Register && p1.i.op0Register === i.op0Register &&
            p2.i.mnemonic === Mnemonic.Mov && p2.i.op0Register === i.op0Register && p2.i.op1Kind === OpKind.Memory && p2.i.memoryBase === p1.i.op1Register && p2.i.memoryIndexScale === 4 && p2.i.memoryIndex !== Register.None)
          x.table = picTargets({ gotBase: image.gotBase, u32: image.u32 }, Number(BigInt.asIntN(32, BigInt(p2.i.memoryDisplacement))), addr, addr + size);
      } else if (i.mnemonic === Mnemonic.Ret) x.term = true;
      out.push(x);
    }
  }
  return out;
}

class Module {
  constructor(image, functions, opts = {}) {
    this.image = image; this.functions = functions; this.gaps = new Map(); this.gapNames = [];
    this.lookupBase = opts.lookupBase || LOOKUP_BASE_DEFAULT;
    this.x87Base = opts.x87Base || X87_BASE;
    this.shared = !!opts.shared;
    this.traceFns = opts.traceFns || null;
    this.entryWord = opts.entryWord || 0;
    this.storeWatch = opts.storeWatch || 0; // debug: see the store in set()
    this.sharedRegs = !!opts.sharedRegs;
    // Jumps to another lifted function (tail jumps, and jumps into pieces of a function split at jump-table targets) as wasm tail calls
    // where the engine has them: as call + return, a loop running through two pieces grew the wasm stack by a frame each turn until
    // "Maximum call stack size exceeded" (Portal 2's paint blob mesher at client 0x10426e8 on sp_a4_finale4).
    this.tailCalls = opts.tailCalls !== undefined ? !!opts.tailCalls : TAIL_CALLS;
    this.checkSaved = !!opts.checkSaved;
    this.funcIndex = new Map();
    this.lo = functions.reduce((m, f) => Math.min(m, f[0]), Infinity);
    this.span = functions.reduce((m, f) => Math.max(m, f[0]), 0) - this.lo + 1;
    functions.forEach(([a], n) => this.funcIndex.set(a, N_IMPORTS + 1 + n));
    this.dispatchIndex = N_IMPORTS;
  }
  gapId(n) { let k = this.gapNames.indexOf(n); if (k < 0) { k = this.gapNames.length; this.gapNames.push(n); } return k; }
  // progress(done, total), if given, is called every 1024 functions (the page shows it while a library translates)
  build(progress) {
    const stats = { functions: 0, failed: [], instructions: 0 };
    const bodies = [];
    for (const [addr, size, ranges] of this.functions) {
      if (progress && (bodies.length & 1023) === 0) progress(bodies.length, this.functions.length);
      let code;
      let insns = [];
      try {
        insns = decodeFunction(this.image, addr, size, ranges);
        stats.instructions += insns.length;
        code = new FnLifter(this, addr, insns).lift();
        stats.functions++;
      } catch (e) {
        stats.failed.push([addr, String(e.message || e)]);
        const f = new FnLifter(this, addr, []);
        f.i32c(f.m.gapId('lift-failed')); f.e(OP.call, ...uleb(IMPORT_UNIMPL), OP.end);
        code = [0].concat(f.c);
      } finally { for (const x of insns) x.i.free(); }
      bodies.push(code);
    }
    const sec = (id, data) => { out.push(id, ...uleb(data.length)); pushAll(out, data); };
    const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
    // types: 0 ()->(), 1 (i32)->(), 2 (i32,f64,f64)->f64, 3 (i32)->f64, 4 (i32,f64)->()
    sec(1, [5, 0x60, 0, 0, 0x60, 1, I32, 0, 0x60, 3, I32, F64, F64, 1, F64, 0x60, 1, I32, 1, F64, 0x60, 2, I32, F64, 0]);
    const shared = this.sharedRegs;
    const imp = [...uleb(6 + (shared ? XMM0 + 8 : 0))];
    const importF = (n, t) => imp.push(...str('env'), ...str(n), 0, t);
    importF('unimpl', 1); importF('unresolved', 1); importF('math', 2); importF('fld80', 3); importF('fst80', 4);
    imp.push(...str('env'), ...str('memory'), 2, ...(this.shared ? [3, ...uleb(1), ...uleb(65536)] : [0, ...uleb(4096)]));
    // With several DLLs in one process the registers belong to the host, and every module imports the same globals.
    if (shared) {
      for (const name of Object.keys(G)) imp.push(...str('regs'), ...str(name), 3, I32, 1);
      for (let k = 0; k < 8; k++) imp.push(...str('regs'), ...str('xmm' + k), 3, V128, 1);
    }
    sec(2, imp);
    const fs = [...uleb(bodies.length + 1), 1];
    for (let n = 0; n < bodies.length; n++) fs.push(0);
    sec(3, fs);
    const n = bodies.length;
    sec(4, [1, 0x70, 0, ...uleb(n + 1)]);
    // globals
    const gl = [...uleb(XMM0 + 8)];
    for (let k = 0; k < XMM0; k++) gl.push(I32, 1, OP.i32const, 0, OP.end);
    for (let k = 0; k < 8; k++) gl.push(V128, 1, 0xfd, SIMD.const, ...new Array(16).fill(0), OP.end);
    if (!shared) sec(6, gl);
    const ex = [];
    let exN = 0;
    const addEx = (name, kind, idx) => { ex.push(...str(name), kind, ...uleb(idx)); exN++; };
    addEx('dispatch', 0, this.dispatchIndex); addEx('table', 1, 0);
    for (const [name, g] of Object.entries(G)) addEx('g_' + name, 3, g);
    sec(7, [...uleb(exN), ...ex]);
    // element: table[k] = guest function k, table[n] = unused
    const el = [1, 0, OP.i32const, 0, OP.end, ...uleb(n)];
    for (let k = 0; k < n; k++) el.push(...uleb(N_IMPORTS + 1 + k));
    sec(9, el);
    // code: dispatch(i32 addr) open-addressed lookup in guest memory, then call_indirect
    const code = [...uleb(n + 1)];
    const f = this.lookupCode();
    code.push(...uleb(f.length)); pushAll(code, f);
    for (const b of bodies) { code.push(...uleb(b.length)); pushAll(code, b); }
    sec(10, code);
    // name section: each lifted function as its guest address (x<hex>), so stack traces in errors say where in the guest they are
    const nm = [...uleb(n + 1), ...uleb(this.dispatchIndex), ...str('dispatch')];
    this.functions.forEach(([a], k) => { nm.push(...uleb(N_IMPORTS + 1 + k), ...str('x' + (a >>> 0).toString(16))); });
    sec(0, [...str('name'), 1, ...uleb(nm.length), ...nm]);
    return { wasm: Uint8Array.from(out), stats, gapNames: this.gapNames, gaps: this.gaps };
  }
  // dispatch(addr): a table at lookupBase with one u32 per code byte, tableIndex+1 at function starts. Built by the loader.
  lookupCode() {
    const c = [], e = (...b) => c.push(...b);
    e(OP.lget, 0, OP.i32const, ...sleb(this.lo), OP.i32sub, OP.ltee, 1, OP.i32const, ...sleb(this.span), OP.i32ltu, OP.if, 0x40);
    e(OP.lget, 1, OP.i32const, 2, OP.i32shl, OP.i32load, ...memarg(), ...[]);
    c.length -= 2; c.push(2, ...uleb(this.lookupBase)); // align 2, offset lookupBase
    e(OP.ltee, 1, OP.if, 0x40, OP.lget, 1, OP.i32const, 1, OP.i32sub, ...(this.tailCalls ? [OP.return_call_indirect, 0, 0] : [OP.call_indirect, 0, 0, OP.ret]), OP.end);
    e(OP.end, OP.lget, 0, OP.call, ...uleb(IMPORT_UNRESOLVED), OP.end);
    return [1, 1, I32, ...c];
  }
  fillLookup(mem) {
    const dv = new DataView(mem.buffer);
    this.functions.forEach(([a], n) => dv.setUint32(this.lookupBase + (a - this.lo) * 4, n + 1, true));
    return this.span * 4;
  }
}
function pushAll(a, b) { for (let i = 0; i < b.length; i += 8192) a.push.apply(a, b.slice(i, i + 8192)); }

// Host side of the math, fld80 and fst80 imports.
function hostMath(memory) {
  const view = () => new DataView(memory.buffer), spin = { at: -1, from: 0, last: 0 };
  return {
    math(op, x, y) {
      switch (op) {
        case MATH.sin: return Math.sin(x);
        case MATH.cos: return Math.cos(x);
        case MATH.tan: return Math.tan(x);
        case MATH.atan2: return Math.atan2(x, y);
        case MATH.yl2x: return x * Math.log2(y);
        case MATH.f2xm1: return Math.expm1(x * Math.LN2);
        case MATH.scale: return x * Math.pow(2, Math.trunc(y));
        case MATH.prem: return x % y;
        case MATH.rdtsc: return Math.floor(performance.now() * 1e6);
        case MATH.pause: {
          const now = performance.now();
          if (x !== spin.at || now - spin.last > 1000) { spin.at = x; spin.from = now; }
          spin.last = now;
          if (now - spin.from > 10000) { spin.at = -1; throw new Error('spin-wait at 0x' + x.toString(16) + ' never ended (no other thread to finish the work)'); }
          return 0;
        }
        case MATH.fxam: {
          const sign = y < 0 ? 0x200 : 0;
          if (x !== x) return sign | 0x100;
          if (!Number.isFinite(x)) return sign | 0x500;
          if (x === 0) return sign | 0x4000;
          return sign | (Math.abs(x) < 2.2250738585072014e-308 ? 0x4400 : 0x400);
        }
      }
      throw new Error('math op ' + op);
    },
    fld80(a) {
      const v = view(), lo = v.getUint32(a, true), hi = v.getUint32(a + 4, true), se = v.getUint16(a + 8, true), e = se & 0x7fff;
      const mant = hi * 4294967296 + lo, sign = se & 0x8000 ? -1 : 1;
      if (e === 0 && mant === 0) return sign * 0;
      if (e === 0x7fff) return (hi & 0x7fffffff) === 0 && lo === 0 ? sign * Infinity : NaN;
      return sign * mant * Math.pow(2, e - 16383 - 63);
    },
    fst80(a, x) {
      const v = view(), sign = (x < 0 || Object.is(x, -0)) ? 0x8000 : 0;
      let hi = 0, lo = 0, e = 0;
      if (x !== x) { e = 0x7fff; hi = 0xc0000000; }
      else if (!Number.isFinite(x)) { e = 0x7fff; hi = 0x80000000; }
      else if (x !== 0) {
        const b = new DataView(new ArrayBuffer(8));
        let m = Math.abs(x), ex = Math.floor(Math.log2(m));
        while (m / Math.pow(2, ex) >= 2) ex++;
        while (m / Math.pow(2, ex) < 1) ex--;
        const f = (m / Math.pow(2, ex)) * 2147483648; // 1.xxx scaled so bit 31 is the integer bit
        hi = Math.floor(f); lo = Math.floor((f - hi) * 4294967296); e = ex + 16383; void b;
      }
      v.setUint32(a, lo >>> 0, true); v.setUint32(a + 4, hi >>> 0, true); v.setUint16(a + 8, sign | e, true);
    },
  };
}

// A module that only holds the registers, since JS can't create v128 globals itself. Its exports are what lifted modules import.
function regsModuleBytes() {
  const body = [...uleb(XMM0 + 8)], ex = [...uleb(XMM0 + 8)];
  for (let k = 0; k < XMM0; k++) body.push(I32, 1, OP.i32const, 0, OP.end);
  for (let k = 0; k < 8; k++) body.push(V128, 1, 0xfd, SIMD.const, ...new Array(16).fill(0), OP.end);
  for (const [name, g] of Object.entries(G)) ex.push(...str(name), 3, ...uleb(g));
  for (let k = 0; k < 8; k++) ex.push(...str('xmm' + k), 3, ...uleb(XMM0 + k));
  return Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 6, ...uleb(body.length), ...body, 7, ...uleb(ex.length), ...ex]);
}

module.exports = { Module, G, X87_BASE, Unsupported, hostMath, regsModuleBytes };
