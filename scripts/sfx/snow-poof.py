"""Christmas 2026 snowball sounds for the lobby (XMAS_END).

snow-poof.wav: a soft puff of snow when a snowball bursts, a hushed burst of band-limited noise with a tiny low
thud, quiet and with a soft attack, so a snowball fight never gets loud.
snow-toss.wav: the light whoosh of the throw.
Writes app/assets/sfx/ (32 kHz mono 16-bit, like the other effects).
"""
import os
import wave

import numpy as np

SR = 32000
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'app', 'assets', 'sfx')


def lowpass(x, cutoff):
    a = np.exp(-2 * np.pi * cutoff / SR)
    for _ in range(2):
        y = np.empty_like(x)
        acc = 0.0
        for i, v in enumerate(x):
            acc = (1 - a) * v + a * acc
            y[i] = acc
        x = y
    return x


def save(name, x, gain):
    n = len(x)
    x = x / np.max(np.abs(x)) * gain
    fade = np.minimum(1, (n - np.arange(n)) / (0.03 * SR))
    data = (x * fade * 32767).astype(np.int16)
    with wave.open(os.path.join(OUT, name), 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())
    print(name, round(n / SR, 3), 's peak', int(np.abs(data).max()))


def poof(seed=5, dur=0.26):
    rng = np.random.default_rng(seed)
    n = int(SR * dur)
    t = np.arange(n) / SR
    env = np.minimum(1, t / 0.01) * np.exp(-t / 0.07)
    noise = rng.normal(0, 1, n)
    # airy band: low-pass minus a lower low-pass
    puff = lowpass(noise, 2600) - lowpass(noise, 380) * 0.8
    thud = np.sin(2 * np.pi * (120 * t - 60 * t * t)) * np.exp(-t / 0.025) * 0.5
    # snow crumbs scattering
    crumbs = np.zeros(n)
    for _ in range(7):
        k = int(rng.uniform(0.03, 0.2) * SR)
        m = int(0.006 * SR)
        if k + m < n:
            crumbs[k:k + m] += lowpass(rng.normal(0, 1, m), 3500) * np.hanning(m)
    return (puff * 2.4 + thud) * env + crumbs * 0.25


def toss(seed=9, dur=0.2):
    rng = np.random.default_rng(seed)
    n = int(SR * dur)
    t = np.arange(n) / SR
    env = np.sin(np.pi * np.minimum(1, t / dur)) ** 2
    noise = rng.normal(0, 1, n)
    return (lowpass(noise, 1600) - lowpass(noise, 500) * 0.7) * env


save('snow-poof.wav', poof(), 0.28)
save('snow-toss.wav', toss(), 0.14)
