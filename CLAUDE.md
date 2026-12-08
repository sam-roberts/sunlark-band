# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Static website for Sunlark, a Sydney-based alt-rock/grunge band. No build system, framework, or package manager — just plain HTML and CSS served directly.

## Architecture

- `index.html` — Public landing page with streaming links, social links, band member info and shows
- `samples.html` — Hidden/unlisted page (`noindex, nofollow`) for sharing early rehearsal recordings with select people
- `style.css` — Single shared stylesheet using CSS custom properties (defined in `:root`)
- `images/` — Logo, favicon, cover art, `sunlark-band-photo.jpg` (1200×630 social sharing image). Page images are WebP at the size they're shown (500px, plus a 1000px version via `srcset` for sharp screens), with `width`/`height` attributes so the layout doesn't jump. `logo-pink-black.png` is the full-size original, kept for `samples.html` and the JSON-LD `logo`.
- `fonts/` — Self-hosted Space Mono (400, 700; Latin subset), declared in `style.css` and preloaded in `index.html`. No Google Fonts requests.
- `_headers` — Netlify cache headers (images/audio one week, fonts one year). Replacing an image? Use a new filename, or returning visitors may see the old one for a week.
- `media/` — Audio files (rehearsal recordings)
- `robots.txt`, `sitemap.xml` — Crawl rules and sitemap. `samples.html` is kept out of search by its `noindex` tag, not by robots.txt (a robots.txt block would stop Google from seeing the `noindex`).
- `tests/` — Playwright browser tests and a screenshot script. Has its own `package.json`; Netlify ignores it.

## Performance

The YouTube video is a click-to-play thumbnail (`.video`): the real `youtube-nocookie.com` player only loads on click, which keeps ~550 KB of YouTube scripts and its cookies off the initial load. Copy the block and change the video id to add another. Keep new embeds, fonts and images self-hosted or deferred the same way; `npm test` checks no third-party requests besides analytics and the thumbnail happen on load, that layout shift stays under 0.1, and that every image has dimensions.

## Shows

All shows live in one `<ul id="shows">` in `index.html`, each `<li>` with `data-date="YYYY-MM-DD"`, in any order. An inline script right after the list splits it into UPCOMING (soonest first) and PAST (newest first) using today's date in Sydney, drops `.show-tickets` links from past shows, and injects schema.org `MusicEvent` JSON-LD for upcoming shows that have `data-venue`/`data-address`/`data-suburb`/`data-postcode`. Optional `data-price` is the cheapest ticket in AUD including booking fees (Google wants the price buyers actually pay); the event description is built from the venue and the "(w/ ...)" part of the show's text. Shows never need moving by hand. The band's `MusicGroup` JSON-LD is static in `<head>`.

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
