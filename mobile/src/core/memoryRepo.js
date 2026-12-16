// In-memory storage with the same methods as the phone's SQLite store
// (src/data/sqliteRepo.js). Used by tests, and the reference for that contract.
//
// Contact: { id, username, identity_pk, kex_pk, kex_key_signature, conversation_id,
//            online, last_seen (ms|null), removed }
// Message: { id, server_id, client_id, conversation_id, sender_id, mine, body,
//            created_at (ms), status: sending|sent|read|received|undecryptable,
//            seen, receipt_sent }

export function createMemoryRepo() {
  const contacts = new Map();
  const messages = new Map();
  const values = new Map();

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
      messages.set(message.id, { seen: false, receipt_sent: false, server_id: null, ...message });
      return true;
    },

    markSent(clientId, serverId, sentAt) {
      for (const message of messages.values()) {
        if (message.mine && message.client_id === clientId) {
          message.server_id = serverId;
          if (message.status === "sending") message.status = "sent";
          if (sentAt) message.created_at = sentAt;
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
      return sortByTime([...messages.values()].filter((m) => m.conversation_id === conversationId)).slice(-limit);
    },

    /** One row per contact that has a chat or is a current contact, newest first. */
    conversations() {
      const rows = [];
      for (const contact of contacts.values()) {
        const list = this.messages(contact.conversation_id);
        if (contact.removed && !list.length) continue;
        rows.push({
          contact,
          last: list[list.length - 1] || null,
          unread: list.filter((m) => !m.mine && !m.seen).length,
        });
      }
      return rows.sort((a, b) => (b.last?.created_at || 0) - (a.last?.created_at || 0));
    },

    markSeen(conversationId) {
      let count = 0;
      for (const message of messages.values()) {
        if (message.conversation_id === conversationId && !message.mine && !message.seen) {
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
      return sortByTime([...messages.values()].filter((m) => m.conversation_id === conversationId && !m.mine && !m.seen)).slice(-limit);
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
    },
  };
}
