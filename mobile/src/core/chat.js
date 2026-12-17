// The live connection to the relay and everything that flows through it.
//
// Messages are sealed on this phone and opened on the other one; the server only
// ever holds ciphertext, and only until the recipient acknowledges it. Anything
// written while offline waits in the outbox (status "sending") and goes out the
// moment the socket reconnects.
import { verifyKexKeyBinding } from "../crypto/identity.ts";
import { conversationKey, open, payloads, seal } from "../crypto/envelope.ts";

const MAX_BACKOFF_MS = 30000;
/** A tiny message every few minutes: the server counts it as activity from a connected phone. */
const HEARTBEAT_MS = 4 * 60 * 1000;
/** A reconnect re-downloads contacts only if the copy on the phone is older than this. */
const CONTACTS_FRESH_MS = 2 * 60 * 1000;
/** While waiting out a long backoff, ask the server how it is this often. */
const PROBE_EVERY_MS = 5000;
const ACK_BATCH = 500;
export const MAX_MESSAGE_CHARS = 4000;
/** Your own messages can be edited for 15 minutes and deleted for everyone for a day. */
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
export const DELETE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Phones' clocks and the server's disagree a little; windows allow for it. */
const CLOCK_SLACK_MS = 2 * 60 * 1000;
/** Disappearing messages: off, 24 hours, 7 days, 90 days (seconds). */
export const TIMER_CHOICES = [0, 24 * 3600, 7 * 24 * 3600, 90 * 24 * 3600];
const QUOTE_CHARS = 140;
const EMOJI_CHARS = 16;

const quote = (message) => (message.once ? "View once message" : String(message.body || "").slice(0, QUOTE_CHARS));
const timerKey = (conversationId) => `timer:${conversationId}`;

