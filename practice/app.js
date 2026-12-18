// Practice page: unlock, set list, player, arrange view.
import { loadKeyInfo, deriveKey, checkKey, decrypt, saveKey, loadSavedKey, forgetKey } from "./crypto.js";
import { Engine, peaks } from "./engine.js";

const DATA = new URL("data/", import.meta.url).href;
const SETTINGS = "sunlark-practice-settings";
const AUDIO_CACHE = "practice-audio"; // where sw.js keeps saved songs
const CLICK_ONLY_LENGTH = 600; // seconds a click-only song runs for

const $ = (id) => document.getElementById(id);
const engine = new Engine();

// Global settings: they apply to every song and persist on this device.
// These defaults are for a first visit; after that the device's own choices win.
const settings = Object.assign(
  { volume: 80, clickVol: 80, clickOn: true, countIn: false, speed: 100, autoNext: true },
  JSON.parse(localStorage.getItem(SETTINGS) || "{}"),
);
if (typeof settings.speed !== "number") settings.speed = 100;
const saveSettings = () => localStorage.setItem(SETTINGS, JSON.stringify(settings));

let keyInfo;
let key;
let songs = [];
let current = null; // { song, grid, duration, peaks }
let loadToken = 0;
let abort = null;
let wakeLock = null;
const prefetched = new Map(); // file -> encrypted bytes of the next song

// Position, as last reported by the audio thread, extrapolated for smooth visuals.
const clock = { pos: 0, at: 0 };
function songPos() {
  if (!engine.playing) return clock.pos;
  const dt = (performance.now() - clock.at) / 1000;
  return clock.pos + Math.min(dt, 0.25) * (settings.speed / 100);
}
// What's coming out of the speakers right now (the audio thread runs ahead).
const heardPos = () => songPos() - (engine.playing ? engine.latency * (settings.speed / 100) : 0);

// ---------- unlocking ----------

async function boot() {
  // Browsers only offer the decryption and audio-worklet APIs on https:// (or
  // localhost) pages. sunlarkband.com is https; a plain-http dev address isn't.
  if (!window.isSecureContext || !crypto.subtle || !window.AudioWorkletNode) {
    $("boot").textContent = "This page only works over a secure (https://) connection. Open it at https://sunlarkband.com/practice/";
    return;
  }
  // Keeps the page and songs on this device so they work offline (sw.js).
  if (canSave) navigator.serviceWorker.register(new URL("sw.js", import.meta.url), { updateViaCache: "none" }).catch(() => {});
  try {
    keyInfo = await loadKeyInfo(DATA);
  } catch {
    $("boot").textContent = "Couldn't reach the practice files. Check your connection and reload.";
    return;
  }
  const saved = await loadSavedKey();
  if (saved && (await checkKey(saved, keyInfo))) return unlocked(saved);
  forgetKey();
  $("boot").hidden = true;
  $("unlock").hidden = false;
  $("password").focus();
}

$("unlock").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = $("unlock").querySelector("button");
  button.disabled = true;
  $("unlock-msg").classList.remove("error");
  $("unlock-msg").textContent = "Checking…";
  let k;
  try {
    k = await deriveKey($("password").value, keyInfo);
  } catch {
    $("unlock-msg").textContent = "Something went wrong unlocking. Reload the page and try again.";
    button.disabled = false;
    return;
  }
  if (!(await checkKey(k, keyInfo))) {
    $("unlock-msg").textContent = "That's not the password. Try again.";
    $("unlock-msg").classList.add("error");
    button.disabled = false;
    $("password").select();
    return;
  }
  await saveKey(k);
  // Offer to save it in the browser's password manager (Chrome, Edge,
  // Android). Safari and Firefox offer on their own when the form goes.
  if (window.PasswordCredential) {
    try {
      navigator.credentials.store(new PasswordCredential({ id: $("username").value, password: $("password").value, name: "Sunlark practice" })).catch(() => {});
    } catch {}
  }
  $("unlock").hidden = true;
  unlocked(k);
});

$("lock").addEventListener("click", () => {
  if (!confirm("Lock this device? You'll need the band password to get back in.")) return;
  forgetKey();
  location.reload();
});

