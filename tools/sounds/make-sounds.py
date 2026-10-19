#!/usr/bin/env python3
"""The app's two sounds, made from nothing but sine waves (standard library only).

    python3 tools/sounds/make-sounds.py ui/public/sounds

notification.wav  "Rising pair": G4 then D5, a fifth up, 120 ms apart, each
                  with a 12 ms attack and an exponential fade; played with a
                  notice the desktop app shows.
message.wav       "Soft pop": one round D5 with a 20 ms attack, under a
                  second; played when a message comes into the chat on
                  screen while the window has the focus.

Mono, 22,050 Hz, 16-bit PCM WAV (every webview the app runs in plays WAV).
The output is the same bytes on every run: no randomness, no dither.
"""
import math
import os
import struct
import sys
import wave

RATE = 22050


def note(freq, dur, partials, decay, attack, start=0.0, total=None):
    n = int(RATE * (total or dur))
    out = [0.0] * n
    s0 = int(RATE * start)
    for i in range(int(RATE * dur)):
        if s0 + i >= n:
            break
        t = i / RATE
        env = min(1.0, t / attack) * math.exp(-t / decay)
        out[s0 + i] += env * sum(a * math.exp(-t / (decay * dk)) * math.sin(2 * math.pi * freq * m * t)
                                 for m, a, dk in partials)
    return out


def mix(*tracks):
    n = max(len(t) for t in tracks)
    return [sum(t[i] for t in tracks if i < len(t)) for i in range(n)]


def fade_out(s, ms=60):
    k = int(RATE * ms / 1000)
    for i in range(k):
        s[-1 - i] *= i / k
    return s


def write(path, s, peak_db):
    g = 10 ** (peak_db / 20) / max(abs(x) for x in s)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"".join(struct.pack("<h", int(round(max(-1.0, min(1.0, x * g)) * 32767))) for x in s))


SOFT = [(1, 1.0, 1.0), (2, 0.12, 0.5), (3, 0.03, 0.3)]


def main(out):
    low = note(392.00, 0.9, SOFT, 0.30, 0.012, total=1.1)
    high = note(587.33, 0.9, SOFT, 0.38, 0.012, start=0.12, total=1.1)
    write(os.path.join(out, "notification.wav"), fade_out(mix([x * 0.85 for x in low], high)), -9.0)
    write(os.path.join(out, "message.wav"), fade_out(note(587.33, 0.6, [(1, 1.0, 1.0), (2, 0.05, 0.5)], 0.16, 0.02)), -7.0)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "ui/public/sounds")
