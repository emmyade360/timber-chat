import assert from "node:assert/strict";
import { test } from "node:test";
import { createApi, ApiError } from "../src/core/api.js";
import { createChatClient } from "../src/core/chat.js";
import { createMemoryRepo } from "../src/core/memoryRepo.js";
import { wakeServer } from "../src/core/wake.js";

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

test("request deadline also covers a stalled response body", async () => {
  const api = createApi({ baseUrl: "http://test", timeoutMs: 20, fetchImpl: async (_, { signal }) => ({
    ok: true,
    json: () => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
  }) });
  await assert.rejects(api.request("/health"), (e) => e instanceof ApiError && e.status === 0);
});

test("wake cancellation aborts the active health request without another retry", async () => {
  let attempts = 0;
  const controller = new AbortController();
  const api = createApi({ baseUrl: "http://test", fetchImpl: (_, { signal }) => new Promise((_, reject) => {
    attempts++;
    signal.addEventListener("abort", () => reject(new Error("aborted")));
  }) });
  const result = wakeServer(api, { signal: controller.signal, delays: [0, 0] });
  controller.abort();
  assert.equal(await result, false);
  assert.equal(attempts, 1);
});

function fixture(token) {
  const sockets = [];
  const contacts = deferred();
  class Socket {
    constructor() { this.readyState = 0; sockets.push(this); }
    send() {}
    close() { this.readyState = 3; this.onclose?.(); }
    open() { this.readyState = 1; this.onopen?.(); }
  }
  const client = createChatClient({
    session: { currentToken: () => token.promise, authed: () => contacts.promise },
    identity: {}, repo: createMemoryRepo(), wsUrl: "ws://test", WebSocketImpl: Socket,
  });
  return { client, sockets, contacts };
}

test("repeated foreground wake opens one socket, without waiting for contacts", async () => {
  const token = deferred();
  const { client, sockets, contacts } = fixture(token);
  try {
    const started = client.start();
    client.wake(); client.wake();
    token.resolve("token");
    await Promise.resolve();
    assert.equal(sockets.length, 1);
    sockets[0].open();
    assert.equal(client.status, "online");
    contacts.resolve({ friends: [], pending_received: [], pending_sent: [] });
    await started;
  } finally { client.stop(); }
});

test("stopping during authentication never opens a late socket", async () => {
  const token = deferred();
  const { client, sockets, contacts } = fixture(token);
  const started = client.start();
  client.stop();
  token.resolve("token");
  contacts.resolve({ friends: [], pending_received: [], pending_sent: [] });
  await started;
  assert.equal(sockets.length, 0);
  assert.equal(client.status, "offline");
});

test("late callbacks from an old connection cannot take a new one offline", async () => {
  const token = deferred();
  token.resolve("token");
  const { client, sockets, contacts } = fixture(token);
  contacts.resolve({ friends: [], pending_received: [], pending_sent: [] });
  try {
    await client.start();
    const old = sockets[0];
    old.open();
    client.stop();
    await client.start();
    sockets[1].open();
    old.onclose();
    assert.equal(client.status, "online");
    contacts.resolve({ friends: [], pending_received: [], pending_sent: [] });
    await client.refreshContacts();
  } finally { client.stop(); }
});

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test("a server that wakes during a long backoff is reconnected at once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const sockets = [];
  class Socket {
    constructor() { this.readyState = 0; sockets.push(this); }
    send() {}
    close() { this.readyState = 3; this.onclose?.(); }
  }
  let ticketWorks = false;
  let awake = false;
  const session = {
    currentToken: async () => "token",
    authed: async (path) => {
      if (path === "/api/ws-ticket" && ticketWorks) return { ticket: "ticket" };
      if (path === "/api/friends") return { friends: [], pending_received: [], pending_sent: [] };
      throw new ApiError(0, "asleep");
    },
  };
  const client = createChatClient({ session, identity: {}, repo: createMemoryRepo(), wsUrl: "ws://test", WebSocketImpl: Socket, health: async () => awake });
  try {
    await client.start();
    sockets[0].close(); // the first socket never opens: the server is asleep
    for (const wait of [1000, 2000, 4000]) { t.mock.timers.tick(wait); await flush(); } // failed retries
    assert.equal(sockets.length, 1, "no socket while the server sleeps");
    // Now in an 8 s backoff. The server wakes; the 5 s probe should notice.
    awake = true;
    ticketWorks = true;
    t.mock.timers.tick(5000);
    await flush();
    assert.equal(sockets.length, 2, "reconnected after the probe, without waiting out the backoff");
  } finally { client.stop(); }
});

test("a quick reconnect doesn't re-download the contacts list", async () => {
  const sockets = [];
  class Socket {
    constructor() { this.readyState = 0; sockets.push(this); }
    send() {}
    close() { this.readyState = 3; this.onclose?.(); }
    open() { this.readyState = 1; this.onopen?.(); }
  }
  let contactLoads = 0;
  const session = {
    currentToken: async () => "token",
    authed: async (path) => {
      if (path === "/api/friends") { contactLoads++; return { friends: [], pending_received: [], pending_sent: [] }; }
      return { ticket: "ticket" };
    },
  };
  const client = createChatClient({ session, identity: {}, repo: createMemoryRepo(), wsUrl: "ws://test", WebSocketImpl: Socket });
  try {
    await client.start();
    sockets[0].open();
    await flush();
    assert.equal(contactLoads, 1, "loaded once at start, not again on open");
    sockets[0].close();
    client.wake();
    await flush();
    sockets[1].open();
    await flush();
    assert.equal(contactLoads, 1, "a reconnect within two minutes reuses the list");
  } finally { client.stop(); }
});
