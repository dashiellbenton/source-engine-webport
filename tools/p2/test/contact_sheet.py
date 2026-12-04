# contact_sheet.py out.png dir1 dir2 ...: one row per map directory (logs/verify/<map>), its screenshots side by side, labeled
import sys, os
from PIL import Image, ImageDraw
out, dirs = sys.argv[1], sys.argv[2:]
W, H = 320, 200
rows = []
for d in dirs:
    shots = sorted(f for f in os.listdir(d) if f.endswith('.png'))
    rows.append((os.path.basename(d.rstrip('/')), [os.path.join(d, f) for f in shots]))
cols = max(len(r[1]) for r in rows)
sheet = Image.new('RGB', (W * cols, (H + 16) * len(rows)), 'black')
draw = ImageDraw.Draw(sheet)
for y, (name, shots) in enumerate(rows):
    for x, f in enumerate(shots):
        im = Image.open(f).convert('RGB').crop((0, 52, 1280, 793)).resize((W, H))
        sheet.paste(im, (x * W, y * (H + 16) + 16))
        draw.text((x * W + 4, y * (H + 16) + 2), name + ' ' + os.path.basename(f)[:-4], fill='yellow')
sheet.save(out)
