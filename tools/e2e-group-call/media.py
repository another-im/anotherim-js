#!/usr/bin/env python3
"""media.py DIR: the participants' tones (WAV) and cameras (MJPEG, and MP4 for the emulator).
A tone is on for 0.7 s of each second, so that no noise suppression takes it for a hum. A camera is one colour with a framed strip of
six cells in the middle: a binary count, four steps a second, 0..63. Who: bob 440 Hz green (the emulator's own microphone tone, 300 Hz, takes the place of 440: see droid.sh), vera 660 Hz blue, mona 880 Hz red."""
import sys, subprocess, wave, numpy as np
from PIL import Image, ImageDraw
W = {"bob": (440, (20, 170, 40)), "vera": (660, (30, 60, 220)), "mona": (880, (215, 30, 30))}
d = sys.argv[1]
def frame(rgb, n, w=640, h=360, mid=None):
    im = Image.new("RGB", (w, h), rgb); g = ImageDraw.Draw(im)
    cw, ch, m = 28, 64, 12; x0, y0 = (mid or w // 2) - 3 * cw, (h - ch) // 2
    g.rectangle((x0 - m, y0 - m, x0 + 6 * cw + m - 1, y0 + ch + m - 1), fill=(128, 128, 128))
    for i in range(6):
        on = n >> (5 - i) & 1
        g.rectangle((x0 + i * cw, y0, x0 + (i + 1) * cw - 1, y0 + ch - 1), fill=(255,) * 3 if on else (0,) * 3)
    return im
for who, (hz, rgb) in W.items():
    t = np.arange(48000 * 4) / 48000; env = np.clip(np.minimum((t % 1) / .01, (.7 - t % 1) / .01), 0, 1)
    s = (9000 * np.sin(2 * np.pi * hz * t) * env).astype("<i2")
    with wave.open(f"{d}/{who}.wav", "wb") as f: f.setnchannels(1); f.setsampwidth(2); f.setframerate(48000); f.writeframes(s.tobytes())
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "640x360", "-r", "16", "-i", "-", "-c:v", "mjpeg", "-q:v", "3", "-pix_fmt", "yuvj420p", f"{d}/{who}.mjpeg"], stdin=subprocess.PIPE)
    for n in range(64):
        b = frame(rgb, n).tobytes()
        for _ in range(4): p.stdin.write(b)
    p.stdin.close(); p.wait()
# The emulator's front camera, held upright, takes the left 360x480 of a 640x480 file: the strip is in the middle of that.
p = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "640x480", "-r", "16", "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "16", f"{d}/bob.mp4"], stdin=subprocess.PIPE)
for n in range(64):
    b = frame(W["bob"][1], n, 640, 480, 180).tobytes()
    for _ in range(4): p.stdin.write(b)
p.stdin.close(); p.wait()
