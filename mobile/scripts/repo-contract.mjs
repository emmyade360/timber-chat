// The phone's SQLite store and the in-memory store must behave the same.
//   node --import ./scripts/support/hooks.mjs scripts/repo-contract.mjs
import { createMemoryRepo } from "../src/core/memoryRepo.js";
import { createSqliteRepo } from "../src/data/sqliteRepo.js";

let failures = 0;
const check = (ok, label) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failures += 1; };

function contract(name, repo) {
  console.log(`\n${name}`);
  const contact = (id, username, conversation_id, extra = {}) => ({ id, username, identity_pk: "i", kex_pk: "k", kex_key_signature: "s", conversation_id, online: false, last_seen: null, ...extra });
  repo.replaceContacts([contact("u1", "tobi", "c1"), contact("u2", "ada", "c2", { online: true })]);
  check(repo.contacts().map((c) => c.username).join() === "ada,tobi", "contacts are listed by name");
  check(repo.contactByConversation("c2")?.id === "u2" && repo.contactById("u1")?.username === "tobi", "contacts are found by conversation and id");
  check(repo.contactById("u2").online === true, "online is a boolean");
  check(repo.setPresence("u1", false, 1000) && repo.contactById("u1").last_seen === 1000, "presence and last seen update");
  check(repo.setPresence("nobody", true) === false, "presence for a stranger is ignored");

  check(repo.addMessage({ id: "in1", client_id: "x1", conversation_id: "c1", sender_id: "u1", mine: false, body: "hi", created_at: 100, status: "received" }), "an incoming message is stored");
  check(!repo.addMessage({ id: "in1", conversation_id: "c1", sender_id: "u1", mine: false, body: "hi", created_at: 100, status: "received" }), "the same id is not stored twice");
  check(!repo.addMessage({ id: "in1-resent", client_id: "x1", conversation_id: "c1", sender_id: "u1", mine: false, body: "hi", created_at: 101, status: "received" }), "a resent copy is not stored twice");
  repo.addMessage({ id: "m1", client_id: "m1", conversation_id: "c1", sender_id: "me", mine: true, body: "hello", created_at: 200, status: "sending" });
  check(repo.outbox().length === 1 && repo.outbox()[0].mine === true, "an unsent message waits in the outbox");
  check(repo.markSent("m1", "srv1", 250) === "c1" && repo.outbox().length === 0, "markSent clears the outbox");
  const sent = repo.messages("c1").find((m) => m.id === "m1");
  check(sent.status === "sent" && sent.server_id === "srv1" && sent.created_at === 250, "one tick, server id and server time recorded");
  check(repo.markRead(["srv1", "unknown"]).join() === "c1" && repo.messages("c1").find((m) => m.id === "m1").status === "read", "two ticks by server id");
  check(repo.markRead(["srv1"]).length === 0, "reading twice changes nothing");

  let rows = repo.conversations();
  check(rows[0].contact.id === "u1" && rows[0].unread === 1 && rows[0].last.id === "m1", "conversations show last message and unread");
  check(rows.length === 2 && rows[1].last === null, "a contact without messages is listed");
  check(repo.pendingReceipts().length === 0, "nothing to receipt before reading");
  check(repo.markSeen("c1") === 1 && repo.conversations()[0].unread === 0, "opening a chat clears unread");
  const pending = repo.pendingReceipts();
  check(pending.length === 1 && pending[0].ids.join() === "in1", "a read receipt is due");
  repo.markReceiptsSent(["in1"]);
  check(repo.pendingReceipts().length === 0, "and is sent once");
  repo.addMessage({ id: "bad", conversation_id: "c1", sender_id: "u1", mine: false, body: null, created_at: 300, status: "undecryptable" });
  repo.markSeen("c1");
  check(repo.pendingReceipts().length === 0, "no receipt for a message that couldn't be opened");
  check(repo.messages("c1").map((m) => m.id).join() === "in1,m1,bad", "messages are in time order");
  check(repo.messages("c1", 2).map((m) => m.id).join() === "m1,bad", "a limit keeps the newest");

  repo.replaceContacts([contact("u2", "ada", "c2")]);
  check(repo.contacts().length === 1 && repo.contactByConversation("c1") === null, "a removed contact leaves the list");
  rows = repo.conversations();
  check(rows.some((r) => r.contact.id === "u1" && r.contact.removed && r.last), "but the chat history stays");
  // Release 1: reactions, edits, deletes, stars, view once, disappearing, search.
  repo.replaceContacts([contact("u2", "ada", "c2")]);
  repo.addMessage({ id: "a1", client_id: "ca1", conversation_id: "c2", sender_id: "u2", mine: false, body: "Lunch at 1? 100% sure_", created_at: 1000, status: "received" });
  repo.addMessage({ id: "b1", client_id: "b1", conversation_id: "c2", sender_id: "me", mine: true, body: "Yes", created_at: 1100, status: "sent",
    reply_to: "ca1", reply_from: "u2", reply_body: "Lunch at 1?", forwarded: true });
  const reply = repo.messages("c2").find((m) => m.id === "b1");
  check(reply.reply_to === "ca1" && reply.reply_body === "Lunch at 1?" && reply.forwarded === true && reply.deleted === false, "replies and forwards keep their details");
  check(repo.byClientId("c2", "ca1")?.id === "a1" && repo.byClientId("c1", "ca1") === null, "a message is found by its client id, in its own chat only");

  repo.addMessage({ id: "ctl1", client_id: "ctl1", conversation_id: "c2", sender_id: "me", mine: true, body: null, kind: "control", payload: "{}", created_at: 1200, status: "sending" });
  check(repo.outbox().some((m) => m.id === "ctl1") && !repo.messages("c2").some((m) => m.id === "ctl1"), "a reaction waits in the outbox but never shows as a bubble");
  check(repo.conversations().find((r) => r.contact.id === "u2").last.id === "b1", "and isn't the chat's last message");
  check(repo.markSent("ctl1", "srv-ctl", 1250) === "c2" && !repo.outbox().some((m) => m.id === "ctl1"), "once delivered it's gone");

  repo.setReaction("c2", "ca1", "me", "👍");
  check(repo.setReaction("c2", "ca1", "me", "👍") === false, "repeated reactions are idempotent");
  repo.setReaction("c2", "ca1", "u2", "❤️");
  repo.setReaction("c2", "ca1", "me", "😂");
  let reacts = repo.reactions("c2").ca1 || [];
  check(reacts.length === 2 && reacts.some((r) => r.sender_id === "me" && r.emoji === "😂"), "one reaction each, and a new one replaces yours");
  repo.setReaction("c2", "ca1", "u2", null);
  check((repo.reactions("c2").ca1 || []).length === 1, "a reaction can be taken back");

  check(repo.applyEdit("b1", "Yes, at 1") && repo.messages("c2").find((m) => m.id === "b1").edited === true, "an edit changes the text and says so");
  check(repo.setStarred("a1", true) && repo.starred().map((m) => m.id).join() === "a1", "starred messages are listed");
  check(repo.applyDelete("a1"), "deleted for everyone");
  const gone = repo.messages("c2").find((m) => m.id === "a1");
  check(gone.deleted === true && gone.body === null && gone.starred === false, "leaves a 'deleted' row without its text");
  check(!(repo.reactions("c2").ca1), "and takes its reactions with it");
  check(!repo.applyEdit("a1", "sneaky"), "a deleted message can't be edited back");
  check(repo.removeMessage("b1") && !repo.messages("c2").some((m) => m.id === "b1"), "delete for me removes it from this phone");

  repo.addMessage({ id: "o1", client_id: "o1", conversation_id: "c2", sender_id: "me", mine: true, body: "secret", once: true, created_at: 1300, status: "sending" });
  repo.markSent("o1", "srv-o1", 1310);
  check(repo.messages("c2").find((m) => m.id === "o1").body === null, "the sender can't reopen a view-once message");
  repo.addMessage({ id: "o2", client_id: "co2", conversation_id: "c2", sender_id: "u2", mine: false, body: "for your eyes", once: true, created_at: 1400, status: "received" });
  check(repo.markOpened("o2") && repo.messages("c2").find((m) => m.id === "o2").body === null, "opening a view-once message wipes it");
  check(!repo.markOpened("o2"), "it opens only once");

  repo.addMessage({ id: "t1", client_id: "ct1", conversation_id: "c2", sender_id: "u2", mine: false, body: "brb", created_at: 1500, status: "received", expires_at: 5000 });
  check(repo.deleteExpired(4999).length === 0 && repo.deleteExpired(5000).join() === "c2", "disappearing messages go at their time");
  check(!repo.messages("c2").some((m) => m.id === "t1"), "and are really gone");

  repo.addMessage({ id: "s1", client_id: "cs1", conversation_id: "c2", sender_id: "u2", mine: false, body: "Meet at the ROOFTOP 50% off", created_at: 1600, status: "received" });
  check(repo.search("rooftop").map((m) => m.id).join() === "s1", "search ignores case");
  check(repo.search("50%").length === 1 && repo.search("%").length === 1 && repo.search("_").length === 0, "% and _ are plain characters");
  check(repo.search("secret").length === 0 && repo.search("eyes").length === 0, "view-once text never shows in search");

  // Groups sit in the same chat list as one-to-one chats.
  const group = { id: "g1", name: "Lagos Runners", visibility: "public", invite_code: "abc123",
    members: [{ id: "u2", username: "ada", identity_pk: "i", kex_pk: "k", kex_key_signature: "s", admin: true }] };
  repo.replaceGroups([group]);
  check(repo.group("g1")?.name === "Lagos Runners" && repo.groups().length === 1, "a group is stored and read back");
  check(repo.group("g1").members[0].username === "ada", "with its members");
  repo.addMessage({ id: "gm1", client_id: "gm1", conversation_id: "g1", sender_id: "u2", mine: false, body: "Run at 6?", created_at: 2000, status: "received" });
  const groupRow = repo.conversations().find((row) => row.group?.id === "g1");
  check(!!groupRow && groupRow.last.body === "Run at 6?" && groupRow.unread === 1, "the group shows in the chat list with its last message and unread count");
  check(repo.conversations().every((row) => (row.group ? !row.contact : !!row.contact)), "every row is either a contact or a group");
  check(repo.messages("g1").length === 1, "group messages are stored like any other");
  repo.saveGroup({ ...group, name: "Lagos Runners Club" });
  check(repo.group("g1").name === "Lagos Runners Club" && repo.groups().length === 1, "a rename replaces the group, not adds one");
  repo.removeGroup("g1");
  check(repo.group("g1") === null && !repo.conversations().some((row) => row.group), "leaving removes it from the list");
  repo.replaceGroups([group]);

  repo.clear();
  check(repo.conversations().length === 0 && repo.contacts().length === 0 && repo.groups().length === 0, "sign-out clears everything");
  check(Object.keys(repo.reactions("c2")).length === 0, "reactions included");
}

