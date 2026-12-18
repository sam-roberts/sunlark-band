# Practice player at /practice/ — design

Date: 2026-12-18. Status: approved by Sam 2026-12-18; built.

## Why

The band rehearses their originals and covers along to recordings of themselves. Sam is happy in a
DAW; the rest of the band isn't and won't load files into one. They need a page they can open on
a phone or laptop, type one password, pick a song and play along: louder or quieter, slower or
faster, with or without a click.

## Goals

- A hidden, password-locked page at `sunlarkband.com/practice/` listing every song in the set.
- Per song: play/pause, seek, song volume, speed (pitch unchanged), click on/off and click volume.
- The click sits on the song's beat at every speed and never drifts from the music.
- Usable by non-technical people on a phone: big controls, no setup, password remembered on the device.
- Ready for multitracks later: per-instrument mute and volume without rebuilding the player.

## Non-goals

- Recording, editing, effects, anything DAW-like beyond playback.
- Accounts or per-person logins. One shared password.
- Pitch/key change.

## Anti-goals (would make it a failure even if it works)

- Songs reachable without the password (the repo is public; the page is static).
- A click that wanders off the band, or comes in a beat late after seeking or changing speed.
- Anything a bandmate has to install, configure or understand to use.

## Constraints

- Static site on Netlify's free plan, deployed from the public GitHub repo `sam-roberts/sunlark-band`.
  No build step. Everything in the repo root is served, including `docs/`, so the password must never
  appear in any committed file.
- Source audio: Google Drive folder "2026-12-13 Rehearsal first time at 3by3", the 13 "full set" mp3s
  (6.6–14.9 MB each).
- Must work in current Chrome, Safari (incl. iPhone) and Firefox.

## Approaches considered

1. **Encrypt the audio with the password (chosen).** Files are AES-encrypted before they're committed;
   the page derives the key from the password and decrypts in the browser. Works with a public repo,
   no server code, and the encrypted files can later live on any free host when multitracks outgrow
   GitHub. Cost: a song downloads fully before it plays (Sam is fine with a loading state); changing
   the password means re-running the encrypt script.
2. Netlify Edge Function checking a login cookie. Ordinary login, but needs the repo private, more
   moving parts, and the multitrack files would still have to live in the repo.
3. Netlify's built-in password protection (Pro plan, ~US$19/month) — rejected on cost.
4. Self-host on the mini PC — rejected: exposes a home machine to the internet for no gain over (1).

## Songs

| # | Song | Click | Notes |
|---|------|-------|-------|
| 01 | Don't Wanna Be Free | 156, 4/4 | |
| 02 | Make U Mine | 190, 4/4 | |
| 03 | Cruel New World | 173, 4/4 | |
| 04 | Never Knew | 126, 4/4 | |
| 05 | Harbour | 192, 4/4 | |
| 06 | Urban Decay | 158, 4/4 | |
| 07 | Hard If You Try | 120, 4/4 | |
| 08 | Floating | none | not played to a click |
| 09 | Sun Goes Down (cover) | 169?, 4/4 | click only if the analysis shows a steady tempo |
| 10 | Round Again | 145, 4/4 | |
| 11 | Naked | 148, 4/4 | |
| 12 | Untitled | none | not played to a click |
| 13 | Reptilia (cover) | 158?, 4/4 | click only if the analysis shows a steady tempo |
| — | Into the Now | 202, 6/8 | no recording yet: listed as click-only *(my call)* |

Order follows the set (file numbers). Song names live inside the encrypted song list, not in the page.

## How it works

### Lining songs up with the click (offline, done once per recording)

These were played to a click, so each song needs a constant tempo and the time of its first
downbeat, not a full tempo map. A Python script:

1. Decodes the mp3, computes an onset-strength envelope (spectral flux).
2. Searches a narrow window around the stated BPM (±1%) and every phase for the beat grid that best
   matches the onsets, so the stored tempo is the recording's real tempo (e.g. 155.97), which absorbs
   any clock mismatch between the click and the recorder.
