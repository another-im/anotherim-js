#!/usr/bin/env python3
"""The pictures tools/perf/first-picture sends: twenty of the sizes a chat
holds -- three 12 MP camera JPEGs, two large PNGs (4-5 MB, under the 5 MiB auto-download cap), phone shots, small ones,
two under the row's 320 px -- every other one under OMEMO, half of them
with an XEP-0264 thumbnail as this app sends one, half without (as most
other clients send). Writes DIR/manifest.tsv:
name mime width height omemo thumb-file thumb-w thumb-h.

    python3 make-pictures.py DIR        (Pillow)
"""
import os, random, sys
from PIL import Image, ImageDraw, ImageFilter

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
random.seed(7)

def photo(w, h, seed):
    """Something a JPEG encoder finds as hard as a photograph: gradients, shapes, grain."""
    r = random.Random(seed)
    base = Image.linear_gradient('L').resize((w, h))
    img = Image.merge('RGB', (base, base.rotate(90).resize((w, h)), Image.new('L', (w, h), r.randrange(256))))
    d = ImageDraw.Draw(img)
    for _ in range(60):
        x, y = r.randrange(w), r.randrange(h)
        s = r.randrange(max(8, w // 40), max(16, w // 6))
        d.ellipse([x, y, x + s, y + s], fill=(r.randrange(256), r.randrange(256), r.randrange(256)))
    img = img.filter(ImageFilter.GaussianBlur(2))
    grain = Image.effect_noise((w, h), 40).convert('RGB')
    return Image.blend(img, grain, 0.18)

# (count, width, height, format)
plan = [(3, 4000, 3000, 'JPEG'), (2, 2000, 1300, 'PNG'), (8, 1600, 1200, 'JPEG'),
        (4, 800, 600, 'JPEG'), (1, 1200, 1200, 'PNG'), (2, 300, 200, 'JPEG')]
rows = []
i = 0
for count, w, h, fmt in plan:
    for _ in range(count):
        img = photo(w, h, i)
        ext = 'jpg' if fmt == 'JPEG' else 'png'
        name = f'p{i:02d}-{w}x{h}.{ext}'
        if fmt == 'JPEG':
            img.save(os.path.join(out, name), 'JPEG', quality=92)
        else:
            img.save(os.path.join(out, name), 'PNG', compress_level=6)
        thumb, tw, th = '-', 0, 0
        if i % 4 in (0, 1):
            t = img.copy()
            t.thumbnail((160, 160))
            thumb, tw, th = f't{i:02d}.jpg', t.width, t.height
            t.save(os.path.join(out, thumb), 'JPEG', quality=80)
        rows.append('\t'.join(map(str, [name, 'image/jpeg' if fmt == 'JPEG' else 'image/png', w, h, i % 2, thumb, tw, th])))
        print(name, os.path.getsize(os.path.join(out, name)), 'omemo' if i % 2 else 'plain', 'thumb' if thumb != '-' else '')
        i += 1
with open(os.path.join(out, 'manifest.tsv'), 'w') as f:
    f.write('\n'.join(rows) + '\n')
