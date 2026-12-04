// Map an i386 ELF shared object the way the dynamic linker would, into a flat image where file offset = address - base,
// so discover() and the lifter see it just like a relocated PE. Only the relocation types Valve's Linux libraries use.
'use strict';

const PT_LOAD = 1, PT_DYNAMIC = 2;
const R_386_NONE = 0, R_386_32 = 1, R_386_PC32 = 2, R_386_GLOB_DAT = 6, R_386_JUMP_SLOT = 7, R_386_RELATIVE = 8, R_386_TLS_DTPMOD32 = 35, R_386_TLS_DTPOFF32 = 36;

function mapElf(b, newBase, resolve) {
  const dv0 = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (dv0.getUint32(0, false) !== 0x7f454c46 || b[4] !== 1) throw new Error('not a 32-bit ELF');
  const phoff = dv0.getUint32(28, true), phsz = dv0.getUint16(42, true), phn = dv0.getUint16(44, true);
  const load = [], dyn = {};
  let size = 0, dynAddr = 0;
  for (let k = 0; k < phn; k++) {
    const p = phoff + k * phsz, type = dv0.getUint32(p, true), off = dv0.getUint32(p + 4, true), va = dv0.getUint32(p + 8, true), fsz = dv0.getUint32(p + 16, true), msz = dv0.getUint32(p + 20, true), flags = dv0.getUint32(p + 24, true);
    if (type === PT_LOAD) { load.push({ off, va, fsz, msz, flags }); size = Math.max(size, va + msz); }
    if (type === PT_DYNAMIC) dynAddr = va;
  }
  const out = new Uint8Array((size + 0xfff) & ~0xfff), dv = new DataView(out.buffer);
  for (const s of load) out.set(b.subarray(s.off, s.off + s.fsz), s.va);
  for (let p = dynAddr; ; p += 8) { const t = dv.getUint32(p, true); if (!t) break; dyn[t] = dv.getUint32(p + 4, true); }
  const symtab = dyn[6], strtab = dyn[5];
  const cstr = (a) => { let e = a; while (out[e]) e++; return String.fromCharCode(...out.subarray(a, e)); };
  const symAt = (n) => { const s = symtab + n * 16; return { name: cstr(strtab + dv.getUint32(s, true)), value: dv.getUint32(s + 4, true), info: out[s + 12], shndx: dv.getUint16(s + 14, true) }; };
  const symAddr = (n) => { const s = symAt(n); return s.shndx ? newBase + s.value : resolve(s.name, s.info >> 4 === 2) >>> 0; };
  const relocs = [];
  const apply = (at, sz) => {
    for (let r = at; r < at + sz; r += 8) {
      const o = dv.getUint32(r, true), info = dv.getUint32(r + 4, true), t = info & 0xff, n = info >>> 8, a = dv.getUint32(o, true);
      if (t === R_386_NONE) continue;
      if (t === R_386_RELATIVE) { dv.setUint32(o, (a + newBase) >>> 0, true); relocs.push(newBase + o); }
      else if (t === R_386_32) { dv.setUint32(o, (a + symAddr(n)) >>> 0, true); relocs.push(newBase + o); }
      else if (t === R_386_GLOB_DAT || t === R_386_JUMP_SLOT) { dv.setUint32(o, symAddr(n), true); relocs.push(newBase + o); }
      else if (t === R_386_PC32) dv.setUint32(o, (a + symAddr(n) - (newBase + o)) >>> 0, true);
      // Thread-locals: one module, so ___tls_get_addr only has to add the offset to the single block.
      else if (t === R_386_TLS_DTPMOD32) dv.setUint32(o, 1, true);
      else if (t === R_386_TLS_DTPOFF32) dv.setUint32(o, (a + (n ? symAt(n).value : 0)) >>> 0, true);
      else throw new Error('ELF relocation type ' + t + ' at 0x' + o.toString(16));
    }
  };
  if (dyn[17]) apply(dyn[17], dyn[18]);
  if (dyn[23]) apply(dyn[23], dyn[2]);
  // Every executable segment counts as .text, so _init and the PLT can be reached.
  const exec = load.find((s) => s.flags & 1), secs = load.map((s) => ({ name: s === exec ? '.text' : 'seg' + s.va.toString(16), va: newBase + s.va, vsz: s.msz, off: s.va, rsz: s.msz, chars: s.flags }));
  const fileAt = (a, n = 1) => { const s = secs.find((x) => a >= x.va && a + n <= x.va + x.vsz); return s ? s.off + a - s.va : -1; };
  const u32 = (a) => { const o = fileAt(a, 4); return o < 0 ? undefined : dv.getUint32(o, true); };
  // The hash table's chain length gives the symbol count; a DT_GNU_HASH-only library has no such count, so stop at strtab.
  const exportsByName = {}, exports = [];
  const nsyms = dyn[4] ? dv.getUint32(dyn[4] + 4, true) : Math.floor((strtab - symtab) / 16);
  for (let n = 1; n < nsyms; n++) { const s = symAt(n); if (s.shndx && s.value) { exportsByName[s.name] = newBase + s.value; if ((s.info & 15) === 2) exports.push(newBase + s.value); } }
  const init = [];
  if (dyn[25]) for (let k = 0; k < dyn[27] / 4; k++) init.push(dv.getUint32(dyn[25] + k * 4, true));
  // Position-independent code (no DT_TEXTREL) takes function addresses as GOT-relative leas, with no relocation to find them by.
  const gotBase = !(22 in dyn) && dyn[3] ? newBase + dyn[3] : 0;
  return { image: out, pe: { base: newBase, entry: exports[0] || newBase + exec.va, secs, fileAt, u32, relocs, exports, gotBase }, exportsByName, init, imageSize: out.length };
}

module.exports = { mapElf };
