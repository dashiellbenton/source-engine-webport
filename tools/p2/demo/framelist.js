// Writes <dir>/list.txt, an ffmpeg concat list of the screencast frames in <dir> (named by capture time in ms), each shown until the
// next one. Used by tools/p2/demo/video.sh and video_parallel.mjs.
//   node framelist.js <dir> [game seconds]   with game seconds, the durations are scaled so the clip lasts that long: a page that ran
//                                            slower than 60 fps (several recording at once) still plays back at game speed
const fs = require('fs'), d = process.argv[2], f = fs.readdirSync(d).filter((x) => x.endsWith('.jpg')).sort();
const t = f.map((x) => +x.slice(0, -4)), lines = [];
const wall = t.length > 1 ? (t[t.length - 1] - t[0]) / 1000 : 1, scale = +process.argv[3] ? +process.argv[3] / wall : 1;
f.forEach((x, k) => { lines.push(`file '${d}/${x}'`); lines.push(`duration ${((k + 1 < t.length ? t[k + 1] - t[k] : 33) * scale / 1000).toFixed(4)}`); });
lines.push(`file '${d}/${f[f.length - 1]}'`);
fs.writeFileSync(d + '/list.txt', lines.join('\n') + '\n');
