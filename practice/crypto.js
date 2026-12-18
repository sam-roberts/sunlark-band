// Unlocking: derive the AES key from the band password (same recipe as
// tools/practice/encrypt.mjs) and decrypt files. The derived key, never the
// password, is remembered on this device until someone presses Lock.

const STORE = "sunlark-practice-key";
const CHECK = "sunlark";

const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toB64 = (u8) => btoa(String.fromCharCode(...u8));

export async function loadKeyInfo(base) {
  const res = await fetch(`${base}key.json`, { cache: "no-cache" });
  if (!res.ok) throw new Error(`key.json: ${res.status}`);
  return res.json();
}

export async function deriveKey(password, info) {
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: fromB64(info.salt), iterations: info.iterations },
    raw,
    { name: "AES-GCM", length: 256 },
    true,
    ["decrypt"],
  );
}

export async function decrypt(key, buffer) {
  const bytes = new Uint8Array(buffer);
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
}

export async function checkKey(key, info) {
  try {
    const plain = await decrypt(key, fromB64(info.check));
    return new TextDecoder().decode(plain) === CHECK;
  } catch {
    return false;
  }
}

export async function saveKey(key) {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  localStorage.setItem(STORE, toB64(raw));
}

export async function loadSavedKey() {
  const s = localStorage.getItem(STORE);
  if (!s) return null;
  try {
    return await crypto.subtle.importKey("raw", fromB64(s), "AES-GCM", true, ["decrypt"]);
  } catch {
    return null;
  }
}

export function forgetKey() {
  localStorage.removeItem(STORE);
}
