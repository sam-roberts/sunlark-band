// Browser tests for the static site. Run from this folder with: npm test
const { defineConfig } = require("@playwright/test");

const port = 4174;

module.exports = defineConfig({
  testDir: ".",
  testMatch: "*.spec.js",
  reporter: "list",
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    // Serves the site folder (one level up) exactly as Netlify would: plain files, no build.
    command: `python3 -m http.server ${port} --bind 127.0.0.1 --directory ..`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    stderr: "ignore", // python's per-request log lines

  },
});
