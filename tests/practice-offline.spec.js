// Offline saving on /practice/ (sw.js): songs are kept on the device and the
// page opens and plays with no internet. These run against a real copy of the
// page with throwaway songs, on its own server that each test then switches off
// (a service worker bypasses Playwright's request routing, so the main page
// tests can't cover this).
const { test, expect } = require("@playwright/test");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PASSWORD, makeData } = require("./practice-fixture");

const SITE = path.join(__dirname, "..");
let root;

test.beforeAll(() => {
  const data = makeData();
  root = fs.mkdtempSync(path.join(os.tmpdir(), "practice-site-"));
  fs.cpSync(path.join(SITE, "practice"), path.join(root, "practice"), { recursive: true, filter: (f) => !f.includes(`${path.sep}data`) });
  fs.cpSync(data, path.join(root, "practice", "data"), { recursive: true });
  fs.cpSync(path.join(SITE, "fonts"), path.join(root, "fonts"), { recursive: true });
  fs.mkdirSync(path.join(root, "images"));
  fs.copyFileSync(path.join(SITE, "images", "favicon.ico"), path.join(root, "images", "favicon.ico"));
});

async function serve(port) {
  const proc = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", root], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/practice/`);
      return proc;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("test server didn't start");
}

async function unlockAt(page, url) {
  await page.goto(url);
  await page.getByLabel("Band password").fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator("#songs button")).toHaveCount(4);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
}

const songButton = (page, name) => page.locator("#songs button", { hasText: name });

test("a song that's been played works with no internet; others say they aren't saved", async ({ page, context }) => {
  const server = await serve(4175);
  try {
    await unlockAt(page, "http://127.0.0.1:4175/practice/");
    await expect(page.locator("#offline-msg")).toHaveText("Songs you play are saved on this device, so next time they play without internet.");
    // The last song with a recording, so there's no next song to fetch ahead.
    await songButton(page, "Free Song").click();
    await expect(page.getByRole("button", { name: "Play" })).toBeEnabled();
    await expect(page.locator("#offline-msg")).toHaveText("1 of 2 songs are saved on this device and play without internet.");
    await expect(songButton(page, "Free Song")).toHaveClass(/saved/);
    await expect(songButton(page, "Free Song")).toHaveAccessibleName(/saved on this device/);
    await expect(songButton(page, "Tick Song")).not.toHaveClass(/saved/);
  } finally {
    server.kill();
  }

  // No server, no network: the page, the song list and the saved song still work.
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator("#songs button")).toHaveCount(4);
  await expect(page.getByLabel("Band password")).toBeHidden();
  await expect(songButton(page, "Tick Song")).toHaveClass(/unavailable/);
  await songButton(page, "Tick Song").click();
  await expect(page.locator("#loading")).toHaveText("This song isn't saved on this device yet. Connect to the internet to load it.");

  await songButton(page, "Free Song").click();
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled();
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.locator("#time")).toHaveText("0:01", { timeout: 8000 });
});

test("playing a song also saves the next one in the set", async ({ page }) => {
  const server = await serve(4177);
  try {
    await unlockAt(page, "http://127.0.0.1:4177/practice/");
    await songButton(page, "Tick Song").click();
    await expect(songButton(page, "Free Song")).toHaveClass(/saved/);
    await expect(page.locator("#offline-msg")).toHaveText("All 2 songs are saved on this device, so they play without internet.");
  } finally {
    server.kill();
  }
});

test("Save all saves every song, and songs no longer in the list are cleared out", async ({ page, context }) => {
  const server = await serve(4176);
  try {
    await unlockAt(page, "http://127.0.0.1:4176/practice/");
    // A song file from an older song list, left over on this device.
    await page.evaluate(async () => (await caches.open("practice-audio")).put("/practice/data/0000000000000000.bin", new Response("old")));
    await page.reload();
    await expect(page.locator("#offline-msg")).toHaveText("Songs you play are saved on this device, so next time they play without internet.");
    expect(await page.evaluate(async () => (await (await caches.open("practice-audio")).keys()).length)).toBe(0);

    await page.getByRole("button", { name: "Save all for offline" }).click();
    await expect(page.locator("#offline-msg")).toHaveText("All 2 songs are saved on this device, so they play without internet.");
    await expect(page.getByRole("button", { name: "Save all for offline" })).toBeHidden();
  } finally {
    server.kill();
  }

  await context.setOffline(true);
  await page.reload();
  await songButton(page, "Free Song").click();
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled();
});

test("with a connection, a new version of the page shows up straight away", async ({ page }) => {
  const server = await serve(4178);
  const index = path.join(root, "practice", "index.html");
  const original = fs.readFileSync(index, "utf8");
  try {
    await unlockAt(page, "http://127.0.0.1:4178/practice/");
    fs.writeFileSync(index, original.replace("<title>Sunlark · Practice</title>", "<title>New version</title>"));
    await page.reload();
    await expect(page).toHaveTitle("New version");
  } finally {
    fs.writeFileSync(index, original);
    server.kill();
  }
});
