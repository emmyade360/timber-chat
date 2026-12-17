// The account lives on this phone only, in the Android keystore (SecureStore).
// The 12 words are the only way back in after losing the phone; the seed is kept
// too, so opening the app doesn't repeat the slow phrase-to-seed step.
import * as SecureStore from "expo-secure-store";
import { bytesToHex, hexToBytes } from "../crypto/bytes.ts";
import { createMnemonic, identityFromSeed, isValidMnemonic, mnemonicSeed, normalizeMnemonic } from "../crypto/identity.ts";

const KEY = { phrase: "tc_phrase", seed: "tc_seed", username: "tc_username", registered: "tc_registered", backedUp: "tc_backed_up", session: "tc_session" };
const get = (key) => SecureStore.getItemAsync(key);
const set = (key, value) => SecureStore.setItemAsync(key, value);

/** Gives the spinner a frame to appear before the slow key derivation blocks JS. */
const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 60));

export async function loadAccount() {
  const [phrase, seed, username, registered, backedUp] = await Promise.all([
    get(KEY.phrase), get(KEY.seed), get(KEY.username), get(KEY.registered), get(KEY.backedUp),
  ]);
  if (!phrase || !seed) return null;
  return {
    phrase,
    identity: identityFromSeed(hexToBytes(seed)),
    username,
    registered: registered === "1",
    backedUp: backedUp === "1",
  };
}

export async function loadSession() {
  const raw = await get(KEY.session);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (!value?.token || !Number.isFinite(value.expiresAt)) return null;
    return { token: value.token, expiresAt: value.expiresAt, username: value.username || null };
  } catch {
    return null;
  }
}

export const saveSession = (value) => set(KEY.session, JSON.stringify(value));
export const clearSession = () => SecureStore.deleteItemAsync(KEY.session);

async function store(phrase) {
  await nextFrame();
  const seed = mnemonicSeed(phrase);
  await set(KEY.phrase, phrase);
  await set(KEY.seed, bytesToHex(seed));
  await set(KEY.registered, "0");
  return { phrase, identity: identityFromSeed(seed), username: null, registered: false, backedUp: false };
}

export const createKeys = () => store(createMnemonic());

export function checkPhrase(raw) {
  const phrase = normalizeMnemonic(raw);
  const words = phrase.split(" ").filter(Boolean);
  if (words.length !== 12) return { ok: false, error: `Enter all 12 words (you have ${words.length}).` };
  if (!isValidMnemonic(phrase)) return { ok: false, error: "Those words don't form a valid recovery phrase. Check the spelling and order." };
  return { ok: true, phrase };
}

export async function restoreKeys(raw) {
  const check = checkPhrase(raw);
  if (!check.ok) throw new Error(check.error);
  const account = await store(check.phrase);
  // Restored from the words, so they are written down somewhere already.
  await set(KEY.backedUp, "1");
  return { ...account, backedUp: true };
}

export async function markRegistered(username) {
  await set(KEY.username, username);
  await set(KEY.registered, "1");
}

export const markBackedUp = () => set(KEY.backedUp, "1");

export async function wipeAccount() {
  await Promise.all(Object.values(KEY).map((key) => SecureStore.deleteItemAsync(key)));
}
