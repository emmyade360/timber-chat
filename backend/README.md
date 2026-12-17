# TimberChat backend

A relay for the TimberChat Android app, in Rust (Axum). It checks signatures,
enforces who may reach whom, holds sealed messages only until the recipient's
phone collects them, and wakes closed apps with push notifications. It has no key
that could open a message: chats live on the phones.

Data lives in **Firestore** (collections prefixed with `FIRESTORE_PREFIX`, `timba_`
in production) and push goes through **Firebase Cloud Messaging**, both reached
with one service account. Sessions, sign-in challenges, socket tickets and ringing
calls live in memory, so the service runs as a **single instance**.

## Layout

| Module | Responsibility |
| --- | --- |
| `auth.rs` | Challenge/response sign-in, in-memory sessions and one-time socket tickets |
| `store.rs` | Every Firestore read and write: accounts, contacts, devices, inbox |
| `firestore.rs` | A small Firestore REST client (get, batch get, query, atomic commit) |
| `google.rs` | Service-account access tokens shared by Firestore and FCM |
| `fcm.rs` | Push notifications, all data-only: a message push carries the sealed message for the phone to open (the server can't read it) |
| `ws.rs` | One socket per phone: inbox delivery, sends, read receipts, presence, call relay |
| `routes/friends.rs` | Search, requests, accept/reject, remove; cached friendship lookups |
| `routes/users.rs` | Own account, privacy, account deletion, public keys, push tokens |
| `routes/calls.rs` | Calls ringing a phone whose app was closed |
| `routes/messages.rs` | Send, read receipts, inbox and ack over HTTP, for replies typed into a notification |
| `routes/explore.rs` | Explore: opt-in, 18+, spots rounded to ~1 km, nearby search on lat/lon grids |
| `routes/webrtc.rs` | STUN/TURN: Cloudflare TURN credentials (4 h), or coturn with ten-minute credentials |

## What the server keeps

| Collection | Document id | Holds |
| --- | --- | --- |
| `users` | account id | username, public keys, last seen, hide-last-seen flag |
| `usernames` | username | the account id (one claim per name) |
| `friend_requests` | `<sender>_<receiver>` | status, attempts |
| `friendships` | `<low id>_<high id>` | both ids, conversation id |
| `devices` | hash of push token | owner, push token |
| `inbox` | `<recipient>_<uuid>` | one sealed message or read receipt, until acknowledged (30 days at most) |

Deleting an account removes all of it and frees the username.

## Sign-in

No passwords. An account is an Ed25519 public key, and its id is
`UUIDv8(SHA-256(public key))`, derived the same way on the phone.

1. `POST /auth/challenge {identity_pk}` → `{nonce, expires_at, registered}`. The nonce lasts 120 s.
2. The phone signs the nonce with the key derived from its 12-word phrase.
3. `POST /auth/register {identity_pk, kex_pk, kex_key_signature, username, signature}`
   or `POST /auth/login {identity_pk, signature}` → `{token, expires_at, user_id, username}`.

Sessions last 24 hours. When one ends (or the server restarts), the phone repeats
the three steps silently. `kex_key_signature` is the identity key's signature over
the chat key, so a relay cannot swap keys; phones verify it before encrypting.

## HTTP API (bearer token)

| Method and path | Purpose |
| --- | --- |
| `GET /health` | Instant liveness, no database work; polled while a free server wakes |
| `GET /api/me` · `DELETE /api/me` | Own account · delete it everywhere |
| `PATCH /api/me/privacy {hide_last_seen?, hide_online?}` | Hide or show last seen, and whether contacts see you online |
| `PATCH /api/me/profile {bio}` | One-line bio (140 characters), shown in Explore |
| `POST /api/messages {conversation_id, envelope_version, nonce, ciphertext, client_id}` | Same as the socket's `message.send`, for an app with no socket |
| `POST /api/receipts/read {conversation_id, message_ids}` | Same as `receipt.read` |
| `GET /api/inbox` · `POST /api/inbox/ack {ids}` | Collect waiting items, and acknowledge them, without a socket |
| `PUT /api/explore {lat, lon, adult}` · `DELETE /api/explore` | Turn Explore on (18+; stored rounded to ~1 km) or off |
| `GET /api/explore?radius_km=` | People nearby (1–50 km), nearest first, without contacts or anyone a request passed between |
| `POST /api/devices {token, platform}` · `DELETE /api/devices {token}` | Push token for this phone |
| `GET /api/users/search?q=` | Username prefix search; each result has `relation`: `friends`, `pending`, `incoming`, `none` |
| `GET /api/users/{id}` | Public keys of an account |
| `GET /api/friends` | Contacts (keys, conversation id, `online`, `last_seen`) and pending requests both ways |
| `POST /api/friends/request {receiver_id}` | Send a request (a second rejection blocks) |
| `POST /api/friends/requests/{id}/respond {approve}` | Accept or reject; accept returns the conversation id |
| `DELETE /api/friends/{id}` | Remove a contact |
| `GET /api/calls/pending` | Calls ringing for you, with the sealed offer and early ICE candidates |
| `GET /api/blocks` | Who you have blocked |
| `POST /api/blocks/{id}` / `DELETE` | Block (also removes the contact) or unblock. A blocked pair can't message, call, request or find each other, and neither is told |
| `POST /api/calls/ringing` | `{conversation_id, call_id}`: a phone woken by a call push says it's ringing (the socket's `call.ringing`, without a socket) |
| `GET /api/webrtc/ice-servers` | STUN/TURN for calls |
| `POST /api/ws-ticket` · `POST /api/auth/logout` | One-time socket ticket · end this session |

## Socket (`GET /ws`)

Offer subprotocols `timber-v1` and the ticket. Native apps send no `Origin`; a
browser's `Origin` must be in `ALLOWED_ORIGINS`. Frames are `{type, payload}`.

**On connect** the server sends `inbox.items {items}` with everything waiting.

| Phone sends | Server does |
| --- | --- |
| `message.send {conversation_id, envelope_version, nonce, ciphertext, client_id}` | Stores it for the contact, answers `message.sent {client_id, id, sent_at}` (one tick), delivers `inbox.items` live or pushes the sealed message to a closed app |
| `inbox.ack {ids}` | Deletes those items (only your own) |
| `inbox.sync` | Answers `inbox.items` again |
| `receipt.read {conversation_id, message_ids}` | Queues a `read` item for the sender (two ticks) |
| `call.offer {conversation_id, call_id, media, envelope_version, nonce, ciphertext}` | Relays it, holds it for 45 s, and sends a data-only `call` push for the full-screen ringer |
| `call.answer` · `call.ice-candidate` · `call.ringing` | Relayed to the other phone |
| `call.end {conversation_id, call_id, reason}` | Relayed; an unanswered call also gets a `call-ended` push to stop ringing |

The server also sends `presence.online` and `presence.offline {user_id, last_seen?}`
(contacts only), `friend.request`, `friend.accepted`, `friend.removed`,
`sync.required` (re-run `inbox.sync`) and `error {scope}`.

A ping goes out every 25 s so proxies keep idle sockets open.

## Running it

```sh
cp .env.example .env   # service account + a throwaway FIRESTORE_PREFIX
cargo run
cargo test && cargo clippy --all-targets -- -D warnings
```
