# TimberChat

A private one-to-one messenger for Android. Pick a username, chat and call your
contacts, and keep your chats on your phone.

- **Just a username.** No email or phone number. The phone creates a 12-word
  recovery phrase and derives every key from it; the phrase never leaves the phone.
- **End-to-end encrypted.** Messages are sealed on the sending phone and opened only
  on the receiving one (X25519 per conversation, XChaCha20-Poly1305 per message).
  Every contact's chat key carries a signature from their identity key, so the relay
  cannot swap keys.
- **Chats live on the phone.** The server holds a sealed message only until the
  other phone collects it (30 days at most), then deletes it.
- **Voice and video calls** over WebRTC, with setup messages sealed like chat and a
  native full-screen ringer for closed apps.
- **Contacts by consent.** Search a username, send a request; only accepted contacts
  can message or call.

## What the server knows

Usernames and public keys, who is whose contact, push tokens, when messages and
calls happen, and last-seen times (each user can hide theirs). It never receives
message text, call media, or recovery phrases.

## Repository

| Folder | What it is |
| --- | --- |
| [`backend/`](backend/README.md) | Rust (Axum) relay on Render. Firestore for its small amount of data, FCM for push |
| [`mobile/`](mobile/README.md) | The Android app (Expo SDK 58), built with EAS as an APK |
| [`frontend/`](frontend/README.md) | timbachat.vercel.app: the landing page that hosts the APK download |
| `scripts/` | Release versioning and `publish-apk.mjs` |

Deploying and publishing a new APK: [DEPLOYMENT.md](DEPLOYMENT.md).

## Tests

```sh
cd backend && cargo test && cargo clippy --all-targets -- -D warnings
cd frontend && npm run build && npm test
cd mobile && node --import ./scripts/support/hooks.mjs scripts/repo-contract.mjs
```

End-to-end suites (two simulated phones for chat, two browser pages for calls) run
against a local backend; see [`mobile/README.md`](mobile/README.md).
