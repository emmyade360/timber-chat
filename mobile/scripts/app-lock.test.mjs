// The 4-digit app lock's rules: hashing, wrong-PIN waits, and when it locks.
//   node --test scripts/app-lock.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { attempt, createLock, isPin, pinMatches, shouldLock, waitAfter } from "../src/core/appLock.js";

test("only four digits make a PIN", () => {
  assert.ok(isPin("0420"));
  for (const bad of ["123", "12345", "12a4", " 123", "", null, 1234]) assert.ok(!isPin(bad), String(bad));
  assert.throws(() => createLock("12"));
});

test("the PIN is stored only as a salted hash", () => {
  const a = createLock("2580");
  const b = createLock("2580");
  assert.ok(!JSON.stringify(a).includes("2580"));
  assert.notEqual(a.hash, b.hash, "each lock has its own salt");
  assert.ok(pinMatches(a, "2580"));
  assert.ok(!pinMatches(a, "2581"));
});

test("the right PIN opens and clears earlier mistakes", () => {
  let lock = createLock("1111");
  ({ lock } = attempt(lock, "0000", 1000));
  assert.equal(lock.failures, 1);
  const { lock: after, result } = attempt(lock, "1111", 2000);
  assert.deepEqual(result, { ok: true });
  assert.equal(after.failures, 0);
});

test("wrong PINs make you wait longer and longer, and waiting can't be skipped", () => {
  let lock = createLock("1111");
  let now = 0;
  let result;
  for (let i = 1; i <= 4; i++) {
    ({ lock, result } = attempt(lock, "9999", now));
    assert.equal(result.waitMs, 0, `no wait after ${i} mistakes`);
  }
  ({ lock, result } = attempt(lock, "9999", now));
  assert.equal(result.waitMs, 30000, "the fifth mistake costs 30 seconds");
  // Even the right PIN is refused during the wait.
  ({ lock, result } = attempt(lock, "1111", now + 1000));
  assert.equal(result.ok, false);
  assert.ok(result.blocked && result.waitMs === 29000);
  now += 31000;
  ({ lock, result } = attempt(lock, "9999", now));
  assert.equal(result.waitMs, 60000);
  assert.deepEqual([7, 8, 20].map(waitAfter), [300000, 900000, 900000]);
  // The wait is part of the stored record, so restarting the app keeps it.
  const reloaded = JSON.parse(JSON.stringify(lock));
  assert.equal(attempt(reloaded, "1111", now + 1000).result.ok, false);
  assert.equal(attempt(reloaded, "1111", now + 61000).result.ok, true);
});

test("auto-lock follows the chosen delay", () => {
  const immediately = createLock("1111", { autoLockMs: 0 });
  const minute = createLock("1111");
  assert.ok(shouldLock(immediately, 0));
  assert.ok(!shouldLock(minute, 59000));
  assert.ok(shouldLock(minute, 60000));
  assert.ok(!shouldLock(null, 1e9), "no lock set: never locks");
});
