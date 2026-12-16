// Chats live here, in a SQLite file in the app's private storage (encrypted at rest
// by Android). Same methods as src/core/memoryRepo.js, which documents the shapes.
import * as SQLite from "expo-sqlite";

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL,
  identity_pk TEXT NOT NULL,
  kex_pk TEXT NOT NULL,
  kex_key_signature TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  online INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER,
  removed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS contacts_conversation ON contacts (conversation_id);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,
  server_id TEXT,
  client_id TEXT,
  conversation_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  mine INTEGER NOT NULL,
  body TEXT,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0,
  receipt_sent INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS messages_server ON messages (server_id);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS messages_incoming_once ON messages (sender_id, client_id) WHERE mine = 0 AND client_id IS NOT NULL;
`;

const contactRow = (row) => row && { ...row, online: !!row.online, removed: !!row.removed };
const messageRow = (row) => row && { ...row, mine: !!row.mine, seen: !!row.seen, receipt_sent: !!row.receipt_sent };

export function createSqliteRepo(name = "timbachat.db") {
  const db = SQLite.openDatabaseSync(name);
  db.execSync(SCHEMA);

  const all = (sql, ...params) => db.getAllSync(sql, params);

  return {
    contacts: () => all("SELECT * FROM contacts WHERE removed = 0 ORDER BY username").map(contactRow),
    contactById: (id) => contactRow(db.getFirstSync("SELECT * FROM contacts WHERE id = ?", [id])),
    contactByConversation: (conversationId) =>
      contactRow(db.getFirstSync("SELECT * FROM contacts WHERE conversation_id = ? AND removed = 0", [conversationId])),

    replaceContacts(list) {
      db.withTransactionSync(() => {
        db.runSync("UPDATE contacts SET removed = 1");
        for (const c of list) {
          db.runSync(
            `INSERT INTO contacts (id, username, identity_pk, kex_pk, kex_key_signature, conversation_id, online, last_seen, removed)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
             ON CONFLICT(id) DO UPDATE SET username = excluded.username, identity_pk = excluded.identity_pk, kex_pk = excluded.kex_pk,
               kex_key_signature = excluded.kex_key_signature, conversation_id = excluded.conversation_id, online = excluded.online,
               last_seen = excluded.last_seen, removed = 0`,
            [c.id, c.username, c.identity_pk, c.kex_pk, c.kex_key_signature, c.conversation_id, c.online ? 1 : 0, c.last_seen ?? null],
          );
        }
      });
    },

    setPresence(id, online, lastSeen) {
      const result = lastSeen === undefined
        ? db.runSync("UPDATE contacts SET online = ? WHERE id = ?", [online ? 1 : 0, id])
        : db.runSync("UPDATE contacts SET online = ?, last_seen = ? WHERE id = ?", [online ? 1 : 0, lastSeen ?? null, id]);
      return result.changes > 0;
    },

    addMessage(m) {
      const result = db.runSync(
        `INSERT OR IGNORE INTO messages (id, server_id, client_id, conversation_id, sender_id, mine, body, created_at, status, seen, receipt_sent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [m.id, m.server_id ?? null, m.client_id ?? null, m.conversation_id, m.sender_id, m.mine ? 1 : 0, m.body ?? null, m.created_at, m.status, m.seen ? 1 : 0],
      );
      return result.changes > 0;
    },

    markSent(clientId, serverId, sentAt) {
      const row = db.getFirstSync("SELECT conversation_id FROM messages WHERE mine = 1 AND client_id = ?", [clientId]);
      if (!row) return null;
      db.runSync(
        `UPDATE messages SET server_id = ?, status = CASE WHEN status = 'sending' THEN 'sent' ELSE status END,
           created_at = COALESCE(?, created_at) WHERE mine = 1 AND client_id = ?`,
        [serverId, Number.isFinite(sentAt) ? sentAt : null, clientId],
      );
      return row.conversation_id;
    },

    markRead(serverIds) {
      if (!serverIds.length) return [];
      const marks = serverIds.map(() => "?").join(",");
      const changed = all(`SELECT DISTINCT conversation_id FROM messages WHERE mine = 1 AND status != 'read' AND server_id IN (${marks})`, ...serverIds);
      db.runSync(`UPDATE messages SET status = 'read' WHERE mine = 1 AND server_id IN (${marks})`, serverIds);
      return changed.map((row) => row.conversation_id);
    },

    outbox: () => all("SELECT * FROM messages WHERE mine = 1 AND status = 'sending' ORDER BY created_at").map(messageRow),

    messages: (conversationId, limit = 200) =>
      all("SELECT * FROM (SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?) ORDER BY created_at", conversationId, limit).map(messageRow),

    conversations() {
      const rows = all(`
        SELECT c.*,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.conversation_id AND m.mine = 0 AND m.seen = 0) AS unread,
          (SELECT m.id FROM messages m WHERE m.conversation_id = c.conversation_id ORDER BY m.created_at DESC LIMIT 1) AS last_id
        FROM contacts c
        WHERE c.removed = 0 OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.conversation_id)`);
      return rows
        .map(({ unread, last_id, ...contact }) => ({
          contact: contactRow(contact),
          last: last_id ? messageRow(db.getFirstSync("SELECT * FROM messages WHERE id = ?", [last_id])) : null,
          unread,
        }))
        .sort((a, b) => (b.last?.created_at || 0) - (a.last?.created_at || 0));
    },

    markSeen: (conversationId) =>
      db.runSync("UPDATE messages SET seen = 1 WHERE conversation_id = ? AND mine = 0 AND seen = 0", [conversationId]).changes,

    pendingReceipts() {
      const groups = new Map();
      for (const row of all("SELECT id, conversation_id FROM messages WHERE mine = 0 AND seen = 1 AND receipt_sent = 0 AND status = 'received'")) {
        if (!groups.has(row.conversation_id)) groups.set(row.conversation_id, []);
        groups.get(row.conversation_id).push(row.id);
      }
      return [...groups].map(([conversation_id, ids]) => ({ conversation_id, ids }));
    },

    markReceiptsSent(ids) {
      if (!ids.length) return;
      db.runSync(`UPDATE messages SET receipt_sent = 1 WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
    },

    unread: (conversationId, limit = 8) =>
      all("SELECT * FROM (SELECT * FROM messages WHERE conversation_id = ? AND mine = 0 AND seen = 0 ORDER BY created_at DESC LIMIT ?) ORDER BY created_at", conversationId, limit).map(messageRow),

    getValue: (key) => db.getFirstSync("SELECT value FROM kv WHERE key = ?", [key])?.value ?? null,
    setValue(key, value) {
      db.runSync("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);
    },

    clear() {
      db.execSync("DELETE FROM messages; DELETE FROM contacts; DELETE FROM kv;");
    },
  };
}
