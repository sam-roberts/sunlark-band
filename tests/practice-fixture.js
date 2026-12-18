// Throwaway songs locked with a test password (never the real one), shared by
// the practice page tests.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PASSWORD = "test-password";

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

function makeData() {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), "practice-src-"));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "practice-data-"));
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
  return dataDir;
}

module.exports = { PASSWORD, makeData };
