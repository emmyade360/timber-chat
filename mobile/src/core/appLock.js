// The optional 4-digit app lock: the parts with no phone APIs, so Node can test them.
//
// The PIN itself is never stored, only a salted PBKDF2-SHA256 hash. On the phone
// that hash lives in the Android keystore (SecureStore), and the real protection
// is the growing wait after wrong guesses, which is stored with it so closing the
// app doesn't reset it.
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesEqual, bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from "../crypto/bytes.ts";

export const PIN_LENGTH = 4;
const ITERATIONS = 10000;

/** How long the app may sit in the background before it asks for the PIN. */
export const AUTO_LOCK = [
  { ms: 0, label: "Immediately" },
  { ms: 60 * 1000, label: "After 1 minute" },
  { ms: 30 * 60 * 1000, label: "After 30 minutes" },
];
export const DEFAULT_AUTO_LOCK_MS = 60 * 1000;

export const isPin = (pin) => typeof pin === "string" && pin.length === PIN_LENGTH && /^\d+$/.test(pin);

function derive(pin, salt) {
  return pbkdf2(sha256, utf8ToBytes(pin), salt, { c: ITERATIONS, dkLen: 32 });
}

/** A new lock record for this PIN, with the default settings. */
export function createLock(pin, { autoLockMs = DEFAULT_AUTO_LOCK_MS, hideInRecents = true } = {}) {
  if (!isPin(pin)) throw new Error("The PIN must be 4 digits.");
  const salt = randomBytes(16);
  return { v: 1, salt: bytesToHex(salt), hash: bytesToHex(derive(pin, salt)), autoLockMs, hideInRecents, failures: 0, waitUntil: 0 };
}

export function pinMatches(lock, pin) {
  if (!lock || !isPin(pin)) return false;
  return bytesEqual(derive(pin, hexToBytes(lock.salt)), hexToBytes(lock.hash));
}

/** The wait after this many wrong PINs in a row: none for the first four. */
export function waitAfter(failures) {
  if (failures < 5) return 0;
  if (failures === 5) return 30 * 1000;
  if (failures === 6) return 60 * 1000;
  if (failures === 7) return 5 * 60 * 1000;
  return 15 * 60 * 1000;
}

/**
 * Tries a PIN. Returns the updated record and the outcome:
 * { ok: true } | { ok: false, waitMs } (waitMs > 0 while a guess isn't allowed yet).
 */
export function attempt(lock, pin, now = Date.now()) {
  if (lock.waitUntil > now) return { lock, result: { ok: false, waitMs: lock.waitUntil - now, blocked: true } };
  if (pinMatches(lock, pin)) return { lock: { ...lock, failures: 0, waitUntil: 0 }, result: { ok: true } };
  const failures = lock.failures + 1;
  const waitMs = waitAfter(failures);
  return { lock: { ...lock, failures, waitUntil: waitMs ? now + waitMs : 0 }, result: { ok: false, waitMs, failures } };
}

/** Whether coming back after `awayMs` in the background should show the lock. */
export const shouldLock = (lock, awayMs) => !!lock && awayMs >= lock.autoLockMs;
