# TimberChat for Android

The TimberChat app: private one-to-one chats that live on the phone, with voice and
video calls. Built with Expo (SDK 58) and installed as an APK from the TimberChat site.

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
- **Calls** use WebRTC (`src/core/calls.js`). Offer, answer and ICE candidates are
  sealed with the conversation key before they reach the relay; media goes phone to
  phone (or through TURN), encrypted by WebRTC. Voice is mono Opus at 24 kbps with
  loss recovery; video starts at 360p, 15 fps, at most 350 kbps.
- **Ringing**: the server sends a data-only push; `modules/incoming-call` (native)
  shows a full-screen call over the lock screen with the phone's ringtone and
  Answer/Decline, lights the screen, and stops when the caller hangs up. A
  background task tells the caller it's ringing, so they see "Ringing…" rather
  than "Calling…"; a call no phone reports ringing within 30 s ends as "Not
  reachable right now". A call that opens the app
  skips the sign-in sequence and goes straight to the call.
- **Notifications with the app closed**: message pushes are data-only and carry the
  sealed message. `modules/incoming-call` shows "New message" at once, then a
  background JS task (`src/services/background.js`, registered in `index.js`) opens
  it with the phone's key and redraws the notification with the text, a Reply box
  and Mark as read. A reply is stored first, then sent over HTTP; if that fails it
  goes from the outbox on the next connection. Profile > Notifications turns
  messages, message text, contact requests and call ringing on or off (kept
  natively, so they apply with the app closed).
- **Call screen**: one control card on both sides (Speaker, Mute, End; Camera and
  Flip on video), animated in and out; minimise (button or Back) leaves a draggable
  pill (voice) or small video window over the app. Video puts the other person full
  screen and you in a framed box (tap to swap).
- **Message sounds**: a soft swoosh when you send and a bird chirp when a message
  arrives (`modules/incoming-call/.../Tones.kt`, SoundPool). In the background the
  chirp is the sound of the native `messages_chirp` channel. Both stay quiet on
  silent or vibrate and during calls. The tones are original, synthesised by
  `scripts/make-tones.py`.
- **Hide your online status** (Profile > Privacy): contacts are told nothing about
  your presence at all, separately from last seen.
- **Explore** (opt-in, 18+): approximate location only (`ACCESS_COARSE_LOCATION`;
  precise and background location are blocked), rounded to ~1 km on the server.
  Swipe right sends a contact request; swipe left hides someone for a week.
- **Privacy on the phone**: Android backups are off (chats exist only on the
  phone; the recovery phrase restores the account). Signing out removes the
  Explore card, every notification and the text kept for them. The recovery
  phrase can't be screenshotted, and keyboards are told not to learn it.
- **App lock** (Profile > Security, off by default): a 4-digit PIN, stored only as
  a salted PBKDF2 hash in the keystore (`src/core/appLock.js`, tested by
  `npm run test:lock`). It locks immediately, after 1 minute or after 30 minutes
  in the background; wrong PINs cost a growing wait (30 s from the fifth) that
  survives restarting the app. Calls still show above the lock, screen readers
  can't reach what's under it, and "Hide in recent apps" blanks the app-switcher
  card. Forgot the PIN? The 12-word phrase turns the lock off.
- **In a chat**: press and hold a message for reactions, Reply, Forward, Star,
  Copy, Edit (15 minutes) and Delete (for everyone within a day, or just here).
  Each change travels as its own sealed message, and the receiving phone checks
  it (only the sender may edit or delete their own message, inside its window).
- **View once** (the eye in the composer): the text is wiped on both phones once
  it's opened, and never appears in search or notifications.
- **Disappearing messages** per chat (24 hours, 7 days, 90 days), set from the
  chat's options; both phones delete at the same moment, with a sweep every minute.
- **Search** every chat from the chat list, and **Starred messages** in Profile.
  Both read only this phone's database.
- **Blocking** (press and hold a contact): the friendship goes, they can't
  message, call, search or see you in Explore, and they aren't told. Profile >
  Privacy > Blocked lists them.
