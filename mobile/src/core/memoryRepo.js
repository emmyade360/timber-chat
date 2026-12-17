// In-memory storage with the same methods as the phone's SQLite store
// (src/data/sqliteRepo.js). Used by tests, and the reference for that contract.
//
// Contact: { id, username, identity_pk, kex_pk, kex_key_signature, conversation_id,
//            online, last_seen (ms|null), removed }
// Message: { id, server_id, client_id, conversation_id, sender_id, mine, body,
//            created_at (ms), status: sending|sent|read|received|undecryptable|call|system,
//            seen, receipt_sent,
//            kind: text | control | system   (control rows are outgoing reactions,
//                  edits and the like: sent from the outbox, never shown),
//            payload (a control row's sealed payload, JSON), reply_to (client id),
//            reply_from, reply_body, forwarded, once, opened, edited, deleted,
//            starred, expires_at (ms|null) }
// Reaction: { conversation_id, message_id (the message's client id), sender_id, emoji }
// Group:    { id, name, visibility, invite_code, members: [{ id, username, identity_pk,
//             kex_pk, kex_key_signature, admin }] }. The group's id is its conversation id.

const MESSAGE_DEFAULTS = {
  seen: false, receipt_sent: false, server_id: null, kind: "text", payload: null,
  reply_to: null, reply_from: null, reply_body: null,
  forwarded: false, once: false, opened: false, edited: false, deleted: false, starred: false, expires_at: null,
};
const shown = (m) => m.kind !== "control";

