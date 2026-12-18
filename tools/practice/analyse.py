"""Find each recording's click grid: exact tempo and the time of a downbeat.

The band played these to a click, so a song needs one constant tempo and one
phase, not a tempo map. The audio is never changed; the click is fitted to it.

Run (from the repo root):
    tools/practice/.venv/bin/python -I tools/practice/analyse.py [song-id ...]

Reads  tools/practice/songs.base.json and practice-src/audio/*.mp3
Writes practice-src/songs.json and practice-src/report.txt

To nudge a song by hand afterwards, edit practice-src/songs.json
("firstDownbeat" in seconds, or "bar1" for where bar numbering starts)
and re-run the encrypt script.
"""

import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT / "tools/practice/songs.base.json"
SRC = ROOT / "practice-src"
AUDIO = SRC / "audio"

N_FFT = 1024
HOP = 128  # 2.9 ms at 44.1 kHz

# A song counts as "on the click" if, across the song, 20-second windows stay
# within this many ms of one fixed grid.
STEADY_MS = 35.0
WINDOW_MIN_STRENGTH = 0.3


def load_mono(path):
    data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    return data.mean(axis=1), sr


def stft_mag(x):
    win = np.hanning(N_FFT).astype(np.float32)
    n = 1 + (len(x) - N_FFT) // HOP
    out = np.empty((n, N_FFT // 2 + 1), dtype=np.float32)
    step = 4096
    for i in range(0, n, step):
        idx = np.arange(i, min(n, i + step))[:, None] * HOP + np.arange(N_FFT)[None, :]
        out[i : i + len(idx)] = np.abs(np.fft.rfft(x[idx] * win, axis=1))
    return out


def onset_envelopes(x, sr):
    """Spectral flux (all bands, low band) and per-frame chroma, one row per frame.

    Frame k's time is the centre of its window. The flux of an attack peaks
    about N_FFT/4 samples before the attack itself, so times are shifted by that.
    """
    mag = stft_mag(x)
    logm = np.log1p(10.0 * mag)
    flux = np.maximum(0.0, np.diff(logm, axis=0, prepend=logm[:1]))
    freqs = np.fft.rfftfreq(N_FFT, 1.0 / sr)
    full = flux.sum(axis=1)
    low = flux[:, (freqs >= 35) & (freqs <= 130)].sum(axis=1)
    high = flux[:, freqs >= 2500].sum(axis=1)
    times = (np.arange(len(full)) * HOP + N_FFT / 2 + N_FFT / 4) / sr
    return times, full, low, high, mag, freqs


def normalise(env):
    # Remove slow loudness changes so quiet and loud sections count equally.
    k = 301
    kernel = np.ones(k) / k
    local = np.convolve(env, kernel, mode="same") + 1e-6
    e = env / local
    e = e - np.convolve(e, kernel, mode="same")
    return np.maximum(e, 0.0)


def periodicity(times, env, periods):
    """Complex beat-phase sum for each candidate period (seconds)."""
    out = np.empty(len(periods), dtype=np.complex128)
    for i, p in enumerate(periods):
        out[i] = np.sum(env * np.exp(-2j * np.pi * times / p))
    return out


def fit_grid(times, env, nominal_bpm, search=0.01):
    # Coarse then fine search within +-search (fraction) of the stated tempo.
    lo, hi = nominal_bpm * (1 - search), nominal_bpm * (1 + search)
    bpms = np.arange(lo, hi, 0.01)
    s = periodicity(times, env, 60.0 / bpms)
    b0 = bpms[np.argmax(np.abs(s))]
    bpms = np.arange(b0 - 0.02, b0 + 0.02, 0.0005)
    s = periodicity(times, env, 60.0 / bpms)
    i = int(np.argmax(np.abs(s)))
    bpm = float(bpms[i])
    period = 60.0 / bpm
    phase_t = (-np.angle(s[i]) / (2 * np.pi) * period) % period
    strength = float(np.abs(s[i]) / (np.sum(env) + 1e-9))
    return bpm, phase_t, strength


def drift_report(times, env, bpm, phase_t, active):
    """Grid offset (ms) of each 20 s window that has music in it, vs the global grid."""
    period = 60.0 / bpm
    offsets = []
    win, hop = 20.0, 10.0
    t = 0.0
    while t + win <= times[-1]:
        m = (times >= t) & (times < t + win)
        if active[m].mean() > 0.8:
            s = np.sum(env[m] * np.exp(-2j * np.pi * times[m] / period))
            local = (-np.angle(s) / (2 * np.pi) * period) % period
            d = (local - phase_t + period / 2) % period - period / 2
            strength = np.abs(s) / (np.sum(env[m]) + 1e-9)
            offsets.append((t, d * 1000.0, float(strength)))
        t += hop
    return offsets


def chroma(mag, freqs):
    valid = (freqs > 60) & (freqs < 2000)
    pitch = np.round(12 * np.log2(freqs[valid] / 440.0)).astype(int) % 12
    c = np.zeros((mag.shape[0], 12), dtype=np.float32)
    m = mag[:, valid]
    for pc in range(12):
        c[:, pc] = m[:, pitch == pc].sum(axis=1)
    return c / (np.linalg.norm(c, axis=1, keepdims=True) + 1e-9)


def pick_downbeat(times, low, high, chr_, bpm, phase_t, beats_per_bar, start, end):
    """Which beat of the bar is '1'. Returns (index 0..n-1, confidence notes)."""
    period = 60.0 / bpm
    first = phase_t + np.ceil((start - phase_t) / period) * period
    beat_times = np.arange(first, end, period)
    frame_of = lambda t: np.clip(np.searchsorted(times, t), 0, len(times) - 1)
    w = int(round(0.03 / (times[1] - times[0])))

    def around(env, t):
        f = frame_of(t)
        return env[max(0, f - w) : f + w + 1].max()

    kick = np.array([around(low, t) for t in beat_times])
    snare = np.array([around(high, t) for t in beat_times])

    # Harmony change across each beat: chord changes tend to land on "1".
    change = np.zeros(len(beat_times))
    for j in range(1, len(beat_times) - 1):
        a = chr_[frame_of(beat_times[j - 1]) : frame_of(beat_times[j])].mean(axis=0)
        b = chr_[frame_of(beat_times[j]) : frame_of(beat_times[j + 1])].mean(axis=0)
        change[j] = 1.0 - float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9))

    n = beats_per_bar
    def by_phase(v):
        r = np.array([v[k::n].mean() for k in range(n)])
        return (r - r.mean()) / (r.std() + 1e-9)

    k, s, c = by_phase(kick), by_phase(snare), by_phase(change)
    score = k - 0.5 * s + 1.5 * c
    order = np.argsort(score)[::-1]
    best = int(order[0])
    margin = float(score[order[0]] - score[order[1]])
    return beat_times[best] % (period * n), best, margin, (k, s, c)


