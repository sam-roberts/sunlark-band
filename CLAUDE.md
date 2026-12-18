# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Static website for Sunlark, a Sydney-based alt-rock/grunge band. No build system, framework, or package manager — just plain HTML and CSS served directly.

## Architecture

- `index.html` — Public landing page with streaming links, social links, band member info and shows
- `samples.html` — Hidden/unlisted page (`noindex, nofollow`) for sharing early rehearsal recordings with select people
- `style.css` — Single shared stylesheet using CSS custom properties (defined in `:root`)
- `images/` — Logo, favicon, cover art, `sunlark-band-photo.jpg` (1200×630 social sharing image). Page images are WebP at the size they're shown (500px, plus a 1000px version via `srcset` for sharp screens), with `width`/`height` attributes so the layout doesn't jump. `logo-pink-black.png` is the full-size original, kept for `samples.html` and the JSON-LD `logo`.
- `fonts/` — Self-hosted Space Mono (400, 700; Latin subset), declared in `style.css` and preloaded in `index.html`; and Barlow Semi Condensed (400, 500, 600; Latin), used only by `/practice/`. No Google Fonts requests.
- `_headers` — Netlify cache headers (images/audio one week, fonts one year). Replacing an image? Use a new filename, or returning visitors may see the old one for a week.
- `media/` — Audio files (rehearsal recordings)
- `robots.txt`, `sitemap.xml` — Crawl rules and sitemap. `samples.html` is kept out of search by its `noindex` tag, not by robots.txt (a robots.txt block would stop Google from seeing the `noindex`).
- `tests/` — Playwright browser tests and a screenshot script. Has its own `package.json`; Netlify ignores it.
- `practice/` — Password-locked play-along player at `/practice/` (see Practice player below). `noindex`, not linked or in the sitemap.
- `tools/practice/` — Offline scripts for the practice player (beat analysis, locking). Not used by the site.

## Performance

The YouTube video is a click-to-play thumbnail (`.video`): the real `youtube-nocookie.com` player only loads on click, which keeps ~550 KB of YouTube scripts and its cookies off the initial load. Copy the block and change the video id to add another. Keep new embeds, fonts and images self-hosted or deferred the same way; `npm test` checks no third-party requests besides analytics and the thumbnail happen on load, that layout shift stays under 0.1, and that every image has dimensions.

## Shows

All shows live in one `<ul id="shows">` in `index.html`, each `<li>` with `data-date="YYYY-MM-DD"`, in any order. An inline script right after the list splits it into UPCOMING (soonest first) and PAST (newest first) using today's date in Sydney, drops `.show-tickets` links from past shows, and injects schema.org `MusicEvent` JSON-LD for upcoming shows that have `data-venue`/`data-address`/`data-suburb`/`data-postcode`. Optional `data-price` is the cheapest ticket in AUD including booking fees (Google wants the price buyers actually pay); the event description is built from the venue and the "(w/ ...)" part of the show's text. Shows never need moving by hand. The band's `MusicGroup` JSON-LD is static in `<head>`.

## Practice player

`/practice/` lets the band play along to rehearsal recordings: song volume, speed 0.5–1.5× (pitch kept), a metronome locked to each song's beat, and auto-play into the next song. Look: classic media-player chrome (green LCD, bevelled buttons) with a stripped-back DAW arrange view (bar ruler, a "Full mix" lane, a "Metronome" lane), pink as the band accent, set in Barlow Semi Condensed with sentence-case headings and no glow effects; it deliberately doesn't follow the public site's theme. Volume, metronome and speed are global (left column, saved per device), not per song. The repo is public, so the audio is AES-GCM encrypted with the band password before it's committed; the page derives the key in the browser (PBKDF2-SHA256, 600k iterations) and remembers the derived key, never the password, in `localStorage` until someone presses Lock. The login has a hidden fixed username ("Sunlark band") so password managers will save the password, and `_headers` sends `X-Robots-Tag: noindex` for everything under `/practice/` (the page's meta tag doesn't cover its data files). **Never put the password in a committed file, test or command line**; the scripts read it from the terminal or stdin.

