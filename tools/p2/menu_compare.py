#!/usr/bin/env python3
"""Compare a menu capture POSTed to the test server's /log with a screenshot of the real game.
Usage: menu_compare.py <real.png> <out_dir>. Deletes the capture from the build output, so it can't ship.
The real shot is 3 pixels per layout unit with its panel at 49,29; the capture is 2.4, with its panel at 10,8."""
import base64, io, os, sys
from PIL import Image

real_path, out = sys.argv[1], sys.argv[2]
log = 'webtest/out/log.txt'
raw = open(log).read().strip().split('\n')[-1]
os.remove(log)
ours = Image.open(io.BytesIO(base64.b64decode(raw.split(',')[1]))).convert('RGB')
real = Image.open(real_path).convert('RGB')
s = 0.8
R = real.resize((int(real.width * s), int(real.height * s)), Image.LANCZOS)
A = ours.crop((10, 8, 610, 688))
B = R.crop((round(49 * s), round(29 * s), round(49 * s) + 600, round(29 * s) + 680))
side = Image.new('RGB', (1210, 680), (255, 0, 255))
side.paste(B, (0, 0))
side.paste(A, (610, 0))
side.save(os.path.join(out, 'compare.png'))
BL, AL = B.convert('L'), A.convert('L')
for name, (x, y) in {'tabTL': (5, 5), 'tabmid': (300, 10), 'innercorner': (345, 125), 'bodyTR': (590, 125), 'mid': (200, 160), 'bottom': (300, 580), 'bottomdeep': (300, 595), 'BL': (6, 594), 'BR': (594, 594), 'backL': (2, 640), 'backL2': (10, 640), 'backMid': (60, 655), 'backR': (122, 640)}.items():
    print(name, 'real', BL.getpixel((x, y)), 'ours', AL.getpixel((x, y)))
