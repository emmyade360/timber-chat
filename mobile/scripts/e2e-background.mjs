// End-to-end test of what happens with the app closed, and of Explore, against a
// running backend (see e2e-core.mjs for how to start one on a test prefix):
// - a message opened straight from a push, with no socket and no download,
// - a reply typed into a notification, sent over HTTP, and its read receipt,
// - read receipts turned off,
// - Explore: opt-in, 18+, distances, and who is left out.
//
//   node scripts/e2e-background.mjs            # BASE=http://localhost:8787
//
// Every account it creates is deleted at the end.
import { createMnemonic, deriveIdentity } from "../src/crypto/identity.ts";
import { ApiError, createApi } from "../src/core/api.js";
import { createSession } from "../src/core/session.js";
import { createChatClient } from "../src/core/chat.js";
import { createMemoryRepo } from "../src/core/memoryRepo.js";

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
    if (await predicate()) return true;
    await sleep(80);
  }
  return false;
}
const status = (promise) => promise.then(() => 200, (error) => (error instanceof ApiError ? error.status : -1));

const api = createApi({ baseUrl: BASE });
function phone(name) {
  const identity = deriveIdentity(createMnemonic());
  const session = createSession({ api, identity });
  const repo = createMemoryRepo();
  const chat = createChatClient({ session, identity, repo, wsUrl: BASE.replace(/^http/, "ws") + "/ws" });
  return { name, identity, session, repo, chat, username: `${name}_${tag}` };
}

const ada = phone("ada");
const tobi = phone("tobi");
const carol = phone("carol");
const dele = phone("dele");
for (const p of [ada, tobi, carol, dele]) await p.session.register(p.username);

// Contacts: ada and tobi. Tobi's app stays "closed": no socket, ever.
await ada.chat.requestContact(tobi.session.userId);
await tobi.chat.refreshContacts();
await tobi.chat.respond(tobi.chat.requests.received[0].id, true);
await ada.chat.start();
check(await until(() => ada.chat.status === "online" && ada.repo.contacts().length === 1), "ada is connected with tobi as a contact");
const conversation = ada.repo.contacts()[0].conversation_id;

// 1. A message to a closed app, opened from what the push carries.
ada.chat.sendText(conversation, "Are you free later?");
check(await until(() => ada.repo.messages(conversation).at(-1)?.status === "sent"), "ada's message gets one tick");
const [waiting] = (await tobi.session.authed("/api/inbox")).items;
check(waiting?.kind === "message" && !!waiting.ciphertext, "the server holds it sealed for tobi");
// What the push's data block carries (all strings), as the app rebuilds it.
const pushed = {
  id: waiting.id, kind: "message", from: waiting.from, conversation_id: waiting.conversation_id, created_at: waiting.created_at,
  envelope_version: Number(String(waiting.envelope_version)), nonce: waiting.nonce, ciphertext: waiting.ciphertext, client_id: waiting.client_id,
};
const changed = await tobi.chat.ingest([pushed], { ack: "none" });
check(changed.includes(conversation), "tobi's closed app opens the pushed message");
check(tobi.repo.unread(conversation).at(-1)?.body === "Are you free later?", "the notification can show the text");
check((await tobi.session.authed("/api/inbox")).items.length === 1, "a pushed copy isn't acked, so the next connection still collects it");
await tobi.chat.ingest((await tobi.session.authed("/api/inbox")).items, { ack: "http" });
check(tobi.repo.messages(conversation).length === 1, "collecting it again doesn't duplicate it");
check((await tobi.session.authed("/api/inbox")).items.length === 0, "acking over HTTP clears the inbox");

// 2. Reply from the notification: stored, sent over HTTP, read receipt over HTTP.
tobi.chat.sendText(conversation, "Yes, after 6");
tobi.chat.markRead(conversation);
await tobi.chat.flushOverHttp();
check(tobi.repo.messages(conversation).at(-1)?.status === "sent", "the reply is sent with no socket");
check(await until(() => ada.repo.messages(conversation).some((m) => m.body === "Yes, after 6")), "ada receives the reply live");
check(await until(() => ada.repo.messages(conversation).find((m) => m.mine)?.status === "read"), "ada sees two ticks from the notification's read receipt");

// 3. Read receipts off: reading sends nothing.
tobi.repo.setValue("read_receipts", "off");
ada.chat.sendText(conversation, "Great");
check(await until(() => ada.repo.messages(conversation).at(-1)?.status === "sent"), "ada's second message is sent");
await tobi.chat.ingest((await tobi.session.authed("/api/inbox")).items, { ack: "http" });
tobi.chat.markRead(conversation);
await tobi.chat.flushOverHttp();
check(tobi.repo.pendingReceipts().length === 0, "with receipts off nothing is left to send");
await sleep(2500);
check(ada.repo.messages(conversation).at(-1)?.status === "sent", "and ada never gets a blue tick");

