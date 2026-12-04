// Decodes the networked entities of a Portal 2 demo: what every object (cubes, doors, panels, portals, the player) looked like on the
// desktop, tick by tick.
//   node tools/p2/demo/entities.mjs file.dem [filter] [prop ...]
//     prints the entities whose class name matches the regex filter (default: all) with the given props (default: origin)
//   import { readEntities } from './entities.mjs' -> { classes, frames: [{ tick, entities: Map(index -> { cls, props }) }] }
// Format (Portal 2, demo protocol 4):
//   data tables message: send tables while a bit is set (needs-decoder bit, name, 10-bit prop count, props: 5-bit type, name, 19-bit
//   flags, 8-bit priority, then a data table name / excluded table name / 10-bit array count / low, high float and 7-bit bit count),
//   then a 16-bit class count and per class a 16-bit id, class name and table name.
//   Each class's props are the table tree flattened (exclusions, collapsible tables inline, others appended after) and sorted by priority,
//   with SPROP_CHANGES_OFTEN counting as priority 64; packet entities send changes as indexes into that list.
//   SVC_PacketEntities: per updated entity an index step (UBitVar), an update type (delta, enter, leave, delete), for enter the class
//   id and a 10-bit serial, then field indexes (the "new way" bit, then steps) and values.
import fs from 'node:fs';
import { readDemo } from './demo.mjs';

const T = { INT: 0, FLOAT: 1, VECTOR: 2, VECTORXY: 3, STRING: 4, ARRAY: 5, DATATABLE: 6, INT64: 7 };
const F = { UNSIGNED: 1 << 0, COORD: 1 << 1, NOSCALE: 1 << 2, ROUNDDOWN: 1 << 3, ROUNDUP: 1 << 4, NORMAL: 1 << 5, EXCLUDE: 1 << 6, XYZE: 1 << 7,
  INSIDEARRAY: 1 << 8, PROXY_ALWAYS: 1 << 9, VECTOR_ELEM: 1 << 10, COLLAPSIBLE: 1 << 11, COORD_MP: 1 << 12, COORD_MP_LOW: 1 << 13,
  COORD_MP_INT: 1 << 14, CELL_COORD: 1 << 15, CELL_COORD_LOW: 1 << 16, CELL_COORD_INT: 1 << 17, CHANGES_OFTEN: 1 << 18 };

class Bits {
  constructor(buf, bits) { this.b = buf; this.bit = 0; this.total = bits === undefined ? buf.length * 8 : bits; }
  get left() { return this.total - this.bit; }
  one() { const v = (this.b[this.bit >> 3] >> (this.bit & 7)) & 1; this.bit++; return v; }
  u(n) { let v = 0; for (let k = 0; k < n; k++) if (this.one()) v += 2 ** k; return v; }
  s(n) { const v = this.u(n); return n && v >= 2 ** (n - 1) ? v - 2 ** n : v; }
  f32() { const u = this.u(32), d = new DataView(new ArrayBuffer(4)); d.setUint32(0, u, true); return d.getFloat32(0, true); }
  str() { let s = ''; for (;;) { const c = this.u(8); if (!c) return s; s += String.fromCharCode(c); } }
  ubitvar() {
    let r = this.u(6);
    switch (r & 48) { case 16: r = (r & 15) | (this.u(4) << 4); break; case 32: r = (r & 15) | (this.u(8) << 4); break; case 48: r = (r & 15) + this.u(28) * 16; break; }
    return r;
  }
  coord() {
    const i = this.one(), f = this.one();
    if (!i && !f) return 0;
    const neg = this.one();
    let v = 0;
    if (i) v = this.u(14) + 1;
    if (f) v += this.u(5) / 32;
    return neg ? -v : v;
  }
  coordMP(integral, low) {
    const inBounds = this.one();
    if (integral) {
      if (!this.one()) return 0;
      const neg = this.one(), v = this.u(inBounds ? 11 : 14) + 1;
      return neg ? -v : v;
    }
    const hasInt = this.one(), neg = this.one();
    let v = hasInt ? this.u(inBounds ? 11 : 14) + 1 : 0;
    v += this.u(low ? 3 : 5) / (low ? 8 : 32);
    return neg ? -v : v;
  }
  normal() { const neg = this.one(), v = this.u(11) / 2047; return neg ? -v : v; }
  cellCoord(bits, low, integral) { if (integral) return this.u(bits); const i = this.u(bits); return i + this.u(low ? 3 : 5) / (low ? 8 : 32); }
}

// Send tables and classes from the data tables message
function readTables(buf) {
  const r = new Bits(buf), tables = new Map();
  while (r.one()) {
    r.one(); // needs decoder
    const name = r.str(), n = r.u(10), props = [];
    for (let k = 0; k < n; k++) {
      const p = { type: r.u(5), name: r.str(), flags: r.u(19), priority: r.u(8), table: name };
      if (p.type === T.DATATABLE || (p.flags & F.EXCLUDE)) p.dt = r.str();
      else if (p.type === T.ARRAY) p.count = r.u(10);
      else { p.low = r.f32(); p.high = r.f32(); p.bits = r.u(7); }
      props.push(p);
    }
    tables.set(name, { name, props });
  }
  const nClasses = r.u(16), classes = [];
  for (let k = 0; k < nClasses; k++) { const id = r.u(16); classes[id] = { id, name: r.str(), dt: r.str() }; }
  return { tables, classes };
}