async function unlocked(k) {
  key = k;
  $("boot").hidden = false;
  $("boot").textContent = "Loading songs…";
  try {
    const res = await fetch(`${DATA}songs.bin`, { cache: "no-cache" });
    if (!res.ok) throw new Error(`${res.status}`);
    songs = JSON.parse(new TextDecoder().decode(await decrypt(key, await res.arrayBuffer())));
  } catch {
    $("boot").textContent = "Couldn't load the song list. Check your connection, then ";
    const retry = document.createElement("button");
    retry.className = "btn small";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => unlocked(k));
    $("boot").append(retry);
    return;
  }
  $("boot").hidden = true;
  $("lock").hidden = false;
  $("app").hidden = false;
  renderSongs();
  applyGlobals();
  setTransportEnabled(false);
  draw();
  // Pick up where this device left off (ready to play, not playing).
  const last = songs.find((x) => x.id === settings.lastSong);
  if (last) pickSong(last);
  tidySaved().then(showSaved);
}

// ---------- set list ----------

const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const fmtLength = (t) => fmt(Math.round(t));

function songMeta(s) {
  if (!s.bpm) return "free";
  const meter = s.beatsPerBar === 4 && s.beatUnit === 4 ? "" : ` ${s.beatsPerBar}/${s.beatUnit}`;
  return `${Math.round(s.bpm)} bpm${meter}`;
}

function renderSongs() {
  const list = $("songs");
  list.innerHTML = "";
  songs.forEach((s, i) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.dataset.id = s.id;
    b.innerHTML = `<span class="n"></span><span class="t"></span><span class="meta"></span><span class="dur"></span><span class="got"></span>`;
    b.querySelector(".n").textContent = `${i + 1}.`;
    b.querySelector(".t").textContent = s.title;
    b.querySelector(".meta").textContent = songMeta(s);
    b.querySelector(".dur").textContent = s.file ? fmtLength(s.duration) : "";
    b.addEventListener("click", () => pickSong(s, { play: engine.playing }));
    li.append(b);
    list.append(li);
  });
}

// ---------- saved for offline ----------
// sw.js saves each song file the first time it's loaded; "Save all" fetches
// the rest. Saved files are encrypted like the ones on the server.

const canSave = "serviceWorker" in navigator && "caches" in window;
let saving = false;

async function savedFiles() {
  if (!canSave) return new Set();
  const cache = await caches.open(AUDIO_CACHE);
  return new Set((await cache.keys()).map((r) => new URL(r.url).pathname.split("/").pop()));
}

// Drop saved songs that aren't in the song list any more (re-recorded or removed).
async function tidySaved() {
  if (!canSave) return;
  const keep = new Set(songs.map((s) => s.file).filter(Boolean));
  const cache = await caches.open(AUDIO_CACHE);
  for (const r of await cache.keys()) if (!keep.has(new URL(r.url).pathname.split("/").pop())) await cache.delete(r);
}

async function showSaved() {
  if (!canSave) return;
  const have = await savedFiles();
  const withAudio = songs.filter((s) => s.file);
  const n = withAudio.filter((s) => have.has(s.file)).length;
  for (const b of document.querySelectorAll("#songs button")) {
    const s = songs.find((x) => x.id === b.dataset.id);
    const got = !s.file || have.has(s.file);
    b.classList.toggle("saved", !!s.file && got);
    b.classList.toggle("unavailable", !got && !navigator.onLine);
    b.querySelector(".got").innerHTML = s.file && got ? `<span class="sr">, saved on this device</span>` : "";
  }
  if (saving) return;
  $("offline").hidden = false;
  $("save-all").hidden = n === withAudio.length;
  $("offline-msg").textContent =
    n === withAudio.length
      ? `All ${n} songs are saved on this device, so they play without internet.`
      : n
        ? `${n} of ${withAudio.length} songs are saved on this device and play without internet.`
        : "Songs you play are saved on this device, so next time they play without internet.";
}

$("save-all").addEventListener("click", async () => {
  // Ask the browser not to clear them when space runs low (it may say no).
  navigator.storage?.persist?.().catch(() => {});
  saving = true;
  $("save-all").disabled = true;
  const cache = await caches.open(AUDIO_CACHE);
  const have = await savedFiles();
  const todo = songs.filter((s) => s.file && !have.has(s.file));
  let problem = null;
  for (const [i, s] of todo.entries()) {
    $("offline-msg").textContent = `Saving ${i + 1} of ${todo.length}…`;
    try {
      await cache.add(`${DATA}${s.file}`);
    } catch (err) {
      problem = err.name === "QuotaExceededError" ? "This device is out of space for saved songs." : "Couldn't save them all. Check your connection and try again.";
      break;
    }
    showSaved();
  }
  saving = false;
  $("save-all").disabled = false;
  await showSaved();
  if (problem) $("offline-msg").textContent = problem;
});

