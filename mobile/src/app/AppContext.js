// Where the app is (welcome, sign-in, chats) and the services behind it.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { RTCIceCandidate, RTCPeerConnection, RTCSessionDescription, mediaDevices } from "react-native-webrtc";
import { incomingCall } from "../../modules/incoming-call";
import { createApi } from "../core/api.js";
import { createCallManager } from "../core/calls.js";
import { createChatClient } from "../core/chat.js";
import { createSession } from "../core/session.js";
import { sharedRepo as repo } from "../data/sharedRepo.js";
import { createKeys, loadAccount, markBackedUp, markRegistered, restoreKeys, wipeAccount } from "../data/identityStore.js";
import { notifyActivity, notifyConversation, setLiveServices } from "../services/background.js";
import { appLock, initAppLock } from "../services/appLock.js";
import { callAudio } from "../services/callAudio.js";
import { clearMe } from "../services/me.js";
import { sounds } from "../services/sounds.js";
import { unregisterDevice } from "../services/push.js";
import { startSession } from "../services/startSession.js";
import { API_URL, WS_URL } from "./config.js";

export { API_URL };

const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);


export function AppProvider({ children }) {
  const [phase, setPhase] = useState("loading"); // loading | welcome | restore | signin | main
  const [account, setAccount] = useState(null);
  const [signin, setSignin] = useState(null); // { mode: register | login | restore, username }
  const [notice, setNotice] = useState(null); // an error to show on welcome or restore
  const services = useRef(null);
  const [currentServices, setServices] = useState(null);

  const build = useCallback((identity) => {
    services.current?.client.stop();
    const api = createApi({ baseUrl: API_URL });
    const session = createSession({ api, identity });
    const client = createChatClient({ session, identity, repo: repo(), wsUrl: WS_URL, health: () => api.health(4000) });
    const calls = createCallManager({
      chat: client, session, identity, repo: repo(),
      webrtc: { RTCPeerConnection, RTCSessionDescription, RTCIceCandidate, mediaDevices },
    });
    logCalls(calls, client, identity);
    // Minimised but still connected: the socket gets the message, so show it here.
    sounds.preload();
    client.subscribe((type, conversations) => {
      if (type === "received") sounds.received(conversations);
      if (type === "activities") conversations.forEach((activity) => notifyActivity(repo(), activity));
      if (type !== "incoming" || AppState.currentState === "active") return;
      conversations.forEach((conversation) => notifyConversation(repo(), conversation));
    });
    services.current = { api, session, client, calls, repo: repo(), identity };
    setLiveServices(services.current);
    setServices(services.current);
    return services.current;
  }, []);

  /** Answer, Decline or a tap on the native ringing screen. */
  const handleCallAction = useCallback(async (action) => {
    const current = services.current;
    if (!current || !action?.callId) return;
    const activeCall = current.calls.current;
    if (action.action === "show" && activeCall?.id === action.callId && activeCall.state !== "ended") return;
    if (["end", "mute", "speaker"].includes(action.action)) {
      if (activeCall?.id !== action.callId || activeCall.state === "ended") {
        incomingCall.cancelOngoingCallNotification(action.callId);
        return;
      }
      if (action.action === "end") {
        current.calls.hangUp();
        incomingCall.setShowOverLockScreen(false);
        incomingCall.moveToBack();
      } else if (action.action === "mute") {
        current.calls.setMuted(!activeCall.muted);
      } else {
        const speaker = !activeCall.speaker;
        current.calls.setSpeaker(speaker);
        callAudio.setSpeaker(speaker);
      }
      return;
    }
    let ringing = current.calls.current;
    if (ringing?.id !== action.callId || ringing.state === "ended") {
      await current.calls.loadPending(action.callId).catch(() => null);
      ringing = current.calls.current;
    }
    if (ringing?.id !== action.callId || ringing.state !== "ringing") {
      // The caller already gave up.
      incomingCall.cancel(action.callId);
      if (action.action !== "show") incomingCall.setShowOverLockScreen(false);
      return;
    }
    if (action.action === "answer") current.calls.answer();
    if (action.action === "decline") {
      current.calls.decline();
      incomingCall.setShowOverLockScreen(false);
      incomingCall.moveToBack();
    }
  }, []);

  useEffect(() => {
    // Read before anything shows, so a locked app never flashes its chats.
    Promise.all([loadAccount(), initAppLock()])
      .then(([loaded]) => {
        if (loaded) {
          setAccount(loaded);
          build(loaded.identity);
        }
        // Launched by an incoming call: the server is clearly awake, so skip the
        // sign-in sequence and go straight to the call.
        const callAction = loaded?.registered ? incomingCall.takePendingAction() : null;
        if (callAction) {
          setPhase("main");
          services.current.client.start();
          startSession(services.current);
          handleCallAction(callAction);
          return;
        }
        if (loaded?.registered) {
          setPhase("main");
          services.current.client.start();
          startSession(services.current);
        } else {
          setPhase("welcome");
        }
      })
      .catch(() => setPhase("welcome"));
  }, [build, handleCallAction]);

  // While the app is running, the native ringer hands its buttons over here.
  useEffect(() => {
    const sub = incomingCall.addActionListener(() => {
      const action = incomingCall.takePendingAction();
      if (action) handleCallAction(action);
    });
    return () => sub.remove();
  }, [handleCallAction]);

  /** Removes the account and every chat from this phone. */
  const signOut = useCallback(async () => {
    const current = services.current;
    if (current) {
      // Off Explore first: a signed-out phone shouldn't leave a card on the map.
      await current.session.authed("/api/explore", { method: "DELETE" }).catch(() => {});
      await unregisterDevice(current.session).catch(() => {});
      await current.session.logout().catch(() => {});
      current.client.stop();
    }
    repo().clear();
    incomingCall.clearAllNotifications();
    await appLock.wipe().catch(() => {});
    await wipeAccount();
    setLiveServices(null);
    clearMe();
    services.current = null;
    setServices(null);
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
      startSession(services.current, { firstRun: true });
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
      startSession(services.current);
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

  const value = { phase, account, signin, notice, services: currentServices, actions };
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** Writes "Missed voice call" / "Video call · 2:31" lines into the chat when a call ends. */
function logCalls(calls, client, identity) {
  const logged = new Set();
  calls.subscribe((call) => {
    if (!call || call.state !== "ended" || logged.has(call.id)) return;
    logged.add(call.id);
    const kind = call.media === "video" ? "video call" : "voice call";
    const seconds = call.connectedAt ? Math.round((Date.now() - call.connectedAt) / 1000) : 0;
    const length = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    const incoming = call.direction === "incoming";
    const body = call.connectedAt
      ? `${kind[0].toUpperCase()}${kind.slice(1)} · ${length}`
      : incoming ? `Missed ${kind}` : `${kind[0].toUpperCase()}${kind.slice(1)} · no answer`;
    client.addLocal({
      id: `call-${call.id}`,
      conversation_id: call.conversationId,
      sender_id: incoming ? call.peer.id : identity.userId,
      mine: !incoming,
      body,
      created_at: Date.now(),
      status: "call",
      // Only a missed incoming call counts as unread.
      seen: !(incoming && !call.connectedAt),
    });
  });
}

/** The current call, re-rendering whenever it changes. */
export function useCall() {
  const { services } = useApp();
  const calls = services?.calls;
  const subscribe = useCallback((listener) => calls?.subscribe(listener) || (() => {}), [calls]);
  const snapshot = () => calls?.current || null;
  return useSyncExternalStore(subscribe, snapshot, snapshot);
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
