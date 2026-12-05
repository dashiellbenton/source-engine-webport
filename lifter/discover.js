// Find a PE's functions from the file alone, so it can run in the browser without Ghidra. Seeds: entry point, exports,
// and relocated pointers into .text from data sections and from code immediates. Recursive descent adds call targets
// and direct jumps that leave a function. Each function is a list of byte ranges reached from its start, so data
// between code (jump tables, padding) is never decoded as instructions.
'use strict';
const { Decoder, DecoderOptions, Mnemonic, OpKind, Register, Code } = require('iced-x86');

function parsePE(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), r16 = (o) => dv.getUint16(o, true), r32 = (o) => dv.getUint32(o, true);
  const pe = r32(0x3c), nsec = r16(pe + 6), opt = r16(pe + 20), oh = pe + 24;
  const base = r32(oh + 28), dir = (n) => [r32(oh + 96 + n * 8), r32(oh + 100 + n * 8)];
  const secs = [];
  for (let n = 0; n < nsec; n++) {
    const h = oh + opt + n * 40;
    secs.push({ name: String.fromCharCode(...b.subarray(h, h + 8)).replace(/\0.*/, ''), va: base + r32(h + 12), vsz: r32(h + 8), off: r32(h + 20), rsz: r32(h + 16), chars: r32(h + 36) });
  }
  const fileAt = (a, n = 1) => { const s = secs.find((x) => a >= x.va && a + n <= x.va + Math.min(x.vsz, x.rsz)); return s ? s.off + a - s.va : -1; };
  const u32 = (a) => { const o = fileAt(a, 4); return o < 0 ? undefined : r32(o); };
  const relocs = [];
  const [rr, rs] = dir(5);
  for (let p = base + rr, end = p + rs; p < end;) {
    const page = u32(p), size = u32(p + 4);
    if (!size) break;
    const o = fileAt(p);
    for (let k = 8; k + 2 <= size; k += 2) { const e = r16(o + k); if (e >> 12 === 3) relocs.push(base + page + (e & 0xfff)); }
    p += size;
  }
  const exports = [];
  const [er, es] = dir(0);
  if (es) {
    const ex = base + er, n = u32(ex + 20), f = base + u32(ex + 28);
    for (let k = 0; k < n; k++) { const v = u32(f + k * 4); if (v) exports.push(base + v); }
  }
  return { base, entry: base + r32(oh + 16), secs, fileAt, u32, relocs, exports };
}

// A copy of the file rebased to newBase, so everything downstream sees ordinary addresses.
function relocatePE(b, newBase) {
  const out = Uint8Array.from(b), dv = new DataView(out.buffer), pe = parsePE(b), delta = (newBase - pe.base) | 0;
  for (const r of pe.relocs) { const o = pe.fileAt(r, 4); if (o >= 0) dv.setUint32(o, (dv.getUint32(o, true) + delta) >>> 0, true); }
  dv.setUint32(dv.getUint32(0x3c, true) + 24 + 28, newBase >>> 0, true);
  return out;
}

// Targets of a position-independent jump table: GOT-relative entries at tab@GOTOFF, read while they land inside the function.
// The GOT register is assumed to hold the GOT, as GCC's PIC code always has it.
function picTargets(pe, disp, lo, hi) {
  const out = [], t = (pe.gotBase + disp) >>> 0;
  for (let k = 0; k < 2048; k++) { const e = pe.u32(t + 4 * k); if (e === undefined) break; const v = (pe.gotBase + (e | 0)) >>> 0; if (v < lo || v >= hi) break; out.push(v); }
  return out;
}

