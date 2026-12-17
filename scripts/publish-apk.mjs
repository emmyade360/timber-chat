// Puts a built TimberChat APK on the website.
//
//   node scripts/publish-apk.mjs <path-to.apk | https URL from EAS> ["What's new, one line"]
//
// Copies it to frontend/public/timbachat.apk and writes frontend/public/apk.json
// (version, size, SHA-256, what's new), which the download button and the site's
// update bar show. Commit both and push main to publish.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const source = process.argv[2];
const notes = (process.argv[3] || "").replace(/\s+/g, " ").trim().slice(0, 140);
if (!source) {
  console.error("Usage: node scripts/publish-apk.mjs <path-to.apk | https://… .apk> [\"What's new\"]");
  process.exit(1);
}

let bytes;
if (/^https:\/\//.test(source)) {
  const response = await fetch(source);
  if (!response.ok) throw new Error(`Download failed: ${response.status}`);
  bytes = Buffer.from(await response.arrayBuffer());
} else {
  bytes = readFileSync(source);
}
// An APK is a zip: refuse anything that isn't.
if (bytes.length < 1024 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error("That file is not an APK.");

const config = readFileSync(new URL("../mobile/app.config.js", import.meta.url), "utf8");
const version = config.match(/version:\s*"([^"]+)"/)?.[1] || "1.0.0";
const sha256 = createHash("sha256").update(bytes).digest("hex");

writeFileSync(new URL("../frontend/public/timbachat.apk", import.meta.url), bytes);
writeFileSync(
  new URL("../frontend/public/apk.json", import.meta.url),
  `${JSON.stringify({ version, size: bytes.length, sha256, published: new Date().toISOString(), ...(notes ? { notes } : {}) }, null, 2)}\n`,
);
console.log(`Published TimberChat ${version}: ${(bytes.length / 1048576).toFixed(1)} MB, SHA-256 ${sha256}`);

const notificationUrl = process.env.UPDATE_NOTIFICATION_URL;
const notificationSecret = process.env.UPDATE_NOTIFICATION_SECRET;
if (notificationUrl && notificationSecret) {
  const response = await fetch(notificationUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "x-update-secret": notificationSecret },
    body: JSON.stringify({ version, url: "https://timbachat.vercel.app/#download" }),
  });
  if (!response.ok) throw new Error(`Release notification failed: ${response.status}`);
  const result = await response.json();
  console.log(`Release notification sent to ${result.sent} device(s)`);
} else {
  console.log("Release notification not sent: set UPDATE_NOTIFICATION_URL and UPDATE_NOTIFICATION_SECRET for the protected FCM fan-out.");
}
