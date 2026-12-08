// Full-page screenshots of the site at phone and desktop widths.
//
//   npm run screenshots                       -> screenshots/<label>-{desktop,mobile}.png
//   npm run screenshots -- after 2026-12-20   -> pretends "now" is midnight that day, Sydney time
//
// Starts its own local server on 127.0.0.1:4173, so nothing else needs to be running.
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
// SITE_ROOT lets you screenshot another copy of the site, e.g. an old version for comparison.
const siteRoot = process.env.SITE_ROOT || path.resolve(here, "..");
const outDir = path.join(here, "screenshots");
const [label = "current", date] = process.argv.slice(2);
const port = 4173;

const server = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", siteRoot], {
  stdio: "ignore",
});

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("local server did not start");
}

try {
  await waitForServer();
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  const sizes = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
  for (const [name, viewport] of Object.entries(sizes)) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    if (date) await page.clock.setFixedTime(new Date(`${date}T00:00:00+11:00`));
    // Don't send local test visits to the real analytics.
    await page.route(/cloudflareinsights\.com/, (route) => route.abort());
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
    const file = path.join(outDir, `${label}-${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log(file);
    await page.close();
  }
  await browser.close();
} finally {
  server.kill();
}
