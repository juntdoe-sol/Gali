#!/usr/bin/env python3
"""
Gali Christmas music: three chiptune loops, synthesized here from code (no samples).

Every melody is a public-domain carol in our own 8-bit arrangement:
  xmas-town.mp3   lobby / town   Jingle Bells (verse + chorus) and Deck the Halls, 136 bpm
  xmas-island.mp3 ORE Island     We Wish You a Merry Christmas (waltz), 140 bpm
  xmas-fight.mp3  Fight Club     God Rest Ye Merry Gentlemen, Jingle Bells, Deck the Halls, 168 bpm

Channels: two pulse waves (lead, arpeggio/harmony), a triangle bass, a noise drum kit and sleigh bells.
Each track loops seamlessly (the tail of the last bar is wrapped onto the start) and is loudness-matched to
the game's other tracks (about -14 LUFS integrated, -1.2 dBTP), mono 32 kHz mp3 like them.

Run: python3 scripts/xmas-music/make.py   (needs numpy and ffmpeg; writes into app/assets/music/)
"""
import os
import re
import subprocess
import sys
import tempfile
import wave

import numpy as np

SR = 32000
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'app', 'assets', 'music')
rng = np.random.default_rng(1225)

NOTE = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def midi(n: str) -> int:
    m = re.fullmatch(r'([A-G])([#b]?)(-?\d)', n)
    assert m, n
    v = NOTE[m.group(1)] + (1 if m.group(2) == '#' else -1 if m.group(2) == 'b' else 0)
    return 12 * (int(m.group(3)) + 1) + v


def hz(m: float) -> float:
    return 440.0 * 2 ** ((m - 69) / 12)


def parse(s: str):
    """'D4:1 B4:.5 R:1' -> [(midi or None, beats)]"""
    out = []
    for tok in s.split():
        n, d = tok.split(':')
        out.append((None if n == 'R' else midi(n), float(d)))
    return out


CHORDS = {
    'C': [0, 4, 7], 'D': [2, 6, 9], 'E': [4, 8, 11], 'G': [7, 11, 2], 'A': [9, 1, 4], 'B': [11, 3, 6],
    'Em': [4, 7, 11], 'Am': [9, 0, 4], 'Bm': [11, 2, 6], 'D7': [2, 6, 9, 0], 'A7': [9, 1, 4, 7], 'B7': [11, 3, 6, 9],
}

# ---------------------------------------------------------------- oscillators


def pulse(f, n, duty, t0=0.0, vib=0.0):
    t = (np.arange(n) / SR) + t0
    fr = f * (1 + vib * np.sin(2 * np.pi * 5.5 * t) * np.clip((t - t0 - 0.12) * 4, 0, 1)) if vib else np.full(n, f)
    ph = np.cumsum(fr) / SR
    return np.where((ph % 1.0) < duty, 1.0, -1.0)


def tri(f, n):
    ph = (np.arange(n) * f / SR) % 1.0
    # 4-bit stepped triangle, like the NES
    v = 1 - 4 * np.abs(ph - 0.5)
    return np.round(v * 7.5) / 7.5


def env(n, a=0.003, d=0.08, s=0.65, r=0.03, gate=0.9):
    t = np.arange(n) / SR
    dur = n / SR
    g = dur * gate
    e = np.where(t < a, t / a, s + (1 - s) * np.exp(-(t - a) / d))
    rel = np.clip(1 - (t - g) / r, 0, 1)
    return e * np.where(t > g, rel, 1.0)


# precomputed noises (so the drums sound the same every run)
WHITE = rng.uniform(-1, 1, SR)
BELL_NOISE = np.diff(np.diff(WHITE, prepend=0), prepend=0) / 4  # strongly high-passed: sizzle


def kick(n=int(0.16 * SR)):
    t = np.arange(n) / SR
    f = 55 + 120 * np.exp(-t * 40)
    ph = np.cumsum(f) / SR
    return np.sign(np.sin(2 * np.pi * ph)) * 0.5 * np.exp(-t * 18) + np.sin(2 * np.pi * ph) * 0.6 * np.exp(-t * 14)


def snare(n=int(0.14 * SR)):
    t = np.arange(n) / SR
    nz = WHITE[:n] * np.exp(-t * 26)
    body = np.sign(np.sin(2 * np.pi * 190 * t)) * np.exp(-t * 40) * 0.35
    return nz * 0.8 + body