_tracker = None
_downs = {}


def model_downbeat(path, bpm, phase_t, beats_per_bar, rng=None):
    """Which beat of our grid is '1', by vote of a trained downbeat tracker.

    beat_this (CPJKU, github.com/CPJKU/beat_this) is a neural beat and
    downbeat tracker trained on lots of band recordings; it hears section
    starts, entries and phrasing far better than hand-built features. Its own
    beat positions wobble a little, so each downbeat it finds only votes for
    the nearest beat of our (exact, click-fitted) grid. Returns None if the
    package isn't installed (it needs PyTorch: see CLAUDE.md).
    """
    global _tracker
    try:
        if _tracker is None:
            from beat_this.inference import File2Beats

            _tracker = File2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    except ImportError:
        return None
    if path not in _downs:
        _downs[path] = np.asarray(_tracker(str(path))[1])
    downs = _downs[path]
    if rng:
        downs = downs[(downs >= rng[0]) & (downs < rng[1])]
    period = 60.0 / bpm
    k = (downs - phase_t) / period
    near = np.abs(k - np.round(k)) * period < 0.06
    votes = np.bincount(np.round(k[near]).astype(int) % beats_per_bar, minlength=beats_per_bar)
    best = int(np.argmax(votes))
    share = float(votes[best] / max(1, votes.sum()))
    return (phase_t + best * period) % (period * beats_per_bar), best, share, votes.tolist()


