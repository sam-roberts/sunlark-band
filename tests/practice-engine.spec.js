// Practice player audio engine (practice/worklet.js), rendered offline.
// The worklet's test switch puts music on the left channel and the click on
// the right, so we can measure how far apart they land.
const { test, expect } = require("@playwright/test");

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await page.goto("/robots.txt");
});

// Renders a synthetic 120 bpm "song" (a 1 ms tick on every beat, first downbeat
// at 0.25 s) through the worklet. `steps` are [renderTimeSeconds, messages[]]
// sent while the render is paused at that time. Returns per-channel onsets
// (seconds of output) and, for each click, the music's energy centre near it.
async function render(page, { seconds, steps, grid }) {
  return page.evaluate(
    async ({ seconds, steps, grid }) => {
      const sr = 48000;
      const ctx = new OfflineAudioContext(2, Math.round(sr * seconds), sr);
      await ctx.audioWorklet.addModule("/practice/worklet.js");
      const node = new AudioWorkletNode(ctx, "practice-processor", { outputChannelCount: [2] });
      node.connect(ctx.destination);

      const song = new Float32Array(sr * 40);
      for (let t = 0.25; t < 40; t += 0.5) {
        const s = Math.round(t * sr);
        for (let i = 0; i < 48; i++) song[s + i] = (i % 2 ? -1 : 1) * Math.exp(-i / 10);
      }
      grid = grid || { bpm: 120, beatsPerBar: 4, beatUnit: 4, firstDownbeat: 0.25 };
      const first = [
        { type: "load", stems: [[song]] },
        { type: "grid", grid },
        { type: "debug", split: true },
      ];
      const wait = () => new Promise((r) => setTimeout(r, 100));
      for (const [at, msgs] of steps) {
        const all = at === 0 ? first.concat(msgs) : msgs;
        ctx.suspend(at).then(async () => {
          all.forEach((m) => node.port.postMessage(m));
          await wait();
          ctx.resume();
        });
      }
      const buf = await ctx.startRendering();
      const L = buf.getChannelData(0);
      const R = buf.getChannelData(1);

      const onsets = (x, thr) => {
        // A new onset: above the threshold after 30 ms below it.
        const out = [];
        let lastLoud = -Infinity;
        for (let i = 0; i < x.length; i++) {
          if (Math.abs(x[i]) <= thr) continue;
          if (i - lastLoud > sr * 0.03) out.push(i / sr);
          lastLoud = i;
        }
        return out;
      };
      const clicks = onsets(R, 0.05);
      const music = onsets(L, 0.05);
      // Music energy centre within 40 ms of each click (null if none).
      const centres = clicks.map((c) => {
        let e = 0;
        let et = 0;
        const a = Math.max(0, Math.round((c - 0.04) * sr));
        const b = Math.min(L.length, Math.round((c + 0.04) * sr));
        for (let i = a; i < b; i++) {
          e += L[i] * L[i];
          et += L[i] * L[i] * i;
        }
        return e > 1e-3 ? et / e / sr : null;
      });
      return { clicks, music, centres };
    },
    { seconds, steps, grid },
  );
}

const MS = 0.001;

for (const speed of [0.5, 0.75, 1, 1.25, 1.5]) {
  test(`click lands on the music's beat at ${speed * 100}% speed, before and after a seek`, async ({ page }) => {
    const r = await render(page, {
      seconds: 8,
      steps: [
        [0, [{ type: "params", speed, volume: 1, clickOn: true, clickGain: 1 }, { type: "seek", t: 3.1 }, { type: "play" }]],
        [4, [{ type: "seek", t: 21.37 }]],
      ],
    });
    const before = r.clicks.filter((c) => c > 0.1 && c < 3.9);
    const after = r.clicks.filter((c) => c > 4.1);
    expect(before.length).toBeGreaterThan(3);
    expect(after.length).toBeGreaterThan(3);

    // Every click has the music's beat on it. At 100% it's exact; otherwise the
    // stretcher may shift each 21 ms chunk by up to 8 ms (worklet TOL) to keep
    // the waveform smooth, so allow 12 ms.
    r.clicks.forEach((c, i) => {
      if (c < 0.1 || (c > 3.9 && c < 4.1)) return; // render start and the seek itself
      expect(r.centres[i], `music near click at ${c.toFixed(3)}s`).not.toBeNull();
      expect(Math.abs(r.centres[i] - c), `click at ${c.toFixed(3)}s`).toBeLessThan((speed === 1 ? 1 : 12) * MS);
    });

    // And the clicks are evenly spaced at the slowed/sped-up beat.
    for (const run of [before, after]) {
      for (let i = 1; i < run.length; i++) expect(Math.abs(run[i] - run[i - 1] - 0.5 / speed)).toBeLessThan(0.2 * MS);
    }
  });
}