def hat(n=int(0.04 * SR)):
    t = np.arange(n) / SR
    return BELL_NOISE[1000:1000 + n] * np.exp(-t * 90) * 2.2


def sleigh(n=int(0.16 * SR), accent=1.0):
    """a shake of sleigh bells: three quick jingles of bright metallic partials and sizzle"""
    t = np.arange(n) / SR
    out = np.zeros(n)
    for k, off in enumerate((0.0, 0.018, 0.041)):
        i = int(off * SR)
        m = n - i
        tt = t[:m]
        part = sum(np.sin(2 * np.pi * f * tt + k) for f in (5274, 6640, 7902, 9410)) / 4
        part = np.sign(part) * np.abs(part) ** 0.7
        out[i:] += (part * 0.5 + BELL_NOISE[2000 + k * 500:2000 + k * 500 + m] * 1.4) * np.exp(-tt * 38) * (1 - 0.25 * k)
    return out * 0.5 * accent


def glock(f, n):
    """a bright bell for counter-melodies: sine + octave, fast decay"""
    t = np.arange(n) / SR
    return (np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * 2 * f * t) + 0.12 * np.sin(2 * np.pi * 3.01 * f * t)) * np.exp(-t * 5)


# ---------------------------------------------------------------- the score


class Song:
    def __init__(self, bpm, beats_per_bar, bars):
        self.bpm = bpm
        self.bpb = beats_per_bar
        self.bars = bars
        self.spb = 60.0 / bpm
        self.length = int(round(bars * beats_per_bar * self.spb * SR))
        tail = int(2 * SR)
        self.buf = np.zeros(self.length + tail)

    def at(self, beat):
        return int(round(beat * self.spb * SR))

    def add(self, beat, x, vol):
        i = self.at(beat)
        n = min(len(x), len(self.buf) - i)
        self.buf[i:i + n] += x[:n] * vol

    def melody(self, start_beat, notes, voice='pulse', duty=0.25, vol=0.22, octave=0, gate=0.88, vib=0.004, echo=0.0):
        b = start_beat
        for m, d in notes:
            if m is not None:
                n = int(d * self.spb * SR)
                f = hz(m + 12 * octave)
                if voice == 'pulse':
                    x = pulse(f, n, duty, vib=vib) * env(n, gate=gate)
                elif voice == 'tri':
                    x = tri(f, n) * env(n, s=0.9, gate=gate)
                else:
                    x = glock(f, int(max(d, 1.5) * self.spb * SR))
                self.add(b, x, vol)
                if echo:
                    self.add(b + 0.75, x, vol * echo)
            b += d
        return b

    def bass(self, start_beat, chords, pattern, vol=0.32, octave=2, per=None):
        """chords: one name per `per` beats (default a bar); pattern: list of (beat offset, which: 0 root 1 fifth 2 octave, len)"""
        per = per or self.bpb
        for k, ch in enumerate(chords):
            if ch == '-':
                continue
            root = CHORDS[ch][0]
            fifth = CHORDS[ch][2]
            base = 12 * (octave + 1) + root
            for off, which, ln in pattern:
                if off >= per:
                    continue
                m = base if which == 0 else (12 * (octave + 1) + fifth + (12 if fifth < root else 0)) if which == 1 else base + 12
                n = int(ln * self.spb * SR)
                self.add(start_beat + k * per + off, tri(hz(m), n) * env(n, a=0.002, d=0.2, s=0.85, gate=0.92), vol)

    def arp(self, start_beat, chords, vol=0.06, step=0.25, octave=5, duty=0.125, per=None):
        """fast chord arpeggio in the background, the chiptune way"""
        per = per or self.bpb
        for k, ch in enumerate(chords):
            if ch == '-':
                continue
            tones = CHORDS[ch]
            seq = sorted(12 * (octave + 1) + t for t in tones[:3])
            seq = seq + [seq[0] + 12]
            steps = int(per / step)
            for s in range(steps):
                m = seq[[0, 1, 2, 3, 2, 1][s % 6]] if len(seq) > 3 else seq[s % len(seq)]
                n = int(step * self.spb * SR)
                self.add(start_beat + k * per + s * step, pulse(hz(m), n, duty) * env(n, d=0.03, s=0.4, gate=0.8), vol)

    def stabs(self, start_beat, chords, offs, vol=0.07, octave=4, per=None, duty=0.5):
        per = per or self.bpb
        for k, ch in enumerate(chords):
            if ch == '-':
                continue
            for off in offs:
                if off >= per:
                    continue
                n = int(0.45 * self.spb * SR)
                x = sum(pulse(hz(12 * (octave + 1) + t + (12 if t < CHORDS[ch][0] else 0)), n, duty) for t in CHORDS[ch][:3]) / 3
                self.add(start_beat + k * per + off, x * env(n, d=0.05, s=0.5, gate=0.7), vol)

    def drums(self, start_bar, bars, kicks, snares, hats, bells, vol=1.0, bell_vol=0.5, fill_last=False):
        for b in range(bars):
            base = (start_bar + b) * self.bpb
            last = fill_last and b == bars - 1
            for k in kicks:
                self.add(base + k, kick(), 0.42 * vol)
            for s in snares:
                self.add(base + s, snare(), 0.20 * vol)
            if last:
                for s in np.arange(self.bpb - 1, self.bpb, 0.25):
                    self.add(base + s, snare(), 0.14 * vol)
            for h in hats:
                self.add(base + h, hat(), 0.13 * vol)
            for be, acc in bells:
                self.add(base + be, sleigh(accent=acc), bell_vol)

    def crash(self, bar, vol=0.16):
        n = int(1.2 * SR)
        t = np.arange(n) / SR
        x = np.tile(BELL_NOISE, 2)[:n] * np.exp(-t * 3.2) * 2
        self.add(bar * self.bpb, x, vol)

    def render(self):
        y = self.buf[:self.length].copy()
        tail = self.buf[self.length:]
        y[:len(tail)] += tail  # wrap the ring-out onto the start: a seamless loop
        return y


