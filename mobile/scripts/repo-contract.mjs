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
  repo.clear();
  check(repo.conversations().length === 0 && repo.contacts().length === 0, "sign-out clears everything");
}

contract("memory store", createMemoryRepo());
contract("SQLite store", createSqliteRepo());
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
