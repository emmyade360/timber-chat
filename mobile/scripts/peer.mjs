// A scripted second phone for testing the app on an emulator or a device, run in
// headless Chromium with a fake camera and microphone, against a local backend:
// it signs up, sends a contact request to the username you give, accepts requests,
// answers calls after a short ring, and can call back on command.
//
//   npm i --no-save esbuild puppeteer-core
//   cd ../backend && FIRESTORE_PREFIX=timba_test_device_ ALLOWED_ORIGINS=http://127.0.0.1:5311 cargo run
//   node scripts/peer.mjs <username-on-the-phone> [--no-answer]
//
// Commands on stdin: "call audio", "call video", "say <text>", "react <emoji>", "hangup", "state", "quit".
// The peer's account is deleted on quit.
import puppeteer from "puppeteer-core";
import { build } from "esbuild";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const BACKEND = process.env.BASE || "http://localhost:8787";
const target = process.argv[2];
const autoAnswer = !process.argv.includes("--no-answer");
if (!target) {
  console.error("Usage: node scripts/peer.mjs <username> [--no-answer]");
  process.exit(1);
}

const bundled = await build({
  stdin: {
    contents: `
      import { createMnemonic, deriveIdentity } from "./crypto/identity.ts";
      import { createApi } from "./core/api.js";
      import { createSession } from "./core/session.js";
      import { createChatClient } from "./core/chat.js";
      import { createMemoryRepo } from "./core/memoryRepo.js";
      import { createCallManager } from "./core/calls.js";
      window.TC = { createMnemonic, deriveIdentity, createApi, createSession, createChatClient, createMemoryRepo, createCallManager };`,
    resolveDir: SRC,
    loader: "js",
  },
  bundle: true,
  format: "iife",
  write: false,
  logLevel: "warning",
});
const bundle = bundled.outputFiles[0].text;
const server = createServer((req, res) => {
  const js = req.url === "/bundle.js";
  res.setHeader("content-type", js ? "text/javascript" : "text/html");
  res.end(js ? bundle : '<!doctype html><meta charset="utf-8"><title>peer</title><script src="bundle.js"></script>');
}).listen(5311, "127.0.0.1");

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("[peer page error]", e.message));
page.on("console", (m) => { if (m.text().startsWith("[peer]")) console.log(m.text()); });
await page.goto("http://127.0.0.1:5311/", { waitUntil: "load" });
const username = `peer_${Math.random().toString(36).slice(2, 7)}`;
await page.evaluate(async (BACKEND, username, target, autoAnswer) => {
  const T = window.TC;
  const identity = T.deriveIdentity(T.createMnemonic());
  const api = T.createApi({ baseUrl: BACKEND });
  const session = T.createSession({ api, identity });
  const repo = T.createMemoryRepo();
  const chat = T.createChatClient({ session, identity, repo, wsUrl: BACKEND.replace("http", "ws") + "/ws" });
  const calls = T.createCallManager({ chat, session, identity, repo, webrtc: { RTCPeerConnection, RTCSessionDescription, RTCIceCandidate, mediaDevices: navigator.mediaDevices } });
  let last = "";
  calls.subscribe((c) => {
    const line = c ? `${c.direction} ${c.media} ${c.state}${c.reason ? ` (${c.reason})` : ""}${c.muted ? " muted" : ""}` : "no call";
    if (line !== last) console.log(`[peer] call: ${line}`);
    last = line;
    if (c?.direction === "incoming" && c.state === "ringing" && autoAnswer) setTimeout(() => calls.answer(), 3000);
    if (c?.state === "ended") setTimeout(() => calls.dismiss(), 1500);
  });
  await session.register(username);
  await chat.start();
  const found = await chat.search(target);
  const match = (found.users || found).find?.((u) => u.username === target);
  if (match) {
    await chat.requestContact(match.id);
    console.log(`[peer] ${username} sent a contact request to ${target}`);
  } else {
    console.log(`[peer] ${target} not found; waiting for a request instead`);
  }
  setInterval(async () => {
    for (const request of chat.requests.received) {
      await chat.respond(request.id, true).catch(() => {});
      console.log(`[peer] accepted a request from ${request.username || request.sender_id}`);
    }
  }, 1500);
  window.peer = { session, chat, calls, repo };
}, BACKEND, username, target, autoAnswer);
console.log(`peer ready as ${username} (auto-answer ${autoAnswer ? "on" : "off"})`);

async function quit() {
  await page.evaluate(async () => {
    window.peer.calls.hangUp();
    await window.peer.session.authed("/api/me", { method: "DELETE" }).catch((e) => console.log("[peer] delete failed", e.message));
  }).catch(() => {});
  await browser.close();
  server.close();
  process.exit(0);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const [cmd, arg] = line.trim().split(/\s+/);
  try {
    if (cmd === "call") {
      const id = await page.evaluate((media) => {
        const contact = window.peer.repo.contacts()[0];
        return contact ? window.peer.calls.start(contact.conversation_id, media) : null;
      }, arg === "video" ? "video" : "audio");
      console.log(id ? "calling" : "no contact yet");
    } else if (cmd === "say") {
      const text = line.trim().slice(4) || "Hello";
      await page.evaluate((body) => {
        const contact = window.peer.repo.contacts()[0];
        if (contact) window.peer.chat.sendText(contact.conversation_id, body);
      }, text);
      console.log("sent");
    } else if (cmd === "react") {
      await page.evaluate((emoji) => {
        const contact = window.peer.repo.contacts()[0];
        const messages = window.peer.repo.messages(contact.conversation_id);
        window.peer.chat.react(contact.conversation_id, messages[messages.length - 1], emoji);
      }, arg || "\u{1F44D}");
      console.log("reacted");
    } else if (cmd === "hangup") {
      await page.evaluate(() => window.peer.calls.hangUp());
    } else if (cmd === "state") {
      console.log(JSON.stringify(await page.evaluate(() => {
        const c = window.peer.calls.current;
        return c && { state: c.state, media: c.media, muted: c.muted, remote: c.remoteStream?.getTracks().map((t) => t.kind) };
      })));
    } else if (cmd === "quit") {
      await quit();
    }
  } catch (error) {
    console.log("error:", error.message);
  }
});
process.on("SIGINT", quit);
process.on("SIGTERM", quit);
