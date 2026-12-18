// The /practice/ page, against throwaway songs locked with a test password
// (never the real one). The real practice/data is swapped out via routing.
const { test, expect } = require("@playwright/test");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PASSWORD = "test-password";
let dataDir;

// A mono 16-bit WAV: a tick on every beat at `bpm`, first downbeat at 0.25 s.
function wav(seconds, bpm) {
  const sr = 22050;
  const n = sr * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let t = 0.25; t < seconds; t += 60 / bpm) {
    const s = Math.round(t * sr);
    for (let i = 0; i < 200 && s + i < n; i++) buf.writeInt16LE(Math.round(20000 * Math.sin(i / 3) * Math.exp(-i / 40)), 44 + (s + i) * 2);
  }
  return buf;
}

test.beforeAll(() => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), "practice-src-"));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "practice-data-"));
  fs.mkdirSync(path.join(src, "audio"));
  fs.writeFileSync(path.join(src, "audio", "a.wav"), wav(8, 120));
  fs.writeFileSync(path.join(src, "audio", "b.wav"), wav(6, 100));
  const songs = [
    { id: "tick", title: "Tick Song", file: "a.wav", duration: 8, bpm: 120, beatsPerBar: 4, beatUnit: 4, firstDownbeat: 0.25, bar1: 0.25 },
    { id: "free", title: "Free Song", file: "b.wav", duration: 6, bpm: null },
    { id: "six", title: "Six Eight", file: null, bpm: 202, beatsPerBar: 6, beatUnit: 8, firstDownbeat: 0, bar1: 0 },
    // Slows down after bar 2, then gets counted back in: bars at 0.25, 2.25, then 5.25, 7.25...
    {
      id: "two", title: "Two Part", file: null, bpm: 120, beatsPerBar: 4, beatUnit: 4, firstDownbeat: 0.25, bar1: 0.25,
      sections: [{ from: 0, to: 4, bpm: 120, firstDownbeat: 0.25 }, { from: 5, to: 600, bpm: 120, firstDownbeat: 5.25 }],
    },
  ];
  fs.writeFileSync(path.join(src, "songs.json"), JSON.stringify(songs));
  execFileSync("node", [path.join(__dirname, "../tools/practice/encrypt.mjs"), src, dataDir], { input: PASSWORD });
});

const thirdParty = [];
test.beforeEach(async ({ page }) => {
  thirdParty.length = 0;
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => {
    thirdParty.push(route.request().url());
    route.abort();
  });
  await page.route("**/practice/data/*", (route) => {
    const file = path.join(dataDir, path.basename(new URL(route.request().url()).pathname));
    if (!fs.existsSync(file)) return route.fulfill({ status: 404 });
    route.fulfill({ body: fs.readFileSync(file), contentType: file.endsWith(".json") ? "application/json" : "application/octet-stream" });
  });
});

async function unlock(page) {
  await page.goto("/practice/");
  await page.getByLabel("Band password").fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator("#songs button")).toHaveCount(4);
}

async function pick(page, name) {
  await page.getByRole("button", { name }).click();
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled();
}

const lcd = (page) => ({ time: page.locator("#time"), total: page.locator("#total"), bar: page.locator("#bar"), title: page.locator("#title") });

test("is kept out of search engines", async ({ page }) => {
  await page.goto("/practice/");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
});

test("a wrong password is refused, then the right one unlocks", async ({ page }) => {
  await page.goto("/practice/");
  await page.getByLabel("Band password").fill("nope-nope");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByText("That's not the password. Try again.")).toBeVisible();
  await expect(page.locator("#songs")).toBeHidden();

  await page.getByLabel("Band password").fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator("#songs button")).toHaveText([
    /1\.\s*Tick Song\s*120 bpm\s*0:08/,
    /2\.\s*Free Song\s*free\s*0:06/,
    /3\.\s*Six Eight\s*202 bpm 6\/8\s*$/,
    /4\.\s*Two Part\s*120 bpm\s*$/,
  ]);
});