test("click off: no clicks, music still plays", async ({ page }) => {
  const r = await render(page, {
    seconds: 3,
    steps: [[0, [{ type: "params", speed: 0.8, volume: 1, clickOn: false }, { type: "play" }]]],
  });
  expect(r.clicks).toEqual([]);
  expect(r.music.length).toBeGreaterThan(3);
});

test("count-in: one bar of clicks, then the music comes in on the next beat", async ({ page }) => {
  const speed = 0.8;
  const r = await render(page, {
    seconds: 5,
    // 10.25 s is a downbeat (0.25 + 20 beats).
    steps: [[0, [{ type: "params", speed, volume: 1, clickOn: false }, { type: "seek", t: 10.25 }, { type: "play", countIn: true }]]],
  });
  expect(r.clicks.length).toBe(4);
  const beat = 0.5 / speed;
  for (let i = 1; i < 4; i++) expect(Math.abs(r.clicks[i] - r.clicks[i - 1] - beat)).toBeLessThan(0.2 * MS);
  // First music beat is where a fifth click would be.
  expect(Math.abs(r.music[0] - (r.clicks[3] + beat))).toBeLessThan(12 * MS);
});

test("pausing freezes song time; play resumes from the same beat", async ({ page }) => {
  const r = await render(page, {
    seconds: 6,
    steps: [
      [0, [{ type: "params", speed: 1, volume: 1, clickOn: true, clickGain: 1 }, { type: "play" }]],
      [1.6, [{ type: "pause" }]],
      [3.0, [{ type: "play" }]],
    ],
  });
  // Clicks keep landing on music after the pause.
  r.clicks.forEach((c, i) => {
    if (c > 3.0) expect(Math.abs(r.centres[i] - c)).toBeLessThan(1 * MS);
  });
  // Nothing during the pause.
  expect(r.clicks.filter((c) => c > 1.65 && c < 3.0)).toEqual([]);
  // The first click after resuming is the beat after the last one before pausing
  // (song time 1.75 s), i.e. the pause cost no song time.
  const lastBefore = Math.max(...r.clicks.filter((c) => c < 1.65));
  const firstAfter = Math.min(...r.clicks.filter((c) => c > 3.0));
  expect(Math.abs(firstAfter - 3.0 - (lastBefore + 0.5 - 1.6))).toBeLessThan(15 * MS);
});

test("sections: the metronome only plays inside them, each on its own grid", async ({ page }) => {
  // 0-2 s on the song's grid, free 2-3 s, then a grid shifted by a quarter beat.
  const grid = {
    beatsPerBar: 4,
    beatUnit: 4,
    sections: [
      { from: 0, to: 2, bpm: 120, firstDownbeat: 0.25 },
      { from: 3, to: 99, bpm: 120, firstDownbeat: 3.125 },
    ],
  };
  const r = await render(page, {
    seconds: 5,
    grid,
    steps: [[0, [{ type: "params", speed: 1, volume: 1, clickOn: true, clickGain: 1 }, { type: "play" }]]],
  });
  const near = (want) => r.clicks.some((c) => Math.abs(c - want) < 1 * MS);
  [0.25, 0.75, 1.25, 1.75, 3.125, 3.625, 4.125, 4.625].forEach((t) => expect(near(t), `click at ${t}`).toBe(true));
  expect(r.clicks.filter((c) => c > 2 && c < 3)).toEqual([]);
  expect(r.clicks.length).toBe(8);
});

test("6/8: bpm counts eighth notes, one click each", async ({ page }) => {
  const r = await render(page, {
    seconds: 2,
    grid: { bpm: 202, beatsPerBar: 6, beatUnit: 8, firstDownbeat: 0 },
    steps: [[0, [{ type: "params", speed: 1, volume: 0, clickOn: true, clickGain: 1 }, { type: "play" }]]],
  });
  for (let i = 1; i < r.clicks.length; i++) expect(Math.abs(r.clicks[i] - r.clicks[i - 1] - 60 / 202)).toBeLessThan(0.2 * MS);
  expect(r.clicks.length).toBe(7);
});
