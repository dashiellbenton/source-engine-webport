// Reads a Portal 2 demo (.dem, demo protocol 4) into what the web replay needs:
//   node tools/p2/demo/demo.mjs file.dem [out.json]
// Output: { map, ticks, interval, cmds: [{ tick, n, angles, move: [fwd, side, up], buttons, impulse, weapon, mouse: [dx, dy] }],
//           views: [{ tick, origin, angles }] } — the user commands as the desktop client sent them, and the view (eye) origin and
//           angles it recorded with each network packet, to compare the replay against.
// Demo protocol 3 (the original Portal's, Orange Box network protocol 15) is read too: no player slot byte, one CmdInfo per packet,
// type 8 is string tables, and its network messages (older numbering) aren't decoded.
// Format (Portal 2): header "HL2DEMO\0", demo protocol, network protocol, server/client/map/game names (260 bytes each), playback time,
// ticks, frames, sign-on length (1072 bytes). Then messages: type byte, tick int32, player slot byte, and per type:
//   1 sign-on / 2 packet: two CmdInfo (flags, view origin, angles, local angles, then the same for a second view: 76 bytes each),
//     in and out sequence, size, data
//   3 sync tick: nothing; 4 console command: size, text; 5 user command: command number, size, delta-coded CUserCmd bits;
//   6 data tables / 9 string tables: size, data; 7 stop; 8 custom data: type, size, data.
import fs from 'node:fs';

export function readDemo(buf) {
  let p = 0;
  const i32 = () => { const v = buf.readInt32LE(p); p += 4; return v; };
  const f32 = () => { const v = buf.readFloatLE(p); p += 4; return v; };
  const str = (n) => { const s = buf.subarray(p, p + n); p += n; const z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString('latin1'); };
  if (str(8) !== 'HL2DEMO') throw new Error('not a Source demo');
  const header = { demoProtocol: i32(), netProtocol: i32(), server: str(260), client: str(260), map: str(260), game: str(260), time: f32(), ticks: i32(), frames: i32(), signon: i32() };
  if (header.demoProtocol !== 4 && header.demoProtocol !== 3) throw new Error('demo protocol ' + header.demoProtocol + ', expected 4 (Portal 2) or 3 (Portal)');
  const v3 = header.demoProtocol === 3;
  const cmds = [], views = [], commands = [], userMessages = [], events = [], netErrors = [];
  let eventList = null, dataTables = null;
  const packetEntities = [], stringTables = [];
  const EMPTY = { n: 0, tickCount: 0, angles: [0, 0, 0], move: [0, 0, 0], buttons: 0, impulse: 0, weapon: 0, subtype: 0, mouse: [0, 0] };
  let last = EMPTY;
  while (p < buf.length) {
    const type = buf[p]; p += 1;
    if (type === 7) break;
    const tick = i32(); if (!v3) p += 1; // player slot
    if (type === 1 || type === 2) {
      const flags = i32(), origin = [f32(), f32(), f32()], angles = [f32(), f32(), f32()];
      p += (76 - 28) + (v3 ? 0 : 76); // the rest of this CmdInfo (local angles, a second origin and angles set), then the second player's
      p += 8; const size = i32();
      if (type === 2 && v3) views.push({ tick, origin, angles, flags });
      else if (type === 2) { views.push({ tick, origin, angles, flags }); readNetMessages(buf.subarray(p, p + size), tick, userMessages, events, netErrors, packetEntities); }
      else if (!eventList) eventList = findGameEventList(buf.subarray(p, p + size));
      p += size;
    } else if (type === 3) {
      // sync tick
    } else if (type === 4) {
      const size = i32(); commands.push({ tick, text: str(size) });
    } else if (type === 5) {
      const n = i32(), size = i32(), cmd = readUserCmd(buf.subarray(p, p + size), EMPTY); // each is written against an empty command, not the previous one
      p += size; cmd.tick = tick; cmd.seq = n; cmds.push(cmd); last = cmd;
    } else if (type === 6 || type === 9 || (v3 && type === 8)) {
      const size = i32(); // not p += i32(): p would be read before i32 moves it
      if (type === 6 && !dataTables) dataTables = buf.subarray(p, p + size);
      if (type === 9 || type === 8) stringTables.push({ tick, data: buf.subarray(p, p + size) });
      p += size;
    } else if (type === 8) {
      p += 4; const size = i32(); p += size;
    } else throw new Error('unknown demo message ' + type + ' at byte ' + (p - 1));
  }
  const decoded = eventList ? events.map((e) => Object.assign({ tick: e.tick }, decodeGameEvent(e.hex, eventList))) : [];
  return { map: header.map, game: header.game, ticks: header.ticks, time: header.time, interval: header.ticks ? header.time / header.ticks : 0, cmds, views, commands, userMessages, events: decoded, eventNames: eventList ? eventList.length : 0, netErrors, raw: { dataTables, packetEntities, stringTables } };
}

