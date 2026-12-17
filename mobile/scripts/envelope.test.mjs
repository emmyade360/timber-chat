// Sealing and opening messages, and the pair keys behind them.
//   node --test scripts/envelope.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { conversationKey, forgetConversationKeys, open, payloads, seal } from "../src/crypto/envelope.ts";
import { createMnemonic, deriveIdentity } from "../src/crypto/identity.ts";

const people = () => ({ ada: deriveIdentity(createMnemonic()), tobi: deriveIdentity(createMnemonic()), zuri: deriveIdentity(createMnemonic()) });

const keyBetween = (conversationId, mine, theirs) =>
  conversationKey({ conversationId, kexSk: mine.kexSk, peerKexPk: theirs.kexPk, userId: mine.userId, peerUserId: theirs.userId });

test("both phones derive the same key for a conversation", () => {
  forgetConversationKeys();
  const { ada, tobi } = people();
  assert.deepEqual(keyBetween("c1", ada, tobi), keyBetween("c1", tobi, ada));
});

test("each pair in a group gets its own key, even in the same conversation", () => {
  forgetConversationKeys();
  const { ada, tobi, zuri } = people();
  // Derived in this order on purpose: a cache that ignored the peer would hand
  // back ada-to-tobi's key for zuri, and zuri could never open her copy.
  const toTobi = keyBetween("group-1", ada, tobi);
  const toZuri = keyBetween("group-1", ada, zuri);
  assert.notDeepEqual(toTobi, toZuri);
  assert.deepEqual(toZuri, keyBetween("group-1", zuri, ada), "and it is the key zuri derives");
});

test("a pair's key is the same everywhere, but a message can't move between chats", () => {
  forgetConversationKeys();
  const { ada, tobi } = people();
  // One key per pair of people. What keeps a group message out of their private
  // chat is not a second key: it is the conversation bound into every message.
  const direct = keyBetween("c1", ada, tobi);
  assert.deepEqual(direct, keyBetween("group-1", ada, tobi));
  const inGroup = seal({ key: direct, conversationId: "group-1", senderId: ada.userId, payload: payloads.text("Run at 6") });
  assert.throws(
    () => open({ key: direct, conversationId: "c1", senderId: ada.userId, envelope: inGroup }),
    "a group message replayed into the private chat is refused",
  );
});

test("a group message sealed for one member cannot be opened by another", () => {
  forgetConversationKeys();
  const { ada, tobi, zuri } = people();
  const sealed = seal({
    key: keyBetween("group-1", ada, tobi),
    conversationId: "group-1",
    senderId: ada.userId,
    payload: payloads.text("Run at 6"),
  });
  const read = (reader) => open({ key: keyBetween("group-1", reader, ada), conversationId: "group-1", senderId: ada.userId, envelope: sealed });
  assert.equal(read(tobi).body, "Run at 6");
  assert.throws(() => read(zuri));
});

test("a sealed message cannot be moved to another chat or re-attributed", () => {
  forgetConversationKeys();
  const { ada, tobi } = people();
  const key = keyBetween("c1", ada, tobi);
  const sealed = seal({ key, conversationId: "c1", senderId: ada.userId, payload: payloads.text("hello") });
  assert.equal(open({ key, conversationId: "c1", senderId: ada.userId, envelope: sealed }).body, "hello");
  assert.throws(() => open({ key, conversationId: "c2", senderId: ada.userId, envelope: sealed }), "a different chat");
  assert.throws(() => open({ key, conversationId: "c1", senderId: tobi.userId, envelope: sealed }), "a different sender");
});

test("signing out leaves no keys in memory", () => {
  const { ada, tobi } = people();
  const key = keyBetween("c1", ada, tobi);
  const copy = Uint8Array.from(key);
  forgetConversationKeys();
  assert.ok(key.every((byte) => byte === 0), "the cached bytes are wiped");
  assert.ok(copy.some((byte) => byte !== 0), "and were not zero to begin with");
});
