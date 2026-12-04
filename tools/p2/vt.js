// Dump the vtable of a class in an ELF library by following its typeinfo name; args: file ClassMangled [slots]
const R = require('path').join(__dirname, '..', '..', 'lifter') + '/';
const fs = require('fs'), { mapElf } = require(R + 'elf.js');
const { execSync } = require('child_process');
const file = process.argv[2], want = process.argv[3], n = +process.argv[4] || 24;
const r = mapElf(fs.readFileSync(file), 0, () => 0xf0000000);
const img = Buffer.from(r.image);
const s = img.indexOf(Buffer.from(want + '\0'));
if (s < 0) throw new Error('no name');
const u32 = (a) => img.readUInt32LE(a);
const tis = [];
for (let a = 0; a + 8 < img.length; a += 4) if (u32(a) === s) tis.push(a - 4);
console.log('name at', s.toString(16), 'typeinfo', tis.map((x) => x.toString(16)).join(' '));
for (const ti of tis) for (let a = 4; a + 8 < img.length; a += 4) if (u32(a) === ti && u32(a - 4) === 0) {
  console.log('vtable at', (a + 4).toString(16));
  for (let k = 0; k < n; k++) {
    const f = u32(a + 4 + k * 4);
    let d = '';
    try { d = execSync(`objdump -d --no-show-raw-insn "${file}" --start-address=${f} --stop-address=${f + 24}`).toString().split('\n').slice(7, 12).map((l) => l.split('\t').slice(1).join(' ').trim().replace(/\s+/g, ' ')).join(' ; '); } catch (e) { /* not code */ }
    console.log(String(k).padStart(3), f.toString(16).padStart(7), d.slice(0, 110));
  }
}