addEventListener("online", () => songs.length && showSaved());
addEventListener("offline", () => songs.length && showSaved());

// ---------- loading a song ----------

async function fetchEncrypted(song, onProgress, signal) {
  if (prefetched.has(song.file)) return prefetched.get(song.file);
  const res = await fetch(`${DATA}${song.file}`, { signal });
  if (!res.ok) throw new Error(`${res.status}`);
  const total = song.size + 28;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress?.(Math.min(1, got / total));
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function nextSong(song, playableOnly) {
  const i = songs.indexOf(song);
  for (let j = i + 1; j < songs.length; j++) if (!playableOnly || songs[j].file) return songs[j];
  return null;
}

// Quietly download the next song in the set while this one plays.
function prefetchAfter(song) {
  const next = nextSong(song, true);
  for (const f of prefetched.keys()) if (f !== next?.file) prefetched.delete(f);
  if (!next || prefetched.has(next.file)) return;
  fetchEncrypted(next).then((b) => (prefetched.set(next.file, b), setTimeout(showSaved, 500))).catch(() => {});
}

async function pickSong(song, { play = false } = {}) {
  // Tapping the song that's already up does nothing (it doesn't restart it).
  if (current?.song === song) return;
  settings.lastSong = song.id;
  saveSettings();
  const token = ++loadToken;
  abort?.abort();
  abort = new AbortController();
  engine.pause();
  setPlaying(false);
  current = null;
  clock.pos = 0;

  document.querySelectorAll("#songs button").forEach((b) => b.setAttribute("aria-current", String(b.dataset.id === song.id)));
  setTitle(song);
  setTransportEnabled(false);
  const loading = $("loading");
  loading.hidden = false;
  loading.classList.remove("error");
  loading.textContent = "Loading…";
  draw();

  const grid = song.bpm ? tempoMap(song) : null;
  try {
    let buffers = [];
    if (song.file) {
      const enc = await fetchEncrypted(
        song,
        (f) => token === loadToken && (loading.textContent = `Loading ${Math.round(f * 100)}%`),
        abort.signal,
      );
      if (token !== loadToken) return;
      const plain = await decrypt(key, enc);
      if (token !== loadToken) return;
      buffers = await engine.decode([plain]);
      if (token !== loadToken) return;
    } else {
      await engine.init();
    }
    const forEngine = grid && {
      beatsPerBar: grid.beatsPerBar,
      beatUnit: grid.beatUnit,
      sections: grid.sections.map(({ from, to, bpm, firstDownbeat }) => ({ from, to, bpm, firstDownbeat })),
    };
    engine.load(buffers, forEngine, song.file ? 0 : CLICK_ONLY_LENGTH);
    current = {
      song,
      grid,
      duration: song.file ? buffers[0].duration : CLICK_ONLY_LENGTH,
      peaks: song.file ? peaks(buffers, 2000) : null,
    };
  } catch (err) {
    if (err.name === "AbortError" || token !== loadToken) return;
    loading.classList.add("error");
    loading.textContent = navigator.onLine
      ? "Couldn't load it. Check your connection and pick it again."
      : "This song isn't saved on this device yet. Connect to the internet to load it.";
    return;
  }

  loading.hidden = true;
  applyGlobals();
  setTransportEnabled(true);
  draw();
  if (play) await startPlaying();
  prefetchAfter(song);
  showSaved();
}

function setTitle(song) {
  const n = songs.indexOf(song) + 1;
  const m = $("title").parentElement;
  $("title").textContent = `${n}. ${song.title}${song.file ? "" : " · no recording yet, metronome only"}`;
  m.classList.remove("scroll");
  requestAnimationFrame(() => {
    if ($("title").scrollWidth > m.clientWidth) {
      m.style.setProperty("--dur", `${Math.max(8, $("title").textContent.length / 3)}s`);
      m.classList.add("scroll");
    }
  });
}

// ---------- global controls ----------

const curve = (v) => (v / 100) ** 2;

// A click-only song always clicks; a free song never does.
const clickOn = () => !!current?.grid && (settings.clickOn || !current.song.file);

function applyGlobals() {
  $("volume").value = settings.volume;
  $("click-vol").value = settings.clickVol;
  $("speed").value = settings.speed;
  $("count-in").checked = settings.countIn;
  $("auto-next").checked = settings.autoNext;
  const hasGrid = !!current?.grid;
  const clickOnly = !!current && !current.song.file;
  $("click").disabled = !!current && (!hasGrid || clickOnly);
  $("count-in").disabled = !!current && !hasGrid;
  const free = current && !hasGrid;
  $("back").setAttribute("aria-label", free ? "Back 5 seconds" : "Back a bar");
  $("fwd").setAttribute("aria-label", free ? "Forward 5 seconds" : "Forward a bar");
  $("back").textContent = free ? "−5 sec" : "−1 bar";
  $("fwd").textContent = free ? "+5 sec" : "+1 bar";
  showClick();
  showReadouts();
  if (!current) return;
  engine.set({
    speed: settings.speed / 100,
    volume: curve(settings.volume),
    clickOn: clickOn(),
    clickGain: curve(settings.clickVol),
  });
}

function showClick() {
  const on = current ? clickOn() : settings.clickOn;
  $("click").setAttribute("aria-pressed", String(on));
  $("click-text").textContent = on ? "On" : "Off";
  $("click-led").classList.toggle("on", on);
}

function showReadouts() {
  $("volume-out").textContent = `${settings.volume}%`;
  $("click-vol-out").textContent = `${settings.clickVol}%`;
  const x = `${+(settings.speed / 100).toFixed(2)}×`;
  const g = current?.grid;
  const bpm = g ? Math.round(g.bpm * (settings.speed / 100)) : null;
  $("speed-out").textContent = g ? `${x} · ${bpm} bpm` : x;
  $("speed-reset").hidden = settings.speed === 100;
  // Off-normal speed shows up in pink on the LCD, so last week's 0.75× isn't a surprise.
  const tempo = $("tempo");
  tempo.textContent = g ? `${bpm} bpm` : "";
  if (settings.speed !== 100) {
    const badge = document.createElement("span");
    badge.className = "speed-badge";
    badge.textContent = `${x} speed`;
    tempo.append(g ? " " : "", badge);
  }
}

$("volume").addEventListener("input", () => {
  settings.volume = +$("volume").value;
  engine.set({ volume: curve(settings.volume) });
  showReadouts();
  saveSettings();
});
$("click-vol").addEventListener("input", () => {
  settings.clickVol = +$("click-vol").value;
  engine.set({ clickGain: curve(settings.clickVol) });
  showReadouts();
  saveSettings();
});
$("speed").addEventListener("input", () => {
  clock.pos = songPos();
  clock.at = performance.now();
  settings.speed = +$("speed").value;
  engine.set({ speed: settings.speed / 100 });
  showReadouts();
  saveSettings();
});
$("speed-reset").addEventListener("click", () => {
  $("speed").value = 100;
  $("speed").dispatchEvent(new Event("input"));
});
$("click").addEventListener("click", () => {
  settings.clickOn = !settings.clickOn;
  engine.set({ clickOn: clickOn() });
  showClick();
  saveSettings();
  draw();
});
$("count-in").addEventListener("change", () => {
  settings.countIn = $("count-in").checked;
  saveSettings();
});
$("auto-next").addEventListener("change", () => {
  settings.autoNext = $("auto-next").checked;
  saveSettings();
});

// ---------- transport ----------

function setTransportEnabled(on) {
  for (const id of ["play", "back", "fwd", "stop"]) $(id).disabled = !on;
  const i = current ? songs.indexOf(current.song) : -1;
  $("prev").disabled = !on || i <= 0;
  $("next").disabled = !on || i >= songs.length - 1;
}

function setPlaying(on) {
  $("play").classList.toggle("playing", on);
  $("play").setAttribute("aria-label", on ? "Pause" : "Play");
  if (on && "wakeLock" in navigator) {
    navigator.wakeLock.request("screen").then((l) => (wakeLock = l)).catch(() => {});
  } else if (!on && wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
  if (on) requestAnimationFrame(loop);
}

// Where play was last pressed: Stop goes back there (press it again for the start).
let cue = 0;

async function startPlaying() {
  if (clock.pos >= current.duration - 0.05) seek(0);
  cue = clock.pos;
  clock.at = performance.now();
  await engine.play({ countIn: settings.countIn && !!current.grid });
  setPlaying(true);
}

async function togglePlay() {
  if (!current) return;
  if (engine.playing) {
    clock.pos = Math.max(0, songPos());
    engine.pause();
    setPlaying(false);
    draw();
    return;
  }
  await startPlaying();
}

function step(dir) {
  const i = songs.indexOf(current?.song);
  const j = i + dir;
  if (i >= 0 && j >= 0 && j < songs.length) pickSong(songs[j], { play: engine.playing });
}

$("play").addEventListener("click", togglePlay);
$("stop").addEventListener("click", () => {
  const wasPlaying = engine.playing;
  engine.pause();
  setPlaying(false);
  seek(wasPlaying ? cue : 0);
  cue = 0;
});
$("prev").addEventListener("click", () => step(-1));
$("next").addEventListener("click", () => step(1));

engine.on("pos", (t) => {
  clock.pos = t;
  clock.at = performance.now();
  if (!engine.playing) draw();
});
engine.on("ended", () => {
  setPlaying(false);
  const next = current && settings.autoNext ? nextSong(current.song, true) : null;
  if (next) pickSong(next, { play: true });
  else draw();
});

// A song's tempo map. The metronome plays inside "sections", each with its
// own tempo and beat 1 (most songs have one covering the whole song; a song
// that slows down and gets counted back in has two, with a free gap between).
// bpm counts clicks per minute on the beat unit (in 6/8, eighth notes).
// Bars are numbered straight through, skipping the free gaps.
function tempoMap(song) {
  const per = song.beatsPerBar || 4;
  const list = song.sections?.length
    ? song.sections
    : [{ from: Math.min(0, song.bar1 ?? song.firstDownbeat), to: Infinity, bpm: song.bpm, firstDownbeat: song.firstDownbeat }];
  const sections = list.map((x, i) => {
    const beat = 60 / x.bpm;
    // Bar 1 of the first section is where the band starts (a pickup can come
    // before it); later sections start on the band's first downbeat back.
    const first = i === 0 ? (song.bar1 ?? x.firstDownbeat) : x.firstDownbeat;
    return { ...x, beat, bar: beat * per, first };
  });
  const bars = [];
  for (const sec of sections) {
    const end = Math.min(sec.to, 24 * 3600);
    for (let t = sec.first; t < end - 1e-6; t += sec.bar) bars.push({ t, n: bars.length + 1, sec });
  }
  return { bpm: song.bpm, beatsPerBar: per, beatUnit: song.beatUnit || 4, firstDownbeat: song.firstDownbeat, sections, bars };
}

const sectionAt = (g, t) => g.sections.find((x) => t >= x.from && t < x.to) || null;

// The bar playing at t, or null in a free gap or before bar 1.
function barAt(g, t) {
  let lo = 0;
  let hi = g.bars.length - 1;
  if (hi < 0 || t < g.bars[0].t - 1e-6) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (g.bars[mid].t <= t + 1e-6) lo = mid;
    else hi = mid - 1;
  }
  const b = g.bars[lo];
  return t < Math.min(b.t + b.sec.bar, b.sec.to) ? b : null;
}

function jump(dir) {
  if (!current) return;
  const pos = songPos();
  let t;
  if (current.grid) {
    const bars = current.grid.bars;
    // The last bar that starts at or before here (wherever that is).
    let i = -1;
    while (i + 1 < bars.length && bars[i + 1].t <= pos + 1e-6) i++;
    if (dir < 0) {
      if (i < 0) t = 0;
      else t = pos - bars[i].t > bars[i].sec.beat * 0.5 ? bars[i].t : i > 0 ? bars[i - 1].t : 0;
    } else {
      t = i + 1 < bars.length ? bars[i + 1].t : current.duration;
    }
  } else {
    t = pos + dir * 5;
  }
  seek(Math.max(0, t));
}

function seek(t) {
  if (!current) return;
  clock.pos = Math.max(0, Math.min(t, current.duration));
  clock.at = performance.now();
  engine.seek(clock.pos);
  draw();
}

$("back").addEventListener("click", () => jump(-1));
$("fwd").addEventListener("click", () => jump(1));

document.addEventListener("keydown", (e) => {
  if (!current || e.target.closest("input, textarea")) return;
  if (e.code === "Space") {
    if (e.target.closest("button")) return; // the focused button's own job
    e.preventDefault();
    togglePlay();
  } else if (e.code === "ArrowLeft") jump(-1);
  else if (e.code === "ArrowRight") jump(1);
});

// ---------- drawing: LCD, metronome, arrange view ----------

function loop() {
  if (!engine.playing) return;
  draw();
  requestAnimationFrame(loop);
}

function draw() {
  drawLcd();
  drawMetronome();
  drawLanes();
}

function drawLcd() {
  if (!current) {
    $("time").textContent = "0:00";
    $("total").textContent = "";
    $("bar").textContent = "Bar –";
    showReadouts();
    return;
  }
  const pos = Math.max(0, heardPos());
  $("time").textContent = fmt(pos);
  $("total").textContent = current.song.file ? `/ ${fmtLength(current.duration)}` : "";
  if (current.grid) {
    const g = current.grid;
    const b = barAt(g, pos);
    if (b) {
      $("bar").textContent = `Bar ${b.n}.${Math.floor((pos - b.t + 1e-6) / b.sec.beat) + 1}`;
    } else {
      // Before a section's first bar (a pickup or a count-in) shows that bar.
      const next = g.bars.find((x) => x.t > pos);
      const sec = sectionAt(g, pos);
      $("bar").textContent = next && (sec === next.sec || pos < g.bars[0].t) ? `Bar ${next.n}` : "Free time";
    }
  } else {
    $("bar").textContent = "Free time";
  }
}

function drawMetronome() {
  let angle = 0;
  const sec = engine.playing && current?.grid && clickOn() ? sectionAt(current.grid, heardPos()) : null;
  if (sec) {
    // At the end of its swing on every beat, like the real thing. In 6/8 it
    // swings on the felt beat (every 3 clicks), not every eighth note.
    const swing = current.grid.beatsPerBar === 6 && current.grid.beatUnit === 8 ? sec.beat * 3 : sec.beat;
    angle = 28 * Math.cos((Math.PI * (heardPos() - sec.firstDownbeat)) / swing);
  }
  $("pendulum").style.transform = `rotate(${angle.toFixed(2)}deg)`;
}

const RULER = 22;
const MIX = 86;
const CLICK = 34;

function drawLanes() {
  const c = $("lanes");
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (!w) return;
  if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr);
  if (c.height !== Math.round(h * dpr)) c.height = Math.round(h * dpr);
  const g = c.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  g.fillStyle = "#101015";
  g.fillRect(0, 0, w, RULER);
  g.fillStyle = "#1a1a21";
  g.fillRect(0, RULER, w, MIX);
  g.fillStyle = "#15151b";
  g.fillRect(0, RULER + MIX, w, CLICK);
  g.fillStyle = "#0b0b0f";
  g.fillRect(0, RULER - 1, w, 1);
  g.fillRect(0, RULER + MIX - 1, w, 1);
  g.font = "12px 'Barlow Semi Condensed', sans-serif";

  if (!current) {
    g.fillStyle = "#6c6c7c";
    g.font = "14px 'Barlow Semi Condensed', sans-serif";
    g.fillText($("loading").hidden ? "Pick a song from the set list" : "Loading…", 10, RULER + MIX / 2 + 4);
    return;
  }

  const d = current.duration;
  const X = (t) => (t / d) * w;
  const ph = X(Math.max(0, heardPos()));
  const on = clickOn();

  if (current.grid) {
    const tm = current.grid;
    const pxBar = X(tm.sections[0].bar);
    const every = [1, 2, 4, 8, 16, 32, 64].find((k) => k * pxBar >= 26) || 128;
    // Bar lines and ruler, numbered from bar 1.
    for (const b of tm.bars) {
      if (b.t > d) break;
      const x = Math.round(X(b.t)) + 0.5;
      const major = (b.n - 1) % every === 0;
      g.fillStyle = major ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.06)";
      if (pxBar > 3 || major) g.fillRect(x, RULER, 1, MIX + CLICK);
      g.fillStyle = "#8b8b9c";
      g.fillRect(x, major ? RULER - 8 : RULER - 4, 1, major ? 8 : 4);
      if (major && x < w - 18) g.fillText(String(b.n), x + 3, 11);
    }
    // Metronome lane: a tick per beat where it plays, taller and pink on the 1.
    const per = tm.beatsPerBar;
    for (const sec of tm.sections) {
      const to = Math.min(sec.to, d);
      let lastX = -Infinity;
      for (let k = Math.ceil((Math.max(0, sec.from) - sec.firstDownbeat) / sec.beat); ; k++) {
        const t = sec.firstDownbeat + k * sec.beat;
        if (t >= to) break;
        const one = ((k % per) + per) % per === 0;
        if (!one && X(sec.beat) < 4) continue;
        // Zoomed out, keep a gap between ticks rather than a solid block.
        if (X(t) - lastX < 4) continue;
        lastX = X(t);
        g.fillStyle = one ? (on ? "#fac2c2" : "#8a6a6e") : on ? "#7a7a8a" : "#45454f";
        const th = one ? CLICK - 12 : (CLICK - 12) / 2;
        g.fillRect(Math.round(X(t)), RULER + MIX + (CLICK - th) / 2, 1, th);
      }
    }
    // Free gaps between sections.
    g.fillStyle = "#6c6c7c";
    tm.sections.forEach((sec, i) => {
      const next = tm.sections[i + 1];
      const a = X(sec.to);
      const b = X(next ? next.from : d);
      if (b - a > 40) g.fillText("free", a + 6, RULER + MIX + CLICK / 2 + 4);
    });
  } else {
    for (let t = 0; t < d; t += 30) {
      const x = Math.round(X(t)) + 0.5;
      g.fillStyle = "#8b8b9c";
      g.fillRect(x, RULER - 6, 1, 6);
      if (t % 60 === 0 && x < w - 24) g.fillText(fmt(t), x + 3, 11);
    }
    g.fillStyle = "#6c6c7c";
    g.fillText("free", 8, RULER + MIX + CLICK / 2 + 4);
  }

  if (current.peaks) {
    // The recording as one clip on the mix lane.
    const top = RULER + 6;
    const ch = MIX - 12;
    const mid = top + ch / 2;
    g.fillStyle = "rgba(250,194,194,0.1)";
    g.fillRect(0, top, w, ch);
    g.fillStyle = "rgba(250,194,194,0.55)";
    g.fillRect(0, top, w, 2);
    const p = current.peaks;
    for (let x = 0; x < w; x++) {
      const a = p[Math.min(p.length - 1, Math.floor((x / w) * p.length))];
      const bh = Math.max(0.5, a * (ch / 2 - 3));
      g.fillStyle = x < ph ? "#fac2c2" : "rgba(250,194,194,0.42)";
      g.fillRect(x, mid - bh, 1, bh * 2);
    }
  } else {
    g.fillStyle = "#6c6c7c";
    g.font = "14px 'Barlow Semi Condensed', sans-serif";
    g.fillText("No recording yet: metronome only", 10, RULER + MIX / 2 + 4);
  }

  // Playhead
  const px = Math.min(w - 1, Math.round(ph));
  g.fillStyle = "#ffffff";
  g.fillRect(px, 0, 1, h);
  g.beginPath();
  g.moveTo(px - 5, 0);
  g.lineTo(px + 6, 0);
  g.lineTo(px + 0.5, 7);
  g.fill();
}

// Scrub: tap or drag anywhere on the timeline.
function laneSeek(e) {
  const r = $("lanes").getBoundingClientRect();
  let t = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * current.duration;
  const b = current.grid && barAt(current.grid, t);
  // Land on the start of the bar, so a count-in lines up.
  if (b) t = Math.max(0, b.t);
  seek(t);
}
$("lanes").addEventListener("pointerdown", (e) => {
  if (!current) return;
  $("lanes").setPointerCapture(e.pointerId);
  laneSeek(e);
});
$("lanes").addEventListener("pointermove", (e) => {
  if (current && $("lanes").hasPointerCapture(e.pointerId)) laneSeek(e);
});
window.addEventListener("resize", () => draw());

boot();