def bars(s):
    """'G G | C D' -> one chord per half bar list, or per bar: split by spaces"""
    return s.split()


# ---------------------------------------------------------------- the carols (public domain)

JB_VERSE = parse(
    'D4:1 B4:1 A4:1 G4:1  D4:3 D4:.5 D4:.5  D4:1 B4:1 A4:1 G4:1  E4:4 '
    'E4:1 C5:1 B4:1 A4:1  F#4:4  D5:1 D5:1 C5:1 A4:1  B4:4 '
    'D4:1 B4:1 A4:1 G4:1  D4:4  D4:1 B4:1 A4:1 G4:1  E4:3 E4:1 '
    'E4:1 C5:1 B4:1 A4:1  D5:1 D5:1 D5:1 D5:1  E5:1 D5:1 C5:1 A4:1  G4:2 D5:2')
JB_VERSE_CH = 'G G G C Am D D7 G G G G C Am D D7 G'
JB_CHORUS = parse(
    'B4:1 B4:1 B4:2  B4:1 B4:1 B4:2  B4:1 D5:1 G4:1.5 A4:.5  B4:4 '
    'C5:1 C5:1 C5:1.5 C5:.5  C5:1 B4:1 B4:1 B4:.5 B4:.5  B4:1 A4:1 A4:1 B4:1  A4:2 D5:2 '
    'B4:1 B4:1 B4:2  B4:1 B4:1 B4:2  B4:1 D5:1 G4:1.5 A4:.5  B4:4 '
    'C5:1 C5:1 C5:1.5 C5:.5  C5:1 B4:1 B4:1 B4:.5 B4:.5  D5:1 D5:1 C5:1 A4:1  G4:4')
JB_CHORUS_CH = 'G G G G C G A7 D G G G G C G D7 G'

DECK = parse(
    'D5:1.5 C5:.5 B4:1 A4:1  G4:1 A4:1 B4:1 G4:1  A4:.5 B4:.5 C5:.5 A4:.5 B4:1.5 A4:.5  G4:1 F#4:1 G4:2 '
    'D5:1.5 C5:.5 B4:1 A4:1  G4:1 A4:1 B4:1 G4:1  A4:.5 B4:.5 C5:.5 A4:.5 B4:1.5 A4:.5  G4:1 F#4:1 G4:2 '
    'A4:1.5 B4:.5 C5:1 A4:1  B4:1.5 C5:.5 D5:1 A4:1  B4:.5 C#5:.5 D5:1 E5:.5 F#5:.5 G5:1  F#5:1 E5:1 D5:2 '
    'D5:1.5 C5:.5 B4:1 A4:1  G4:1 A4:1 B4:1 G4:1  E5:.5 E5:.5 E5:.5 E5:.5 D5:1.5 C5:.5  B4:1 A4:1 G4:2')
