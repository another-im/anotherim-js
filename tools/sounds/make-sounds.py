#!/usr/bin/env python3
"""The app's sounds, made from nothing but sine waves (standard library only).

    python3 tools/sounds/make-sounds.py ui/public/sounds
    python3 tools/sounds/make-sounds.py --candidates DIR    # the ringtones to pick from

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

The call sounds, each a loop the page plays over and over (state/call-sounds.ts):

ringback.wav      The European ringing tone (ETSI ETR 180, CEPT): 425 Hz,
                  1 s on and 4 s off, one 5 s cycle; heard while our
                  outgoing call rings. A pure 425 Hz sine at -20 dBFS was
                  next to silent on a laptop's speakers, which give little
                  below 500 Hz (the user, 2026-11-21: no ringback, in 0.8
                  too): so -6 dBFS, with its 2nd and 3rd harmonics faintly
                  under it, which small speakers do play and which keep
                  the 425 Hz pitch.
busy.wav          The European busy tone: 425 Hz, 0.5 s on and 0.5 s off,
                  three cycles, played once when the peer declines or is
                  busy.
ring.wav          The incoming call's ringtone: one of the four candidates
                  below, picked by RING (the user picks; "a" until then).

The ringtone candidates (`make-sounds.py --candidates DIR` writes all four
and ringback.wav, under these names), warm and gentle, each a phrase that
loops cleanly and is about as loud as the others:

a-marimba-pair    "Marimba pair": G4 and C5, a fourth apart, soft wooden
                  notes (the fundamental and the 4th harmonic, a quick
                  decay), played twice, then a breath; 3 s.
b-warm-bells      "Warm bells": G4, B4, D5 rising slowly on a bell's
                  partials, each ringing out long; 3.6 s.
c-soft-pulse      "Soft pulse": A3 and E4 together in two round pulses,
                  "ring-ring" as a muted old telephone, then a pause; 3 s.
d-glass-chime     "Glass chime": E6, C6, A5, E5 falling on glassy sines,
                  each with a few fading echoes as a room's tail; 3 s.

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


def rms_window(s, ms=400):
    """The loudest RMS over any `ms` window: how loud a phrase sounds at its loudest."""
    k = int(RATE * ms / 1000)
    sq = [x * x for x in s]
    acc = sum(sq[:k])
    best = acc
    for i in range(k, len(sq)):
        acc += sq[i] - sq[i - k]
        best = max(best, acc)
    return math.sqrt(max(best, 0.0) / k)


def write_loud(path, s, rms_db, peak_cap_db=-3.0):
    """Write `s` with its loudest 400 ms at `rms_db` (dBFS), its peak never above `peak_cap_db`."""
    peak = max(abs(x) for x in s)
    g = min(10 ** (rms_db / 20) / rms_window(s), 10 ** (peak_cap_db / 20) / peak)
    write(path, s, 20 * math.log10(peak * g))


def pad(s, total):
    n = int(RATE * total)
    return (s + [0.0] * n)[:n]


# The ringtones' level (their loudest 400 ms, dBFS) and the call progress tones' peak.
RING_RMS_DB = -18.0
RINGBACK_PEAK_DB = -6.0

# 425 Hz with its 2nd and 3rd harmonics under it: what a laptop's speakers
# play of a call progress tone (ringback, busy).
TONE_PARTIALS = [(1, 1.0), (2, 0.35), (3, 0.2)]


def tone_cycles(on_s, off_s, cycles):
    """The European call progress tone, 425 Hz (10 ms ramps, no click), on_s on and off_s off, cycles times."""
    on = int(RATE * on_s)
    period = int(RATE * (on_s + off_s))
    ramp = int(RATE * 0.01)
    out = [0.0] * (period * cycles)
    for c in range(cycles):
        for i in range(on):
            env = min(1.0, i / ramp, (on - 1 - i) / ramp)
            out[c * period + i] = env * sum(a * math.sin(2 * math.pi * 425.0 * k * i / RATE) for k, a in TONE_PARTIALS)
    return out


def ringback():
    """1 s on, 4 s off: one cycle of the European ringing tone."""
    return tone_cycles(1.0, 4.0, 1)


def busy():
    """0.5 s on, 0.5 s off, three times: the European busy tone, played once."""
    return tone_cycles(0.5, 0.5, 3)


# A marimba bar: the fundamental, the 4th harmonic it is tuned to, a faint
# 10th; the higher modes die first.
MARIMBA = [(1, 1.0, 1.0), (4, 0.25, 0.25), (9.9, 0.04, 0.1)]
GLASS = [(1, 1.0, 1.0), (2, 0.06, 0.4), (3, 0.03, 0.3)]


def marimba_pair():
    total = 3.0
    notes = [(392.00, 0.0, 1.0), (523.25, 0.16, 0.9), (392.00, 0.62, 0.85), (523.25, 0.78, 0.8)]
    return fade_out(mix(*[[x * a for x in note(f, total - t, MARIMBA, 0.28, 0.006, start=t, total=total)] for f, t, a in notes]), 200)


def warm_bells():
    total = 3.6
    notes = [(392.00, 0.0, 1.0), (493.88, 0.5, 0.85), (587.33, 1.0, 0.75)]
    return fade_out(mix(*[[x * a for x in note(f, total - t, BELL, 0.9, 0.006, start=t, total=total)] for f, t, a in notes]), 300)


def soft_pulse():
    """Two round dyads, 0.4 s each with 0.2 s between: ring-ring, and a pause."""
    total = 3.0
    out = [0.0] * int(RATE * total)
    dur, attack, release = 0.4, 0.05, 0.08
    for start in (0.0, 0.6):
        s0 = int(RATE * start)
        for i in range(int(RATE * dur)):
            t = i / RATE
            # A raised-cosine attack and release: round, no click.
            if t < attack:
                env = 0.5 - 0.5 * math.cos(math.pi * t / attack)
            elif t > dur - release:
                env = 0.5 - 0.5 * math.cos(math.pi * (dur - t) / release)
            else:
                env = 1.0
            # A slow 6 Hz sway, as a muffled bell's beat.
            env *= 0.85 + 0.15 * math.cos(2 * math.pi * 6 * t)
            v = sum(a * math.sin(2 * math.pi * f * m * t) for f, fa in ((220.00, 1.0), (329.63, 0.7)) for m, a in ((1, fa), (2, 0.12 * fa), (3, 0.03 * fa)))
            out[s0 + i] += env * v
    return fade_out(out, 100)


def glass_chime():
    total = 3.0
    notes = [(1318.51, 0.0, 1.0), (1046.50, 0.22, 0.95), (880.00, 0.44, 0.9), (659.25, 0.66, 0.9)]
    dry = mix(*[[x * a for x in note(f, total - t, GLASS, 0.45, 0.004, start=t, total=total)] for f, t, a in notes])
    # A room's tail: a few delayed, softer copies (fixed delays, no randomness).
    wet = [dry] + [[0.0] * int(RATE * d) + [x * g for x in dry] for d, g in ((0.071, 0.35), (0.133, 0.22), (0.197, 0.14), (0.263, 0.08))]
    return fade_out(pad(mix(*wet), total), 300)


RINGTONES = {
    "a-marimba-pair": marimba_pair,
    "b-warm-bells": warm_bells,
    "c-soft-pulse": soft_pulse,
    "d-glass-chime": glass_chime,
}

# The ringtone that ships as ring.wav: the one line to change once the user has picked.
RING = "a-marimba-pair"


def candidates(out):
    os.makedirs(out, exist_ok=True)
    for name, make in RINGTONES.items():
        write_loud(os.path.join(out, name + ".wav"), make(), RING_RMS_DB)
    write(os.path.join(out, "ringback.wav"), ringback(), RINGBACK_PEAK_DB)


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
    write(os.path.join(out, "ringback.wav"), ringback(), RINGBACK_PEAK_DB)
    write(os.path.join(out, "busy.wav"), busy(), RINGBACK_PEAK_DB)
    write_loud(os.path.join(out, "ring.wav"), RINGTONES[RING](), RING_RMS_DB)


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--candidates":
        candidates(sys.argv[2])
    else:
        main(sys.argv[1] if len(sys.argv) > 1 else "ui/public/sounds")
