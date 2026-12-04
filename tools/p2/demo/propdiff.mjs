// propdiff.mjs file.dem entityIndex fromTick toTick: the props of one entity that change per tick (movement noise left out)
import fs from 'node:fs';
import { readEntities } from './entities.mjs';
const [file, idx, t0, t1] = process.argv.slice(2);
const out = readEntities(fs.readFileSync(file), 1);
let prev = null;
for (const f of out.frames) {
  if (f.tick < +t0 || f.tick > +t1) continue;
  const e = f.entities.get(+idx); if (!e) continue;
  const ch = [];
  for (const [k, v] of Object.entries(e.props)) { const pv = prev && prev[k]; if (JSON.stringify(pv) !== JSON.stringify(v) && !/m_flSimulationTime|m_nTickBase|m_vecOrigin|m_vecVelocity\[[01]\]|m_angEyeAngles|m_flAnimTime|m_flCycle|m_flPoseParameter|m_flPlaybackRate|m_nNewSequenceParity|Interp/.test(k)) ch.push(k + '=' + JSON.stringify(v).slice(0, 40)); }
  if (ch.length) console.log(f.tick, ch.join('  '));
  prev = e.props;
}
