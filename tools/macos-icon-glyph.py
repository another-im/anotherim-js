#!/usr/bin/env python3
"""The figure of anotherim-swift's app icon as a white layer for the Mac's
Icon Composer icon (src-tauri/icons/AppIcon.icon/Assets/glyph.png; the
Makefile's icon-macos compiles it).

    sips -s format bmp .../AppIcon.appiconset/aim_logo_2.png --out art.bmp
    python3 tools/macos-icon-glyph.py art.bmp src-tauri/icons/AppIcon.icon/Assets/glyph.png

The art is a light figure on a flat slate square; each pixel's brightness
between the two becomes the layer's alpha, so the edges keep their
antialiasing. The slate is icon.json's fill. Plain Python: no Pillow.
"""
import struct, sys, zlib
src, out = sys.argv[1], sys.argv[2]
b = open(src, 'rb').read()
off = struct.unpack_from('<I', b, 10)[0]
w, h = struct.unpack_from('<ii', b, 18)
bpp = struct.unpack_from('<H', b, 28)[0] // 8
row = (w * bpp + 3) & ~3
bottom_up = h > 0
h = abs(h)
def px(x, y):
    yy = h - 1 - y if bottom_up else y
    i = off + yy * row + x * bpp
    return b[i + 2], b[i + 1], b[i]
lum = lambda p: 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
bg = px(8, 8); fg = px(w // 2, int(h * 0.30))  # a corner; the head's middle
lb, lf = lum(bg), lum(fg)
print('bg', bg, 'fg', fg, file=sys.stderr)
raw = bytearray()
for y in range(h):
    raw.append(0)
    for x in range(w):
        a = (lum(px(x, y)) - lb) / (lf - lb)
        a = 0 if a < 0 else 255 if a > 1 else round(a * 255)
        raw += bytes((255, 255, 255, a))
def chunk(t, d):
    return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b'')
open(out, 'wb').write(png)
