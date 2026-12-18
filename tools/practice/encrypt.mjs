// Lock the practice songs with the band password.
//
//   node tools/practice/encrypt.mjs [--new-password] [srcDir] [outDir]
//
// srcDir (default practice-src) holds songs.json and audio/*. outDir (default
// practice/data) gets key.json, songs.bin and one opaque <hex>.bin per audio
// file. The password is read from the terminal (not echoed) or from piped
// stdin; it is never written anywhere.
//
// Same password as last time: audio files that haven't changed keep their
// existing .bin, so nudging songs.json only rewrites songs.bin and the git
// history doesn't grow by the whole set. Changing the password needs
// --new-password, and re-locks everything.
//
// Format: PBKDF2-SHA256 (600,000 iterations, 16-byte salt) -> AES-GCM 256.
// Each .bin is iv(12 bytes) || ciphertext. key.json holds the salt, iteration
// count and an encrypted check value, so the page can say "wrong password".

import { webcrypto as crypto, createHash } from "node:crypto";
import { readFile, writeFile, readdir, rm, mkdir } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";

const ITERATIONS = 600_000;
const CHECK = "sunlark";

async function readPassword() {
  if (!process.stdin.isTTY) {
    let data = "";
    for await (const chunk of process.stdin) data += chunk;
    return data.replace(/\r?\n$/, "");
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const ask = (q) =>
    new Promise((resolve) => {
      process.stdout.write(q);
      rl._writeToOutput = () => {}; // don't echo what's typed
      rl.question("", (a) => {
        process.stdout.write("\n");
        resolve(a);
      });
    });
  const a = await ask("Practice password: ");
  const b = await ask("Again: ");
  rl.close();
  if (a !== b) throw new Error("Passwords didn't match.");
  return a;
}

export async function deriveKey(password, salt, iterations = ITERATIONS) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

export async function encrypt(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

export async function decrypt(key, bytes) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, key, bytes.slice(12)));
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

const b64 = (u8) => Buffer.from(u8).toString("base64");
const hex = (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString("hex");

async function main() {
  const args = process.argv.slice(2);
  const newPassword = args.includes("--new-password");
  const [srcArg, outArg] = args.filter((a) => !a.startsWith("--"));
  const srcDir = path.resolve(srcArg || "practice-src");
  const outDir = path.resolve(outArg || "practice/data");
  const songs = JSON.parse(await readFile(path.join(srcDir, "songs.json"), "utf8"));

  const password = await readPassword();
  if (password.length < 6) throw new Error("Use a password of at least 6 characters.");

  // Same password as the current lock: reuse its key, and any audio file that
  // hasn't changed (songs.bin records each source file's sha256). A different
  // password only goes through with --new-password, so a typo can't silently
  // re-lock the band out.
  const oldKeyInfo = await readJson(path.join(outDir, "key.json"));
  let salt = crypto.getRandomValues(new Uint8Array(16));
  let key = null;
  let previous = [];
  if (oldKeyInfo) {
    const oldSalt = new Uint8Array(Buffer.from(oldKeyInfo.salt, "base64"));
    const oldKey = await deriveKey(password, oldSalt, oldKeyInfo.iterations);
    try {
      await decrypt(oldKey, new Uint8Array(Buffer.from(oldKeyInfo.check, "base64")));
      if (oldKeyInfo.iterations === ITERATIONS) [salt, key] = [oldSalt, oldKey];
      previous = JSON.parse(new TextDecoder().decode(await decrypt(oldKey, await readFile(path.join(outDir, "songs.bin")))));
    } catch {
      if (!newPassword) throw new Error("That isn't the current practice password. To change it, run again with --new-password.");
      console.log("New password: re-locking every song.");
    }
  }
  if (!key) key = await deriveKey(password, salt);
  const existing = new Map(key ? previous.filter((p) => p.sha256 && p.file).map((p) => [p.sha256, p.file]) : []);

  await mkdir(outDir, { recursive: true });
  const keep = new Set();
  const locked = [];
  for (const song of songs) {
    const entry = { ...song };
    if (song.file) {
      const bytes = await readFile(path.join(srcDir, "audio", song.file));
      const sha = createHash("sha256").update(bytes).digest("hex");
      let name = existing.get(sha);
      try {
        if (name) await readFile(path.join(outDir, name));
      } catch {
        name = undefined;
      }
      if (name) {
        console.log(`  ${song.title}  =  ${name} (unchanged)`);
      } else {
        name = `${hex(8)}.bin`;
        await writeFile(path.join(outDir, name), await encrypt(key, bytes));
        console.log(`  ${song.title}  ->  ${name}`);
      }
      keep.add(name);
      entry.file = name;
      entry.size = bytes.length;
      entry.sha256 = sha;
    }
    locked.push(entry);
  }
  for (const f of await readdir(outDir)) if (f.endsWith(".bin") && f !== "songs.bin" && !keep.has(f)) await rm(path.join(outDir, f));
  await writeFile(path.join(outDir, "songs.bin"), await encrypt(key, new TextEncoder().encode(JSON.stringify(locked))));
  const check = await encrypt(key, new TextEncoder().encode(CHECK));
  await writeFile(
    path.join(outDir, "key.json"),
    JSON.stringify({ v: 1, kdf: "PBKDF2-SHA256", iterations: ITERATIONS, salt: b64(salt), check: b64(check) }, null, 2) + "\n",
  );
  console.log(`Locked ${locked.length} songs into ${path.relative(process.cwd(), outDir) || "."}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