3. Checks steadiness by fitting short windows across the song; reports how far the band sits from
   the grid over time. Covers with no steady tempo get no click.
4. Picks the downbeat (which of the 4 beats is "1") from where the strongest accents fall. This is the
   guess most likely to be wrong; it's stored as a plain number Sam can nudge in `songs.json`.

Output: `practice-src/songs.json` (title, file, bpm, beats per bar, beat unit, first-downbeat time)
plus a short report per song. The audio itself is not altered or re-timed. To nudge a song, Sam edits
`practice-src/songs.json` and re-runs the encrypt script. The analysis needs numpy and an mp3 decoder,
neither installed on sam-server: it runs from a gitignored virtualenv, not system Python.

### Locking (encryption)

- `tools/practice/encrypt.mjs` (Node, WebCrypto): reads the password from a prompt (never from a file
  or argument), derives a 256-bit key with PBKDF2-SHA256 (600,000 iterations, random salt), and writes
  each mp3 and `songs.json` as AES-GCM files into `practice/data/` with opaque names.
- `practice/data/key.json` holds only the salt, iteration count and an encrypted check value so the
  page can say "wrong password" immediately.
- Unencrypted sources live in `practice-src/`, which is gitignored. Only `practice/data/*` is committed.
- Changing the password = run the script again with the new one, commit, push.

### The page

- `practice/index.html`, `noindex, nofollow`, not linked from the site, not in `sitemap.xml`.
  Matches the site: pink background, near-black text, Space Mono for labels.
- Password screen → on success, the derived key is kept in `localStorage` so the device stays unlocked;
  a "Lock" link forgets it.
- Song list → tap a song → loading state ("Loading Harbour…") while it downloads, decrypts and decodes.

```
  SUNLARK · PRACTICE                         Lock
  ───────────────────────────────────────────────
  ▸ 01 Don't Wanna Be Free        156
    02 Make U Mine                190
    ...
  ───────────────────────────────────────────────
  HARBOUR                       bar 23 · 1:42 / 4:05
  [▁▂▅▇▅▃▂▅▇▇▅▃▂▁▂▅▇▅▃▂ waveform, bar ticks ]   tap to seek
      ⏮  bar      ▶ PLAY      bar  ⏭
  Song volume   ───────●──
  Speed         ────●─────   85%  (192 → 163 bpm)
  Click  [ON]   ─────●────   count-in [1 bar]
```

- Seek by tapping the waveform; ⏮/⏭ jump a bar. Speed 50–120% in 5% steps, showing the resulting
  BPM. Click accents beat 1. Optional one-bar count-in before playback starts *(my call)*.
- Songs without a click show the click controls disabled with "no click — played free".
- Into the Now shows click controls only.

### Audio engine

- The decrypted mp3 is decoded to an `AudioBuffer`. One `AudioWorklet` reads the buffer(s), mixes them,
  time-stretches the mix (WSOLA, pitch preserved) and renders the click into the same output, with the
  beat grid computed in song time. Music and click come out of one process, so they cannot drift apart
  and seeking or changing speed can't knock the click off. *(my call: the browser's built-in
  `playbackRate` would be simpler for one file but can't keep several stems sample-locked later.)*
- Multitracks later: a song entry gains a list of stems; the worklet already mixes N buffers with
  per-stem gain, and the page shows a mute/volume row per stem. No change to locking or the click.
- iPhone: set `navigator.audioSession.type = "playback"` where supported so the silent switch doesn't
  mute it.
- Memory: one song decoded at a time (~100 MB for a 5-minute stereo song); the previous one is released.

## Testing

Playwright tests in `tests/` (existing setup): wrong password rejected, right password unlocks,
song list renders, a song loads and plays, speed and click toggles work, and an offline render check
that clicks land on the stored grid at 50%, 100% and 120% speed. The encrypted test fixtures use a
throwaway password, never the real one.

## Left to the builder

