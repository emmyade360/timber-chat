// End-to-end test of the app's core (sign-in, socket, encryption, outbox, ticks,
// presence) with two simulated phones against a running backend.
//
//   cd backend && FIRESTORE_PREFIX=timba_test_app_ cargo run   # with FIREBASE_SERVICE_ACCOUNT
//   cd mobile && node scripts/e2e-core.mjs                      # BASE=http://localhost:8080
//   REPO=sqlite node --import ./scripts/support/hooks.mjs scripts/e2e-core.mjs
//
// Every account it creates is deleted at the end.
import { createMnemonic, deriveIdentity } from "../src/crypto/identity.ts";
import { payloads, seal } from "../src/crypto/envelope.ts";
import { createApi } from "../src/core/api.js";
import { createSession } from "../src/core/session.js";
import { createChatClient } from "../src/core/chat.js";
import { createMemoryRepo } from "../src/core/memoryRepo.js";
import { wakeServer } from "../src/core/wake.js";

const BASE = process.env.BASE || "http://localhost:8787";
const tag = Math.random().toString(36).slice(2, 7);
let failures = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra !== "" ? `  (${extra})` : ""}`);
  if (!ok) failures += 1;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, ms = 8000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (predicate()) return true;
    await sleep(50);
  }
  return false;
}

const api = createApi({ baseUrl: BASE });
// REPO=sqlite runs the phone's SQLite store (needs --import ./scripts/support/hooks.mjs).
const makeRepo = process.env.REPO === "sqlite"
  ? (await import("../src/data/sqliteRepo.js")).createSqliteRepo
  : createMemoryRepo;
function phone(name) {
  const mnemonic = createMnemonic();
  const identity = deriveIdentity(mnemonic);
  const session = createSession({ api, identity });
  const repo = makeRepo();
  const chat = createChatClient({ session, identity, repo, wsUrl: BASE.replace(/^http/, "ws") + "/ws" });
  const events = [];
  chat.subscribe((type, data) => events.push({ type, data }));
  return { name, mnemonic, identity, session, repo, chat, events, username: `${name}_${tag}` };
}

check(await wakeServer(api, { delays: [0, 1] }), "the server wake check succeeds");
const dead = createApi({ baseUrl: "http://127.0.0.1:9" });
let attempts = 0;
check((await wakeServer(dead, { delays: [0, 0.1, 0.1], timeout: 500, onAttempt: () => (attempts += 1) })) === false && attempts === 3,
  "an unreachable server gives up after every try", attempts);

const ada = phone("ada");
const tobi = phone("tobi");
check(!(await ada.session.isRegistered()), "a new key has no account yet");
await ada.session.register(ada.username);
await tobi.session.register(tobi.username);
check(ada.session.username === ada.username, "ada registers through the app core");
let clash = null;
try { await phone("x").session.register(ada.username); } catch (error) { clash = error.status; }
check(clash === 409, "a taken username is reported", clash);

// Restoring from the phrase on a "new phone" signs into the same account.
const restored = createSession({ api, identity: deriveIdentity(ada.mnemonic) });
check((await restored.isRegistered()) && (await restored.login()).username === ada.username, "the recovery phrase restores the account");

// Contacts
const found = await ada.chat.search(tobi.username.slice(0, 6));
check(found.some((user) => user.username === tobi.username), "search finds tobi");
await ada.chat.requestContact(tobi.session.userId);
await tobi.chat.start();
await ada.chat.start();
check(await until(() => tobi.chat.status === "online" && ada.chat.status === "online"), "both sockets connect");
check(tobi.chat.requests.received.some((request) => request.user_id === ada.session.userId), "tobi has ada's request");
await tobi.chat.respond(tobi.chat.requests.received[0].id, true);
check(await until(() => ada.repo.contacts().length === 1), "ada's app learns about the acceptance live");
const conversation = ada.repo.contacts()[0].conversation_id;
check(tobi.repo.contactById(ada.session.userId)?.conversation_id === conversation, "both phones share the conversation");

// Live message, one tick, then two ticks
const deliveryStart = performance.now();
const sent = ada.chat.sendText(conversation, "See you at 5 then 👋");
check(sent.status === "sending", "a new message starts as sending");
check(await until(() => ada.repo.messages(conversation).at(-1).status === "sent"), "one tick once the server has it");
check(await until(() => tobi.repo.messages(conversation).some((m) => m.body === "See you at 5 then 👋")), "tobi's phone decrypts it");
console.log(`METRIC  encrypted send to observed recipient delivery: ${Math.round(performance.now() - deliveryStart)} ms (50 ms polling)`);
check(tobi.repo.conversations()[0].unread === 1, "it shows as unread for tobi");
tobi.chat.markRead(conversation);
check(tobi.repo.conversations()[0].unread === 0, "opening the chat clears unread");
check(await until(() => ada.repo.messages(conversation).at(-1).status === "read"), "two ticks after tobi reads it");

// Offline: the outbox holds a message until the socket is back
ada.chat.stop();
const queued = ada.chat.sendText(conversation, "written offline");
check(queued.status === "sending" && ada.repo.outbox().length === 1, "a message written offline waits in the outbox");
// Hosted behind a proxy (Render), a closed socket can take ~10 s to be noticed.
check(await until(() => tobi.repo.contactById(ada.session.userId)?.online === false, 20000), "tobi sees ada go offline");
ada.chat.start();
check(await until(() => tobi.repo.messages(conversation).some((m) => m.body === "written offline")), "it is delivered when ada reconnects");
check(await until(() => ada.repo.outbox().length === 0), "the outbox empties");

// The recipient was away: the message waits on the server
tobi.chat.stop();
await until(() => ada.repo.contactById(tobi.session.userId)?.online === false, 20000);
ada.chat.sendText(conversation, "you were away");
check(await until(() => ada.repo.messages(conversation).at(-1).status === "sent"), "one tick while tobi is away");
tobi.chat.start();
check(await until(() => tobi.repo.messages(conversation).some((m) => m.body === "you were away")), "tobi gets it on reconnect");
check(await until(() => ada.repo.contactById(tobi.session.userId)?.online === true), "ada sees tobi back online");

// A server restart or expired session signs in again silently
const before = await tobi.session.currentToken();
await tobi.session.logout();
const friends = await tobi.session.authed("/api/friends");
check(friends.friends.length === 1 && (await tobi.session.currentToken()) !== before, "an ended session renews itself");

// Duplicates from a resend are dropped
const count = tobi.repo.messages(conversation).length;
check(!tobi.repo.addMessage({ ...tobi.repo.messages(conversation).at(-1), id: "other-id" }), "a re-sent copy is not shown twice");
check(tobi.repo.messages(conversation).length === count, "message count unchanged");

// Release 1: replies, reactions, edits, deletes, view once, disappearing, forward, search
const find = (p, body) => p.repo.messages(conversation).find((m) => m.body === body);
const question = tobi.chat.sendText(conversation, "Jollof or fried rice?");
check(await until(() => !!find(ada, "Jollof or fried rice?")), "tobi asks");
const answer = ada.chat.sendText(conversation, "Jollof, always", { replyTo: find(ada, "Jollof or fried rice?") });
check(await until(() => find(tobi, "Jollof, always")?.reply_to === question.client_id), "ada's reply points at tobi's question on his phone");
check(find(tobi, "Jollof, always").reply_body === "Jollof or fried rice?", "with the quoted words");

ada.chat.react(conversation, find(ada, "Jollof or fried rice?"), "😂");
check(await until(() => tobi.repo.reactions(conversation)[question.client_id]?.[0]?.emoji === "😂"), "tobi sees ada's reaction");
check(!tobi.repo.messages(conversation).some((m) => m.kind === "control") && !ada.repo.outbox().length, "reactions never show as messages, and leave the outbox once sent");
ada.chat.react(conversation, find(ada, "Jollof or fried rice?"), null);
check(await until(() => !tobi.repo.reactions(conversation)[question.client_id]), "and sees it taken back");

await until(() => ada.repo.messages(conversation).find((m) => m.client_id === answer.client_id)?.status !== "sending");
check(ada.chat.editMessage(conversation, ada.repo.messages(conversation).find((m) => m.client_id === answer.client_id), "Jollof, always. Party jollof"), "ada edits her answer");
check(await until(() => tobi.repo.byClientId(conversation, answer.client_id)?.body === "Jollof, always. Party jollof"), "tobi's copy changes too");
check(tobi.repo.byClientId(conversation, answer.client_id).edited === true, "marked as edited");
// A forged edit: tobi seals an "edit" of ADA's message and sends it through the relay.
const forged = seal({ key: tobi.chat.keyFor(tobi.repo.contactById(ada.session.userId)), conversationId: conversation, senderId: tobi.session.userId,
  payload: payloads.edit(answer.client_id, "I prefer fried rice") });
await tobi.session.authed("/api/messages", { method: "POST", body: { conversation_id: conversation, client_id: "forged-edit", ...forged } });
await sleep(1500);
check(ada.repo.byClientId(conversation, answer.client_id).body === "Jollof, always. Party jollof", "ada's phone ignores an edit of her message sent by someone else");

ada.chat.deleteForEveryone(conversation, ada.repo.byClientId(conversation, answer.client_id));
check(await until(() => tobi.repo.byClientId(conversation, answer.client_id)?.deleted === true), "deleted for everyone reaches tobi");
check(tobi.repo.byClientId(conversation, answer.client_id).body === null, "and the words are gone from his phone");

const secret = ada.chat.sendText(conversation, "the wifi password is jollof123", { once: true });
check(await until(() => tobi.repo.byClientId(conversation, secret.client_id)?.once === true), "a view-once message arrives");
check(await until(() => ada.repo.byClientId(conversation, secret.client_id)?.body === null), "ada can't reopen it once it's sent");
check(tobi.chat.searchMessages("jollof123").length === 0, "it never shows up in search");
tobi.chat.markOpened(conversation, tobi.repo.byClientId(conversation, secret.client_id));
check(tobi.repo.byClientId(conversation, secret.client_id).body === null, "opening it wipes it on tobi's phone");
check(await until(() => ada.repo.byClientId(conversation, secret.client_id)?.opened === true), "and ada sees 'Opened'");

ada.chat.setTimer(conversation, 24 * 3600);
check(await until(() => tobi.chat.timerFor(conversation) === 24 * 3600), "turning on disappearing messages reaches tobi");
check(tobi.repo.messages(conversation).some((m) => m.kind === "system" && m.body === "timer:86400"), "with a note in the chat");
const fleeting = ada.chat.sendText(conversation, "this goes in a day");
check(await until(() => !!tobi.repo.byClientId(conversation, fleeting.client_id)?.expires_at), "new messages carry their expiry");
const tomorrow = Date.now() + 25 * 3600 * 1000;
tobi.repo.deleteExpired(tomorrow);
ada.repo.deleteExpired(tomorrow);
check(!tobi.repo.byClientId(conversation, fleeting.client_id) && !ada.repo.byClientId(conversation, fleeting.client_id), "a day later it's gone from both phones");
ada.chat.setTimer(conversation, 0);
check(await until(() => tobi.chat.timerFor(conversation) === 0), "and it can be turned off");

check(ada.chat.forward(find(ada, "Jollof or fried rice?"), [conversation]) === 1, "a message can be forwarded");
check(await until(() => tobi.repo.messages(conversation).some((m) => m.forwarded && m.body === "Jollof or fried rice?")), "and arrives marked as forwarded");
const starredOne = find(tobi, "See you at 5 then 👋");
tobi.chat.setStarred(conversation, starredOne, true);
check(tobi.chat.starred().some((m) => m.id === starredOne.id), "starred messages are listed");
check(tobi.chat.searchMessages("SEE YOU").some((m) => m.id === starredOne.id), "search finds messages in any case");

// Removal
await ada.chat.removeContact(tobi.session.userId);
check(await until(() => tobi.repo.contacts().length === 0), "tobi's app sees the removal");
check(tobi.repo.conversations().length === 1, "the chat history stays on tobi's phone");

ada.chat.stop();
tobi.chat.stop();
for (const p of [ada, tobi]) await p.session.authed("/api/me", { method: "DELETE" });
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