// 4. Explore.
const LAGOS = { lat: 6.5244, lon: 3.3792 };
const IKEJA = { lat: 6.6018, lon: 3.3515 };
const ABUJA = { lat: 9.0765, lon: 7.3986 };
check(await status(ada.session.authed("/api/explore?radius_km=10")) === 409, "Explore is off until turned on");
check(await status(ada.session.authed("/api/explore", { method: "PUT", body: { ...LAGOS, adult: false } })) === 403, "under-18s can't turn it on");
await ada.session.authed("/api/explore", { method: "PUT", body: { ...LAGOS, adult: true } });
const bio = await carol.session.authed("/api/me/profile", { method: "PATCH", body: { bio: "  Chess,\njollof and   long walks " } });
check(bio.bio === "Chess, jollof and long walks", "a bio is tidied to one line", bio.bio);
await carol.session.authed("/api/explore", { method: "PUT", body: { ...IKEJA, adult: true } });
await tobi.session.authed("/api/explore", { method: "PUT", body: { ...LAGOS, adult: true } });
const near = await ada.session.authed("/api/explore?radius_km=10");
const card = near.people.find((p) => p.id === carol.session.userId);
check(!!card && card.distance_km >= 8 && card.distance_km <= 10, "ada finds carol about 9 km away", card?.distance_km);
check(card?.bio === "Chess, jollof and long walks", "with her bio");
check(!near.people.some((p) => p.id === tobi.session.userId), "contacts aren't shown");
check(!near.people.some((p) => p.id === ada.session.userId), "nor yourself");
check((await ada.session.authed("/api/explore?radius_km=5")).people.every((p) => p.id !== carol.session.userId), "a 5 km radius leaves carol out");
// A spot moves at travel speed: no hopping across the country to map people.
check(await status(carol.session.authed("/api/explore", { method: "PUT", body: { ...ABUJA, adult: true } })) === 429, "a spot can't jump 500 km in an instant");
check(await status(carol.session.authed("/api/explore", { method: "PUT", body: { ...LAGOS, adult: true } })) === 200, "moving across town is fine");
await carol.session.authed("/api/explore", { method: "PUT", body: { ...IKEJA, adult: true } });
await dele.session.authed("/api/explore", { method: "PUT", body: { ...ABUJA, adult: true } });
check((await ada.session.authed("/api/explore?radius_km=50")).people.every((p) => p.id !== dele.session.userId), "someone 500 km away isn't shown");
await ada.chat.requestContact(carol.session.userId);
check((await ada.session.authed("/api/explore?radius_km=10")).people.every((p) => p.id !== carol.session.userId), "after a request, carol isn't shown again");
check((await carol.session.authed("/api/explore?radius_km=10")).people.every((p) => p.id !== ada.session.userId), "and carol doesn't see ada either");
await carol.session.authed("/api/explore", { method: "DELETE" });
check((await carol.session.authed("/api/me")).explore === false, "turning Explore off removes the spot");

// Blocking: they can't reach you, can't find you, and aren't told.
await dele.chat.start();
await ada.chat.requestContact(dele.session.userId);
await dele.chat.refreshContacts();
await dele.chat.respond(dele.chat.requests.received[0].id, true);
await ada.chat.refreshContacts();
const deleChat = ada.repo.contacts().find((c) => c.id === dele.session.userId)?.conversation_id;
check(!!deleChat, "ada and dele are contacts");
await ada.chat.block(dele.session.userId);
check((await ada.session.authed("/api/blocks")).some((p) => p.id === dele.session.userId), "the blocked list shows dele");
await dele.chat.refreshContacts();
check(dele.repo.contacts().length === 0, "dele just sees the contact gone");
check(await status(dele.session.authed("/api/messages", { method: "POST", body: { conversation_id: deleChat, envelope_version: 2, nonce: "x".repeat(32), ciphertext: "aGk=" } })) === 403, "and can't message that chat any more");
check(await status(dele.chat.requestContact(ada.session.userId)) === 404, "a new request from dele looks like a missing user");
check((await dele.chat.search(ada.username)).length === 0, "dele can't find ada in search");
check((await ada.chat.search(dele.username)).length === 0, "and ada doesn't see dele either");
await ada.chat.unblock(dele.session.userId);
check((await dele.chat.search(ada.username)).some((u) => u.id === ada.session.userId), "unblocking makes ada findable again");

// Hiding your online status (tobi connects for this part)
await tobi.chat.start();
await until(() => tobi.chat.status === "online");
await ada.session.authed("/api/me/privacy", { method: "PATCH", body: { hide_online: true } });
check((await ada.session.authed("/api/me")).hide_online === true, "ada hides her online status");
await tobi.chat.refreshContacts();
check(tobi.repo.contactById(ada.session.userId)?.online === false, "tobi sees ada as not online, though she's connected");
await ada.session.authed("/api/me/privacy", { method: "PATCH", body: { hide_online: false } });
await tobi.chat.refreshContacts();
check(tobi.repo.contactById(ada.session.userId)?.online === true, "turning it off shows her online again");
dele.chat.stop();
tobi.chat.stop();

ada.chat.stop();
for (const p of [ada, tobi, carol, dele]) await p.session.authed("/api/me", { method: "DELETE" }).catch(() => {});
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
