// Signing in with the key on this phone. There is no password: the server sends a
// one-time nonce, the phone signs it, and gets a session for a day. When a session
// ends or the server restarts, the next call signs in again by itself.
import { base64ToBytes } from "../crypto/bytes.ts";
import { publicIdentity, signChallenge, signKexKeyBinding } from "../crypto/identity.ts";
import { ApiError } from "./api.js";

const RENEW_BEFORE_MS = 5 * 60 * 1000;
const identityStore = () => import("../data/identityStore.js");
const defaultRestore = () => identityStore().then((store) => store.loadSession());
const defaultPersist = (value) => identityStore().then((store) => store.saveSession(value));
const defaultClear = () => identityStore().then((store) => store.clearSession());

export function createSession({ api, identity, restore = defaultRestore, persist = defaultPersist, clear = defaultClear }) {
  const pub = publicIdentity(identity);
  let token = null;
  let expiresAt = 0;
  let username = null;
  let pending = null;
  let restored = null;

  async function signedNonce() {
    const challenge = await api.request("/auth/challenge", { method: "POST", body: { identity_pk: pub.identity_pk } });
    return { signature: signChallenge(identity, base64ToBytes(challenge.nonce)), registered: challenge.registered };
  }

  async function keep(result) {
    token = result.token;
    expiresAt = Date.parse(result.expires_at);
    username = result.username;
    // A keystore write must never turn a successful server login into a failed login.
    await persist({ token, expiresAt, username }).catch(() => {});
    return result;
  }

  async function restoreCached() {
    if (!restored) {
      restored = restore().then((cached) => {
        if (cached) {
          token = cached.token;
          expiresAt = cached.expiresAt;
          username = cached.username;
        }
        return cached;
      }).catch(() => null);
    }
    return restored;
  }

  /** Whether this phone's key already has an account. */
  async function isRegistered() {
    const challenge = await api.request("/auth/challenge", { method: "POST", body: { identity_pk: pub.identity_pk } });
    return challenge.registered;
  }

  async function register(chosen) {
    const { signature } = await signedNonce();
    return keep(await api.request("/auth/register", {
      method: "POST",
      body: { identity_pk: pub.identity_pk, kex_pk: pub.kex_pk, kex_key_signature: signKexKeyBinding(identity), username: chosen, signature },
    }));
  }

  async function login() {
    const { signature } = await signedNonce();
    return keep(await api.request("/auth/login", { method: "POST", body: { identity_pk: pub.identity_pk, signature } }));
  }

  /** A valid session token, signing in again if needed. Concurrent callers share one sign-in. */
  async function currentToken() {
    await restoreCached();
    if (token && Date.now() < expiresAt - RENEW_BEFORE_MS) return token;
    if (!pending) pending = login().finally(() => { pending = null; });
    await pending;
    return token;
  }

  /** An authenticated request that survives an expired session or a server restart. */
  async function authed(path, options = {}) {
    const usedToken = await currentToken();
    try {
      return await api.request(path, { ...options, token: usedToken });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      if (token === usedToken) {
        token = null;
        expiresAt = 0;
        await clear().catch(() => {});
      }
      return api.request(path, { ...options, token: await currentToken() });
    }
  }

  async function logout() {
    if (token) await api.request("/api/auth/logout", { method: "POST", token }).catch(() => {});
    token = null;
    expiresAt = 0;
    username = null;
    await clear().catch(() => {});
  }

  return {
    userId: pub.user_id,
    get username() { return username; },
    isRegistered,
    register,
    login,
    currentToken,
    authed,
    logout,
  };
}
