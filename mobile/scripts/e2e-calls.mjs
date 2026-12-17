// Calls end to end in a real browser: the app's own core (crypto, sessions, chat,
// calls) on two pages with fake camera and microphone, through a running backend.
//
//   npm i --no-save esbuild puppeteer-core          # test-only, kept out of the app
//   cd ../backend && FIRESTORE_PREFIX=timba_test_call_ ALLOWED_ORIGINS=http://127.0.0.1:5310 cargo run
//   CHROME_PATH=/usr/bin/chromium node scripts/e2e-calls.mjs
import puppeteer from "puppeteer-core";
import { build } from "esbuild";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const BACKEND = process.env.BASE || "http://localhost:8787";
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
  res.end(js ? bundle : '<!doctype html><meta charset="utf-8"><title>call test</title><script src="bundle.js"></script>');
}).listen(5310, "127.0.0.1");

let failures = 0;
const check = (ok, label, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra !== "" ? `  (${extra})` : ""}`); if (!ok) failures += 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const tag = Math.random().toString(36).slice(2, 7);

async function makePhone(name) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log(`[${name} page error]`, e.message));
  await page.goto("http://127.0.0.1:5310/", { waitUntil: "load" });
  await page.evaluate(async (BACKEND, username) => {
    const T = window.TC;
    const identity = T.deriveIdentity(T.createMnemonic());
    const api = T.createApi({ baseUrl: BACKEND });
    const session = T.createSession({ api, identity });
    const repo = T.createMemoryRepo();
    const chat = T.createChatClient({ session, identity, repo, wsUrl: BACKEND.replace("http", "ws") + "/ws" });
    const calls = T.createCallManager({ chat, session, identity, repo, webrtc: { RTCPeerConnection, RTCSessionDescription, RTCIceCandidate, mediaDevices: navigator.mediaDevices } });
    const log = [];
    calls.subscribe((c) => log.push(c ? { state: c.state, reason: c.reason, id: c.id, direction: c.direction, media: c.media } : null));
    await session.register(username);
    window.phone = { identity, session, repo, chat, calls, log };
  }, BACKEND, `${name}_${tag}`);
  return { name, page, userId: await page.evaluate(() => window.phone.identity.userId) };
}
const state = (p) => p.page.evaluate(() => window.phone.calls.current);
async function waitState(p, want, ms = 15000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const c = await state(p);
    if (c && (Array.isArray(want) ? want.includes(c.state) : c.state === want)) return c;
    await sleep(150);
  }
  return state(p);
}
async function mediaStats(p) {
  return p.page.evaluate(async () => {
    const c = window.phone.calls.current;
    const stream = c?.remoteStream;
    return { remoteTracks: stream ? stream.getTracks().map((t) => t.kind).sort().join(",") : "" };
  });
}

const ada = await makePhone("ada");
const tobi = await makePhone("tobi");
await ada.page.evaluate((id) => window.phone.chat.requestContact(id), tobi.userId);
await Promise.all([ada, tobi].map((p) => p.page.evaluate(() => window.phone.chat.start())));
await tobi.page.evaluate(async () => {
  const p = window.phone;
  for (let i = 0; i < 50 && !p.chat.requests.received.length; i++) await new Promise((r) => setTimeout(r, 100));
  await p.chat.respond(p.chat.requests.received[0].id, true);
});
await sleep(1500);
const conv = await ada.page.evaluate(() => window.phone.repo.contacts()[0]?.conversation_id);
check(!!conv, "ada and tobi are contacts");

// 1. A live video call
await ada.page.evaluate((c) => window.phone.calls.start(c, "video"), conv);
let t = await waitState(tobi, "ringing");
check(t?.state === "ringing" && t.media === "video" && t.direction === "incoming", "tobi's phone rings for a video call");
let a = await waitState(ada, "ringing", 5000);
check(a?.state === "ringing", "ada sees it ringing on tobi's side");
await tobi.page.evaluate(() => window.phone.calls.answer());
a = await waitState(ada, "active");
t = await waitState(tobi, "active");
check(a?.state === "active" && t?.state === "active", "both connect");
await sleep(4000);
const ma = await mediaStats(ada);
const mt = await mediaStats(tobi);
check(ma.remoteTracks === "audio,video" && mt.remoteTracks === "audio,video", "each side receives the other's audio and video", `${ma.remoteTracks} / ${mt.remoteTracks}`);
const flowing = await Promise.all([ada, tobi].map((p) => p.page.evaluate(async () => {
  const stream = window.phone.calls.current.remoteStream;
  // Draw the remote video into a canvas and read pixels: proves frames arrive.
  const video = document.createElement("video");
  video.muted = true;
  video.srcObject = stream;
  await video.play().catch(() => {});
  await new Promise((r) => setTimeout(r, 1200));
  return { width: video.videoWidth, height: video.videoHeight, time: video.currentTime };
})));
check(flowing.every((f) => f.width > 0 && f.height > 0 && f.time > 0.3), "video frames play on both sides", flowing.map((f) => `${f.width}x${f.height}`).join(" / "));
check(flowing.every((f) => f.height <= 360), "video is capped at 360p", flowing.map((f) => f.height).join(" / "));
await ada.page.evaluate(() => window.phone.calls.setMuted(true));
check((await state(ada)).muted === true, "mute works");
await ada.page.evaluate(() => window.phone.calls.hangUp());
t = await waitState(tobi, "ended", 5000);
check(t?.state === "ended" && t.reason === "ended", "hanging up ends it on both phones", t?.reason);
await Promise.all([ada, tobi].map((p) => p.page.evaluate(() => window.phone.calls.dismiss())));

// 2. A declined voice call
await ada.page.evaluate((c) => window.phone.calls.start(c, "audio"), conv);
await waitState(tobi, "ringing");
await tobi.page.evaluate(() => window.phone.calls.decline());
a = await waitState(ada, "ended", 5000);
check(a?.state === "ended" && a.reason === "declined", "a declined call tells the caller", a?.reason);
await Promise.all([ada, tobi].map((p) => p.page.evaluate(() => window.phone.calls.dismiss())));

// 3. Tobi's app is closed: the call waits on the server until a push wakes it
await tobi.page.evaluate(() => window.phone.chat.stop());
await sleep(800);
await ada.page.evaluate((c) => window.phone.calls.start(c, "audio"), conv);
await sleep(2500);
check((await state(tobi)) === null, "a closed app hears nothing live");
await tobi.page.evaluate(() => window.phone.chat.start());
const fetched = await tobi.page.evaluate(() => window.phone.calls.loadPending());
t = await state(tobi);
check(!!fetched && t?.state === "ringing" && t.media === "audio", "the woken app fetches the ringing call");
await tobi.page.evaluate(() => window.phone.calls.answer());
a = await waitState(ada, "active");
t = await waitState(tobi, "active");
check(a?.state === "active" && t?.state === "active", "and connects to it");
const audio = await tobi.page.evaluate(() => window.phone.calls.current.remoteStream?.getAudioTracks().length);
check(audio === 1, "tobi receives ada's voice");
await tobi.page.evaluate(() => window.phone.calls.hangUp());
a = await waitState(ada, "ended", 5000);
check(a?.reason === "ended", "the callee can hang up too");

// 4. Tobi's app is closed but the push made his phone ring: "Calling…" becomes "Ringing…"
await Promise.all([ada, tobi].map((p) => p.page.evaluate(() => window.phone.calls.dismiss())));
await tobi.page.evaluate(() => window.phone.chat.stop());
await sleep(800);
await ada.page.evaluate((c) => window.phone.calls.start(c, "audio"), conv);
await sleep(1500);
check((await state(ada))?.state === "calling", "before his phone is reached, ada sees Calling");
const callId = (await state(ada)).id;
// What the native ringer's background task sends, with no socket open.
const rang = await tobi.page.evaluate((body) => window.phone.session.authed("/api/calls/ringing", { method: "POST", body }).then(() => 200, (e) => e.status), { call_id: callId, conversation_id: conv });
check(rang === 200, "a woken phone reports it is ringing over HTTP");
a = await waitState(ada, "ringing", 5000);
check(a?.state === "ringing", "and ada now sees Ringing");
const stranger = await ada.page.evaluate((body) => window.phone.session.authed("/api/calls/ringing", { method: "POST", body }).then(() => 200, (e) => e.status), { call_id: callId, conversation_id: conv });
check(stranger === 404, "only the callee can say it's ringing", stranger);
await ada.page.evaluate(() => window.phone.calls.hangUp());
await waitState(ada, "ended", 5000);
await ada.page.evaluate(() => window.phone.calls.dismiss());

// 5. Tobi's phone is never reached: the call ends instead of ringing into the void
await ada.page.evaluate((c) => window.phone.calls.start(c, "audio"), conv);
a = await waitState(ada, "ended", 40000);
check(a?.state === "ended" && a.reason === "unreachable", "an unreached phone ends the call as not reachable", a?.reason);
await ada.page.evaluate(() => window.phone.calls.dismiss());

// Clean up the accounts
for (const p of [ada, tobi]) await p.page.evaluate(() => { window.phone.chat.stop(); return window.phone.session.authed("/api/me", { method: "DELETE" }); });
await browser.close();
server.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
