#!/usr/bin/env python3
"""The Android status bar's icon, a vector drawable from the symbolic glyph.

Android draws a notification's small icon from its alpha alone, in the bar's
own colour, 24 dp square; the launcher foreground the app used before kept
the glyph 50 dp wide inside the 108 dp adaptive canvas, which the bar showed
as an 11 dp speck. The glyph here is the 16 px symbolic one of the design
(design/another-im-symbolic.svg: a 1 px margin, so 1.5 dp in the bar), white
on nothing. The path numbers are retokenised, since the design's shorthand
("29.36-.8,45.82") is not read alike by every Android path parser.

    tools/icons/stat-icon.py <symbolic.svg> <out.xml>
"""
import re
import sys
import xml.etree.ElementTree as ET

NS = {'svg': 'http://www.w3.org/2000/svg'}
NUM = re.compile(r'[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?')
TOKEN = re.compile(r'[MmZzLlHhVvCcSsQqTtAa]|' + NUM.pattern)


def tidy(d: str) -> str:
    s = ''
    for tok in TOKEN.findall(d):
        if tok.isalpha():
            s += tok
            continue
        num = ('%.4f' % float(tok)).rstrip('0').rstrip('.') or '0'
        if s and not s[-1].isalpha():
            s += ' '
        s += num
    return s


def transform(attr: str):
    """translate(x y) scale(k) of the design as Android's one-group transform."""
    tx = ty = 0.0
    k = 1.0
    for name, args in re.findall(r'(translate|scale)\(([^)]*)\)', attr):
        v = [float(x) for x in NUM.findall(args)]
        if name == 'translate':
            tx, ty = v[0], v[1] if len(v) > 1 else 0.0
        else:
            k = v[0]
    return tx, ty, k


def main(src, dst):
    root = ET.parse(src).getroot()
    vw, vh = root.get('viewBox').split()[2:4]
    g = root.find('svg:g', NS)
    tx, ty, k = transform(g.get('transform', ''))
    paths = []
    for p in g.findall('svg:path', NS):
        ptx, pty, _ = transform(p.get('transform', ''))
        paths.append((ptx, pty, tidy(p.get('d'))))
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<!-- tools/icons.sh, from tools/icons/design/another-im-symbolic.svg: the',
        '     notification small icon, drawn by the status bar from its alpha. -->',
        '<vector xmlns:android="http://schemas.android.com/apk/res/android"',
        '    android:width="24dp"',
        '    android:height="24dp"',
        f'    android:viewportWidth="{vw}"',
        f'    android:viewportHeight="{vh}">',
        f'  <group android:translateX="{tx}" android:translateY="{ty}" android:scaleX="{k}" android:scaleY="{k}">',
    ]
    for ptx, pty, d in paths:
        lines.append(f'    <group android:translateX="{ptx}" android:translateY="{pty}">')
        lines.append(f'      <path android:fillColor="#FFFFFF" android:pathData="{d}"/>')
        lines.append('    </group>')
    lines += ['  </group>', '</vector>', '']
    with open(dst, 'w') as f:
        f.write('\n'.join(lines))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