// A phone updating from 1.0.x: its chat database has the first schema. Opening it
// must add the new columns and keep every message.
{
  console.log("\nupgrading an old database");
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const dir = mkdtempSync("/tmp/timber-repo-");
  const path = `${dir}/old.db`;
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE messages (id TEXT PRIMARY KEY NOT NULL, server_id TEXT, client_id TEXT, conversation_id TEXT NOT NULL, sender_id TEXT NOT NULL,
    mine INTEGER NOT NULL, body TEXT, created_at INTEGER NOT NULL, status TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0, receipt_sent INTEGER NOT NULL DEFAULT 0);
    INSERT INTO messages VALUES ('old1', 'srv', 'c-old1', 'c9', 'u9', 0, 'from 1.0.6', 10, 'received', 1, 1);`);
  old.close();
  const upgraded = createSqliteRepo(path);
  const kept = upgraded.messages("c9");
  check(kept.length === 1 && kept[0].body === "from 1.0.6" && kept[0].kind === "text" && kept[0].deleted === false, "old messages survive with the new fields filled in");
  upgraded.setReaction("c9", "c-old1", "me", "🙏");
  check((upgraded.reactions("c9")["c-old1"] || []).length === 1, "and can be reacted to");
  check(createSqliteRepo(path).messages("c9").length === 1, "opening it again changes nothing");
  rmSync(dir, { recursive: true, force: true });
}

contract("memory store", createMemoryRepo());
contract("SQLite store", createSqliteRepo());
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
