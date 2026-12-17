# Changelog

Every release is generated from the Conventional Commits on `main`.

## 2.16.0 — 2026-12-17

### Features

- **app:** publish TimbaChat 1.0.13 (e341f78)

Compared with [v2.15.0](../../compare/v2.15.0...v2.16.0).

## 2.15.0 — 2026-12-17

### Features

- **mobile:** resume chats offline and publish apk (ba0bb33)

Compared with [v2.14.0](../../compare/v2.14.0...v2.15.0).

## 2.14.0 — 2026-12-17

### Features

- standardize TimbaChat branding (c58db84)
- notify devices about app releases (6355151)
- notify users about message reactions (8375af1)
- notify app users about new releases (b85cd36)
- notify users about new app updates (fb66f8b)

### Fixes

- **ci:** unblock the backend build on clippy (218ab6f)
- **backend:** deliver message pushes again (ded962a)
- make in-call controls reliable (cbffed4)

### Documentation

- standardize TimberChat branding (d678db8)
- configure release notification secret (716486b)

### Chores

- publish TimbaChat 1.0.10 APK (ca1c22d)
- publish TimberChat 1.0.9 APK (212869c)
- publish TimberChat 1.0.8 APK (a84d4c8)
- remove unused email signup endpoint (e9fa5c2)

Compared with [v2.13.0](../../compare/v2.13.0...v2.14.0).

## 2.13.0 — 2026-12-17

### Features

- add update notification signup (843c3d9)

### Chores

- publish TimbaChat 1.0.7 APK (ca3a07f)

Compared with [v2.12.1](../../compare/v2.12.1...v2.13.0).

## 2.12.1 — 2026-12-17

### Fixes

- complete group invite delivery (e0cb831)

Compared with [v2.12.0](../../compare/v2.12.0...v2.12.1).

## 2.12.0 — 2026-12-17

### Features

- add group chats and message reactions (cb65ec8)
- replies, reactions, edit/delete, view once, disappearing, search, blocking (d8aab69)

### Style

- **app:** tiny WhatsApp-style reaction pills under the bubbles (a5f0f2c)

Compared with [v2.11.0](../../compare/v2.11.0...v2.12.0).

## 2.11.0 — 2026-12-17

### Features

- **app:** publish TimbaChat 1.0.6 for Android (6667ac3)

Compared with [v2.10.0](../../compare/v2.10.0...v2.11.0).

## 2.10.0 — 2026-12-17

### Features

- optional 4-digit app lock, and the name is now TimbaChat (e56aac8)

Compared with [v2.9.0](../../compare/v2.9.0...v2.10.0).

## 2.9.0 — 2026-12-17

### Features

- **app:** publish TimbaChat 1.0.5 for Android (8936900)

Compared with [v2.8.0](../../compare/v2.8.0...v2.9.0).

## 2.8.0 — 2026-12-17

### Features

- close security holes found in an audit, and ring like a phone (f6171a5)

Compared with [v2.7.0](../../compare/v2.7.0...v2.8.0).

## 2.7.0 — 2026-12-17

### Features

- **app:** publish TimbaChat 1.0.4 for Android (75120b1)

### Fixes

- **app:** show the call screen again, add message tones and call transitions (f013ecc)

Compared with [v2.6.0](../../compare/v2.6.0...v2.7.0).

## 2.6.0 — 2026-12-16

### Features

- **app:** publish TimbaChat 1.0.3 for Android (94c9322)
- **app:** floating minimised calls, cleaner call screen, and EAS Update (168c1bd)

Compared with [v2.5.0](../../compare/v2.5.0...v2.6.0).

## 2.5.0 — 2026-12-16

### Features

- **app:** publish TimbaChat 1.0.2 for Android (007c9b3)
- **site:** shorter page and an update bar for new versions (b369e09)
- **app:** notification replies, Explore, Profile pages and a new call screen (1854617)
- **backend:** sealed message pushes, HTTP messaging and Explore (e98ecb7)

Compared with [v2.4.0](../../compare/v2.4.0...v2.5.0).

## 2.4.0 — 2026-12-16

### Features

- **app:** publish TimbaChat 1.0.1 for Android (59a903c)

Compared with [v2.3.0](../../compare/v2.3.0...v2.4.0).

## 2.3.0 — 2026-12-16

### Features

- **app:** sign straight in behind the tree loader, and help messages arrive when closed (a1fe0c6)
- **app:** calmer UI with a status dot, structured Settings and lint checks (01ac1c6)

### Performance

- **backend:** cache usernames in memory so sign-in skips a Firestore read (9a9a7ac)

Compared with [v2.2.1](../../compare/v2.2.1...v2.3.0).

## 2.2.1 — 2026-12-16

### Fixes

- **backend:** accept the relay's own origin on the socket (ad3c1d6)

Compared with [v2.2.0](../../compare/v2.2.0...v2.2.1).

## 2.2.0 — 2026-12-16

### Features

- **mobile:** calmer sign-in, reconnect screen, lighter reconnects (1.0.1) (8b9790f)

### Performance

- **backend:** smaller binary, warm connections at boot, app heartbeat (8ba28a5)
- **backend:** less data and faster recovery on unstable networks (1849695)

### Documentation

- status report (7e36e45)

Compared with [v2.1.0](../../compare/v2.1.0...v2.2.0).

## 2.1.0 — 2026-12-16

### Features

- **app:** publish TimbaChat 1.0.0 for Android (e8930cb)

### Tests

- **mobile:** allow for a hosting proxy's slower socket close (df8a2cd)

### Chores

- **mobile:** link the TimbaChat EAS project (6ce73de)

Compared with [v2.0.0](../../compare/v2.0.0...v2.1.0).

## 2.0.0 — 2026-12-16

### Breaking changes

- **frontend:** landing page with the Android download (4ea164d)
- **backend:** slim relay on Firestore and FCM for the Android app (4f30964)

### Features

- **backend:** Cloudflare TURN for calls on restrictive networks (eb33b51)
- **mobile:** voice and video calls with a full-screen native ringer (8104a99)
- **mobile:** TimbaChat Android app with chats, contacts and sign-in (28e6032)

### Fixes

- **backend:** update dependencies with security advisories (f527586)

Compared with [v1.0.0](../../compare/v1.0.0...v2.0.0).

## 1.0.0 — 2026-08-24

Baseline. Timber's backend and frontend previously carried separate, unmanaged
version numbers (`0.1.0` and `0.0.0`) and the repository had no tags. This
establishes a single version for the whole app.

Releases from here are automatic: every push to `main` that passes CI bumps the
version, appends to this file, tags, and publishes. See
[CONTRIBUTING.md](CONTRIBUTING.md) for how the bump is chosen.
