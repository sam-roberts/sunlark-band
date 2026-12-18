"""Render a short clip of each song with the click mixed in, to check by ear
that the click sits on the beat and the accent is on beat 1.

    tools/practice/.venv/bin/python -I tools/practice/preview.py [song-id ...]

Writes practice-src/previews/<id>.mp3 (40 s from just before bar 1, plus
40 s from the middle of the song, plus 40 s around each later section's
count-in). Accent = beat 1. bpm = clicks per minute on the beat unit.
"""

import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "practice-src"
OUT = SRC / "previews"


def click(sr, freq, amp):
    t = np.arange(int(sr * 0.05)) / sr
    return amp * np.sin(2 * np.pi * freq * t) * np.exp(-t * 90)


def render(song):
    x, sr = sf.read(str(SRC / "audio" / song["file"]), dtype="float32", always_2d=True)
    per_bar = song["beatsPerBar"]
    sections = song.get("sections") or [{"from": 0, "to": len(x) / sr, "bpm": song["bpm"], "firstDownbeat": song["firstDownbeat"]}]
    accent, beat = click(sr, 1760, 0.5), click(sr, 1175, 0.35)
    y = x * 0.8
    for sec in sections:
        interval, first = 60.0 / sec["bpm"], sec["firstDownbeat"]
        n = np.ceil((max(0, sec["from"]) - first) / interval)
        while (t := first + n * interval) < min(sec["to"], len(x) / sr):
            c = accent if int(n) % per_bar == 0 else beat
            s = int(round(t * sr))
            e = min(len(y), s + len(c))
            y[s:e] += c[: e - s, None]
            n += 1
    bar = 60.0 / song["bpm"] * per_bar
    starts = [max(0.0, song["bar1"] - bar), len(x) / sr / 2] + [sec["from"] - 15 for sec in sections[1:]]
    clips = [y[int(a * sr) : int((a + 40) * sr)] for a in starts]
    gap = np.zeros((sr, y.shape[1]), dtype=np.float32)
    out = np.concatenate([part for c in clips for part in (c, gap)][:-1])
    OUT.mkdir(exist_ok=True)
    sf.write(str(OUT / f"{song['id']}.mp3"), np.clip(out, -1, 1), sr, format="MP3")


def main():
    only = set(sys.argv[1:])
    for song in json.loads((SRC / "songs.json").read_text()):
        if song.get("bpm") and song.get("file") and (not only or song["id"] in only):
            render(song)
            print(f"{song['title']}: {OUT.relative_to(ROOT)}/{song['id']}.mp3")


if __name__ == "__main__":
    main()