# half-bar chords
DECK_CH = ('G G G D D7 D7 D G  G G G D D7 D7 D G  D D G D A A A D  G G G G C D D G')

# 3/4, the pickup D sits on the last beat of the bar before
WISH = parse(
    'G4:1 G4:.5 A4:.5 G4:.5 F#4:.5  E4:1 E4:1 E4:1  A4:1 A4:.5 B4:.5 A4:.5 G4:.5  F#4:1 D4:1 D4:1 '
    'B4:1 B4:.5 C5:.5 B4:.5 A4:.5  G4:1 E4:1 D4:.5 D4:.5  E4:1 A4:1 F#4:1  G4:2 D4:1')
WISH_CH = 'G C D B7 Em C D7 G'
TIDINGS = parse(
    'G4:1 G4:1 G4:1  F#4:2 F#4:1  G4:1 F#4:1 E4:1  D4:2 A4:1 '
    'B4:1 A4:1 G4:1  D5:1 D4:1 D4:.5 D4:.5  E4:1 A4:1 F#4:1  G4:2 D4:1')
TIDINGS_CH = ['G', 'D', 'Em', 'D', 'G', 'G', 'Am', 'G']

GOD_REST = parse(
    'E4:1 B4:1 B4:1 A4:1  G4:1 F#4:1 E4:1 D4:1  E4:1 F#4:1 G4:1 A4:1  B4:3 E4:1 '
    'E4:1 B4:1 B4:1 A4:1  G4:1 F#4:1 E4:1 D4:1  E4:1 F#4:1 G4:1 A4:1  B4:3 B4:1 '
    'C5:1 A4:1 B4:1 C5:1  D5:1 E5:1 B4:1 A4:1  G4:1 E4:1 F#4:1 G4:1  A4:2 G4:1 A4:1 '
    'B4:2 C5:1 B4:1  B4:1 A4:1 G4:1 F#4:1  E4:2 G4:1 F#4:1  A4:2 G4:1 A4:1  B4:1 C5:1 B4:1 A4:1  G4:1 F#4:1 E4:2')
GOD_REST_CH = ('Em Em Em D C D Em B  Em Em Em D C D Em B  Am Em G Em C D D D  Em C Em D Em Em D D Em Am B Em')


def master(y, name):
    y = y / (np.max(np.abs(y)) + 1e-9) * 0.9
    # gentle soft clip so the peaks sit under the true-peak target after loudnorm
    y = np.tanh(y * 1.2) / np.tanh(1.2)
    pcm = (np.clip(y, -1, 1) * 32000).astype(np.int16)
    tmp = os.path.join(tempfile.gettempdir(), f'{name}.wav')
    with wave.open(tmp, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    out = os.path.normpath(os.path.join(OUT, f'{name}.mp3'))
    # two-pass-ish: measure then a linear gain to -14 LUFS (linear, so the loop point stays seamless)
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', tmp, '-af', 'loudnorm=I=-14:TP=-1.2:print_format=json', '-f', 'null', '-'],
                       capture_output=True, text=True)
    m = re.search(r'"input_i"\s*:\s*"([-\d.]+)"', r.stderr)
    gain = -13.6 - float(m.group(1)) if m else 0.0
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-i', tmp, '-af', f'volume={gain:.2f}dB,alimiter=limit=0.72:attack=2:release=40:level=false',
                    '-ar', str(SR), '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', out], check=True)
    os.remove(tmp)
    print(f'{out}  {len(y) / SR:.1f}s  gain {gain:+.1f} dB')


# ---------------------------------------------------------------- town: Jingle Bells + Deck the Halls

