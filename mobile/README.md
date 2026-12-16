# TimbaChat for Android

The TimbaChat app: private one-to-one chats that live on the phone (voice and
video calls come next). Built with Expo (SDK 58) and installed as an APK from the TimbaChat site.

## How it works

- **Account**: you pick a username. The phone makes a 12-word recovery phrase and
  derives every key from it. The phrase and its seed live in the Android keystore
  (`expo-secure-store`) and never leave the phone. Settings asks you to write the
  words down; they are the only way back in after losing the phone.
- **Chats** are stored only on the phone, in SQLite (`src/data/sqliteRepo.js`). The
  server holds a sealed message only until the other phone collects it.
- **Encryption** is the same as the old web app (`src/crypto/`): X25519 per
  conversation, XChaCha20-Poly1305 per message, and every contact's chat key must
  carry a signature from their identity key before it is used.
- **Ticks**: a clock while the message is still on your phone, one tick once the
  server has it, two ticks once they have read it.
- **Sign-in** plays the night-to-dawn sequence (at least 12 seconds) while the app
  wakes the free server, retrying 9 times over about 90 seconds, then signs in by
  signing a one-time challenge with the key. If the server never wakes, it offers
  another try and, for an existing account, reading chats offline.

## Code

| Path | Role |
| --- | --- |
| `src/core/` | Platform-free logic shared with the Node tests: `api`, `session` (challenge sign-in, silent renewal), `wake` (retries), `chat` (socket, inbox, outbox, ticks, presence), `memoryRepo` |
| `src/data/sqliteRepo.js` | The phone's chat store, same contract as `memoryRepo` |
| `src/data/identityStore.js` | Recovery phrase and seed in the keystore |
| `src/services/push.js` | Notification channels, FCM token registration, tap-to-open |
| `src/app/AppContext.js` | Welcome / sign-in / main, sign-out and account deletion |
| `src/ui/` | Daylight theme, icons, the constellation-tree logo, `NightSky` (sign-in animation) |
| `src/screens/` | Welcome, Restore, Sign-in, Chats, Chat, People, Settings, Recovery phrase |

## One-time setup

1. **Firebase**: in the Firebase project the backend uses, add an Android app with
   package `com.timbachat.app` and download its `google-services.json` into this
   folder. Git ignores it; the root `.easignore` still uploads it to EAS.
2. **EAS**: `npx eas-cli init` (logs in and creates the project), then put the
   printed project id in `app.config.js` (`EAS_PROJECT_ID`).

## Build the APK

```sh
npx eas-cli build -p android --profile apk
```

The `apk` profile points the app at `https://timber-chat.onrender.com`. For a local
backend, set `EXPO_PUBLIC_API_URL` in `.env` (see `.env.example`).

## Tests

With a backend running against a throwaway prefix
(`cd ../backend && FIRESTORE_PREFIX=timba_test_app_ cargo run`):

```sh
node scripts/e2e-core.mjs                                   # two phones, in-memory store
REPO=sqlite node --import ./scripts/support/hooks.mjs scripts/e2e-core.mjs
node --import ./scripts/support/hooks.mjs scripts/repo-contract.mjs   # memory and SQLite stores agree
```
