// Where the app is (welcome, sign-in, chats) and the services behind it.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createApi } from "../core/api.js";
import { createChatClient } from "../core/chat.js";
import { createSession } from "../core/session.js";
import { createSqliteRepo } from "../data/sqliteRepo.js";
import { createKeys, loadAccount, markBackedUp, markRegistered, restoreKeys, wipeAccount } from "../data/identityStore.js";
import { unregisterDevice } from "../services/push.js";

export const API_URL = (process.env.EXPO_PUBLIC_API_URL || "https://timber-chat.onrender.com").replace(/\/$/, "");
const WS_URL = API_URL.replace(/^http/, "ws") + "/ws";

const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);

let sharedRepo = null;
const repo = () => (sharedRepo ||= createSqliteRepo());

export function AppProvider({ children }) {
  const [phase, setPhase] = useState("loading"); // loading | welcome | restore | signin | main
  const [account, setAccount] = useState(null);
  const [signin, setSignin] = useState(null); // { mode: register | login | restore, username }
  const [notice, setNotice] = useState(null); // an error to show on welcome or restore
  const services = useRef(null);

  const build = useCallback((identity) => {
    services.current?.client.stop();
    const api = createApi({ baseUrl: API_URL });
    const session = createSession({ api, identity });
    const client = createChatClient({ session, identity, repo: repo(), wsUrl: WS_URL });
    services.current = { api, session, client, repo: repo(), identity };
    return services.current;
  }, []);

  useEffect(() => {
    loadAccount()
      .then((loaded) => {
        if (loaded) {
          setAccount(loaded);
          build(loaded.identity);
        }
        if (loaded?.registered) {
          setSignin({ mode: "login" });
          setPhase("signin");
        } else {
          setPhase("welcome");
        }
      })
      .catch(() => setPhase("welcome"));
  }, [build]);

  /** Removes the account and every chat from this phone. */
  const signOut = useCallback(async () => {
    const current = services.current;
    if (current) {
      await unregisterDevice(current.session).catch(() => {});
      await current.session.logout().catch(() => {});
      current.client.stop();
    }
    repo().clear();
    await wipeAccount();
    services.current = null;
    setAccount(null);
    setPhase("welcome");
  }, []);

  const actions = useMemo(() => ({
    /** New account. Keys made for an earlier, failed attempt are reused. */
    async createAccount(username) {
      setNotice(null);
      let current = account;
      if (!current || current.registered) {
        current = await createKeys();
        setAccount(current);
        build(current.identity);
      }
      setSignin({ mode: "register", username });
      setPhase("signin");
    },
    async restore(phrase) {
      setNotice(null);
      const restored = await restoreKeys(phrase);
      setAccount(restored);
      build(restored.identity);
      setSignin({ mode: "restore" });
      setPhase("signin");
    },
    showRestore() { setNotice(null); setPhase("restore"); },
    showWelcome() { setNotice(null); setPhase("welcome"); },

    async signedIn(username) {
      await markRegistered(username);
      setAccount((current) => ({ ...current, username, registered: true }));
      setPhase("main");
    },
    signInRefused(kind, message) {
      setNotice(message);
      if (kind === "no-account") {
        wipeAccount().catch(() => {});
        setAccount(null);
        setPhase("restore");
      } else {
        setPhase("welcome");
      }
    },
    /** The server is asleep: open chats from this phone and keep trying in the background. */
    readOffline() {
      services.current?.client.start();
      setPhase("main");
    },
    retrySignIn() {
      setSignin((current) => ({ ...current, attempt: (current?.attempt || 0) + 1 }));
    },

    async backedUp() {
      await markBackedUp();
      setAccount((current) => ({ ...current, backedUp: true }));
    },

    signOut,
    async deleteAccount() {
      await services.current.session.authed("/api/me", { method: "DELETE" });
      await signOut();
    },
  }), [account, build, signOut]);

  const value = { phase, account, signin, notice, services: services.current, actions };
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** Re-renders when the chat client reports one of `events`. */
export function useClientEvents(events) {
  const { services } = useApp();
  const [version, setVersion] = useState(0);
  const key = events.join(",");
  useEffect(() => {
    if (!services) return undefined;
    const wanted = new Set(key.split(","));
    return services.client.subscribe((type) => {
      if (wanted.has(type)) setVersion((v) => v + 1);
    });
  }, [services, key]);
  return version;
}