test("the device stays unlocked until Lock is pressed", async ({ page }) => {
  await unlock(page);
  await page.reload();
  await expect(page.locator("#songs button")).toHaveCount(4);
  await expect(page.getByLabel("Band password")).toBeHidden();

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Lock" }).click();
  await expect(page.getByLabel("Band password")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Band password")).toBeVisible();
});

test("the password itself is never stored", async ({ page }) => {
  await unlock(page);
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  expect(stored).not.toContain(PASSWORD);
});

test("a song loads, plays, pauses and jumps by bars", async ({ page }) => {
  await unlock(page);
  await page.locator("#auto-next").uncheck();
  await pick(page, /Tick Song/);
  const d = lcd(page);
  await expect(d.title).toHaveText("1. Tick Song");
  await expect(d.time).toHaveText("0:00");
  await expect(d.total).toHaveText("/ 0:08");
  await expect(d.bar).toHaveText("Bar 1");

  await page.getByRole("button", { name: "Play" }).click();
  await expect(d.time).toHaveText("0:02", { timeout: 8000 });
  await expect(d.bar).toHaveText(/Bar 1\.[34]|Bar 2\.[12]/);
  await page.getByRole("button", { name: "Pause" }).click();
  const paused = await d.time.textContent();
  await page.waitForTimeout(600);
  await expect(d.time).toHaveText(paused);

  // Bars are 2 s at 120 bpm with bar 1 at 0.25 s: from the very start the
  // first jump lands on bar 1 itself.
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(d.time).toHaveText("0:00");
  await page.getByRole("button", { name: "Forward a bar" }).click();
  await page.getByRole("button", { name: "Forward a bar" }).click();
  await expect(d.bar).toHaveText("Bar 2.1");
  await page.getByRole("button", { name: "Forward a bar" }).click();
  await expect(d.bar).toHaveText("Bar 3.1");
  await page.getByRole("button", { name: "Back a bar" }).click();
  await expect(d.bar).toHaveText("Bar 2.1");
});

test("speed is one setting for every song, with the tempo shown", async ({ page }) => {
  await unlock(page);
  await pick(page, /Tick Song/);
  await expect(page.locator("#speed-out")).toHaveText("1× · 120 bpm");
  await page.locator("#speed").fill("75");
  await expect(page.locator("#speed-out")).toHaveText("0.75× · 90 bpm");
  await expect(page.locator("#tempo")).toHaveText("90 bpm 0.75× speed");

  await pick(page, /Free Song/);
  await expect(page.locator("#speed-out")).toHaveText("0.75×");
  await page.reload();
  await pick(page, /Tick Song/);
  await expect(page.locator("#speed-out")).toHaveText("0.75× · 90 bpm");

  await page.locator("#speed").fill("150");
  await expect(page.locator("#speed-out")).toHaveText("1.5× · 180 bpm");
  await page.getByRole("button", { name: "Back to 1×" }).click();
  await expect(page.locator("#speed-out")).toHaveText("1× · 120 bpm");
});

test("the speed scale is marked at 0.5x to 1.5x", async ({ page }) => {
  await unlock(page);
  await expect(page.locator(".notches span")).toHaveText(["0.5×", "0.75×", "1×", "1.25×", "1.5×"]);
  await expect(page.locator("#speed")).toHaveAttribute("min", "50");
  await expect(page.locator("#speed")).toHaveAttribute("max", "150");
});

test("a song played free has no metronome controls", async ({ page }) => {
  await unlock(page);
  await pick(page, /Free Song/);
  await expect(page.locator("#click")).toBeDisabled();
  await expect(page.getByLabel("Count in one bar")).toBeDisabled();
  await expect(lcd(page).bar).toHaveText("Free time");
  await expect(page.getByRole("button", { name: "Forward 5 seconds" })).toBeVisible();
});

test("first visit: metronome on, both volumes 80%", async ({ page }) => {
  await unlock(page);
  await pick(page, /Tick Song/);
  const metronome = page.getByRole("button", { name: "Metronome", exact: true });
  await expect(metronome).toHaveAttribute("aria-pressed", "true");
  await expect(metronome).toHaveText("On");
  await expect(page.locator("#click-led")).toHaveClass(/on/);
  await expect(page.locator("#volume")).toHaveValue("80");
  await expect(page.locator("#click-vol")).toHaveValue("80");
  await expect(page.locator("#volume-out")).toHaveText("80%");
  await expect(page.locator("#click-vol-out")).toHaveText("80%");
});

test("metronome toggle, volumes and count-in are remembered", async ({ page }) => {
  await unlock(page);
  await pick(page, /Tick Song/);
  const metronome = page.getByRole("button", { name: "Metronome", exact: true });
  await metronome.click();
  await expect(metronome).toHaveAttribute("aria-pressed", "false");
  await expect(metronome).toHaveText("Off");
  await expect(page.locator("#click-led")).not.toHaveClass(/on/);
  await page.locator("#volume").fill("55");
  await page.getByLabel("Count in one bar").check();
  await page.reload();
  await pick(page, /Tick Song/);
  // The device's own choices win over the first-visit defaults.
  await expect(metronome).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#volume")).toHaveValue("55");
  await expect(page.getByLabel("Count in one bar")).toBeChecked();
});

test("the metronome swings while it plays, and rests otherwise", async ({ page }) => {
  await unlock(page);
  await pick(page, /Tick Song/);
  const angle = () => page.locator("#pendulum").evaluate((el) => parseFloat(el.style.transform.replace("rotate(", "")) || 0);
  expect(await angle()).toBe(0);
  await page.getByRole("button", { name: "Play" }).click();
  const seen = new Set();
  for (let i = 0; i < 12; i++) {
    seen.add(Math.sign(Math.round(await angle())));
    await page.waitForTimeout(90);
  }
  expect(seen.has(1) && seen.has(-1)).toBe(true);
  await page.getByRole("button", { name: "Pause" }).click();
  await expect.poll(angle).toBe(0);
});

test("a metronome-only song says so and always plays the metronome", async ({ page }) => {
  await unlock(page);
  await pick(page, /Six Eight/);
  await expect(lcd(page).title).toContainText("no recording yet, metronome only");
  await expect(page.locator("#click")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#click")).toBeDisabled();
  await page.getByRole("button", { name: "Play" }).click();
  await expect(lcd(page).bar).toHaveText(/Bar [2-9]/, { timeout: 8000 });
});

test("at the end of a song the next one plays by itself (and not when turned off)", async ({ page }) => {
  await unlock(page);
  await expect(page.getByLabel("Auto play next song at end")).toBeChecked();
  await pick(page, /Tick Song/);
  // Jump near the end (last bar starts at 6.25 s).
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Forward a bar" }).click();
  await page.getByRole("button", { name: "Play" }).click();
  await expect(lcd(page).title).toHaveText("2. Free Song", { timeout: 8000 });
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  // The last playable song stops at its end rather than running into a click-only one.
  await page.getByRole("button", { name: "Forward 5 seconds" }).click();
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 8000 });
  await expect(lcd(page).title).toHaveText("2. Free Song");

  await page.getByLabel("Auto play next song at end").uncheck();
  await page.getByRole("button", { name: "Previous song" }).click();
  await expect(lcd(page).title).toHaveText("1. Tick Song");
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled();
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Forward a bar" }).click();
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 8000 });
  await expect(lcd(page).title).toHaveText("1. Tick Song");
});