export function createMemoryRepo() {
  const contacts = new Map();
  const messages = new Map();
  const values = new Map();
  const groups = new Map();
  const reactions = new Map();
  const reactionKey = (conversationId, messageId, senderId) => `${conversationId}|${messageId}|${senderId}`;
  const dropReactions = (conversationId, messageId) => {
    for (const [key, reaction] of reactions) if (reaction.conversation_id === conversationId && reaction.message_id === messageId) reactions.delete(key);
  };

  const sortByTime = (list) => list.sort((a, b) => a.created_at - b.created_at);

  return {
    contacts: () => [...contacts.values()].filter((c) => !c.removed).sort((a, b) => a.username.localeCompare(b.username)),
    contactById: (id) => contacts.get(id) || null,
    contactByConversation: (conversationId) => [...contacts.values()].find((c) => c.conversation_id === conversationId && !c.removed) || null,

    /** The server's list is the truth; anyone missing from it is marked removed, history kept. */
    replaceContacts(list) {
      const ids = new Set(list.map((c) => c.id));
      for (const contact of contacts.values()) if (!ids.has(contact.id)) contact.removed = true;
      for (const contact of list) contacts.set(contact.id, { ...contacts.get(contact.id), ...contact, removed: false });
    },

    setPresence(id, online, lastSeen) {
      const contact = contacts.get(id);
      if (!contact) return false;
      contact.online = online;
      if (lastSeen !== undefined) contact.last_seen = lastSeen;
      return true;
    },

    /** Returns false for a duplicate (same id, or a re-sent copy of the same message). */
    addMessage(message) {
      if (messages.has(message.id)) return false;
      if (message.client_id && !message.mine) {
        for (const other of messages.values()) {
          if (!other.mine && other.sender_id === message.sender_id && other.client_id === message.client_id) return false;
        }
      }
      messages.set(message.id, { ...MESSAGE_DEFAULTS, ...message });
      return true;
    },

    /** A message in this chat by its client id (the id both phones know it by). */
    byClientId(conversationId, clientId) {
      for (const message of messages.values()) {
        if (message.conversation_id === conversationId && message.client_id === clientId && shown(message)) return message;
      }
      return null;
    },

    applyEdit(id, body) {
      const message = messages.get(id);
      if (!message || message.deleted) return false;
      Object.assign(message, { body, edited: true });
      return true;
    },

    /** Deleted for everyone: the row stays as "This message was deleted". */
    applyDelete(id) {
      const message = messages.get(id);
      if (!message) return false;
      Object.assign(message, { body: null, deleted: true, starred: false, reply_body: null });
      dropReactions(message.conversation_id, message.client_id);
      return true;
    },

    /** Deleted for me: gone from this phone only. */
    removeMessage(id) {
      const message = messages.get(id);
      if (!message) return false;
      messages.delete(id);
      dropReactions(message.conversation_id, message.client_id);
      return true;
    },

    /** One reaction per person per message; `emoji` null takes it back. */
    setReaction(conversationId, messageId, senderId, emoji) {
      const key = reactionKey(conversationId, messageId, senderId);
      if (!emoji) return reactions.delete(key);
      if (reactions.get(key)?.emoji === emoji) return false;
      reactions.set(key, { conversation_id: conversationId, message_id: messageId, sender_id: senderId, emoji });
      return true;
    },

    /** { [message client id]: [{ sender_id, emoji }] } for one chat. */
    reactions(conversationId) {
      const out = {};
      for (const reaction of reactions.values()) {
        if (reaction.conversation_id !== conversationId) continue;
        (out[reaction.message_id] ||= []).push({ sender_id: reaction.sender_id, emoji: reaction.emoji });
      }
      return out;
    },

    setStarred(id, starred) {
      const message = messages.get(id);
      if (!message || message.deleted) return false;
      message.starred = !!starred;
      return true;
    },

    starred: () => [...messages.values()].filter((m) => m.starred && !m.deleted).sort((a, b) => b.created_at - a.created_at),

    /** A view-once message was opened: its text is gone for good. */
    markOpened(id) {
      const message = messages.get(id);
      if (!message || !message.once || message.opened) return false;
      Object.assign(message, { body: null, opened: true });
      return true;
    },

    /** Disappearing messages past their time. Returns the chats that changed. */
    deleteExpired(at) {
      const changed = new Set();
      for (const message of [...messages.values()]) {
        if (message.expires_at && message.expires_at <= at) {
          messages.delete(message.id);
          dropReactions(message.conversation_id, message.client_id);
          changed.add(message.conversation_id);
        }
      }
      return [...changed];
    },

    /** Messages containing `query` (any case), newest first. View-once and deleted ones never match. */
    search(query, limit = 50) {
      const needle = String(query).trim().toLowerCase();
      if (!needle) return [];
      return [...messages.values()]
        .filter((m) => m.kind === "text" && !m.deleted && !m.once && m.body && m.body.toLowerCase().includes(needle))
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, limit);
    },

    markSent(clientId, serverId, sentAt) {
      for (const message of messages.values()) {
        if (message.mine && message.client_id === clientId) {
          // A delivered reaction, edit or delete has done its job.
          if (message.kind === "control") {
            messages.delete(message.id);
            return message.conversation_id;
          }
          message.server_id = serverId;
          if (message.status === "sending") message.status = "sent";
          if (sentAt) message.created_at = sentAt;
          // The sender can't reopen a view-once message either.
          if (message.once) message.body = null;
          return message.conversation_id;
        }
      }
      return null;
    },

    /** Two ticks. Returns the conversations that changed. */
    markRead(serverIds) {
      const wanted = new Set(serverIds);
      const changed = new Set();
      for (const message of messages.values()) {
        if (message.mine && wanted.has(message.server_id) && message.status !== "read") {
          message.status = "read";
          changed.add(message.conversation_id);
        }
      }
      return [...changed];
    },

    outbox: () => sortByTime([...messages.values()].filter((m) => m.mine && m.status === "sending")),

    messages(conversationId, limit = 200) {
      return sortByTime([...messages.values()].filter((m) => m.conversation_id === conversationId && shown(m))).slice(-limit);
    },

    /** One row per chat: one-to-one chats and groups together, newest first. */
    conversations() {
      const unreadIn = (id) => this.messages(id).filter((m) => !m.mine && !m.seen && m.kind === "text").length;
      const rows = [];
      for (const contact of contacts.values()) {
        const list = this.messages(contact.conversation_id);
        if (contact.removed && !list.length) continue;
        rows.push({ contact, last: list[list.length - 1] || null, unread: unreadIn(contact.conversation_id) });
      }
      for (const group of groups.values()) {
        const list = this.messages(group.id);
        rows.push({ group, last: list[list.length - 1] || null, unread: unreadIn(group.id) });
      }
      return rows.sort((a, b) => (b.last?.created_at || 0) - (a.last?.created_at || 0));
    },

    markSeen(conversationId) {
      let count = 0;
      for (const message of messages.values()) {
        if (message.conversation_id === conversationId && !message.mine && !message.seen && shown(message)) {
          message.seen = true;
          count += 1;
        }
      }
      return count;
    },

    /** Read receipts still to send: [{ conversation_id, ids }]. */
    pendingReceipts() {
      const groups = new Map();
      for (const message of messages.values()) {
        if (!message.mine && message.seen && !message.receipt_sent && message.status === "received") {
          if (!groups.has(message.conversation_id)) groups.set(message.conversation_id, []);
          groups.get(message.conversation_id).push(message.id);
        }
      }
      return [...groups].map(([conversation_id, ids]) => ({ conversation_id, ids }));
    },

    markReceiptsSent(ids) {
      for (const id of ids) {
        const message = messages.get(id);
        if (message) message.receipt_sent = true;
      }
    },

    /** Messages from them not yet seen, oldest first (the newest `limit`), for a notification. */
    unread(conversationId, limit = 8) {
      return sortByTime([...messages.values()].filter((m) => m.conversation_id === conversationId && !m.mine && !m.seen && m.kind === "text")).slice(-limit);
    },

    // --- groups ---------------------------------------------------------

    groups: () => [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)),
    group: (id) => groups.get(id) || null,

    /** The server's list is the truth: groups missing from it have been left. */
    replaceGroups(list) {
      groups.clear();
      for (const group of list) groups.set(group.id, group);
    },

    saveGroup(group) {
      groups.set(group.id, group);
    },
    removeGroup(id) {
      groups.delete(id);
    },

    /** Small settings that belong with the chats (e.g. people passed in Explore). */
    getValue: (key) => values.get(key) ?? null,
    setValue(key, value) {
      values.set(key, value);
    },

    clear() {
      contacts.clear();
      messages.clear();
      values.clear();
      reactions.clear();
      groups.clear();
    },
  };
}
