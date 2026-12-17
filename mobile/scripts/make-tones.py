"""Synthesises TimberChat's message tones (original sounds, made from scratch here).

  python3 scripts/make-tones.py    # needs ffmpeg; writes the module's res/raw/*.ogg

- tone_sent:  a short, soft upward "swoosh" with a light pop, for a sent message.
- tone_chirp: a bright, loud bird chirp (three quick syllables and a rising tweet),
              for an incoming message.
"""
import math
import os
import random
import struct
import subprocess
import tempfile
import wave

RATE = 44100
OUT = os.path.join(os.path.dirname(__file__), "..", "modules", "incoming-call", "android", "src", "main", "res", "raw")


def envelope(i, n, attack, release):
    """Linear attack, exponential-ish release, in samples."""
    if i < attack:
        return i / attack
    left = n - i
    if left < release:
        return (left / release) ** 2
    return 1.0


def sent():
    n = int(RATE * 0.30)
    out = [0.0] * n
    random.seed(7)
    # A band-passed noise "air" whose centre rises from 900 Hz to 4.5 kHz.
    low = band = 0.0
    for i in range(n):
        t = i / n
        centre = 900 * (5.0 ** t)
        f = 2 * math.sin(math.pi * centre / RATE)
        q = 0.35
        noise = random.uniform(-1, 1)
        high = noise - low - q * band
        band += f * high
        low += f * band
        amp = math.sin(math.pi * min(1.0, t * 1.15)) ** 1.6
        out[i] += 0.55 * band * amp
    # A soft rounded pop gliding upwards, near the end of the swoosh.
    start = int(RATE * 0.13)
    length = int(RATE * 0.12)
    phase = 0.0
    for j in range(length):
        t = j / length
        freq = 700 + 900 * t
        phase += 2 * math.pi * freq / RATE
        out[start + j] += 0.5 * math.sin(phase) * envelope(j, length, int(RATE * 0.004), int(length * 0.85))
    return normalise(out, 0.6)


def syllable(length_s, f_from, f_to, trill_hz=0.0, trill_depth=0.0, level=1.0):
    n = int(RATE * length_s)
    out = []
    phase = 0.0
    for i in range(n):
        t = i / n
        # Bird syllables sweep fast with a curved (not linear) glide.
        freq = f_from + (f_to - f_from) * (1 - (1 - t) ** 2)
        if trill_hz:
            freq += trill_depth * math.sin(2 * math.pi * trill_hz * i / RATE)
        phase += 2 * math.pi * freq / RATE
        tone = math.sin(phase) + 0.18 * math.sin(2 * phase)
        amp = math.sin(math.pi * t) ** 0.7
        out.append(level * tone * amp)
    return out


def chirp():
    gap = lambda s: [0.0] * int(RATE * s)  # noqa: E731
    parts = (
        syllable(0.055, 5200, 3100, 0, 0, 0.9) + gap(0.035)
        + syllable(0.055, 5400, 3200, 0, 0, 0.95) + gap(0.035)
        + syllable(0.060, 5600, 3300, 0, 0, 1.0) + gap(0.07)
        + syllable(0.16, 2900, 5200, 55, 260, 1.0) + gap(0.03)
    )
    return normalise(parts, 0.97)  # loud on purpose


def normalise(samples, peak):
    top = max(abs(s) for s in samples) or 1.0
    return [s * peak / top for s in samples]


def write(name, samples):
    os.makedirs(OUT, exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        path = tmp.name
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"".join(struct.pack("<h", int(max(-1, min(1, s)) * 32767)) for s in samples))
    target = os.path.join(OUT, f"{name}.ogg")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", path, "-c:a", "libvorbis", "-q:a", "5", target], check=True)
    os.unlink(path)
    print(target, os.path.getsize(target), "bytes")


write("tone_sent", sent())
write("tone_chirp", chirp())
