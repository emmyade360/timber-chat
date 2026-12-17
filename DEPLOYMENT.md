# Deploying TimberChat

Three parts: the **backend** on Render, the **landing page** on Vercel, and the
**Android app** built with EAS and served from the landing page. Pushing to `main`
deploys the backend (Render) and the landing page (Vercel), and CI tags a release.

## Backend (Render)

The service is described in [`render.yaml`](render.yaml): one free instance (it
must stay one: sessions, sockets and ringing calls live in memory).

| Variable | Value |
| --- | --- |
| `FIREBASE_SERVICE_ACCOUNT` | Service-account JSON for the Firebase project, raw or base64 on one line. It needs the **Cloud Datastore User** and **Firebase Cloud Messaging API Admin** roles. |
| `UPDATE_NOTIFICATION_SECRET` | A long random secret used only by the release script to authorize an update notification to registered app devices. Generate with `openssl rand -hex 32`; never commit it. |
| `FIRESTORE_PREFIX` | `timba_` (set by `render.yaml`) |
| `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN` | Cloudflare TURN key (Dashboard → Realtime → TURN Server → Create). Relays calls on mobile networks that block direct connections; free up to 1,000 GB a month. Takes priority over coturn. |
| `WEBRTC_STUN_URLS` | Only for your own coturn: e.g. `stun:turn.example.com:3478` |
| `WEBRTC_TURN_URLS` | UDP and TLS/TCP TURN URLs, comma-separated |
| `WEBRTC_TURN_SHARED_SECRET` | coturn's `static-auth-secret`; phones get ten-minute credentials |
| `ALLOWED_ORIGINS` | Optional; the app needs none |

Remove the old `SUPABASE_*`, `JWT_SECRET` and `WEB_PUSH_*` variables, but only after
the new backend is live: the old one needs them until then.

Check it: `curl https://timber-chat.onrender.com/health` returns `{"status":"ok"}`
(the first request after a nap can take up to a minute).

### Enable release notifications

`render.yaml` declares `UPDATE_NOTIFICATION_SECRET` as a secret environment
variable, but Render cannot invent its value. Set it once in Render:

1. Open the `timber-chat` service in the Render dashboard.
2. Go to **Environment** → **Add Environment Variable**.
3. Set the key to `UPDATE_NOTIFICATION_SECRET`.
4. Generate a value locally with `openssl rand -hex 32` and paste it as the value.
5. Save changes and wait for Render to redeploy the backend.

Use the exact same value locally when publishing a release. The script then calls
the protected backend endpoint, which sends FCM only to registered devices and
deletes tokens that Firebase reports as stale:

```sh
UPDATE_NOTIFICATION_URL=https://timber-chat.onrender.com/admin/update-notification \
UPDATE_NOTIFICATION_SECRET='<the same Render value>' \
node scripts/publish-apk.mjs '<APK path or EAS URL>' 'What changed'
```

If either variable is absent, the APK is still published but the release
notification is intentionally skipped. The secret never belongs in the APK,
frontend, Firebase client configuration, or a committed `.env` file.

Free instances sleep after about 15 idle minutes. The app's sign-in screen waits
for the wake-up with retries. A sleeping server can't send anything, but the first
message or call sent to it wakes it, and that message's push goes out then.

## Firebase

TimberChat shares a Firebase project with other apps safely: the backend writes only
collections starting with `FIRESTORE_PREFIX`, and phones never talk to Firestore.

1. Firestore must be enabled (native mode).
2. Android app `com.timbachat.app` registered; its `google-services.json` goes in
   `mobile/` (git-ignored, uploaded to EAS by the root `.easignore`).
3. A service account for the backend with the two roles above.

## Android app (EAS)

The EAS project is `@adejorion/timbachat`, linked in `mobile/app.config.js`. Run EAS
commands from `mobile/`.

**Most changes don't need an APK.** Screens, text and app logic (anything in
`mobile/src`, `App.js`, `index.js`) ship over the air with EAS Update: phones fetch
it in the background and use it from their next launch.

```sh
cd mobile
npm run update -- "What changed, one line"         # channel "production"
```

An update only reaches APKs with the same native fingerprint (`runtimeVersion`
policy `fingerprint`). Anything native needs a new APK instead: Kotlin in
`modules/`, permissions or plugins in `app.config.js`, or a new native library.
If in doubt, `npx expo-updates fingerprint:generate --platform android` shows the
fingerprint; when it differs from the published APK's, build a new one.

A new APK, for native changes:

```sh
cd mobile
npx eas-cli build -p android --profile apk     # prints a download link for the APK
cd ..
node scripts/publish-apk.mjs <APK path or the EAS download link>
git add frontend/public/timbachat.apk frontend/public/apk.json
git commit -m "feat(app): publish TimberChat <version>"
git push                                           # Vercel deploys the new download
```

Bump `version` in `mobile/app.config.js` before building a new release; the
landing page shows it with the APK's size and SHA-256. Each APK adds its size to
the git history; move the file to Git LFS if that ever becomes a problem.

## Landing page (Vercel)

The Vercel project's root directory is `frontend/`. [`frontend/vercel.json`](frontend/vercel.json)
sets the security headers, serves the APK as a download, and keeps `/sw.js`
uncached: that file retires the old web app's service worker for returning visitors.

The mobile app checks `frontend/public/apk.json` on launch and when returning to
the foreground. When the published APK version is newer, it shows a download
notice linking to the landing page. JavaScript-only notice changes can ship with
EAS Update on the production channel; native changes still need a new APK.

## Switching over from the old web app

The old web app and its Supabase database stop being used when this branch reaches
`main`. In order:

1. Create the TimberChat service account and add the Render variables above.
2. Merge to `main`; wait for Render to report healthy and for Vercel to deploy.
3. Build the APK, publish it as above, and push.
4. When everything works, pause or delete the Supabase project.
