"""Make web-friendly copies of the source recordings: trimmed to the song, and
192 kbps constant-bitrate MP3 (about 40% smaller than 320 kbps and very hard
to tell apart on phones, laptops or earbuds).

    tools/practice/.venv/bin/python -I tools/practice/transcode.py

Reads  practice-src/originals/*  (any format soundfile reads: mp3, wav, flac...)
       and "trim": [start, end] seconds from tools/practice/songs.base.json
       (either may be null). A trimmed start gets a 30 ms fade-in, a trimmed
       end a 1.5 s fade-out.
Writes practice-src/audio/<same name>.mp3, skipping ones already up to date.

Run the analysis on these copies, not the originals: an MP3 encoder adds a
little silence at the start, and the click grid has to match what's served.
"""

import json
import os
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "practice-src" / "originals"
OUT = ROOT / "practice-src" / "audio"
BASE = ROOT / "tools" / "practice" / "songs.base.json"
DONE = OUT / ".transcoded.json"  # what each output was made with
KBPS = 192
# libsndfile maps compression_level 0..1 linearly onto LAME's 320..32 kbps.
LEVEL = (320 - KBPS) / (320 - 32)
FADE_IN, FADE_OUT = 0.03, 1.5


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    trims = {s["src"]: s.get("trim") for s in json.loads(BASE.read_text()) if s.get("src")}
    done = json.loads(DONE.read_text()) if DONE.exists() else {}
    for src in sorted(SRC.iterdir()):
        if src.name.startswith("."):
            continue
        dst = OUT / (src.stem + ".mp3")
        recipe = {"trim": trims.get(src.name), "kbps": KBPS, "mtime": src.stat().st_mtime}
        if dst.exists() and done.get(dst.name) == recipe:
            continue
        x, sr = sf.read(str(src), dtype="float32", always_2d=True)
        a, b = recipe["trim"] or [None, None]
        if a:
            x = x[int(round(a * sr)) :]
            n = int(FADE_IN * sr)
            x[:n] *= np.linspace(0, 1, n)[:, None]
        if b:
            x = x[: int(round((b - (a or 0)) * sr))]
            n = int(FADE_OUT * sr)
            x[-n:] *= np.linspace(1, 0, n)[:, None] ** 2
        sf.write(str(dst), x, sr, format="MP3", bitrate_mode="CONSTANT", compression_level=LEVEL)
        done[dst.name] = recipe
        DONE.write_text(json.dumps(done, indent=2))
        size = os.path.getsize(dst)
        cut = f", trimmed to {a or 0:.2f}-{b or len(x) / sr + (a or 0):.2f}s" if (a or b) else ""
        print(f"{src.name}: {os.path.getsize(src) / 1e6:.1f} MB -> {size / 1e6:.1f} MB ({size * 8 / (len(x) / sr) / 1000:.0f} kbps{cut})")


if __name__ == "__main__":
    main()