// A class's props as the engine numbers them
function flatten(tables, dtName) {
  const excludes = new Set();
  const gatherExcludes = (t) => { for (const p of t.props) { if (p.flags & F.EXCLUDE) excludes.add(p.dt + '/' + p.name); else if (p.type === T.DATATABLE) gatherExcludes(tables.get(p.dt)); } };
  const root = tables.get(dtName);
  gatherExcludes(root);
  const flat = [];
  const gather = (t, out) => {
    for (let k = 0; k < t.props.length; k++) {
      const p = t.props[k];
      if ((p.flags & F.EXCLUDE) || (p.flags & F.INSIDEARRAY) || excludes.has(t.name + '/' + p.name)) continue;
      if (p.type === T.DATATABLE) {
        const sub = tables.get(p.dt);
        if (p.flags & F.COLLAPSIBLE) gather(sub, out);
        else { const own = []; gather(sub, own); flat.push(...own); }
      } else if (p.type === T.ARRAY) out.push(Object.assign({}, p, { elem: t.props[k - 1] }));
      else out.push(p);
    }
  };
  const top = []; gather(root, top); flat.push(...top);
  // Priority sort: each priority in ascending order (64 also takes SPROP_CHANGES_OFTEN), moving matching props to the front in order
  const pris = [...new Set(flat.map((p) => p.priority).concat([64]))].sort((a, b) => a - b);
  let start = 0;
  for (const pri of pris) {
    for (;;) {
      let cur = start;
      while (cur < flat.length && !(flat[cur].priority === pri || (pri === 64 && (flat[cur].flags & F.CHANGES_OFTEN)))) cur++;
      if (cur >= flat.length) break;
      const tmp = flat[start]; flat[start] = flat[cur]; flat[cur] = tmp; start++;
    }
  }
  return flat;
}

function readFloat(r, p) {
  const f = p.flags;
  if (f & F.COORD) return r.coord();
  if (f & (F.COORD_MP | F.COORD_MP_LOW | F.COORD_MP_INT)) return r.coordMP(!!(f & F.COORD_MP_INT), !!(f & F.COORD_MP_LOW));
  if (f & F.NOSCALE) return r.f32();
  if (f & F.NORMAL) return r.normal();
  if (f & (F.CELL_COORD | F.CELL_COORD_LOW | F.CELL_COORD_INT)) return r.cellCoord(p.bits, !!(f & F.CELL_COORD_LOW), !!(f & F.CELL_COORD_INT));
  const v = r.u(p.bits);
  return p.low + (p.high - p.low) * (v / (2 ** p.bits - 1));
}
function readValue(r, p) {
  switch (p.type) {
    case T.INT: return (p.flags & F.UNSIGNED) ? r.u(p.bits) : r.s(p.bits);
    case T.FLOAT: return readFloat(r, p);
    case T.VECTOR: {
      const x = readFloat(r, p), y = readFloat(r, p);
      if (p.flags & F.NORMAL) { const neg = r.one(), q = 1 - x * x - y * y, z = q > 0 ? Math.sqrt(q) : 0; return [x, y, neg ? -z : z]; }
      return [x, y, readFloat(r, p)];
    }
    case T.VECTORXY: return [readFloat(r, p), readFloat(r, p)];
    case T.STRING: { const n = r.u(9); let s = ''; for (let k = 0; k < n; k++) s += String.fromCharCode(r.u(8)); return s; }
    case T.ARRAY: { const n = r.u(Math.floor(Math.log2(p.count)) + 1), out = []; for (let k = 0; k < n; k++) out.push(readValue(r, p.elem)); return out; }
    case T.INT64: {
      if (p.flags & F.UNSIGNED) { const lo = r.u(32), hi = r.u(p.bits - 32); return lo + hi * 2 ** 32; }
      const neg = r.one(), lo = r.u(32), hi = r.u(p.bits - 32 - 1), v = lo + hi * 2 ** 32; return neg ? -v : v;
    }
  }
  throw new Error('prop type ' + p.type);
}
function readFieldIndex(r, last, newWay) {
  if (newWay && r.one()) return last + 1;
  let ret;
  if (newWay && r.one()) ret = r.u(3);
  else {
    ret = r.u(7);
    switch (ret & 96) { case 32: ret = (ret & ~96) | (r.u(2) << 5); break; case 64: ret = (ret & ~96) | (r.u(4) << 5); break; case 96: ret = (ret & ~96) | (r.u(7) << 5); break; }
  }
  if (ret === 0xfff) return -1;
  return last + 1 + ret;
}
function readProps(r, flat, into) {
  const newWay = r.one();
  for (let idx = -1; ;) {
    idx = readFieldIndex(r, idx, newWay);
    if (idx === -1) return;
    const p = flat[idx];
    if (!p) throw new Error('field index ' + idx + ' past ' + flat.length);
    into[(p.table + '.' + p.name).replace(/^DT_[A-Za-z0-9_]+\./, '')] = readValue(r, p);
  }
}

