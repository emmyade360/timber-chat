# TimberChat: status report (16 December 2026)

## The goal

A WhatsApp-style private messenger for Android, built on the existing Rust backend:

- **Username-only accounts.** No email or phone number. A 12-word recovery phrase
  lives on the phone, and Settings asks you to back it up.
- **Chats live on the phone.** The server only knows usernames and contacts, and
  routes encrypted messages, holding each one only until the other phone collects it.
- **Text, voice and video calls.** One tick when sent, two ticks when read, and
  online / last seen.
- **Calls ring full screen**, even with the phone locked or the app closed.
- **The app installs as an APK** from timbachat.vercel.app.
- **Built for Nigerian networks:** low data use, quick recovery on unstable
  connections, and a calm sign-in while the free server wakes up.

## What's live now

| Part | Where | State |
| --- | --- | --- |
| Backend 2.0.0 | Render, timber-chat.onrender.com | Live. Firestore (`timba_` collections in `portfolio-mobile-72e58`), FCM push, Cloudflare TURN for calls |
| Landing page | Vercel, timbachat.vercel.app | Live, with the download button and install steps |
| Android app 1.0.0 | `/timbachat.apk` on the landing page (EAS build `522030f5`) | Published. SHA-256 `df098adc…a9eea33` |
| Old web app and Supabase | — | Retired and deleted |

The production backend passed the two-phone end-to-end test, and the live ICE
endpoint returns Cloudflare relays.

## Done but not yet deployed

Three commits on local `main`, not pushed. Pushing deploys the backend to Render
and the site to Vercel.

1. `8545889` **perf(backend): less data, faster recovery.**
   - Gzipped JSON responses.
   - An 8-second presence grace: a quick reconnect sends contacts nothing.
   - The socket accepts the session token, as well as a ticket.
   - Three Cloudflare relays instead of six.
   - Leaner frames: about 7% less per message.
2. `05b3d25` **perf(backend):**
   - Smaller binary (9.4 MB to 6.9 MB).
   - Warm Google and Firestore connections right after a wake.
   - Accepts the app's heartbeat.
3. `b583728` **feat(mobile) 1.0.1:**
   - A slower 15-second sign-in with "Connecting, please wait"; it opens the
     chats only once connected.
   - A "Reconnecting" night-sky screen when the server is asleep on return.
   - Token sockets, with automatic recovery after a server restart.
   - A heartbeat every 4 minutes.

All of it works with the installed 1.0.0 app. Tests run against a local backend:
31 backend tests and clippy, a clean `cargo audit`, 29 chat checks and 15 call
checks in a real browser through Cloudflare relays. Server-restart recovery and
the presence behaviour were tested too.

## What's left

1. **Push `main`.** Deploys the backend improvements and the site. Ask first.
2. **Render start command.** In the dashboard, change `cargo run --release` to
   `./target/release/timber-chat-backend`. That saves about 3 seconds per wake,
   because cargo stops scanning a 3.9 GB build folder.
3. **Build and publish 1.0.1:**
   - In `mobile/`, run `npx eas-cli build -p android --profile apk`.
   - Run `node scripts/publish-apk.mjs <link>`.
   - Commit and push.
4. **Test on real phones.** The screens, the sign-in animation, the native ringer
   on a locked phone, and calls on mobile data have only been tested in a browser
   and with simulated phones so far.
5. **Optional:**
   - EAS Update, so small app fixes ship without a new APK.
   - A Docker image (a few MB instead of a ~1 GB build folder) for possibly faster
     cold starts. Render allows switching the runtime in settings; test it locally
     first.
   - A paid Render instance for an always-on server.
   - Rotate the Firebase and Cloudflare keys that were shared in chat.

**Decided against:**
- **A keep-awake ping.** Render's acceptable-use policy forbids circumventing
  usage restrictions.
- **Holding the socket while the app is minimized.** It needs a permanent
  notification, and costs battery and data; pushes cover minimized apps instead.

## What the finished result should look like

- **Install:** a visitor taps *Download for Android* and installs TimberChat in four
  steps.
- **First open:** choose a username. The night sky builds the constellation tree
  for about 15 seconds while the server wakes, with "Connecting, please wait".
  Dawn breaks into the chats only once connected.
- **Contacts and chat:** search a username, send a request, and chat once they
  accept. Messages show a clock, then one tick, then two ticks. Contacts show
  online or "last seen", which anyone can hide.
- **Coming back** after the server has slept: a short "Reconnecting" sky instead of
  a frozen chat list.
- **Calls:** voice and video ring full screen over the lock screen and stay clear
  on weak data (24 kbps voice, 360p video), relayed by Cloudflare when needed.
- **Losing the phone:** the 12 words bring back the account and contacts. Old chats
  were only ever on the old phone.
