#!/usr/bin/env python3
"""dark.py FILE.wav T0: for each second of what a participant played, which tones are there: '.' none. T0: the epoch second it began."""
import sys, numpy as np
b = open(sys.argv[1], "rb").read(); a = np.frombuffer(b[b.find(b"data") + 8:][: (len(b) - 44) // 2 * 2], "<i2") / 32768; N = 48000; f = np.fft.rfftfreq(N // 4, 1 / 48000)
out = {300: "", 660: "", 880: ""}
for k in range(0, len(a) - N // 2, N):
    P = [np.abs(np.fft.rfft(a[j:j + N // 4] * np.hanning(N // 4))) ** 2 / ((N // 8) ** 2 / 4) / 2 for j in range(k, min(k + N, len(a) - N // 4), N // 8)]
    for hz in out:
        near = np.abs(f - hz) <= 12; fl = (np.abs(f - hz) > 40) & (np.abs(f - hz) < 100); on = any(p[near].sum() > 1e-4 and p[near].sum() > 8 * p[fl].sum() for p in P); out[hz] += "#" if on else "."
for hz, who in ((300, "bob "), (660, "vera"), (880, "mona")): print(f"  {who} {out[hz]}")