def town():
    # 2 intro bars, verse 16, chorus 16, Deck 16 = 50 bars of 4/4
    s = Song(136, 4, 50)
    swing_bells = [(0, 1.0), (1, 0.6), (1.5, 0.4), (2, 1.0), (3, 0.6), (3.5, 0.4)]
    # intro: bells and bass, the verse pickup-free
    s.drums(0, 2, [0, 2], [], [], swing_bells, bell_vol=0.55)
    s.bass(0, ['G', 'D7'], [(0, 0, 1), (1, 1, 1), (2, 0, 1), (3, 1, 1)])
    s.arp(0, ['G', 'D7'], vol=0.05)
    b = 8
    # verse
    s.melody(b, JB_VERSE, duty=0.25, vol=0.2)
    s.bass(b, bars(JB_VERSE_CH), [(0, 0, 1), (1, 1, 1), (2, 0, 1), (3, 1, 1)])
    s.stabs(b, bars(JB_VERSE_CH), [1, 3], vol=0.06)
    s.drums(2, 16, [0, 2], [1, 3], [0.5, 1.5, 2.5, 3.5], swing_bells, vol=0.7, bell_vol=0.45, fill_last=True)
    b += 64
    s.crash(18)
    # chorus: louder, bells on every eighth, a glockenspiel doubling an octave up
    s.melody(b, JB_CHORUS, duty=0.5, vol=0.17)
    s.melody(b, JB_CHORUS, voice='glock', vol=0.07, octave=1)
    s.bass(b, bars(JB_CHORUS_CH), [(0, 0, .5), (.5, 2, .5), (1, 1, .5), (1.5, 2, .5), (2, 0, .5), (2.5, 2, .5), (3, 1, .5), (3.5, 2, .5)])
    s.arp(b, bars(JB_CHORUS_CH), vol=0.05)
    s.drums(18, 16, [0, 2, 2.5], [1, 3], [0.5, 1.5, 2.5, 3.5], [(x / 2, 1.0 if x % 2 == 0 else 0.5) for x in range(8)], vol=0.85, bell_vol=0.45, fill_last=True)
    b += 64
    s.crash(34)
    # Deck the Halls
    s.melody(b, DECK, duty=0.25, vol=0.2, echo=0.25)
    s.bass(b, bars(DECK_CH), [(0, 0, 1), (1, 1, 1)], per=2)
    s.arp(b, bars(DECK_CH), vol=0.05, per=2)
    s.drums(34, 16, [0, 2], [1, 3], [0.5, 1.5, 2.5, 3.5], swing_bells, vol=0.75, bell_vol=0.45, fill_last=True)
    master(s.render(), 'xmas-town')


# ---------------------------------------------------------------- island: We Wish You a Merry Christmas (waltz)

def island():
    # 2 intro bars, then (Wish 8 + Wish 8 + Tidings 8 + Wish 8) x 1, then Tidings 8 + Wish 8 = 50 bars of 3/4
    s = Song(140, 3, 50)
    waltz = [(0, 0, 1)]
    bells = [(0, 1.0), (1, 0.5), (2, 0.5)]
    s.drums(0, 2, [0], [], [], bells, bell_vol=0.5)
    s.bass(0, ['G', 'D7'], waltz, octave=2)
    s.stabs(0, ['G', 'D7'], [1, 2], vol=0.05)
    s.melody(5, [(midi('D4'), 1)], duty=0.5, vol=0.19)  # the pickup
    plan = [('wish', 0), ('wish', 1), ('tid', 1), ('wish', 2), ('tid', 2), ('wish', 3)]
    bar = 2
    for what, var in plan:
        notes, chords = (WISH, WISH_CH.split()) if what == 'wish' else (TIDINGS, TIDINGS_CH)
        beat = bar * 3
        lead = notes
        if var == 0:
            s.melody(beat, lead, duty=0.5, vol=0.19, gate=0.85)
        elif var == 1:
            s.melody(beat, lead, duty=0.25, vol=0.19, echo=0.3)
            s.melody(beat, lead, voice='glock', vol=0.06, octave=1)
        elif var == 2:
            s.melody(beat, lead, duty=0.125, vol=0.2, echo=0.3)
            s.melody(beat, [(m - 12 if m else None, d) for m, d in lead], voice='tri', vol=0.12)
        else:
            s.melody(beat, lead, duty=0.5, vol=0.18)
            s.melody(beat, lead, voice='glock', vol=0.07, octave=1)
        s.bass(beat, chords, [(0, 0, 1)] if var == 0 else [(0, 0, 1), (2, 1, 1)], octave=2)
        s.stabs(beat, chords, [1, 2], vol=0.055 if var else 0.045)
        if var >= 2:
            s.arp(beat, chords, vol=0.035, step=0.5, octave=5)
        s.drums(bar, 8, [0], [] if var == 0 else [2], [], bells if var < 2 else [(0, 1.0), (1, 0.5), (1.5, 0.35), (2, 0.6), (2.5, 0.35)],
                vol=0.6, bell_vol=0.42, fill_last=var > 0)
        if var and what == 'wish':
            s.crash(bar, 0.1)
        bar += 8
    master(s.render(), 'xmas-island')