def music_span(times, full):
    """First and last time the band is clearly playing."""
    smooth = np.convolve(full, np.ones(345) / 345, mode="same")  # ~1 s
    thr = 0.25 * np.percentile(smooth, 90)
    on = np.where(smooth > thr)[0]
    return float(times[on[0]]), float(times[on[-1]]), smooth > thr


def analyse(song):
    path = AUDIO / song["src"]
    x, sr = load_mono(path)
    duration = len(x) / sr
    entry = {k: v for k, v in song.items() if k not in ("src", "verifyTempo", "sections", "trim")}
    entry["file"] = song["src"]
    entry["duration"] = round(duration, 3)
    lines = [f"{song['title']}  ({song['src']}, {int(duration // 60)}:{duration % 60:04.1f})"]
    if not song.get("bpm"):
        entry["bpm"] = None
        lines.append("  no click: played free")
        return entry, lines

    times, full, low, high, mag, freqs = onset_envelopes(x, sr)
    start, end, active = music_span(times, full)
    env = normalise(full) * active
    # "sections": the click only plays inside these (times in the original
    # recording, before any trim). The first one sets the song's main grid.
    shift = (song.get("trim") or [0])[0] or 0
    sections = [dict(sec, **{"from": sec["from"] - shift, "to": sec["to"] - shift}) for sec in song.get("sections", [])]
    full_env = env
    if sections:
        env = env * ((times >= sections[0]["from"]) & (times <= sections[0]["to"]))
    # Covers: the stated tempo is from the web, so look wider.
    bpm, phase_t, strength = fit_grid(times, env, song["bpm"], 0.05 if song.get("verifyTempo") else 0.01)
    offsets = drift_report(times, env, bpm, phase_t, active)
    # Judge steadiness on windows with a clear beat; quiet breakdowns give a
    # weak, unreliable phase and would otherwise look like drift.
    clear = [o for o in offsets if o[2] >= WINDOW_MIN_STRENGTH] or offsets
    devs = np.array([o[1] for o in clear]) if clear else np.array([0.0])
    worst = float(np.max(np.abs(devs)))
    spread = float(np.percentile(np.abs(devs), 90))
    steady = spread <= STEADY_MS

    n = song["beatsPerBar"]
    period = 60.0 / bpm
    model = model_downbeat(path, bpm, phase_t, n, (sections[0]["from"], sections[0]["to"]) if sections else None)
    if model:
        downbeat, which, share, votes = model
        how = f"downbeat: beat {which} of the bar, {share:.0%} of the model's downbeats agree (votes {votes})" + (
            "  LOW CONFIDENCE" if share < 0.6 else ""
        )
    else:
        downbeat, which, margin, (k, s, c) = pick_downbeat(
            times, normalise(low), normalise(high), chroma(mag, freqs), bpm, phase_t, n, start, end
        )
        how = (
            f"downbeat (no model installed, rough guess): beat {which} of the bar wins by {margin:.2f} "
            f"(kick {np.round(k,2).tolist()}, snare {np.round(s,2).tolist()}, harmony {np.round(c,2).tolist()})"
            + ("  LOW CONFIDENCE" if margin < 0.5 else "")
        )
    # Bar 1 = the downbeat nearest where the music starts (a pickup of up to
    # a beat before it still counts as leading into bar 1).
    bar_len = period * n
    bar1 = downbeat + np.round((start - downbeat) / bar_len) * bar_len
    if bar1 < start - period:
        bar1 += bar_len

    entry.update(
        statedBpm=song["bpm"],
        bpm=round(bpm, 4),
        firstDownbeat=round(float(downbeat), 4),
        bar1=round(float(bar1), 4),
        musicStart=round(start, 3),
        musicEnd=round(end, 3),
    )
    lines.append(
        f"  stated {song['bpm']} -> fitted {bpm:.3f} bpm, grid strength {strength:.3f}"
    )
    lines.append(
        f"  drift vs one fixed grid, 20 s windows: 90% within {spread:.1f} ms, worst {worst:.1f} ms"
        + ("  -> STEADY" if steady else "  -> NOT steady")
    )
    lines.append(
        "  windows (start s: offset ms, * = weak beat, ignored): "
        + ", ".join(f"{t:.0f}:{d:+.0f}{'' if st >= WINDOW_MIN_STRENGTH else '*'}" for t, d, st in offsets)
    )
    lines.append("  " + how)
    lines.append(f"  music {start:.2f}s - {end:.2f}s, bar 1 at {bar1:.3f}s")
    if song.get("verifyTempo") and not steady:
        lines.append("  cover not on a steady click: no click offered")
        entry["bpm"] = None
        entry.pop("firstDownbeat", None)
        entry.pop("bar1", None)
    entry["steadyMs"] = round(spread, 1)
    if sections:
        entry["sections"], more = fit_sections(song, sections, times, full_env, bpm, downbeat)
        lines.extend(more)
    return entry, lines


