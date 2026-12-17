// Work done without the app on screen, in Android background tasks (registered in
// index.js) or from the running app when it's minimised:
// - a pushed message is opened with this phone's key and shown with its text,
// - a reply typed into the notification is sealed and sent,
// - Mark as read sends the read receipts.
// The server only ever relays sealed messages; nothing here changes that.
import { AppState } from "react-native";
import { incomingCall } from "../../modules/incoming-call";
import { API_URL, WS_URL } from "../app/config.js";
import { createApi } from "../core/api.js";
import { createChatClient } from "../core/chat.js";
import { createSession } from "../core/session.js";
import { loadAccount } from "../data/identityStore.js";
import { sharedRepo } from "../data/sharedRepo.js";
import { openConversation } from "./push.js";

let live = null;
let offline = null;

/** The running app's services, so tasks reuse its socket and session. */
export function setLiveServices(services) {
  live = services;
  if (services) offline = null;
}

async function services() {
  if (live) return live;
  if (offline) return offline;
  const account = await loadAccount();
  if (!account?.registered) return null;
  const api = createApi({ baseUrl: API_URL, timeoutMs: 20000 });
  const session = createSession({ api, identity: account.identity });
  // Never started: no socket, just the same storage and sealing code.
  const client = createChatClient({ session, identity: account.identity, repo: sharedRepo(), wsUrl: WS_URL });
  offline = { session, client, repo: sharedRepo(), identity: account.identity };
  return offline;
}

const lineFor = (message, preview) => ({
  text: !preview ? "New message" : message.status === "undecryptable" ? "Message couldn't be opened" : message.body || "New message",
  at: message.created_at,
  mine: false,
});

/** Shows (or clears) a chat's notification from what's unread on this phone. */
export function notifyConversation(repo, conversationId, { silent = false } = {}) {
  if (conversationId === openConversation() && AppState.currentState === "active") return;
  const settings = incomingCall.getNotifySettings();
  if (!settings.messages) return;
  const unread = repo.unread(conversationId, 8);
  if (!unread.length) {
    incomingCall.cancelMessageNotification(conversationId);
    return;
  }
  const contact = repo.contactByConversation(conversationId);
  incomingCall.showMessageNotification(conversationId, contact?.username || "TimbaChat", unread.map((m) => lineFor(m, settings.preview)), silent);
}

export function notifyActivity(repo, activity) {
  if (AppState.currentState === "active" && activity.conversation_id === openConversation()) return;
  if (!incomingCall.getNotifySettings().messages) return;
  const group = repo.group?.(activity.conversation_id);
  const contact = repo.contactByConversation(activity.conversation_id);
  const title = group?.name || contact?.username || "TimbaChat";
  const text = group
    ? `${activity.actor} reacted ${activity.emoji} to your message`
    : `Reacted ${activity.emoji} to your message`;
  incomingCall.showActivityNotification(`reaction-${activity.item_id}`, title, text, activity.conversation_id);
}

function pushedItem(data) {
  if (!data.ciphertext || !data.nonce) return null;
  return {
    id: data.id,
    kind: "message",
    // The push carries it as sender_id: "from" is an FCM reserved key.
    from: data.sender_id || data.from,
    conversation_id: data.conversation_id,
    created_at: data.created_at,
    envelope_version: Number(data.envelope_version),
    nonce: data.nonce,
    ciphertext: data.ciphertext,
    client_id: data.client_id || null,
  };
}

export const backgroundTasks = {
  /** A message push. Usually opened straight from the push, with no download. */
  async message(data) {
    const s = await services();
    if (!s || !data?.conversation_id) return;
    const item = pushedItem(data);
    const changed = item
      ? await s.client.ingest([item], { ack: "none" })
      : await s.client.ingest((await s.session.authed("/api/inbox")).items || [], { ack: "http" });
    // With the app open the chat list updates and the app chirps; no notification.
    if (live && AppState.currentState === "active") return;
    for (const conversation of new Set([...changed, data.conversation_id])) {
      notifyConversation(s.repo, conversation, { silent: data.alerted === "1" && conversation === data.conversation_id });
    }
    for (const activity of changed.activities || []) notifyActivity(s.repo, activity);
  },

  /** A call push woke this phone and it's ringing: the caller's screen says "Ringing…". */
  async ringing({ call_id: callId, conversation_id: conversationId }) {
    const s = await services();
    if (!s || !callId || !conversationId) return;
    await s.session.authed("/api/calls/ringing", { method: "POST", body: { call_id: callId, conversation_id: conversationId } }).catch(() => {});
  },

  /** Reply typed into a notification. It's stored first, so a failed send goes later. */
  async reply({ conversationId, text }) {
    const s = await services();
    if (!s || !conversationId || !text) return;
    s.client.sendText(conversationId, text);
    s.client.markRead(conversationId);
    try {
      if (s.client.status !== "online") await s.client.flushOverHttp();
      incomingCall.cancelMessageNotification(conversationId);
    } catch {
      const contact = s.repo.contactByConversation(conversationId);
      incomingCall.showMessageNotification(conversationId, contact?.username || "TimbaChat", [
        { text: `${text}\n(Not sent yet. It goes when TimbaChat connects.)`, at: Date.now(), mine: true },
      ], true);
    }
  },

  /** Mark as read on a notification. */
  async read({ conversationId }) {
    const s = await services();
    if (!s || !conversationId) return;
    s.client.markRead(conversationId);
    if (s.client.status !== "online") await s.client.flushOverHttp().catch(() => {});
  },
};
