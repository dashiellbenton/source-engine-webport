// near.mjs file.dem fromTick toTick radius: the desktop player position per tick and the entities within radius of it
import fs from 'node:fs';
import { readEntities } from './entities.mjs';
const [file, t0, t1, radius] = process.argv.slice(2);
const out = readEntities(fs.readFileSync(file), 1);
const org = (e) => { const v = Object.entries(e.props).find(([k]) => /(^|\.)m_vecOrigin$/.test(k)); const z = Object.entries(e.props).find(([k]) => /m_vecOrigin\[2\]$/.test(k)); if (!v) return null; const a = v[1].slice(); if (a.length === 2) a.push(z ? z[1] : 0); return a; };
for (const f of out.frames) {
  if (f.tick < +t0 || f.tick > +t1) continue;
  const pl = f.entities.get(1); const p = pl && org(pl);
  const near = [...f.entities].filter(([i, e]) => i !== 1 && org(e) && p && Math.hypot(org(e)[0] - p[0], org(e)[1] - p[1], org(e)[2] - p[2]) < +radius).map(([i, e]) => `${i}:${e.cls}@${org(e).map((x) => Math.round(x))}`);
  console.log(f.tick, 'player', p && p.map((x) => x.toFixed(1)).join(','), near.join(' '));
}