def fit_sections(song, sections, times, env, bpm0, downbeat0):
    """Each section gets its own grid. A later section with "countIn": n starts
    its click n beats before the band comes back in at "from" (e.g. drum sticks)."""
    n = song["beatsPerBar"]
    out = [{"from": round(sections[0]["from"], 3), "to": round(sections[0]["to"], 3), "bpm": round(bpm0, 4), "firstDownbeat": round(float(downbeat0), 4)}]
    lines = [f"  section 1: click {sections[0]['from']:.2f}s - {sections[0]['to']:.2f}s at {bpm0:.3f} bpm"]
    for i, sec in enumerate(sections[1:], 2):
        m = (times >= sec["from"]) & (times <= sec["to"])
        bpm, phase_t, strength = fit_grid(times, env * m, song["bpm"], 0.02)
        period = 60.0 / bpm
        # The band's first downbeat back = the grid beat nearest "from".
        entry_t = phase_t + np.round((sec["from"] - phase_t) / period) * period
        count = sec.get("countIn", 0)
        start = entry_t - (count + 0.5) * period if count else sec["from"]
        out.append({"from": round(float(start), 3), "to": round(sec["to"], 3), "bpm": round(bpm, 4), "firstDownbeat": round(float(entry_t), 4)})
        lines.append(
            f"  section {i}: band back in at {entry_t:.3f}s, click {start:.2f}s - {sec['to']:.2f}s at {bpm:.3f} bpm "
            f"(grid strength {strength:.3f}){f', {count}-beat count-in' if count else ''}"
        )
    return out, lines


def main():
    songs = json.loads(BASE.read_text())
    only = set(sys.argv[1:])
    out_path = SRC / "songs.json"
    previous = {s["id"]: s for s in json.loads(out_path.read_text())} if out_path.exists() and only else {}
    result, report = [], []
    for song in songs:
        if only and song["id"] not in only:
            if song["id"] in previous:
                result.append(previous[song["id"]])
            continue
        if not song.get("src"):
            entry = {k: v for k, v in song.items() if k not in ("src", "verifyTempo")}
            entry.update(file=None, firstDownbeat=0.0, bar1=0.0)
            result.append(entry)
            report.append(f"{song['title']}: click only (no recording)")
            continue
        entry, lines = analyse(song)
        result.append(entry)
        report.extend(lines)
        print("\n".join(lines), flush=True)
    out_path.write_text(json.dumps(result, indent=2) + "\n")
    (SRC / "report.txt").write_text("\n".join(report) + "\n")


if __name__ == "__main__":
    main()