test("previous and next song buttons move through the set list", async ({ page }) => {
  await unlock(page);
  await pick(page, /Tick Song/);
  await expect(page.getByRole("button", { name: "Previous song" })).toBeDisabled();
  await page.getByRole("button", { name: "Next song" }).click();
  await expect(lcd(page).title).toHaveText("2. Free Song");
  await expect(page.locator('#songs [aria-current="true"]')).toHaveText(/Free Song/);
  await page.getByRole("button", { name: "Next song" }).click();
  await expect(lcd(page).title).toContainText("3. Six Eight");
  await page.getByRole("button", { name: "Next song" }).click();
  await expect(lcd(page).title).toContainText("4. Two Part");
  await expect(page.getByRole("button", { name: "Next song" })).toBeDisabled();
});

test("tapping the timeline jumps to the start of that bar", async ({ page }) => {
  await unlock(page);
  await pick(page, /Tick Song/);
  const box = await page.locator("#lanes").boundingBox();
  // 5.5 s into an 8 s song is in bar 3 (4.25-6.25 s).
  await page.mouse.click(box.x + box.width * (5.5 / 8), box.y + box.height / 2);
  await expect(lcd(page).bar).toHaveText("Bar 3.1");
  await expect(lcd(page).time).toHaveText("0:04");
});

