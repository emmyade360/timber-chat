import assert from "node:assert/strict";
import { test } from "node:test";
import { createCallManager } from "../src/core/calls.js";

const contact = { id: "peer", username: "Ada", conversation_id: "conversation", kex_pk: "peer-key" };

function fixture(getUserMedia) {
  const calls = createCallManager({
    chat: {
      subscribe() { return () => {}; },
      sendSignal() { return true; },
      keyFor() { return new Uint8Array(32); },
    },
    session: { authed: async () => ({ ice_servers: [] }) },
    identity: { userId: "me" },
    repo: { contactByConversation: () => contact },
    webrtc: {
      RTCPeerConnection: class {},
      RTCSessionDescription: class {},
      RTCIceCandidate: class {},
      mediaDevices: { getUserMedia },
    },
  });
  return calls;
}

test("call startup rejects after ending so the UI can show recovery", async () => {
  const calls = fixture(async () => { throw new Error("camera service unavailable"); });
  await assert.rejects(calls.start("conversation", "audio"), /camera service unavailable/);
  assert.equal(calls.current.state, "ended");
  assert.equal(calls.current.reason, "failed");
});

test("speaker changes are observable by the call UI", async () => {
  const calls = fixture(async () => ({ getTracks() { return []; } }));
  // The fake peer never reaches createOffer; this test only needs the initial
  // snapshot seam and uses the manager's public state transition.
  const started = calls.start("conversation", "audio");
  calls.setSpeaker(true);
  assert.equal(calls.current.speaker, true);
  await started.catch(() => {});
});