- `practice/data/` — the only committed audio: `key.json` (salt + check value), `songs.bin` (encrypted song list), `<random>.bin` (encrypted mp3s).
- `practice/sw.js` — service worker that keeps the page and songs on each device, so it opens and plays offline and Netlify sends each song to each device once. Song files are kept forever once loaded (they never change: a new recording gets a new random name); everything else is network-first, falling back to the saved copy offline or after 4 s. Playing a song saves it and the next one; "Save all for offline" under the set list saves the rest; the page deletes saved songs no longer in the list. `manifest.webmanifest` and the icons let it be added to a home screen, which on iPhone also stops Safari clearing the saved songs after ~7 days unvisited (a home-screen copy has its own storage, so it asks for the password once). Tests: `tests/practice-offline.spec.js` (the main page tests block service workers, since they swap songs in by routing).
- `practice/worklet.js` — one AudioWorklet mixes stems, time-stretches (WSOLA) and renders the click from the same song-time line, so they can't drift. At 100% it's exact; at other speeds within ~10 ms.
- `practice-src/` (gitignored) — source recordings as received in `originals/` (320 kbps), the 192 kbps web copies in `audio/` (what's analysed and served), `songs.json` (analysis output), `report.txt`, `previews/`.

Song list source of truth: `tools/practice/songs.base.json` (title, file, stated bpm/meter; `bpm: null` = played free; `verifyTempo: true` = only give it a click if the analysis finds a steady tempo; `trim: [start, end]` seconds of the original (either may be null) = cut rehearsal chat or false starts, applied by `transcode.py` with short fades; `sections: [{from, to, countIn?}]` seconds of the original = the metronome only plays inside these, each with its own fitted grid, for a song that leaves the click partway. Cruel New World: on the click to 1:58, slows down, then four drum-stick hits from ~2:34 count it back in (`countIn: 4` starts that section's click 4 beats before the band's first downbeat back). Bar numbers run straight through, skipping the free part.)

Web audio is 192 kbps CBR MP3 (~40% smaller than the 320 originals; 14 songs ≈ 83 MB). Analyse the transcoded files, not the originals: the click grid must match what's served. LAME's gapless header means the encoder padding is trimmed identically by libsndfile and Chromium's `decodeAudioData` (checked: 0-sample offset, identical lengths); not verified in Safari. `bpm` counts clicks per minute on the beat unit: in 6/8 that's eighth notes (Into the Now is 202 eighths a minute, felt as ~67 dotted quarters; checked against the recording).

Beat 1 (the downbeat) comes from [beat_this](https://github.com/CPJKU/beat_this), a trained beat/downbeat tracker: each downbeat it hears votes for the nearest beat of our click-fitted grid (its own beats wobble; our grid doesn't). Hand-built features (kick/snare/harmony, section changes) got 1-vs-3 wrong on several songs, so they're only a fallback when the model isn't installed. The tempo and grid phase still come from our own fit.

To add or replace recordings (needs the gitignored venv once: `python3 -m venv tools/practice/.venv && tools/practice/.venv/bin/pip install numpy scipy soundfile && tools/practice/.venv/bin/pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu && tools/practice/.venv/bin/pip install "beat_this @ git+https://github.com/CPJKU/beat_this.git" soxr`):

    # put recordings in practice-src/originals/, list them in tools/practice/songs.base.json, then:
    tools/practice/.venv/bin/python -I tools/practice/transcode.py    # 192 kbps CBR web copies -> practice-src/audio/
    tools/practice/.venv/bin/python -I tools/practice/analyse.py      # fits tempo + beat 1 -> practice-src/songs.json, report.txt
    tools/practice/.venv/bin/python -I tools/practice/preview.py      # 40 s clips with the click, to check by ear
    node tools/practice/encrypt.mjs                                   # asks for the password, writes practice/data/

If a click's accent is on the wrong beat, edit that song's `firstDownbeat` and `bar1` in `practice-src/songs.json` (add or subtract one beat = 60/bpm seconds) and re-run only `encrypt.mjs`; unchanged audio keeps its `.bin`, so only `songs.bin` changes. Re-running `analyse.py` overwrites hand edits (pass song ids to redo just those). To change the password: `node tools/practice/encrypt.mjs --new-password` (re-encrypts everything; tell the band, their devices will ask again). Multitracks later: the worklet already mixes several stems with per-stem gain; the song list and page need a stems list and a mute/volume row per stem.

Tests: `tests/practice-engine.spec.js` (offline renders: click vs music alignment at 50–120%, seek, pause, count-in) and `tests/practice.spec.js` (the page, against throwaway songs locked with a test password).

## Infrastructure

- **Domain**: sunlarkband.com via Porkbun
- **Hosting**: Netlify, auto-deploys from GitHub repo `sam-roberts/sunlark-band`
- **Analytics**: Cloudflare Web Analytics (client-side script in `index.html`)

## Development

No build step. Open HTML files directly in a browser or use any local server (e.g., `npx serve` or `python -m http.server`). Push to `main` to deploy.

Development happens on `sam-server` (Tailscale), usually from another machine. Bind the dev server to the Tailscale address so it's reachable at http://sam-server:8000 (127.0.0.1 is only reachable from the server itself):

    python3 -m http.server 8000 --bind 100.85.152.84

Browser checks (run in `tests/`; first time: `npm install` and `npx playwright install chromium`):

- `npm test` — Playwright tests: show sorting at fixed dates, structured data, performance, SEO basics. `SITE_ROOT=<dir> npm test` tests another copy of the site (e.g. an old version from `git archive`).
- `npm run screenshots -- <label> [YYYY-MM-DD]` — full-page desktop and mobile shots in `tests/screenshots/`, optionally pretending it's that date in Sydney. `SITE_ROOT=<dir>` screenshots another copy of the site.

`sudo` resets PATH to the system Node 18, which Playwright doesn't support; use the nvm Node path explicitly when a Playwright command needs sudo.

## Design

- Color scheme: pink background (`#fac2c2`) with near-black text (`#050505`), defined as CSS custom properties
- Typography: Helvetica Neue / Arial / sans-serif
- Layout: Single centered column, max-width 500px
- Mobile responsive via `@media (max-width: 768px)`
