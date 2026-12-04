// Read-only view of a game install: search paths in priority order, each with loose files and VPKs. Node harness for now;
// the same shape can sit on a user-picked folder in a worker. Lookups ignore case and slash direction, as on Windows.
'use strict';
const fs = require('fs'), path = require('path');
const norm = (p) => p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '').toLowerCase();

function readVpk(dirPath) {
  const b = fs.readFileSync(dirPath), ver = b.readUInt32LE(4), head = ver === 2 ? 28 : 12, treeLen = b.readUInt32LE(8), out = new Map();
  let o = head;
  const z = () => { const e = b.indexOf(0, o), s = b.toString('latin1', o, e); o = e + 1; return s; };
  const end = head + treeLen, prefix = dirPath.replace(/_dir\.vpk$/, '');
  while (o < end) {
    const ext = z();
    if (!ext) break;
    for (;;) {
      const dir = z();
      if (!dir) break;
      for (;;) {
        const name = z();
        if (!name) break;
        const preload = b.readUInt16LE(o + 4), arc = b.readUInt16LE(o + 6), off = b.readUInt32LE(o + 8), len = b.readUInt32LE(o + 12);
        o += 18;
        out.set(norm((dir === ' ' ? '' : dir + '/') + name + '.' + ext), { preload: preload ? b.subarray(o, o + preload) : null, file: arc === 0x7fff ? dirPath : `${prefix}_${String(arc).padStart(3, '0')}.vpk`, off: arc === 0x7fff ? head + treeLen + off : off, len });
        o += preload;
      }
    }
  }
  return out;
}

class HostFS {
  // roots: install-relative dirs, highest priority first
  constructor(install, roots) {
    this.layers = [];
    this.handles = new Map(); this.next = 100;
    for (const r of roots) {
      const dir = path.join(install, r);
      if (!fs.existsSync(dir)) continue;
      const loose = new Map();
      const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const n = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(path.join(d, e.name), n); else if (!/\.vpk$/.test(e.name)) loose.set(norm(n), path.join(d, e.name)); } };
      walk(dir, '');
      const vpks = fs.readdirSync(dir).filter((f) => /_dir\.vpk$/.test(f)).map((f) => readVpk(path.join(dir, f)));
      this.layers.push({ r, loose, vpks });
    }
  }
  resolve(name) {
    let n = norm(name);
    for (const m of this.layers) {
      const abs = n.startsWith(m.r.toLowerCase() + '/') ? n.slice(m.r.length + 1) : n;
      if (m.loose.has(abs)) return { abs: m.loose.get(abs) };
      for (const v of m.vpks) if (v.has(abs)) return v.get(abs);
    }
    return null;
  }
  exists(name) { return !!this.resolve(name); }
  load(name) {
    const e = this.resolve(name);
    if (!e) return null;
    if (e.abs) return fs.readFileSync(e.abs);
    const fd = fs.openSync(e.file, 'r'), body = Buffer.alloc(e.len);
    if (e.len) fs.readSync(fd, body, 0, e.len, e.off);
    fs.closeSync(fd);
    return e.preload ? Buffer.concat([e.preload, body]) : body;
  }
  open(name) { const data = this.load(name); if (!data) return 0; const h = this.next++; this.handles.set(h, { data, pos: 0, name }); return h; }
  close(h) { this.handles.delete(h); }
  read(h, dst, size) { const f = this.handles.get(h); if (!f) return 0; const n = Math.min(size, f.data.length - f.pos); f.data.copy(dst, 0, f.pos, f.pos + n); f.pos += n; return n; }
  seek(h, pos, how) { const f = this.handles.get(h); if (!f) return; f.pos = how === 1 ? f.pos + pos : how === 2 ? f.data.length + pos : pos; }
  tell(h) { const f = this.handles.get(h); return f ? f.pos : 0; }
  size(h) { const f = this.handles.get(h); return f ? f.data.length : 0; }
}
module.exports = { HostFS };