- Exact WSOLA parameters and whether to vendor a small stretcher vs write one.
- Waveform rendering details; visual polish within the site's existing style.
- Whether to trim long silence/chatter at the start or end of a file (via a start offset in
  `songs.json`, not by editing audio).

## What the analysis found (2026-12-18)

- Every original sits on a steady grid (90% of 20 s windows within 8-30 ms of one fixed grid).
- Never Knew fits 125.00 bpm, not the stated 126: used 125.
- Reptilia was played to a steady 156 bpm (not the 158 from the web): it gets a click.
- Sun Goes Down wanders between ~152 and 177 bpm: played free, no click.
- Into the Now: ~~`bpm` read as quarter notes~~ superseded in Revision 3: the recording shows 202 is the eighth-note rate.
- Downbeat (which beat is "1"): first guessed from kick/snare/harmony; Sam heard some were off. Now from the beat_this
  downbeat model voting against our grid: Don't Wanna Be Free, Make U Mine and Harbour moved by two beats (81-95%
  of the model's downbeats agree); the other seven were already right. Previews in `practice-src/previews/`.

## Revision 2 (Sam's feedback, 2026-12-18)

- Own look instead of the public site's: classic media-player chrome crossed with a simplified DAW arrange view.
- Volume (song + click), click on/off with a swinging metronome icon, count-in, speed and auto-play are one global
  column on the left; playback (LCD, transport, arrange view, set list) is the right two thirds. Phones stack it.
- Speed 0.5–1.5× with marks at 0.5, 0.75, 1, 1.25, 1.5; one setting for all songs.
- "Auto play next song at end", default on; skips click-only entries and stops after the last recording.

## Revision 3 (Sam's feedback, 2026-12-18)

- "Click" is called "Metronome" everywhere in the page.
- Trims (`trim` in songs.base.json, applied when making the web copies, 30 ms fade in / 1.5 s fade out): Never Knew starts at 0:08.1 (false start cut), Round Again at 0:55, Floating ends at 4:44, Cruel New World at 3:05.5 (Sam: ~3:04; the last chord rings to ~3:05).
- Cruel New World has two metronome sections: 0:00–1:58 at 173, then free through the slow-down, then from the drummer's four stick hits at 2:34.0 (band back in at 2:35.6) to the end at 173 again, with its own fitted phase. Bar numbers run straight through, skipping the free part. A count-in only happens inside a section.
- Into the Now now has a recording. It's a steady 202 eighth notes a minute (bars of 6 eighths, 1.78 s), so `bpm` now means clicks per minute on the beat unit (6/8: eighths), not quarter notes.
- Impeccable critique (design review + detector) on the page. Fixed:
  - Readable contrast for the set-list bpm/durations and labels.
  - Removed the ambient purple glow, the glow on the active metronome button, the ϟ glyph, the PLAYBACK heading and the "no metronome" hint (the LCD and the disabled button already say it).
  - SVG transport icons, with "−1 bar / +1 bar" spelled out ("−5 sec" in free songs).
  - Loading progress shows inside the LCD, so the buttons don't jump.
  - Tapping the song that's already up no longer restarts it.
  - Stop goes back to where play was pressed (press again for the start).
  - Lock asks first.
  - The device reopens on its last song.
  - The song list gets a "Try again" if it can't load.
  - A pink "0.8× SPEED" on the LCD whenever speed isn't 1×.
  - A "Back to 1×" button.
  - Track names styled as labels, not buttons.
  - Recessed LCD-style checkboxes.
  - On phone: the set list sits straight under the player, and the transport is pinned to the bottom with 50 px buttons.
  - In 6/8 the pendulum swings on the dotted quarter.
  - Kept on purpose (your brief): the left settings column (the reviewer wanted it folded into the deck), metronome volume next to song volume, the marquee title, the titlebar scanlines, the LCD/LED glow, the Winamp-blue current row and Space Mono.

## Calls I made that Sam should check

- Into the Now listed as click-only.
- One-bar count-in option.
- Speed range 50–120%.
- Password remembered on the device until "Lock" is pressed.
- The audio isn't re-timed; the click is fitted to the recording instead.
