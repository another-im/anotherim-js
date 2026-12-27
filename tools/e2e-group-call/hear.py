#!/usr/bin/env python3
"""hear.py FILE.wav: what a participant played. For 300 (bob), 660 (vera) and 880 Hz (mona): the level (dBFS, the tone's own seconds), its share of all the sound
in 100..6000 Hz, and in how many of the 0.25 s windows it stood out. One JSON line."""
import sys, json, numpy as np
b = open(sys.argv[1], "rb").read(); i = b.find(b"data"); a = np.frombuffer(b[i + 8:][: (len(b) - i - 8) // 2 * 2], "<i2") / 32768
N = 12000; a = a[4800:]; w = np.hanning(N); f = np.fft.rfftfreq(N, 1 / 48000); band = (f >= 100) & (f <= 6000); P = []
for k in range(0, len(a) - N, N // 2): P.append(np.abs(np.fft.rfft(a[k:k + N] * w)) ** 2 / (w.sum() ** 2 / 4) / 2)   # a full sine: 0.5
P = np.array(P) if P else np.zeros((1, len(f))); tot = P[:, band].sum() + 1e-15; out = {"seconds": round(len(a) / 48000, 1), "all_db": round(float(10 * np.log10(2 * np.mean(a ** 2) + 1e-12)), 1) if len(a) else -120}
mean = P.mean(0); m = np.where(band)[0][np.argmax(mean[band])]; out["strongest_hz"] = int(round(f[m])) if mean[m] > 1e-9 else 0
for hz in (300, 660, 880):
    near = np.abs(f - hz) <= 12; e = P[:, near].sum(1); floor = P[:, (np.abs(f - hz) > 40) & (np.abs(f - hz) < 100)].sum(1) + 1e-10
    out[str(hz)] = {"db": round(float(10 * np.log10(2 * np.percentile(e, 85) + 1e-12)), 1), "share": round(float(e.sum() / tot), 3), "windows": round(float(np.mean((e > 8 * floor) & (e > 1e-6))), 2)}
print(json.dumps(out))
