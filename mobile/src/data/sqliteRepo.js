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
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  visibility TEXT NOT NULL,
  invite_code TEXT NOT NULL,
  members TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reactions (
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  PRIMARY KEY (conversation_id, message_id, sender_id)
);
`;

// Columns added after the first release. SQLite can't "ADD COLUMN IF NOT EXISTS",
// so each is added only when the table doesn't have it yet.
const MESSAGE_COLUMNS = [
  ["kind", "TEXT NOT NULL DEFAULT 'text'"],
  ["payload", "TEXT"],
  ["reply_to", "TEXT"],
  ["reply_from", "TEXT"],
  ["reply_body", "TEXT"],
  ["forwarded", "INTEGER NOT NULL DEFAULT 0"],
  ["once", "INTEGER NOT NULL DEFAULT 0"],
  ["opened", "INTEGER NOT NULL DEFAULT 0"],
  ["edited", "INTEGER NOT NULL DEFAULT 0"],
  ["deleted", "INTEGER NOT NULL DEFAULT 0"],
  ["starred", "INTEGER NOT NULL DEFAULT 0"],
  ["expires_at", "INTEGER"],
];
const FLAGS = ["mine", "seen", "receipt_sent", "forwarded", "once", "opened", "edited", "deleted", "starred"];

const contactRow = (row) => row && { ...row, online: !!row.online, removed: !!row.removed };
function groupRow(row) {
  if (!row) return row;
  let members = [];
  try {
    members = JSON.parse(row.members) || [];
  } catch {
    members = [];
  }
  return { ...row, members };
}

function messageRow(row) {
  if (!row) return row;
  const out = { ...row };
  for (const flag of FLAGS) out[flag] = !!row[flag];
  return out;
}

export function createSqliteRepo(name = "timbachat.db") {
  const db = SQLite.openDatabaseSync(name);
  db.execSync(SCHEMA);
  const existing = new Set(db.getAllSync("PRAGMA table_info(messages)").map((column) => column.name));
  for (const [column, type] of MESSAGE_COLUMNS) {
    if (!existing.has(column)) db.execSync(`ALTER TABLE messages ADD COLUMN ${column} ${type}`);
  }
  db.execSync("CREATE INDEX IF NOT EXISTS messages_expiry ON messages (expires_at) WHERE expires_at IS NOT NULL");

  const all = (sql, ...params) => db.getAllSync(sql, params);
  const one = (sql, ...params) => messageRow(db.getFirstSync(sql, params));
  const dropReactions = (conversationId, messageId) =>
    db.runSync("DELETE FROM reactions WHERE conversation_id = ? AND message_id = ?", [conversationId, messageId]);
  const saveGroup = (group) => {
    db.runSync(
      `INSERT INTO groups (id, name, visibility, invite_code, members) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, visibility = excluded.visibility,
         invite_code = excluded.invite_code, members = excluded.members`,
      [group.id, group.name, group.visibility, group.invite_code, JSON.stringify(group.members || [])],
    );
  };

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
        `INSERT OR IGNORE INTO messages (id, server_id, client_id, conversation_id, sender_id, mine, body, created_at, status, seen, receipt_sent,
           kind, payload, reply_to, reply_from, reply_body, forwarded, once, opened, edited, deleted, starred, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)`,
        [m.id, m.server_id ?? null, m.client_id ?? null, m.conversation_id, m.sender_id, m.mine ? 1 : 0, m.body ?? null, m.created_at, m.status, m.seen ? 1 : 0,
          m.kind || "text", m.payload ?? null, m.reply_to ?? null, m.reply_from ?? null, m.reply_body ?? null,
          m.forwarded ? 1 : 0, m.once ? 1 : 0, m.expires_at ?? null],
      );
      return result.changes > 0;
    },

    byClientId: (conversationId, clientId) =>
      one("SELECT * FROM messages WHERE conversation_id = ? AND client_id = ? AND kind != 'control'", conversationId, clientId),

    applyEdit: (id, body) => db.runSync("UPDATE messages SET body = ?, edited = 1 WHERE id = ? AND deleted = 0", [body, id]).changes > 0,

    applyDelete(id) {
      const row = db.getFirstSync("SELECT conversation_id, client_id FROM messages WHERE id = ?", [id]);
      if (!row) return false;
      db.runSync("UPDATE messages SET body = NULL, deleted = 1, starred = 0, reply_body = NULL WHERE id = ?", [id]);
      dropReactions(row.conversation_id, row.client_id);
      return true;
    },

    removeMessage(id) {
      const row = db.getFirstSync("SELECT conversation_id, client_id FROM messages WHERE id = ?", [id]);
      if (!row) return false;
      db.runSync("DELETE FROM messages WHERE id = ?", [id]);
      dropReactions(row.conversation_id, row.client_id);
      return true;
    },

    setReaction(conversationId, messageId, senderId, emoji) {
      if (!emoji) {
        return db.runSync("DELETE FROM reactions WHERE conversation_id = ? AND message_id = ? AND sender_id = ?", [conversationId, messageId, senderId]).changes > 0;
      }
      const current = db.getFirstSync("SELECT emoji FROM reactions WHERE conversation_id = ? AND message_id = ? AND sender_id = ?", [conversationId, messageId, senderId]);
      if (current?.emoji === emoji) return false;
      db.runSync(
        `INSERT INTO reactions (conversation_id, message_id, sender_id, emoji) VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation_id, message_id, sender_id) DO UPDATE SET emoji = excluded.emoji`,
        [conversationId, messageId, senderId, emoji],
      );
      return true;
    },

    reactions(conversationId) {
      const out = {};
      for (const row of all("SELECT message_id, sender_id, emoji FROM reactions WHERE conversation_id = ?", conversationId)) {
        (out[row.message_id] ||= []).push({ sender_id: row.sender_id, emoji: row.emoji });
      }
      return out;
    },

    setStarred: (id, starred) => db.runSync("UPDATE messages SET starred = ? WHERE id = ? AND deleted = 0", [starred ? 1 : 0, id]).changes > 0,

    starred: () => all("SELECT * FROM messages WHERE starred = 1 AND deleted = 0 ORDER BY created_at DESC").map(messageRow),

    markOpened: (id) => db.runSync("UPDATE messages SET body = NULL, opened = 1 WHERE id = ? AND once = 1 AND opened = 0", [id]).changes > 0,

    deleteExpired(at) {
      const rows = all("SELECT id, conversation_id, client_id FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ?", at);
      if (!rows.length) return [];
      db.withTransactionSync(() => {
        for (const row of rows) {
          db.runSync("DELETE FROM messages WHERE id = ?", [row.id]);
          dropReactions(row.conversation_id, row.client_id);
        }
      });
      return [...new Set(rows.map((row) => row.conversation_id))];
    },

    search(query, limit = 50) {
      const needle = String(query).trim().toLowerCase();
      if (!needle) return [];
      // instr() rather than LIKE, so % and _ in the query are plain characters.
      return all(
        "SELECT * FROM messages WHERE kind = 'text' AND deleted = 0 AND once = 0 AND body IS NOT NULL AND instr(lower(body), ?) > 0 ORDER BY created_at DESC LIMIT ?",
        needle, limit,
      ).map(messageRow);
    },

    markSent(clientId, serverId, sentAt) {
      const row = db.getFirstSync("SELECT id, conversation_id, kind FROM messages WHERE mine = 1 AND client_id = ?", [clientId]);
      if (!row) return null;
      // A delivered reaction, edit or delete has done its job.
      if (row.kind === "control") {
        db.runSync("DELETE FROM messages WHERE id = ?", [row.id]);
        return row.conversation_id;
      }
      db.runSync(
        `UPDATE messages SET server_id = ?, status = CASE WHEN status = 'sending' THEN 'sent' ELSE status END,
           created_at = COALESCE(?, created_at), body = CASE WHEN once = 1 THEN NULL ELSE body END
         WHERE mine = 1 AND client_id = ?`,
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
      all("SELECT * FROM (SELECT * FROM messages WHERE conversation_id = ? AND kind != 'control' ORDER BY created_at DESC LIMIT ?) ORDER BY created_at", conversationId, limit).map(messageRow),

    conversations() {
      const counts = `
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = %ID% AND m.mine = 0 AND m.seen = 0 AND m.kind = 'text') AS unread,
        (SELECT m.id FROM messages m WHERE m.conversation_id = %ID% AND m.kind != 'control' ORDER BY m.created_at DESC LIMIT 1) AS last_id`;
      const last = (id) => (id ? messageRow(db.getFirstSync("SELECT * FROM messages WHERE id = ?", [id])) : null);
      const rows = all(`
        SELECT c.*, ${counts.replaceAll("%ID%", "c.conversation_id")}
        FROM contacts c
        WHERE c.removed = 0 OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.conversation_id AND m.kind != 'control')`);
      const out = rows.map(({ unread, last_id, ...contact }) => ({ contact: contactRow(contact), last: last(last_id), unread }));
      for (const row of all(`SELECT g.*, ${counts.replaceAll("%ID%", "g.id")} FROM groups g`)) {
        const { unread, last_id, ...group } = row;
        out.push({ group: groupRow(group), last: last(last_id), unread });
      }
      return out.sort((a, b) => (b.last?.created_at || 0) - (a.last?.created_at || 0));
    },

    markSeen: (conversationId) =>
      db.runSync("UPDATE messages SET seen = 1 WHERE conversation_id = ? AND mine = 0 AND seen = 0 AND kind != 'control'", [conversationId]).changes,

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
      all("SELECT * FROM (SELECT * FROM messages WHERE conversation_id = ? AND mine = 0 AND seen = 0 AND kind = 'text' ORDER BY created_at DESC LIMIT ?) ORDER BY created_at", conversationId, limit).map(messageRow),

    // --- groups ---------------------------------------------------------

    groups: () => all("SELECT * FROM groups ORDER BY name").map(groupRow),
    group: (id) => groupRow(db.getFirstSync("SELECT * FROM groups WHERE id = ?", [id])),

    replaceGroups(list) {
      db.withTransactionSync(() => {
        db.runSync("DELETE FROM groups");
        for (const group of list) saveGroup(group);
      });
    },
    saveGroup,
    removeGroup: (id) => { db.runSync("DELETE FROM groups WHERE id = ?", [id]); },

    getValue: (key) => db.getFirstSync("SELECT value FROM kv WHERE key = ?", [key])?.value ?? null,
    setValue(key, value) {
      db.runSync("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);
    },

    clear() {
      db.execSync("DELETE FROM messages; DELETE FROM contacts; DELETE FROM kv; DELETE FROM reactions; DELETE FROM groups;");
    },
  };
}
