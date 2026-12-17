// The app lock on the phone: its record in the Android keystore, whether the app
// is locked right now, and locking again after time in the background.
import * as ScreenCapture from "expo-screen-capture";
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { attempt, createLock, pinMatches, shouldLock } from "../core/appLock.js";

const KEY = "tc_app_lock";
const RECENTS_KEY = "app-lock";

let lock = null;
let state = { ready: false, enabled: false, locked: false, autoLockMs: 0, hideInRecents: false };
const listeners = new Set();
let awaySince = null;

/** Lets the hash's slow loop wait until the keypad has drawn the last dot. */
const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 30));

function publish(next) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

async function save(next) {
  lock = next;
  if (next) await SecureStore.setItemAsync(KEY, JSON.stringify(next));
  else await SecureStore.deleteItemAsync(KEY);
}

// With the lock on, Android shows a blank card for TimberChat in recent apps (this
// also blocks screenshots), so chats can't be read over a locked app.
function applyRecents() {
  const hide = !!lock?.hideInRecents;
  (hide ? ScreenCapture.preventScreenCaptureAsync(RECENTS_KEY) : ScreenCapture.allowScreenCaptureAsync(RECENTS_KEY)).catch(() => {});
}

function fromLock(locked) {
  return { enabled: !!lock, locked, autoLockMs: lock?.autoLockMs ?? 0, hideInRecents: !!lock?.hideInRecents };
}

/** Reads the lock once at start-up. A phone with a lock starts locked. */
export async function initAppLock() {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    lock = raw ? JSON.parse(raw) : null;
  } catch {
    lock = null;
  }
  applyRecents();
  publish({ ready: true, ...fromLock(!!lock) });
}

AppState.addEventListener("change", (next) => {
  if (next === "background") {
    awaySince ??= Date.now();
  } else if (next === "active") {
    if (awaySince !== null && state.enabled && !state.locked && shouldLock(lock, Date.now() - awaySince)) publish({ locked: true });
    awaySince = null;
  }
});

export const appLock = {
  get state() { return state; },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /** Unlocks with the PIN. Resolves to { ok } or { ok: false, waitMs }. */
  async unlock(pin) {
    if (!lock) return { ok: true };
    await nextFrame();
    const { lock: next, result } = attempt(lock, pin);
    if (next !== lock) await save(next);
    if (result.ok) publish({ locked: false });
    return result;
  },
  /** Time left before another guess is allowed, e.g. after reopening the app. */
  waitLeft: () => Math.max(0, (lock?.waitUntil || 0) - Date.now()),

  async turnOn(pin) {
    await nextFrame();
    await save(createLock(pin));
    applyRecents();
    publish(fromLock(false));
  },
  async checkPin(pin) {
    await nextFrame();
    return pinMatches(lock, pin);
  },
  async changePin(pin) {
    await nextFrame();
    await save({ ...createLock(pin), autoLockMs: lock.autoLockMs, hideInRecents: lock.hideInRecents });
  },
  async setOptions(options) {
    if (!lock) return;
    await save({ ...lock, ...options });
    applyRecents();
    publish(fromLock(state.locked));
  },
  async turnOff() {
    await save(null);
    applyRecents();
    publish(fromLock(false));
  },
  /** Forgot the PIN: the 12 words prove it's the owner, and remove the lock. */
  async turnOffWithPhrase(phrase, storedPhrase) {
    if (!storedPhrase || phrase !== storedPhrase) return false;
    await this.turnOff();
    return true;
  },
  /** Signing out removes the lock with the account. */
  wipe: () => appLock.turnOff(),
};

export function useAppLock() {
  return useSyncExternalStore(appLock.subscribe, () => state, () => state);
}