// The string tables snapshot (dem message 9): table count byte; per table a name, a 16-bit entry count, each entry a string, a bit for user
// data (then a 16-bit length and the bytes), then a bit for client entries (same form). The instancebaseline table's entries are class
// ids with each class's baseline props as user data: an entity entering the PVS starts from its class's baseline.
function readBaselines(buf) {
  const r = new Bits(buf), out = new Map();
  const n = r.u(8);
  for (let t = 0; t < n; t++) {
    const name = r.str(), count = r.u(16);
    for (let k = 0; k < count; k++) {
      const key = r.str();
      if (r.one()) {
        const len = r.u(16), data = Buffer.alloc(len);
        for (let q = 0; q < len; q++) data[q] = r.u(8);
        if (name === 'instancebaseline') out.set(+key, data);
      }
    }
    if (r.one()) { const c = r.u(16); for (let k = 0; k < c; k++) { r.str(); if (r.one()) { const len = r.u(16); r.bit += len * 8; } } }
  }
  return out;
}

export function readEntities(demoBuffer, keepEvery = 1) {
  const d = readDemo(demoBuffer);
  const { tables, classes } = readTables(d.raw.dataTables);
  const flats = new Map(), flatOf = (cls) => { if (!flats.has(cls.id)) flats.set(cls.id, flatten(tables, cls.dt)); return flats.get(cls.id); };
  const classBits = Math.floor(Math.log2(classes.length)) + 1;
  const ents = new Map(), frames = [], errors = [];
  const rawBase = d.raw.stringTables.length ? readBaselines(d.raw.stringTables[0].data) : new Map(), baselines = new Map();
  const baselineOf = (cls) => {
    if (!baselines.has(cls.id)) { const props = {}, data = rawBase.get(cls.id); if (data) try { readProps(new Bits(data), flatOf(cls), props); } catch (e) { errors.push({ baseline: cls.name, error: String(e.message || e) }); } baselines.set(cls.id, props); }
    return baselines.get(cls.id);
  };
  let n = 0;
  for (const pe of d.raw.packetEntities) {
    const r = new Bits(pe.data, pe.bits);
    let index = -1;
    try {
      for (let k = 0; k < pe.updated; k++) {
        index += 1 + r.ubitvar();
        if (!r.one()) {
          if (r.one()) { // enter PVS: class and serial, then props from the baseline
            const cls = classes[r.u(classBits)]; r.u(10);
            const e = ents.get(index) && ents.get(index).cls === cls.name ? ents.get(index) : { cls: cls.name, classId: cls.id, props: Object.assign({}, baselineOf(cls)) };
            ents.set(index, e);
            readProps(r, flatOf(cls), e.props);
          } else { // delta
            const e = ents.get(index);
            if (!e) throw new Error('delta for unknown entity ' + index);
            readProps(r, flatOf(classes[e.classId]), e.props);
          }
        } else { // leave PVS, maybe deleted
          if (r.one()) ents.delete(index);
        }
      }
    } catch (err) { errors.push({ tick: pe.tick, index, at: r.bit, error: String(err.message || err) }); }
    if (n++ % keepEvery === 0) frames.push({ tick: pe.tick, entities: new Map([...ents].map(([i, e]) => [i, { cls: e.cls, props: Object.assign({}, e.props) }])) });
  }
  return { map: d.map, classes, frames, errors, demo: d };
}

if (process.argv[1] && process.argv[1].endsWith('entities.mjs')) {
  const [file, filter, ...want] = process.argv.slice(2);
  if (!file) { console.log('usage: node tools/p2/demo/entities.mjs file.dem [class regex] [prop ...]'); process.exit(2); }
  const out = readEntities(fs.readFileSync(file), 30);
  console.log(`${out.map}: ${out.classes.length} classes, ${out.frames.length} samples, ${out.errors.length} packets with errors`);
  if (out.errors.length) console.log('first error', JSON.stringify(out.errors[0]));
  const re = new RegExp(filter || '.'), props = want.length ? want : ['m_vecOrigin'];
  for (const f of out.frames) {
    const rows = [...f.entities].filter(([, e]) => re.test(e.cls)).map(([i, e]) => `${i} ${e.cls} ` + props.map((p) => { const v = Object.entries(e.props).find(([k]) => k.endsWith(p)); return v ? JSON.stringify(Array.isArray(v[1]) ? v[1].map((x) => +(+x).toFixed(1)) : v[1]) : '-'; }).join(' '));
    if (rows.length) console.log('tick ' + f.tick + '\n  ' + rows.join('\n  '));
  }
}