// The network messages of an in-game packet (Portal 2's numbering and layouts; sign-on packets are skipped). Message type: 6 bits. Kept:
// user messages {tick, type, hex} (the type is the server's user message number; the page knows the names) and game events {tick, hex}.
// A packet with a message this doesn't know stops there and is noted in errors.
function readNetMessages(b, tick, userMessages, events, errors, packetEntities) {
  let bit = 0;
  const total = b.length * 8;
  const read = (n) => { let v = 0; for (let k = 0; k < n; k++, bit++) if (b[bit >> 3] & (1 << (bit & 7))) v += 2 ** k; return v; };
  const str = () => { let s = ''; for (;;) { const c = read(8); if (!c) return s; s += String.fromCharCode(c); } };
  const bytes = (nbits) => { const out = []; for (let k = 0; k < nbits; k += 8) out.push(read(Math.min(8, nbits - k))); return out; };
  const hex = (a) => a.map((x) => x.toString(16).padStart(2, '0')).join('');
  const coord = () => { const i = read(1), f = read(1); if (i || f) { read(1); if (i) read(14); if (f) read(5); } };
  while (total - bit >= 6) {
    const t = read(6);
    switch (t) {
      case 0: break; // NOP
      case 1: str(); break; // disconnect
      case 2: read(32); str(); read(1); break; // file
      case 3: read(1); break; // split screen user
      case 4: read(32); read(16); read(16); break; // tick
      case 5: str(); break; // string command
      case 6: { const n = read(8); for (let k = 0; k < n; k++) { str(); str(); } break; } // set convar
      case 7: { read(8); read(32); read(32); const ids = read(32); bit += ids * 8; const ml = read(32); bit += ml * 8; break; } // sign-on state
      case 11: read(1); break; // set pause
      case 13: { read(5); if (read(1)) read(16); const len = read(20); bit += len; break; } // update string table
      case 15: { read(8); read(8); const len = read(16); bit += len; break; } // voice data
      case 16: str(); break; // print
      case 17: { const reliable = read(1); if (!reliable) read(8); const len = read(reliable ? 8 : 16); bit += len; break; } // sounds
      case 18: read(11); break; // set view
      case 19: read(1); read(48); break; // fix angle
      case 20: read(48); break; // crosshair angle
      case 21: { coord(); coord(); coord(); read(9); if (read(1)) { read(11); read(11); } read(1); break; } // BSP decal
      case 22: { read(1); const len = read(11); bit += len; break; } // split screen
      case 23: { const type = read(8), len = read(12); userMessages.push({ tick, type, hex: hex(bytes(len)) }); break; } // user message
      case 24: { read(11); read(9); const len = read(11); bit += len; break; } // entity message
      case 25: { const len = read(11); events.push({ tick, hex: hex(bytes(len)) }); break; } // game event
      case 26: { // packet entities: header, then the entity bits (kept as {tick, header, data, bits} for entities.mjs)
        const maxEntries = read(11), isDelta = read(1), deltaFrom = isDelta ? read(32) : -1, baseline = read(1), updated = read(11), len = read(20), updateBaseline = read(1);
        if (packetEntities) { const data = Buffer.alloc((len + 7) >> 3); for (let k = 0; k < len; k++, bit++) if (b[bit >> 3] & (1 << (bit & 7))) data[k >> 3] |= 1 << (k & 7); packetEntities.push({ tick, maxEntries, isDelta, deltaFrom, baseline, updated, updateBaseline, data, bits: len }); }
        else bit += len;
        break;
      }
      case 27: { read(8); const len = read(17); bit += len; break; } // temp entities
      case 28: read(13); break; // prefetch
      case 29: { read(16); const len = read(16); bit += len * 8; break; } // menu
      case 31: read(32); str(); break; // get cvar value
      case 32: { const len = read(32); bit += len * 8; break; } // cmd key values
      case 33: { const len = read(32); bit += len; break; } // paint map data
      default: errors.push({ tick, type: t, at: bit }); return;
    }
  }
}

