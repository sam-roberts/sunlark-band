# Practice Player Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A password-locked play-along player at `/practice/` for the band's set, with volume, pitch-preserving speed and a click locked to each song's beat.

**Architecture:** Offline Python finds each recording's tempo and first downbeat; a Node script AES-GCM encrypts the mp3s and song list into `practice/data/`. The static page derives the key from the password, decrypts and decodes a song into an AudioBuffer, and plays it through one AudioWorklet that mixes stems, time-stretches (WSOLA) and renders the click in the same output.

**Tech Stack:** Python 3 + numpy/scipy/soundfile (gitignored venv), Node 22 WebCrypto, vanilla HTML/CSS/JS, Web Audio AudioWorklet, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-practice-player-design.md`

## Global Constraints

- The real password never appears in any committed file, argument or log. Scripts read it from stdin.
- Unencrypted audio stays in gitignored `practice-src/`. Only `practice/data/*` (encrypted) is committed.
- KDF: PBKDF2-SHA256, 600,000 iterations, 16-byte random salt, 256-bit AES-GCM key, 12-byte random IV per file.
- Page is `noindex, nofollow`, not linked from the site, not in `sitemap.xml`; site colours `#fac2c2` / `#050505`, Space Mono labels.
- Speed 50–120% in 5% steps; click accents beat 1; optional one-bar count-in.
- No third-party requests from the page.

## Review Focus

- Seeking or changing speed while playing: the click must stay on the grid (offline render test at 50/100/120% and after a seek).
- Wrong password: clear "wrong password" message, nothing decrypted, can retry.
- Songs with no click (Floating, Untitled): click controls disabled, playback still works.
- iPhone silent switch: `navigator.audioSession.type = "playback"` set before first play.
- Switching songs mid-playback: previous song stops and its buffer is released; no double audio.

---

### Task 1: Beat-grid analysis

**Files:** Create `tools/practice/analyse.py`, `tools/practice/songs.base.json` (titles, files, nominal bpm/meter; no password). Output `practice-src/songs.json`, `practice-src/report.txt`.

- [ ] `analyse.py` decodes each mp3 (soundfile), builds a spectral-flux onset envelope (hop ≈ 5.8 ms), searches bpm in nominal ±1% (0.01 bpm steps) × all phases for the grid maximising summed onset strength, then refines on windowed fits to report drift (ms) across the song.
- [ ] Downbeat: choose the beat phase (0..beatsPerBar-1) with the highest mean low-frequency (kick) onset strength; store `firstDownbeat` seconds (the earliest downbeat ≥ 0).
- [ ] Songs with `bpm: null` skip analysis. Covers (`verifyTempo: true`) get `bpm: null` if drift is not steady.
- [ ] Run on all 13; sanity-check by rendering a click over the first 30 s of a few songs to WAV and listening/inspecting onset alignment numerically.

### Task 2: Encrypt script

**Files:** Create `tools/practice/encrypt.mjs`. Output `practice/data/key.json`, `practice/data/songs.bin`, `practice/data/<random-hex>.bin`.

- [ ] `node tools/practice/encrypt.mjs <srcDir> <outDir>` reads password from stdin (TTY prompt with echo off, or piped), writes `key.json` = `{v:1, salt, iterations, check}` where `check` encrypts the string `"sunlark"`; each file = `iv(12) || ciphertext`. `songs.json` file names are replaced by the output names. Old outputs in `outDir` are removed.

### Task 3: Audio engine

**Files:** Create `practice/worklet.js`, `practice/engine.js`.

**Interfaces:**
- `engine.js` exports `class Engine { load(stems: AudioBuffer[] , grid: {bpm, beatsPerBar, beatUnit, firstDownbeat}|null); play(); pause(); seek(seconds); set speed(r); set volume(v); set clickOn(b); set clickVolume(v); set countIn(b); get position(); get duration(); onposition(cb) }`.
- Worklet messages: `{type:'load', channels:[Float32Array[]...]}`, `{type:'seek', t}`, `{type:'play'|'pause'}`, `{type:'params', speed, gains, clickOn, clickGain, countIn}`, `{type:'grid', ...}`; worklet posts `{type:'pos', t, bar, beat}` every ~50 ms and `{type:'ended'}`.
- [ ] WSOLA: frame 2048 @ sampleRate 44.1/48k, overlap 50% Hann, search ±512 samples for best cross-correlation; at speed 1.0 bypass stretching (straight copy).
- [ ] Click rendered in output time from song-time beat positions: short sine burst (1500 Hz accent, 1000 Hz others, 30 ms decay). Count-in plays one bar of clicks before song time starts.
- [ ] Test (Playwright, `OfflineAudioContext`): a synthetic impulse track at 120 bpm; with music muted and click on, click onsets in the render fall on the grid within ±3 ms at 50/100/120% and after a seek.

### Task 4: Page

**Files:** Create `practice/index.html`, `practice/practice.css`, `practice/app.js`, `practice/crypto.js`. Modify `_headers` (cache `/practice/data/*` one week).

- [ ] `crypto.js`: `deriveKey(password, keyInfo) → CryptoKey`, `checkKey(key, keyInfo) → bool`, `decrypt(key, ArrayBuffer) → ArrayBuffer`, `saveKey/loadKey/forgetKey` (raw key in `localStorage`, key `sunlark-practice-key`).
- [ ] `app.js`: lock screen → song list → player per the spec sketch; waveform canvas with bar ticks and tap-to-seek; ⏮/⏭ ±1 bar; loading state; disabled click controls for songs without a grid; click-only songs (no file).

### Task 5: Browser tests + docs

**Files:** Create `tests/practice.spec.js`, `tests/fixtures/practice/` (generated with throwaway password `test-password`, synthetic WAV). Modify `CLAUDE.md`.

- [ ] Tests: wrong password rejected; right password unlocks and remembers; song list renders; song loads, plays, position advances; speed changes the shown bpm; no-click song disables click; Lock forgets the key; no third-party requests.
- [ ] Run whole suite (`npm test`), screenshot desktop + mobile.
- [ ] CLAUDE.md: practice section (how to add songs, nudge offsets, change password).