- **Read receipts** can be turned off in Profile > Privacy; off means you neither
  send nor see blue ticks.
- **Sign-in** plays the night-to-dawn sequence (at least 12 seconds) while the app
  wakes the free server, retrying 9 times over about 90 seconds, then signs in by
  signing a one-time challenge with the key. If the server never wakes, it offers
  another try and, for an existing account, reading chats offline.

## Testing on an emulator

`scripts/peer.mjs` is a scripted second phone (headless Chromium with a fake camera
and microphone) for trying the app against a local relay: it sends a contact
request to a username, answers calls, and takes `call audio`, `call video`,
`say <text>`, `hangup` and `quit` on stdin. See the comment at its top.

## Code

| Path | Role |
| --- | --- |
| `src/core/` | Platform-free logic shared with the Node tests: `api`, `session` (challenge sign-in, silent renewal), `wake` (retries), `chat` (socket, inbox, outbox, ticks, presence), `memoryRepo` |
| `src/data/sqliteRepo.js` | The phone's chat store, same contract as `memoryRepo` |
| `src/data/identityStore.js` | Recovery phrase and seed in the keystore |
| `src/core/calls.js` | Call state, sealed signalling, waking for a pushed call, busy/no-answer/drop handling |
| `src/core/callTuning.js` | Opus and video bitrate settings for weak mobile data |
| `modules/incoming-call/` | Native (Kotlin): full-screen ringer, chat notifications with Reply, background task service, notification switches; takes pushes ahead of Expo |
| `src/services/background.js` | Background tasks: open a pushed message, send a notification reply, mark as read |
| `src/services/permissions.js` | Every permission, its state and how to allow it (Profile > Permissions, small cards) |
| `src/services/callAudio.js` | Ringtone, ringback, earpiece/speaker (react-native-incall-manager) |
| `src/services/push.js` | Notification channels, FCM token registration, tap-to-open |
| `src/app/AppContext.js` | Welcome / sign-in / main, sign-out and account deletion |
| `src/ui/` | Daylight theme, icons, constellation-tree logo, reduced-motion-aware transitions and connection dots |
| `src/screens/` | Welcome, Restore, Sign-in; tabs Chats, Explore, Profile; Chat, People, Profile pages (Privacy, Notifications, Permissions, Security, Account), Recovery phrase, Call |

## One-time setup

1. **Firebase**: in the Firebase project the backend uses, add an Android app with
   package `com.timbachat.app` and download its `google-services.json` into this
   folder. Git ignores it; the root `.easignore` still uploads it to EAS.
2. **EAS**: the project is `@adejorion/timbachat`; its id is in `app.config.js`
   (`EAS_PROJECT_ID`). Run EAS commands from this folder, not the portfolio's.

## Build the APK

```sh
npx eas-cli build -p android --profile apk
```

The `apk` profile points the app at `https://timber-chat.onrender.com`. For a local
backend, set `EXPO_PUBLIC_API_URL` in `.env` (see `.env.example`).

## Ship a change without a build (EAS Update)

```sh
npm run update -- "What changed, one line"
```

JS-only changes go to every installed APK with the same native fingerprint, in the
background; they take effect on the next launch. Native changes (`modules/`,
permissions, plugins, new native libraries) change the fingerprint and need a new
APK. See DEPLOYMENT.md.

## Tests

With a backend running against a throwaway prefix
(`cd ../backend && FIRESTORE_PREFIX=timba_test_app_ cargo run`):

```sh
node scripts/e2e-core.mjs                                   # two phones, in-memory store
REPO=sqlite node --import ./scripts/support/hooks.mjs scripts/e2e-core.mjs
node --import ./scripts/support/hooks.mjs scripts/repo-contract.mjs   # memory and SQLite stores agree
```

Calls run in a real browser with fake camera and microphone (backend started with
`ALLOWED_ORIGINS=http://127.0.0.1:5310`):

```sh
npm i --no-save esbuild puppeteer-core
CHROME_PATH=/usr/bin/chromium node scripts/e2e-calls.mjs
```