# ---------------------------------------------------------------- fight: God Rest Ye, Jingle Bells, Deck the Halls, fast

def fight():
    # 2 intro bars, God Rest Ye 18, Jingle Bells chorus 16, Deck the Halls 16 = 52 bars of 4/4
    s = Song(168, 4, 52)
    eighths = [(x / 2, 0, .5) for x in range(8)]
    octs = [(x / 2, 0 if x % 2 == 0 else 2, .5) for x in range(8)]
    rock_k = [0, 1.5, 2, 2.5]
    hats8 = [x / 2 for x in range(8)]
    bells16 = [(x / 4, 0.8 if x % 4 == 0 else 0.35) for x in range(16)]
    # intro: drums and a pounding E
    s.drums(0, 2, rock_k, [1, 3], hats8, [(1, 1.0), (3, 1.0)], vol=0.9, bell_vol=0.45, fill_last=True)
    s.bass(0, ['Em', 'Em'], octs, vol=0.34)
    s.arp(0, ['Em', 'B'], vol=0.05, octave=4)
    s.melody(7, [(midi('E4'), 1)], duty=0.25, vol=0.21)  # the pickup "God"
    b = 8
    s.crash(2)
    s.melody(b, GOD_REST, duty=0.25, vol=0.21, gate=0.82)
    s.melody(b, [(m - 12 if m else None, d) for m, d in GOD_REST], duty=0.5, vol=0.08, gate=0.6)
    s.bass(b, bars(GOD_REST_CH), octs, vol=0.34, per=2)
    s.arp(b, bars(GOD_REST_CH), vol=0.045, per=2, octave=4)
    s.drums(2, 18, rock_k, [1, 3], hats8, [(1, 1.0), (3, 1.0)], vol=0.9, bell_vol=0.45, fill_last=True)
    b += 18 * 4
    s.crash(20)
    s.melody(b, JB_CHORUS, duty=0.25, vol=0.2, gate=0.8)
    s.melody(b, JB_CHORUS, voice='glock', vol=0.07, octave=1)
    s.bass(b, bars(JB_CHORUS_CH), octs, vol=0.34)
    s.stabs(b, bars(JB_CHORUS_CH), [0.5, 1.5, 2.5, 3.5], vol=0.05)
    s.drums(20, 16, rock_k, [1, 3], hats8, bells16, vol=0.95, bell_vol=0.4, fill_last=True)
    b += 64
    s.crash(36)
    s.melody(b, DECK, duty=0.5, vol=0.17, gate=0.8)
    s.melody(b, [(m - 12 if m else None, d) for m, d in DECK], duty=0.25, vol=0.07, gate=0.6)
    s.bass(b, bars(DECK_CH), [(x / 2, 0 if x % 2 == 0 else 2, .5) for x in range(4)], vol=0.34, per=2)
    s.arp(b, bars(DECK_CH), vol=0.045, per=2, octave=5)
    s.drums(36, 16, rock_k, [1, 3], hats8, bells16, vol=0.95, bell_vol=0.4, fill_last=True)
    master(s.render(), 'xmas-fight')


def _check():
    for name, notes, beats in (('JB_VERSE', JB_VERSE, 64), ('JB_CHORUS', JB_CHORUS, 64), ('DECK', DECK, 64), ('WISH', WISH, 24), ('TIDINGS', TIDINGS, 24), ('GOD_REST', GOD_REST, 72)):
        got = sum(d for _, d in notes)
        assert abs(got - beats) < 1e-9, f'{name}: {got} beats, want {beats}'


if __name__ == '__main__':
    _check()
    which = sys.argv[1:] or ['town', 'island', 'fight']
    for w in which:
        {'town': town, 'island': island, 'fight': fight}[w]()
