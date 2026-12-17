# timbachat.vercel.app

The TimberChat landing page: what the app is, how to install it, and the Android
download. Static HTML and CSS built with Vite, a self-hosted font, and no
third-party requests.

```sh
npm ci
npm run dev        # local preview
npm run build && npm test
```

The download button reads `public/apk.json`, written with the APK by
`../scripts/publish-apk.mjs`. Without it the button says "Coming soon".
`public/sw.js` replaces the old web app's service worker, clearing its caches for
returning visitors.