export function uuid() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createChatClient({ session, identity, repo, wsUrl, health, WebSocketImpl = globalThis.WebSocket, now = Date.now }) {
  const listeners = new Set();
  let socket = null;
  let status = "offline";
  let stopped = true;
  let backoff = 1000;
  let reconnectTimer = null;
  let requests = { received: [], sent: [] };
  let queue = Promise.resolve();
  let heartbeat = null;
  let connecting = false;
  let generation = 0;
  let contactRefresh = null;
  let handshakeTimer = null;
  let probeTimer = null;
  let contactsAt = 0;
  // After a socket that never opened, use a one-time ticket next time: it renews
  // the session if the server restarted and forgot it.
  let useTicket = false;

  const emit = (type, data) => listeners.forEach((listener) => listener(type, data));
  const setStatus = (next) => {
    if (status !== next) {
      status = next;
      emit("status", next);
    }
  };
  const isOpen = () => socket && socket.readyState === 1;
  const send = (type, payload) => {
    if (!isOpen()) return false;
    socket.send(JSON.stringify({ type, payload }));
    return true;
  };

  /**
   * The pair key for anyone whose public keys we hold, contact or fellow group
   * member. `conversationId` is the chat it is used in, so the same pair of
   * people get a different key in each group.
   */
  function pairKey(conversationId, other) {
    return conversationKey({
      conversationId,
      kexSk: identity.kexSk,
      peerKexPk: other.kex_pk,
      userId: identity.userId,
      peerUserId: other.id,
    });
  }

  function keyFor(contact) {
    return conversationKey({
      conversationId: contact.conversation_id,
      kexSk: identity.kexSk,
      peerKexPk: contact.kex_pk,
      userId: identity.userId,
      peerUserId: contact.id,
    });
  }

  /** Reloads contacts and requests. Contacts whose keys aren't signed by their own identity are refused. */
  function refreshContacts() {
    if (!contactRefresh) {
      const current = generation;
      contactRefresh = loadContacts().finally(() => { if (current === generation) contactRefresh = null; });
    }
    return contactRefresh;
  }

  /** Groups this account belongs to, with every member's verified public keys. */
  async function loadGroups() {
    const current = generation;
    const groups = await session.authed("/api/groups");
    if (current !== generation) return 0;
    repo.replaceGroups(groups.map(cleanGroup));
    emit("groups");
    return groups.length;
  }

  /** Keeps only members whose chat key is signed by their own identity key. */
  function cleanGroup(group) {
    return {
      id: group.id,
      name: group.name,
      visibility: group.visibility,
      invite_code: group.invite_code,
      members: (group.members || []).filter((member) =>
        member.id === identity.userId
        || verifyKexKeyBinding({ userId: member.id, identityPk: member.identity_pk, kexPk: member.kex_pk, kexKeySignature: member.kex_key_signature }),
      ),
    };
  }

  async function loadContacts() {
    const current = generation;
    const data = await session.authed("/api/friends");
    if (current !== generation) return 0;
    const verified = data.friends.filter((friend) =>
      verifyKexKeyBinding({ userId: friend.id, identityPk: friend.identity_pk, kexPk: friend.kex_pk, kexKeySignature: friend.kex_key_signature }),
    );
    repo.replaceContacts(verified.map((friend) => ({
      id: friend.id,
      username: friend.username,
      identity_pk: friend.identity_pk,
      kex_pk: friend.kex_pk,
      kex_key_signature: friend.kex_key_signature,
      conversation_id: friend.conversation_id,
      online: friend.online,
      last_seen: friend.last_seen ? Date.parse(friend.last_seen) : null,
    })));
    requests = { received: data.pending_received, sent: data.pending_sent };
    contactsAt = Date.now();
    emit("contacts");
    emit("requests", requests);
    return verified.length;
  }

  /**
   * Stores incoming items. `ack` says how to tell the server they're collected:
   * over the socket (normal), over HTTP (no socket), or not at all (a message
   * that came inside a push: the next connection collects and acks it, and
   * storing it twice is harmless).
   */
  async function processItems(items, ack = "socket") {
    const acks = [];
    const changed = new Set();
    const received = new Set(); // conversations with a message stored for the first time
    const activities = [];
    for (const item of items) {
      if (item.kind === "read") {
        repo.markRead(item.message_ids).forEach((conversation) => changed.add(conversation));
        acks.push(item.id);
        continue;
      }
      if (item.kind !== "message") {
        acks.push(item.id);
        continue;
      }
      // A group message: the sender is a fellow member, not the chat's peer.
      let group = repo.group?.(item.conversation_id);
      if (!group && !repo.contactByConversation(item.conversation_id)) {
        // A group we were just added to, or a contact whose acceptance we missed.
        await Promise.all([loadGroups().catch(() => {}), refreshContacts().catch(() => {})]);
        group = repo.group?.(item.conversation_id);
      }
      const sender = group
        ? group.members.find((member) => member.id === item.from)
        : repo.contactByConversation(item.conversation_id);
      if (!sender || sender.id !== item.from) {
        acks.push(item.id); // Not someone we can open a message from.
        continue;
      }
      const base = {
        id: item.id,
        client_id: item.client_id || null,
        conversation_id: item.conversation_id,
        sender_id: item.from,
        mine: false,
        created_at: Date.parse(item.created_at) || now(),
      };
      let payload = null;
      try {
        payload = open({ key: pairKey(item.conversation_id, sender), conversationId: item.conversation_id, senderId: item.from, envelope: item });
      } catch {
        // Tampered with, or sealed with keys this phone doesn't have: show that, don't hide it.
        repo.addMessage({ ...base, body: null, status: "undecryptable" });
        changed.add(item.conversation_id);
        acks.push(item.id);
        continue;
      }
      if (payload?.t === "text") {
        const ttl = Number(payload.ttl) > 0 ? Math.min(Number(payload.ttl), TIMER_CHOICES[TIMER_CHOICES.length - 1]) : 0;
        const fresh = repo.addMessage({
          ...base,
          body: String(payload.body ?? ""),
          status: "received",
          reply_to: typeof payload.reply_to === "string" ? payload.reply_to.slice(0, 64) : null,
          reply_from: typeof payload.reply_preview?.from === "string" ? payload.reply_preview.from.slice(0, 64) : null,
          reply_body: typeof payload.reply_preview?.body === "string" ? payload.reply_preview.body.slice(0, QUOTE_CHARS) : null,
          forwarded: payload.fwd === true,
          once: payload.once === true,
          expires_at: ttl ? base.created_at + ttl * 1000 : null,
        });
        changed.add(item.conversation_id);
        if (fresh) received.add(item.conversation_id);
      } else {
        const reactionTarget = payload?.t === "reaction" && typeof payload.message_id === "string"
          ? repo.byClientId(item.conversation_id, payload.message_id)
          : null;
        const applied = applyControl(item, payload, base.created_at);
        if (applied) {
          changed.add(item.conversation_id);
          // Only notify when somebody reacts to one of this phone's messages.
          // A repeated inbox delivery is ignored by the repository and cannot
          // create a second activity.
          if (payload?.t === "reaction" && reactionTarget?.mine && !payload.remove && payload.emoji) {
            activities.push({
              type: "reaction",
              item_id: item.id,
              conversation_id: item.conversation_id,
              actor: sender.username,
              emoji: String(payload.emoji).slice(0, EMOJI_CHARS),
            });
          }
        }
      }
      acks.push(item.id);
    }
    // Stored first, acknowledged second: a crash in between just re-delivers.
    for (let i = 0; i < acks.length; i += ACK_BATCH) {
      const ids = acks.slice(i, i + ACK_BATCH);
      if (ack === "socket") send("inbox.ack", { ids });
      if (ack === "http") await session.authed("/api/inbox/ack", { method: "POST", body: { ids } }).catch(() => {});
    }
    changed.forEach((conversation) => emit("messages", conversation));
    if (changed.size) emit("incoming", [...changed]);
    if (received.size) emit("received", [...received]);
    if (activities.length) emit("activities", activities);
    const result = [...changed];
    result.activities = activities;
    return result;
  }

  /**
   * A reaction, edit, delete, timer change or "opened" from the contact. Each is
   * checked here, on the phone: only the sender can change their own message, and
   * only within its window. Kinds this version doesn't know are skipped quietly.
   */
  function applyControl(item, payload, sentAt) {
    const conversationId = item.conversation_id;
    const target = typeof payload?.message_id === "string" ? repo.byClientId(conversationId, payload.message_id) : null;
    switch (payload?.t) {
      case "reaction": {
        if (!target || target.deleted) return false;
        const emoji = payload.remove ? null : String(payload.emoji || "").slice(0, EMOJI_CHARS);
        return repo.setReaction(conversationId, payload.message_id, item.from, emoji || null);
      }
      case "edit":
        if (!target || target.sender_id !== item.from || target.once || sentAt - target.created_at > EDIT_WINDOW_MS + CLOCK_SLACK_MS) return false;
        return repo.applyEdit(target.id, String(payload.body ?? "").slice(0, MAX_MESSAGE_CHARS));
      case "delete":
        if (!target || target.sender_id !== item.from || sentAt - target.created_at > DELETE_WINDOW_MS + CLOCK_SLACK_MS) return false;
        return repo.applyDelete(target.id);
      case "opened":
        return !!target && target.mine && repo.markOpened(target.id);
      case "timer": {
        const seconds = Number(payload.seconds);
        if (!TIMER_CHOICES.includes(seconds)) return false;
        repo.setValue(timerKey(conversationId), String(seconds));
        return repo.addMessage({ id: item.id, client_id: item.client_id || null, conversation_id: conversationId, sender_id: item.from, mine: false,
          body: `timer:${seconds}`, kind: "system", status: "system", seen: true, created_at: sentAt });
      }
      default:
        return false;
    }
  }

  /** The sealed payload for an outbox row: a text message, or a control. */
  function payloadFor(message) {
    if (message.kind === "control") return JSON.parse(message.payload);
    return payloads.text(message.body || "", {
      replyTo: message.reply_to,
      replyPreview: message.reply_to ? { from: message.reply_from || "", body: message.reply_body || "" } : null,
      forwarded: message.forwarded,
      once: message.once,
      ttl: message.expires_at ? Math.round((message.expires_at - message.created_at) / 1000) : 0,
    });
  }

  /** Queues a control message (reaction, edit…) in the outbox, so it survives a bad network too. */
  function queueControl(conversationId, payload) {
    const clientId = uuid();
    const message = { id: clientId, client_id: clientId, conversation_id: conversationId, sender_id: identity.userId, mine: true,
      body: null, kind: "control", payload: JSON.stringify(payload), created_at: now(), status: "sending" };
    repo.addMessage(message);
    trySend(message);
  }

  function handleFrame(frame) {
    const { type, payload } = frame;
    switch (type) {
      case "inbox.items":
        queue = queue.then(() => processItems(payload.items || [])).catch(() => {});
        break;
      case "message.sent": {
        const conversation = repo.markSent(payload.client_id, payload.id, Date.parse(payload.sent_at));
        if (conversation) emit("messages", conversation);
        break;
      }
      case "presence.online":
      case "presence.offline":
        if (repo.setPresence(payload.user_id, type === "presence.online", payload.last_seen ? Date.parse(payload.last_seen) : null)) emit("contacts");
        break;
      case "group.updated":
        // The payload is the group itself when it is still ours to see.
        if (payload?.members) {
          repo.saveGroup(cleanGroup(payload));
          emit("groups");
        } else {
          loadGroups().catch(() => {});
        }
        break;
      case "group.removed":
        repo.removeGroup(payload.group_id);
        emit("groups");
        emit("messages", payload.group_id);
        break;
      case "friend.request":
      case "friend.accepted":
      case "friend.removed":
        refreshContacts().catch(() => {});
        emit("friend", frame);
        break;
      case "sync.required":
        send("inbox.sync", {});
        break;
      case "error":
        emit("error", payload);
        break;
      default:
        if (type?.startsWith("call.")) emit("call", frame);
    }
  }

  /** One sealed copy per other member, for the group fan-out route. */
  function sealForGroup(group, payload) {
    return group.members
      .filter((member) => member.id !== identity.userId)
      .map((member) => ({
        to: member.id,
        ...seal({ key: pairKey(group.id, member), conversationId: group.id, senderId: identity.userId, payload }),
      }));
  }

  async function sendToGroup(group, message) {
    const items = sealForGroup(group, payloadFor(message));
    await session.authed(`/api/groups/${group.id}/messages`, { method: "POST", body: { client_id: message.client_id, items } });
    const conversation = repo.markSent(message.client_id, message.client_id, null);
    if (conversation) emit("messages", conversation);
  }

  function trySend(message) {
    const group = repo.group?.(message.conversation_id);
    if (group) {
      // A group has no single peer, so it always goes over HTTP, one copy each.
      sendToGroup(group, message).catch(() => {});
      return true;
    }
    const contact = repo.contactByConversation(message.conversation_id);
    if (!contact || !isOpen()) return false;
    const envelope = seal({ key: keyFor(contact), conversationId: message.conversation_id, senderId: identity.userId, payload: payloadFor(message) });
    return send("message.send", { conversation_id: message.conversation_id, client_id: message.client_id, ...envelope });
  }

  /** Read receipts can be turned off on the phone (stored with the chats). */
  const receiptsOn = () => repo.getValue?.("read_receipts") !== "off";

  /** Sends receipts over the socket, or, with receipts off, just marks them done. */
  function sendReceipts(only) {
    for (const { conversation_id, ids } of repo.pendingReceipts()) {
      if (only && conversation_id !== only) continue;
      // Groups have no read receipts: a tick would have to mean "everyone".
      const skip = !receiptsOn() || !!repo.group?.(conversation_id);
      if (skip || send("receipt.read", { conversation_id, message_ids: ids })) repo.markReceiptsSent(ids);
    }
  }

  function flush() {
    repo.outbox().forEach(trySend);
    sendReceipts();
  }

  async function connect() {
    if (stopped || socket || connecting) return;
    connecting = true;
    const current = generation;
    setStatus("connecting");
    let credential;
    try {
      // The session token opens the socket directly, saving a request per reconnect.
      credential = useTicket
        ? (await session.authed("/api/ws-ticket", { method: "POST" })).ticket
        : await session.currentToken();
    } catch {
      if (current !== generation) return;
      connecting = false;
      setStatus("offline");
      scheduleReconnect();
      return;
    }
    if (stopped || current !== generation) return;
    connecting = false;
    const ws = new WebSocketImpl(wsUrl, ["timber-v1", credential]);
    socket = ws;
    let opened = false;
    ws.onopen = () => {
      if (socket !== ws || stopped) return;
      opened = true;
      useTicket = false;
      backoff = 1000;
      setStatus("online");
      flush();
      clearTimeout(handshakeTimer);
      // Presence may have changed while away, but the whole list isn't worth
      // re-downloading on every blip of a flaky connection.
      if (Date.now() - contactsAt > CONTACTS_FRESH_MS) {
        refreshContacts().catch(() => {});
        loadGroups().catch(() => {});
      }
      clearInterval(heartbeat);
      heartbeat = setInterval(() => send("ping", {}), HEARTBEAT_MS);
    };
    ws.onmessage = (event) => {
      if (socket !== ws || stopped) return;
      try {
        handleFrame(JSON.parse(event.data));
      } catch {}
    };
    ws.onclose = (event) => {
      if (globalThis.__DEV__) console.warn("Socket closed", event.code, event.reason);
      if (socket !== ws) return;
      clearTimeout(handshakeTimer);
      if (!opened) useTicket = true;
      clearInterval(heartbeat);
      if (socket === ws) socket = null;
      setStatus("offline");
      scheduleReconnect();
    };
    ws.onerror = (event) => { if (globalThis.__DEV__) console.warn("Socket error", event.message); };
    handshakeTimer = setTimeout(() => {
      if (socket !== ws || opened) return;
      socket = null;
      useTicket = true;
      ws.close();
      setStatus("offline");
      scheduleReconnect();
    }, 12000);
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    const wait = backoff;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      clearTimeout(probeTimer);
      connect();
    }, wait);
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    // A sleeping server can wake in the middle of a long wait: check cheaply and
    // reconnect the moment it answers, instead of sitting out the backoff.
    if (health && wait > PROBE_EVERY_MS) probe();
  }

  function probe() {
    clearTimeout(probeTimer);
    probeTimer = setTimeout(async () => {
      if (stopped || socket || connecting || !reconnectTimer) return;
      if (await health()) {
        if (stopped || socket || connecting || !reconnectTimer) return;
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
        backoff = 1000;
        connect();
      } else {
        probe();
      }
    }, PROBE_EVERY_MS);
  }

  return {
    get status() { return status; },
    get requests() { return requests; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async start() {
      if (!stopped) return;
      stopped = false;
      await Promise.all([connect(), refreshContacts().catch(() => {}), loadGroups().catch(() => {})]);
    },
    stop() {
      stopped = true;
      generation += 1;
      connecting = false;
      contactRefresh = null;
      clearInterval(heartbeat);
      clearTimeout(handshakeTimer);
      clearTimeout(reconnectTimer);
      clearTimeout(probeTimer);
      reconnectTimer = null;
      const ws = socket;
      socket = null;
      ws?.close();
      setStatus("offline");
    },
    /** Reconnect now, e.g. when the app returns to the foreground. */
    wake() {
      if (stopped || socket) return;
      clearTimeout(reconnectTimer);
      clearTimeout(probeTimer);
      reconnectTimer = null;
      backoff = 1000;
      connect();
    },

    refreshContacts,
    refreshGroups: loadGroups,
    groups: () => repo.groups(),
    group: (id) => repo.group(id),

    async createGroup(name, visibility) {
      const group = await session.authed("/api/groups", { method: "POST", body: { name, visibility } });
      repo.saveGroup(cleanGroup(group));
      emit("groups");
      return group;
    },
    async updateGroup(groupId, changes) {
      const group = await session.authed(`/api/groups/${groupId}`, { method: "PATCH", body: changes });
      repo.saveGroup(cleanGroup(group));
      emit("groups");
      return group;
    },
    async addToGroup(groupId, userId) {
      const group = await session.authed(`/api/groups/${groupId}/members`, { method: "POST", body: { user_id: userId } });
      repo.saveGroup(cleanGroup(group));
      emit("groups");
      return group;
    },
    async removeFromGroup(groupId, userId) {
      await session.authed(`/api/groups/${groupId}/members/${userId}`, { method: "DELETE" });
      if (userId === identity.userId) {
        repo.removeGroup(groupId);
        emit("groups");
      } else {
        await loadGroups().catch(() => {});
      }
    },
    async makeGroupAdmin(groupId, userId) {
      const group = await session.authed(`/api/groups/${groupId}/admins/${userId}`, { method: "POST" });
      repo.saveGroup(cleanGroup(group));
      emit("groups");
      return group;
    },
    searchGroups: (q) => session.authed(`/api/groups/search?q=${encodeURIComponent(q)}`),
    previewInvite: (code) => session.authed(`/api/groups/join/${encodeURIComponent(code)}`),
    async joinGroup(code) {
      const group = await session.authed(`/api/groups/join/${encodeURIComponent(code)}`, { method: "POST" });
      repo.saveGroup(cleanGroup(group));
      emit("groups");
      return group;
    },

    /**
     * Stores the message locally first, so it shows (one clock) even with no
     * connection. `replyTo` is the message being answered; `once` makes it view once.
     */
    sendText(conversationId, text, { replyTo = null, forwarded = false, once = false } = {}) {
      const body = String(text).trim();
      if (!body) return null;
      if (body.length > MAX_MESSAGE_CHARS) throw new Error(`Messages can be up to ${MAX_MESSAGE_CHARS} characters.`);
      const clientId = uuid();
      const at = now();
      const ttl = this.timerFor(conversationId);
      const quoted = replyTo && !replyTo.deleted && replyTo.client_id ? replyTo : null;
      const message = {
        id: clientId,
        client_id: clientId,
        conversation_id: conversationId,
        sender_id: identity.userId,
        mine: true,
        body,
        created_at: at,
        status: "sending",
        reply_to: quoted?.client_id || null,
        reply_from: quoted?.sender_id || null,
        reply_body: quoted ? quote(quoted) : null,
        forwarded,
        once,
        expires_at: ttl ? at + ttl * 1000 : null,
      };
      repo.addMessage(message);
      emit("messages", conversationId);
      trySend(message);
      return message;
    },

    /** Your reaction to a message; null takes it back. */
    react(conversationId, message, emoji) {
      if (!message?.client_id || message.deleted) return;
      const clean = emoji ? String(emoji).slice(0, EMOJI_CHARS) : null;
      repo.setReaction(conversationId, message.client_id, identity.userId, clean);
      emit("messages", conversationId);
      queueControl(conversationId, payloads.reaction(message.client_id, clean || "", { remove: !clean }));
    },

    canEdit: (message) => !!message?.mine && message.kind === "text" && !message.deleted && !message.once && now() - message.created_at < EDIT_WINDOW_MS,
    canDeleteForEveryone: (message) => !!message?.mine && message.kind === "text" && !message.deleted && now() - message.created_at < DELETE_WINDOW_MS,

    editMessage(conversationId, message, text) {
      const body = String(text).trim();
      if (!body || !this.canEdit(message)) return false;
      if (body.length > MAX_MESSAGE_CHARS) throw new Error(`Messages can be up to ${MAX_MESSAGE_CHARS} characters.`);
      repo.applyEdit(message.id, body);
      emit("messages", conversationId);
      // Not sent yet: the outbox sends the new text anyway.
      if (message.status !== "sending") queueControl(conversationId, payloads.edit(message.client_id, body));
      return true;
    },

    deleteForEveryone(conversationId, message) {
      if (!this.canDeleteForEveryone(message)) return false;
      if (message.status === "sending") {
        repo.removeMessage(message.id); // it never left this phone
      } else {
        repo.applyDelete(message.id);
        queueControl(conversationId, payloads.delete(message.client_id));
      }
      emit("messages", conversationId);
      return true;
    },

    deleteForMe(conversationId, message) {
      if (repo.removeMessage(message.id)) emit("messages", conversationId);
    },

    setStarred(conversationId, message, starred) {
      if (repo.setStarred(message.id, starred)) emit("messages", conversationId);
    },
    starred: () => repo.starred(),
    searchMessages: (query) => repo.search(query),

    /** Sends a copy of a message to other chats, marked "Forwarded". */
    forward(message, conversationIds) {
      if (!message?.body || message.once || message.deleted) return 0;
      return conversationIds.filter((conversationId) => this.sendText(conversationId, message.body, { forwarded: true })).length;
    },

    /** Seconds after which new messages in this chat disappear (0 = off). */
    timerFor: (conversationId) => Number(repo.getValue?.(timerKey(conversationId)) || 0),

    setTimer(conversationId, seconds) {
      if (!TIMER_CHOICES.includes(seconds) || seconds === this.timerFor(conversationId)) return;
      repo.setValue(timerKey(conversationId), String(seconds));
      const id = uuid();
      repo.addMessage({ id, client_id: id, conversation_id: conversationId, sender_id: identity.userId, mine: true,
        body: `timer:${seconds}`, kind: "system", status: "system", seen: true, created_at: now() });
      emit("messages", conversationId);
      queueControl(conversationId, payloads.timer(seconds));
    },

    /** A view-once message was read: wipe it here, and tell the sender. */
    markOpened(conversationId, message) {
      if (!message?.once || message.mine || !repo.markOpened(message.id)) return;
      emit("messages", conversationId);
      if (message.client_id) queueControl(conversationId, payloads.opened(message.client_id));
    },

    /** Removes disappearing messages whose time is up. */
    sweepExpired() {
      const changed = repo.deleteExpired(now());
      changed.forEach((conversation) => emit("messages", conversation));
      return changed;
    },
    reactions: (conversationId) => repo.reactions(conversationId),

    /** The chat is on screen: mark it seen and tell the sender (two ticks on their side). */
    markRead(conversationId) {
      if (repo.markSeen(conversationId)) emit("messages", conversationId);
      sendReceipts(conversationId);
    },

    // Contacts
    search: (q) => session.authed(`/api/users/search?q=${encodeURIComponent(q)}`),
    requestContact: (userId) => session.authed("/api/friends/request", { method: "POST", body: { receiver_id: userId } }),
    async respond(requestId, approve) {
      const result = await session.authed(`/api/friends/requests/${encodeURIComponent(requestId)}/respond`, { method: "POST", body: { approve } });
      await refreshContacts().catch(() => {});
      return result;
    },
    blocks: () => session.authed("/api/blocks"),
    async block(userId) {
      await session.authed(`/api/blocks/${userId}`, { method: "POST" });
      await refreshContacts().catch(() => {});
    },
    async unblock(userId) {
      await session.authed(`/api/blocks/${userId}`, { method: "DELETE" });
    },

    async removeContact(userId) {
      await session.authed(`/api/friends/${userId}`, { method: "DELETE" });
      await refreshContacts().catch(() => {});
    },

    /** Stores items that arrived without the socket (a push, or GET /api/inbox). Returns the chats that changed. */
    ingest(items, { ack = "http" } = {}) {
      const run = queue.then(() => processItems(items, ack));
      queue = run.catch(() => {});
      return run;
    },

    /**
     * Sends the outbox and read receipts over HTTP: used when there is no socket,
     * such as a reply typed into a notification with the app closed.
     */
    async flushOverHttp() {
      for (const message of repo.outbox()) {
        const group = repo.group?.(message.conversation_id);
        if (group) {
          await sendToGroup(group, message).catch(() => {});
          continue;
        }
        const contact = repo.contactByConversation(message.conversation_id);
        if (!contact) continue;
        const envelope = seal({ key: keyFor(contact), conversationId: message.conversation_id, senderId: identity.userId, payload: payloadFor(message) });
        const sent = await session.authed("/api/messages", { method: "POST", body: { conversation_id: message.conversation_id, client_id: message.client_id, ...envelope } });
        const conversation = repo.markSent(message.client_id, sent.id, Date.parse(sent.sent_at));
        if (conversation) emit("messages", conversation);
      }
      for (const { conversation_id, ids } of repo.pendingReceipts()) {
        if (receiptsOn()) await session.authed("/api/receipts/read", { method: "POST", body: { conversation_id, message_ids: ids } });
        repo.markReceiptsSent(ids);
      }
    },

    /** A local-only entry such as a call log line ("Missed voice call"). */
    addLocal(message) {
      if (repo.addMessage(message)) emit("messages", message.conversation_id);
    },

    // Calls (src/core/calls.js)
    sendSignal: (type, payload) => send(type, payload),
    keyFor,
  };
}
