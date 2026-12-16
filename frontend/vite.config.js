import { existsSync, readFileSync } from "node:fs";
import { defineConfig } from "vite";

// The download button shows the published APK's version, size and checksum.
// scripts/publish-apk.mjs (repo root) writes public/apk.json next to the APK;
// without it the page says the app is coming soon.
const apkJson = new URL("./public/apk.json", import.meta.url);
const apkFile = new URL("./public/timbachat.apk", import.meta.url);
const apk = existsSync(apkJson) && existsSync(apkFile) ? JSON.parse(readFileSync(apkJson, "utf8")) : null;

export default defineConfig({
  define: { __APK__: JSON.stringify(apk) },
  build: { assetsInlineLimit: 0 },
});
