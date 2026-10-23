#!/usr/bin/env python3
"""The app's sounds, made from nothing but sine waves (standard library only).

    python3 tools/sounds/make-sounds.py ui/public/sounds

notification.wav  "Rising pair": G4 then D5, a fifth up, 120 ms apart, each
                  with a 12 ms attack and an exponential fade; played with a
                  notice the desktop app shows, unless Settings, Notifications,
                  Notification sound picks another of the ones below (#40).
message.wav       "Soft pop": one round D5 with a 20 ms attack, under a
                  second; played when a message comes into the chat on
                  screen while the window has the focus, and on offer as a
                  notice's sound too.

The other notice sounds on offer, each short, quiet and unlike the rest:

chime.wav         "Chime": C6 and E6 struck together, a glassy third that
                  rings out over about a second.
bell.wav          "Bell": a small bell on A5, its partials at a bell's
                  inharmonic ratios (the hum an octave down, the minor third,
                  the fifth, the octave above), the high ones dying first.
click.wav         "Click": two dry ticks 90 ms apart, a 2 kHz knock of a few
                  milliseconds each, the second softer.
drop.wav          "Drop": a water drop, one sine gliding up from 500 to
                  1,400 Hz in 70 ms as it fades.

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
# A small bell's partials over its strike note: (ratio, amplitude, decay factor).
BELL = [(0.5, 0.35, 1.6), (1, 1.0, 1.0), (1.19, 0.45, 0.8), (1.5, 0.3, 0.6), (2, 0.4, 0.5), (2.52, 0.15, 0.35), (3.0, 0.08, 0.25)]


def glide(f0, f1, glide_s, dur, decay, attack=0.004):
    """One sine whose pitch rises from f0 to f1 over glide_s (exponentially), fading as it goes."""
    out = []
    phase = 0.0
    for i in range(int(RATE * dur)):
        t = i / RATE
        f = f0 * (f1 / f0) ** min(1.0, t / glide_s)
        phase += 2 * math.pi * f / RATE
        out.append(min(1.0, t / attack) * math.exp(-t / decay) * math.sin(phase))
    return out


def main(out):
    low = note(392.00, 0.9, SOFT, 0.30, 0.012, total=1.1)
    high = note(587.33, 0.9, SOFT, 0.38, 0.012, start=0.12, total=1.1)
    write(os.path.join(out, "notification.wav"), fade_out(mix([x * 0.85 for x in low], high)), -9.0)
    write(os.path.join(out, "message.wav"), fade_out(note(587.33, 0.6, [(1, 1.0, 1.0), (2, 0.05, 0.5)], 0.16, 0.02)), -7.0)
    glass = [(1, 1.0, 1.0), (2, 0.08, 0.4), (3, 0.04, 0.3)]
    write(os.path.join(out, "chime.wav"),
          fade_out(mix(note(1046.50, 1.1, glass, 0.35, 0.004, total=1.1), [x * 0.8 for x in note(1318.51, 1.1, glass, 0.30, 0.004, total=1.1)])), -9.0)
    write(os.path.join(out, "bell.wav"), fade_out(note(880.00, 1.2, BELL, 0.40, 0.003)), -9.0)
    knock = [(1, 1.0, 1.0), (1.5, 0.5, 0.7), (2.3, 0.3, 0.5)]
    tick1 = note(2000.0, 0.03, knock, 0.006, 0.0008, total=0.2)
    tick2 = note(2000.0, 0.03, knock, 0.006, 0.0008, start=0.09, total=0.2)
    write(os.path.join(out, "click.wav"), fade_out(mix(tick1, [x * 0.6 for x in tick2]), 20), -8.0)
    write(os.path.join(out, "drop.wav"), fade_out(glide(500.0, 1400.0, 0.07, 0.35, 0.06), 20), -10.0)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "ui/public/sounds")
