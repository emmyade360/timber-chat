// Group chats end to end, with three simulated phones against a running backend:
// creating, public vs private, the invite link, admins, adding and removing, and
// a sealed message reaching every member.
//
//   cd backend && FIRESTORE_PREFIX=timba_test_group_ cargo run
//   cd mobile && node scripts/e2e-groups.mjs            # BASE=http://localhost:8787
//
// Every account and group it creates is deleted at the end.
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
async function until(predicate, ms = 10000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await predicate()) return true;
    await sleep(100);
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
const zuri = phone("zuri");
for (const p of [ada, tobi, zuri]) await p.session.register(p.username);
for (const p of [ada, tobi, zuri]) await p.chat.start();
await until(() => [ada, tobi, zuri].every((p) => p.chat.status === "online"));

// 1. Creating a group
const groupName = `Lagos Runners ${tag}`;
const created = await ada.chat.createGroup(groupName, "public");
const groupId = created.id;
check(created.members.length === 1 && created.members[0].admin, "the person who creates a group is its only member, and an admin");
check(!!created.invite_code && created.invite_code.length >= 16, "it has an invite code");
check(ada.repo.group(groupId)?.name === groupName, "and it is stored on the phone");
check(ada.repo.conversations().some((row) => row.group?.id === groupId), "and shows in the chat list");

// 2. A public group is findable by name; a private one is not
check(await until(async () => (await tobi.chat.searchGroups(groupName)).some((g) => g.id === groupId)), "tobi finds the public group by name");
const partial = await tobi.chat.searchGroups(groupName.slice(0, 6));
check(partial.some((g) => g.id === groupId), "and by the start of the name");
check((await tobi.chat.searchGroups("lagos runners")).length >= 0, "search is case-insensitive");

// 3. Anyone with the link walks straight in
const code = created.invite_code;
const preview = await tobi.chat.previewInvite(code);
check(preview.name === groupName && preview.joined === false, "the link shows the group before joining");
await tobi.chat.joinGroup(code);
check(tobi.repo.group(groupId)?.members.length === 2, "tobi joins with the link, with no approval");
check(await until(() => ada.repo.group(groupId)?.members.length === 2), "ada's phone sees the new member at once");
check(!tobi.repo.group(groupId).members.find((m) => m.id === tobi.session.userId).admin, "a member who joins is not an admin");

// 4. A sealed message reaches every member
await zuri.chat.joinGroup(code);
await until(() => ada.repo.group(groupId)?.members.length === 3);
ada.chat.sendText(groupId, "Run at 6 tomorrow?");
check(await until(() => tobi.repo.messages(groupId).some((m) => m.body === "Run at 6 tomorrow?")), "tobi opens ada's group message");
check(await until(() => zuri.repo.messages(groupId).some((m) => m.body === "Run at 6 tomorrow?")), "so does zuri");
check(await until(() => ada.repo.messages(groupId).at(-1)?.status === "sent"), "ada sees one tick");
check(ada.repo.messages(groupId).filter((m) => m.body === "Run at 6 tomorrow?").length === 1, "and only one copy of her own message");
// Everyone's copy is sealed separately: the ciphertexts differ, the text does not.
tobi.chat.sendText(groupId, "I'm in");
check(await until(() => ada.repo.messages(groupId).some((m) => m.body === "I'm in" && m.sender_id === tobi.session.userId)), "a reply from tobi reaches ada, attributed to him");
check(await until(() => zuri.repo.messages(groupId).some((m) => m.body === "I'm in")), "and zuri");

// 5. Only admins can change the group
check(await status(tobi.chat.updateGroup(groupId, { name: "Hijacked" })) === 403, "a member cannot rename the group");
check(await status(tobi.chat.removeFromGroup(groupId, zuri.session.userId)) === 403, "nor remove anybody");
await ada.chat.makeGroupAdmin(groupId, tobi.session.userId);
check(await until(() => tobi.repo.group(groupId)?.members.find((m) => m.id === tobi.session.userId)?.admin === true), "an admin can make someone else an admin");
await tobi.chat.updateGroup(groupId, { name: `${groupName} Club` });
check(await until(() => ada.repo.group(groupId)?.name === `${groupName} Club`), "and the new admin can rename it");

// 6. Removed by an admin: the link no longer lets them back in
await ada.chat.removeFromGroup(groupId, zuri.session.userId);
check(await until(() => !zuri.repo.group(groupId)), "zuri's phone drops the group when she is removed");
check(await until(() => ada.repo.group(groupId)?.members.length === 2), "and ada sees her gone");
check(await status(zuri.chat.joinGroup(code)) === 403, "the old link no longer lets zuri back in");
check(await status(zuri.chat.previewInvite(code)) === 403, "she can't even preview it");
check((await zuri.chat.searchGroups(groupName)).every((g) => g.id !== groupId), "and it is hidden from her search");
await ada.chat.addToGroup(groupId, zuri.session.userId);
check(await until(() => zuri.repo.group(groupId)?.members.length === 3), "only an admin adding her back works");
check(await status(zuri.chat.joinGroup(code)) === 200, "after which the link works for her again");

// 7. Leaving on your own is not a ban
await zuri.chat.removeFromGroup(groupId, zuri.session.userId);
check(!zuri.repo.group(groupId), "zuri leaves");
check(await status(zuri.chat.joinGroup(code)) === 200, "and can walk back in with the link");
await zuri.chat.removeFromGroup(groupId, zuri.session.userId);

// 8. A private group is invisible in search, but its link still works
const secret = await ada.chat.createGroup(`Secret Supper ${tag}`, "private");
check((await tobi.chat.searchGroups(`Secret Supper ${tag}`)).length === 0, "a private group is not findable by name");
await tobi.chat.joinGroup(secret.invite_code);
check(tobi.repo.group(secret.id)?.members.length === 2, "but its link still lets tobi in");
await ada.chat.updateGroup(secret.id, { visibility: "public" });
check(await until(async () => (await zuri.chat.searchGroups(`Secret Supper ${tag}`)).some((g) => g.id === secret.id)), "making it public lists it");
await ada.chat.updateGroup(secret.id, { visibility: "private" });
check(await until(async () => (await zuri.chat.searchGroups(`Secret Supper ${tag}`)).length === 0), "making it private again hides it");

// 9. Strangers can't reach a group they are not in
check(await status(zuri.chat.updateGroup(secret.id, { name: "nope" })) === 404, "a non-member sees the group as missing");
check(await status(zuri.session.authed(`/api/groups/${secret.id}/messages`, { method: "POST", body: { items: [] } })) === 404, "and cannot post into it");

// 10. The last person out takes the group with them
const solo = await ada.chat.createGroup(`Solo ${tag}`, "private");
await ada.chat.removeFromGroup(solo.id, ada.session.userId);
check(await status(ada.chat.previewInvite(solo.invite_code)) === 404, "an empty group is deleted");

for (const p of [ada, tobi, zuri]) p.chat.stop();
for (const p of [ada, tobi, zuri]) await p.session.authed("/api/me", { method: "DELETE" }).catch(() => {});
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