// The game event list (SVC_GameEventList, message 30) from a sign-on packet. The messages before it aren't decoded; instead each bit
// offset is tried: message type 30, an event count (9 bits), a length (20 bits), then events (id 9 bits, name, keys as type 3 bits + name,
// ending with type 0) that must use exactly that length with readable names. Returns descriptors by id: {name, keys: [{type, name}]}.
function findGameEventList(b) {
  const total = b.length * 8;
  const reader = (start) => {
    let bit = start;
    const read = (n) => { let v = 0; for (let k = 0; k < n; k++, bit++) { if (bit >= total) throw 0; if (b[bit >> 3] & (1 << (bit & 7))) v += 2 ** k; } return v; };
    const str = () => { let s = ''; for (;;) { const c = read(8); if (!c) return s; if (c < 32 || c > 126 || s.length > 64) throw 0; s += String.fromCharCode(c); } };
    return { read, str, get bit() { return bit; } };
  };
  for (let start = 0; start + 35 < total; start++) {
    try {
      const r = reader(start);
      if (r.read(6) !== 30) continue;
      const n = r.read(9), len = r.read(20), body = r.bit;
      if (n < 20 || len > total - body) continue;
      const list = [];
      for (let k = 0; k < n; k++) {
        const id = r.read(9), name = r.str(), keys = [];
        if (!name) throw 0;
        for (let t = r.read(3); t; t = r.read(3)) keys.push({ type: t, name: r.str() });
        list[id] = { name, keys };
      }
      if (r.bit - body === len) return list;
    } catch (e) { /* not here */ }
  }
  return null;
}
// One SVC_GameEvent's data: event id (9 bits), then its networked keys in order (1 string, 2 float, 3 long, 4 short, 5 byte, 6 bool,
// 7 uint64)
function decodeGameEvent(hex, list) {
  const b = Buffer.from(hex, 'hex');
  let bit = 0;
  const read = (n) => { let v = 0; for (let k = 0; k < n; k++, bit++) if (b[bit >> 3] & (1 << (bit & 7))) v += 2 ** k; return v; };
  const id = read(9), d = list[id];
  if (!d) return { id, name: '?' };
  const out = { name: d.name, keys: {} };
  for (const key of d.keys) {
    let v;
    if (key.type === 1) { v = ''; for (;;) { const c = read(8); if (!c) break; v += String.fromCharCode(c); } }
    else if (key.type === 2) { const u = read(32), dv = new DataView(new ArrayBuffer(4)); dv.setUint32(0, u, true); v = +dv.getFloat32(0, true).toFixed(3); }
    else if (key.type === 3) v = read(32) | 0;
    else if (key.type === 4) v = read(16) << 16 >> 16;
    else if (key.type === 5) v = read(8);
    else if (key.type === 6) v = read(1);
    else if (key.type === 7) { v = read(32) + read(32) * 2 ** 32; }
    out.keys[key.name] = v;
  }
  return out;
}

// A CUserCmd as bf_write writes it: each field behind a has-bit, missing fields keep the previous command's value. Bits are read LSB
// first; floats are 32 raw bits.
function readUserCmd(b, prev) {
  let bit = 0;
  const read = (n) => { let v = 0; for (let k = 0; k < n; k++, bit++) if (b[bit >> 3] & (1 << (bit & 7))) v += 2 ** k; return v; };
  const has = () => read(1) === 1;
  const float = () => { const u = read(32), d = new DataView(new ArrayBuffer(4)); d.setUint32(0, u, true); return d.getFloat32(0, true); };
  const c = { n: prev.n, tickCount: prev.tickCount, angles: prev.angles.slice(), move: prev.move.slice(), buttons: prev.buttons, impulse: prev.impulse, weapon: prev.weapon, subtype: prev.subtype, mouse: prev.mouse.slice() };
  if (has()) c.n = read(32);
  if (has()) c.tickCount = read(32);
  for (let k = 0; k < 3; k++) if (has()) c.angles[k] = float();
  for (let k = 0; k < 3; k++) if (has()) c.move[k] = float();
  if (has()) c.buttons = read(32);
  if (has()) c.impulse = read(8);
  if (has()) { c.weapon = read(11); if (has()) c.subtype = read(6); }
  if (has()) c.mouse[0] = read(16) << 16 >> 16;
  if (has()) c.mouse[1] = read(16) << 16 >> 16;
  return c;
}

if (process.argv[1] && process.argv[1].endsWith('demo.mjs')) {
  const [file, out] = process.argv.slice(2);
  if (!file) { console.log('usage: node tools/p2/demo/demo.mjs file.dem [out.json]'); process.exit(2); }
  const d = readDemo(fs.readFileSync(file));
  if (out) { const { raw, ...rest } = d; fs.writeFileSync(out, JSON.stringify(rest)); }
  const moving = d.cmds.filter((c) => c.move.some((m) => m !== 0)).length;
  console.log(`${d.map} (${d.game}): ${d.ticks} ticks, ${d.time.toFixed(1)} s, ${d.cmds.length} user commands (${moving} moving), ${d.views.length} view samples, ${d.userMessages.length} user messages, ${d.events.length} game events (${d.eventNames} kinds), ${d.netErrors.length} packets not fully read`);
  if (d.views.length) console.log('first view', JSON.stringify(d.views[0]), 'last view', JSON.stringify(d.views[d.views.length - 1]));
}