// progress(done, total, round), if given, is called every 1024 function starts of each round (the page shows it)
function discover(b, pe = parsePE(b), progress) {
  const text = pe.secs.find((s) => s.name === '.text');
  const lo = text.va, hi = text.va + Math.min(text.vsz, text.rsz);
  const inText = (a) => a >= lo && a < hi;
  const relocSet = new Set(pe.relocs);
  const bytes = b.slice(text.off, text.off + (hi - lo));
  const dec = new Decoder(32, bytes, DecoderOptions.None);
  // Decoded facts per instruction address, kept compact: every pass after the first reuses them.
  const cache = new Map();
  const K = { fall: 0, jcc: 1, jmp: 2, call: 3, stop: 4, table: 5 };
  function decode(a) {
    let x = cache.get(a);
    if (x) return x;
    dec.position = a - lo; dec.ip = BigInt(a);
    if (!dec.canDecode) { x = { next: a + 1, kind: K.stop }; cache.set(a, x); return x; }
    const i = dec.decode();
    x = { next: a + i.length, kind: K.fall, target: 0, imm: 0 };
    if (i.code === Code.INVALID || i.mnemonic === Mnemonic.Int3) x.kind = K.stop;
    else if (i.isJccShortOrNear) { x.kind = K.jcc; x.target = i.nearBranch32; }
    else if (i.isJmpShortOrNear) { x.kind = K.jmp; x.target = i.nearBranch32; }
    else if (i.isCallNear) { x.kind = K.call; x.target = i.nearBranch32; }
    else if (i.mnemonic === Mnemonic.Ret) { x.kind = K.stop; x.isRet = true; }
    else if (i.isJmpNearIndirect) {
      x.kind = K.stop;
      if (i.op0Kind === OpKind.Memory && i.memoryBase === Register.None && i.memoryIndexScale === 4) { x.kind = K.table; x.table = Number(i.memoryDisplacement); }
      if (i.op0Kind === OpKind.Register) x.pjmp = i.op0Register;
    } else {
      // PIC switch: mov reg, tab@GOTOFF(%got,%idx,4); add reg, %got; jmp *reg (picTargets)
      if (pe.gotBase && i.mnemonic === Mnemonic.Mov && i.op0Kind === OpKind.Register && i.op1Kind === OpKind.Memory && i.memoryBase !== Register.None && i.memoryIndex !== Register.None && i.memoryIndexScale === 4) x.ptab = { reg: i.op0Register, base: i.memoryBase, disp: Number(BigInt.asIntN(32, BigInt(i.memoryDisplacement))) };
      if (pe.gotBase && i.mnemonic === Mnemonic.Add && i.op0Kind === OpKind.Register && i.op1Kind === OpKind.Register) x.padd = [i.op0Register, i.op1Register];
      // lea fn@GOTOFF(%reg): a function address in PIC code. Functions are 16-aligned; far-from-zero displacements only, so stack and field leas don't count.
      if (pe.gotBase && i.mnemonic === Mnemonic.Lea && i.memoryBase !== Register.None && i.memoryIndex === Register.None) {
        const d = Number(BigInt.asIntN(32, BigInt(i.memoryDisplacement))), v = (pe.gotBase + d) >>> 0;
        if (Math.abs(d) > 0x1000 && (v & 15) === 0 && inText(v)) x.imm = v;
      }
      for (let n = 0; n < i.opCount; n++) {
        const k = n === 0 ? i.op0Kind : n === 1 ? i.op1Kind : i.op2Kind;
        if (k === OpKind.Immediate32 || k === OpKind.Immediate8to32) { const v = Number(BigInt.asUintN(32, BigInt(i.immediate(n)))); if (inText(v) && relocSet.has(x.next - 4)) x.imm = v; }
      }
    }
    i.free();
    cache.set(a, x);
    return x;
  }
  // Table entries run while they are relocated pointers into .text.
  function tableTargets(t) {
    const out = [];
    // Slot 0 can be unused and overlap code, as in the CRT memcpy, so a bad first entry doesn't end the table.
    for (let k = 0; k < 2048; k++) { const at = t + k * 4; if (!relocSet.has(at)) { if (k === 0) continue; break; } const v = pe.u32(at); if (!inText(v)) { if (k === 0) continue; break; } out.push(v); }
    // The CRT memcpy also indexes below the table's address, so entries just before it count too.
    for (let k = -1; k >= -8; k--) { const at = t + k * 4; if (!relocSet.has(at)) break; const v = pe.u32(at); if (!inText(v)) break; out.push(v); }
    return out;
  }
  // A lone `ret` is a real function (empty virtuals are common); undecodable bytes and int3 padding aren't.
  const valid = (a) => { if (!inText(a)) return false; const x = decode(a); return x.kind !== K.stop || x.isRet; };
  const starts = new Set();
  const add = (a) => { if (inText(a) && !starts.has(a)) { starts.add(a); return true; } return false; };
  add(pe.entry);
  pe.exports.forEach(add);
  for (const r of pe.relocs) { if (inText(r)) continue; const v = pe.u32(r); if (v !== undefined && valid(v)) add(v); }

  let functions = [];
  // A function's walk depends only on its start and bound, so one whose next start didn't move keeps last pass's ranges: later passes
  // only walk the functions a new start split, and the new ones
  const walked = new Map();
  for (let round = 0; ; round++) {
    const sorted = [...starts].sort((x, y) => x - y);
    let grew = false;
    functions = [];
    for (let n = 0; n < sorted.length; n++) {
      if (progress && (n & 1023) === 0) progress(n, sorted.length, round);
      const start = sorted[n], bound = n + 1 < sorted.length ? sorted[n + 1] : hi;
      const before = walked.get(start);
      if (before && before[0] === bound) { functions.push([start, Math.max(bound - start, 1), before[1]]); continue; }
      const seen = new Set(), work = [start];
      while (work.length) {
        let a = work.pop(), h1 = null, h2 = null;
        while (a < bound && a >= start && !seen.has(a)) {
          seen.add(a);
          const x = decode(a);
          if (x.imm && add(x.imm)) grew = true;
          if (x.pjmp !== undefined && h1 && h1.padd && h1.padd[0] === x.pjmp && h2 && h2.ptab && h2.ptab.reg === x.pjmp && h2.ptab.base === h1.padd[1]) {
            for (const v of picTargets(pe, h2.ptab.disp, start, bound)) work.push(v);
          }
          h2 = h1; h1 = x;
          if (x.kind === K.stop) break;
          if (x.kind === K.call) { if (inText(x.target) && add(x.target)) grew = true; }
          else if (x.kind === K.jcc || x.kind === K.jmp) {
            if (x.target >= start && x.target < bound) work.push(x.target);
            else if (add(x.target)) grew = true; // leaves this function: a tail call or a separated chunk
            if (x.kind === K.jmp) break;
          } else if (x.kind === K.table) { for (const v of tableTargets(x.table)) if (v >= start && v < bound) work.push(v); else if (add(v)) grew = true; break; }
          a = x.next;
        }
      }
      const ips = [...seen].sort((x, y) => x - y), ranges = [];
      for (const a of ips) {
        const end = cache.get(a).next;
        if (ranges.length && ranges[ranges.length - 1][1] === a) ranges[ranges.length - 1][1] = end; else ranges.push([a, end]);
      }
      walked.set(start, [bound, ranges]);
      functions.push([start, Math.max(bound - start, 1), ranges]);
    }
    if (!grew) { functions.rounds = round + 1; functions.decoded = cache.size; return { functions, pe }; }
  }
}

module.exports = { discover, parsePE, relocatePE, picTargets };
