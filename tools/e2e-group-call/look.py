#!/usr/bin/env python3
"""look.py TILES.json DY SHOT.png...: what a participant's window shows in the others' tiles. For each tile: the colour of its ground, and the count in
its strip in each picture (None: no strip). DY: how far the page lies below the top of the pictures. One JSON line per tile."""
import json, sys, numpy as np
from PIL import Image
C = {"green": (20, 170, 40), "blue": (30, 60, 220), "red": (215, 30, 30)}
tiles = json.load(open(sys.argv[1])); tiles = json.loads(tiles) if isinstance(tiles, str) else tiles; dy = int(sys.argv[2]); shots = [np.asarray(Image.open(f).convert("RGB")).astype(int) for f in sys.argv[3:]]
def read(a):
    h, w, _ = a.shape
    d = {k: (np.abs(a - np.array(v)).max(2) < 60).mean() for k, v in C.items()}; colour = max(d, key=d.get)
    if d[colour] < .25: return None, None, round(d[colour], 2)
    on = np.abs(a - np.array(C[colour])).max(2) < 60; r = np.where(on.mean(1) > .2)[0]; c = np.where(on.mean(0) > .2)[0] # the picture alone, without the tile's own ground beside it
    a = a[r[0]:r[-1] + 1, c[0]:c[-1] + 1]; h, w, _ = a.shape
    sat = a.max(2) - a.min(2); grey = sat < 45; mid = np.zeros_like(grey); mid[int(h * .2):int(h * .8), int(w * .05):int(w * .95)] = True; g = grey & mid
    rows = np.where(g.sum(1) > .2 * w)[0]
    if len(rows) < 6: return colour, None, round(d[colour], 2)
    r0, r1 = rows[0], rows[-1]; band = g[r0:r1 + 1].mean(0); cols = np.where(band > .6)[0]
    if len(cols) < 12: return colour, None, round(d[colour], 2)
    c0, c1 = cols[0], cols[-1]; W = c1 - c0 + 1; m = W * 12 / 192; y = (r0 + r1) // 2; cw = (W - 2 * m) / 6; n = 0; lum = a[y - 1:y + 2].mean((0, 2))
    for i in range(6):
        x = c0 + m + (i + .5) * cw; v = lum[int(x) - 1:int(x) + 2].mean()
        if 80 < v < 175: return colour, None, round(d[colour], 2)
        n = n * 2 + (v >= 175)
    return colour, int(n), round(d[colour], 2)
for t in tiles:
    x, y, w, h = (round(v * shots[0].shape[1]) for v in t["box"]); y += dy; got = [read(s[max(0, y):y + h, max(0, x):x + w]) if w > 20 and h > 20 else (None, None, 0) for s in shots]
    print(json.dumps({"who": t["who"], "box": [x, y, w, h], "colour": [g[0] for g in got], "count": [g[1] for g in got], "share": got[0][2]}))