test("switching songs mid-load only ever loads the last one", async ({ page }) => {
  await unlock(page);
  await page.getByRole("button", { name: /Tick Song/ }).click();
  await page.getByRole("button", { name: /Free Song/ }).click();
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled();
  await expect(lcd(page).title).toHaveText("2. Free Song");
  await expect(lcd(page).total).toHaveText("/ 0:06");
  await expect(page.locator('#songs [aria-current="true"]')).toHaveText(/Free Song/);
});

test("makes no third-party requests", async ({ page }) => {
  await unlock(page);
  await pick(page, /Tick Song/);
  expect(thirdParty).toEqual([]);
});

test("on a plain-http address it says why instead of hanging", async ({ page }) => {
  // 127.0.0.1 counts as secure, so pretend it doesn't.
  await page.addInitScript(() => Object.defineProperty(window, "isSecureContext", { value: false }));
  await page.goto("/practice/");
  await expect(page.getByText("This page only works over a secure (https://) connection.", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Band password")).toBeHidden();
});

test("a song that leaves the click partway: bars skip the free part", async ({ page }) => {
  await unlock(page);
  await pick(page, /Two Part/);
  const d = lcd(page);
  const fwd = page.getByRole("button", { name: "Forward a bar" });
  await fwd.click();
  await expect(d.bar).toHaveText("Bar 1.1");
  await fwd.click();
  await expect(d.bar).toHaveText("Bar 2.1");
  // Bar 2 ends at 4.25 but the click stops at 4 s; the next bar is 5.25.
  await fwd.click();
  await expect(d.bar).toHaveText("Bar 3.1");
  await expect(d.time).toHaveText("0:05");
  await page.getByRole("button", { name: "Back a bar" }).click();
  await page.getByRole("button", { name: "Back a bar" }).click();
  await expect(d.bar).toHaveText("Bar 1.1");
});

test("stop goes back to where play was pressed, then to the start", async ({ page }) => {
  await unlock(page);
  await pick(page, /Tick Song/);
  const d = lcd(page);
  await page.getByRole("button", { name: "Forward a bar" }).click();
  await page.getByRole("button", { name: "Forward a bar" }).click();
  await expect(d.bar).toHaveText("Bar 2.1");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(d.bar).toHaveText("Bar 2.3", { timeout: 5000 });
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(d.bar).toHaveText("Bar 2.1");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(d.time).toHaveText("0:00");
});

test("tapping the song that's playing doesn't restart it; a reload comes back to it", async ({ page }) => {
  await unlock(page);
  await pick(page, /Tick Song/);
  await page.getByRole("button", { name: "Play" }).click();
  await expect(lcd(page).time).toHaveText("0:01", { timeout: 5000 });
  await page.getByRole("button", { name: /Tick Song/ }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(lcd(page).time).toHaveText("0:02", { timeout: 5000 });
  await page.reload();
  await expect(lcd(page).title).toHaveText("1. Tick Song");
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled();
});

test("Lock asks first", async ({ page }) => {
  await unlock(page);
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "Lock" }).click();
  await expect(page.locator("#songs")).toBeVisible();
});

test("the login carries a fixed username so password managers will save it", async ({ page }) => {
  await page.goto("/practice/");
  const user = page.locator("#username");
  await expect(user).toBeHidden();
  await expect(user).toHaveAttribute("autocomplete", "username");
  await expect(user).toHaveValue("Sunlark band");
  await expect(page.locator("#password")).toHaveAttribute("autocomplete", "current-password");
  // Same form, so managers pair them; unlocking still works and stores no password.
  await expect(page.locator("#unlock #username")).toHaveCount(1);
  await unlock(page);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).not.toContain(PASSWORD);
});
