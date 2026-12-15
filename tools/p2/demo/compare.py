#!/usr/bin/env python3
"""Side-by-side frames: the web replay (tools/p2/demo/capture.mjs) next to the wiki's video of the same demo.
  python3 -I tools/p2/demo/compare.py <demo.json> <video.mp4> <capture dir> [offset seconds]
The video's offset (title cards, loading) is found by matching frames when not given: the offset whose video frames look most like
the web frames, over all captured frames. Writes <capture dir>/sheet_NN.jpg (4 pairs each, web left, video right) and offset.txt."""
import json, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw

demo_path, video, cap = sys.argv[1:4]
given = float(sys.argv[4]) if len(sys.argv) > 4 else None
demo = json.load(open(demo_path))
dt = demo['interval']
frames = json.load(open(os.path.join(cap, 'frames.json')))

def web_img(i):
    im = Image.open(os.path.join(cap, f'web_{i}.jpg')).convert('RGB')
    w, h = im.size
    top = int(h * 0.066)  # the page's status strip above the canvas
    return im.crop((0, top, w, h))

def small(im):  # for matching: grey, 64x36, normalised
    a = np.asarray(im.convert('L').resize((64, 36)), dtype=np.float32)
    return (a - a.mean()) / (a.std() + 1e-3)

# the video at 5 fps, small, for the offset search
dur = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video]))
raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', video, '-vf', 'fps=5,scale=64:36,format=gray', '-f', 'rawvideo', '-'])
vid = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 36, 64).astype(np.float32)
vid = (vid - vid.mean(axis=(1, 2), keepdims=True)) / (vid.std(axis=(1, 2), keepdims=True) + 1e-3)
times = [demo['cmds'][min(i, len(demo['cmds']) - 1)]['tick'] * dt for i, _ in frames]
webs = [small(web_img(i)) for i, _ in frames]

def score(off):
    s, n = 0.0, 0
    for t, w in zip(times, webs):
        k = int(round((t + off) * 5))
        if 0 <= k < len(vid): s += float((vid[k] * w).mean()); n += 1
    return s / n if n else -1

if given is None:
    cands = np.arange(-10.0, max(1.0, dur - times[-1] + 10), 0.2)
    best = max(cands, key=score)
    off = float(best)
else:
    off = given
open(os.path.join(cap, 'offset.txt'), 'w').write(f'{off:.2f} (match score {score(off):.3f})\n')
print(f'offset {off:.2f}s, match score {score(off):.3f}')

W, H = 640, 360
pairs = []
for (i, _), t in zip(frames, times):
    vt = t + off
    if vt < 0 or vt > dur: continue
    png = subprocess.check_output(['ffmpeg', '-v', 'error', '-ss', f'{vt:.3f}', '-i', video, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-'])
    from io import BytesIO
    v = Image.open(BytesIO(png)).convert('RGB').resize((W, H))
    w = web_img(i).resize((W, H))
    pairs.append((i, t, w, v))

for s in range(0, len(pairs), 4):
    group = pairs[s:s + 4]
    sheet = Image.new('RGB', (W * 2 + 6, (H + 22) * len(group)), (20, 20, 20))
    d = ImageDraw.Draw(sheet)
    for r, (i, t, w, v) in enumerate(group):
        y = r * (H + 22)
        d.text((4, y + 4), f'web  command {i}  demo {t:.1f}s', fill=(230, 230, 230))
        d.text((W + 10, y + 4), f'desktop (wiki video) {t + off:.1f}s', fill=(230, 230, 230))
        sheet.paste(w, (0, y + 22)); sheet.paste(v, (W + 6, y + 22))
    sheet.save(os.path.join(cap, f'sheet_{s // 4:02d}.jpg'), quality=85)
print(f'{len(pairs)} pairs, {(len(pairs) + 3) // 4} sheets in {cap}')
