// Keeps the practice page and its songs on this device, so it opens and plays
// with no internet once each song has been loaded (or "Save all" was pressed),
// and Netlify only sends each song to each device once.
//
// - Song files (data/<random>.bin) never change: a changed recording gets a
//   new random name. So once saved they're played from here, never re-fetched.
// - Everything else (the page, its scripts, the song list) is fetched fresh
//   when there's a connection, so a deploy shows up straight away; the saved
//   copy is only used offline or when the network is too slow to answer.
// The page deletes saved songs that are no longer in the song list.

const SHELL = "practice-shell";
const AUDIO = "practice-audio";
const SLOW = 4000; // ms to wait for the network before using the saved copy

const SHELL_FILES = [
  "./", "app.js", "crypto.js", "engine.js", "worklet.js", "practice.css",
  "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png",
  "data/key.json", "data/songs.bin",
  "/fonts/barlow-semi-condensed-400.woff2", "/fonts/barlow-semi-condensed-500.woff2",
  "/fonts/barlow-semi-condensed-600.woff2", "/images/favicon.ico",
];

const here = (path) => new URL(path, self.registration.scope).href;
const isSong = (url) => url.pathname.startsWith(new URL(here("data/")).pathname) && url.pathname.endsWith(".bin") && !url.pathname.endsWith("/songs.bin");

self.addEventListener("install", (e) => {
  e.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      // One file failing (a blip) mustn't stop the rest being saved.
      await Promise.all(
        SHELL_FILES.map(async (f) => {
          try {
            const res = await fetch(here(f), { cache: "reload" });
            if (res.ok) await cache.put(here(f), res);
          } catch {}
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isSong(url)) return e.respondWith(song(e));
  if (req.mode === "navigate") return e.respondWith(fresh(e, here("./")));
  if (SHELL_FILES.some((f) => here(f) === url.href)) e.respondWith(fresh(e, url.href));
});

// Hand the response to the page as it streams in (so its progress bar moves)
// while a copy is saved alongside.
function keep(e, cacheName, key, res) {
  if (!res.ok) return res;
  const copy = res.clone();
  const saving = caches.open(cacheName).then((c) => c.put(key, copy)).catch(() => {});
  try {
    e.waitUntil(saving);
  } catch {} // the page already got the saved copy; the save still finishes
  return res;
}

async function song(e) {
  const url = e.request.url;
  const saved = await caches.match(url, { cacheName: AUDIO });
  if (saved) return saved;
  return keep(e, AUDIO, url, await fetch(e.request));
}

// Network first; the saved copy if offline, or if the network hasn't answered
// within SLOW and there is a saved copy to fall back on.
async function fresh(e, key) {
  const net = fetch(e.request).then((res) => keep(e, SHELL, key, res));
  net.catch(() => {});
  const saved = caches.match(key, { cacheName: SHELL });
  const slow = new Promise((r) => setTimeout(r, SLOW)).then(() => saved).then((s) => s || net);
  try {
    return await Promise.race([net, slow]);
  } catch {
    return (await saved) || Response.error();
  }
}
