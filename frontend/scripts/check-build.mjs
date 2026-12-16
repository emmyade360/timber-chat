// Sanity checks on dist/ after `npm run build`.
import { existsSync, readFileSync, readdirSync } from "node:fs";

const dist = new URL("../dist/", import.meta.url);
const fail = (message) => { console.error(`FAIL  ${message}`); process.exitCode = 1; };
const html = readFileSync(new URL("index.html", dist), "utf8");
const assets = readdirSync(new URL("assets/", dist));
const js = assets.filter((name) => name.endsWith(".js")).map((name) => readFileSync(new URL(`assets/${name}`, dist), "utf8")).join("\n");

if (!html.includes("Download for Android")) fail("the download button is missing");
if (/style="/.test(html)) fail("inline style attributes would be blocked by the CSP");
if (/<script(?![^>]*src=)/.test(html)) fail("inline scripts would be blocked by the CSP");
if (/https?:\/\/(fonts\.|cdn\.)/.test(html + js)) fail("third-party requests found");
if (!existsSync(new URL("sw.js", dist)) || !readFileSync(new URL("sw.js", dist), "utf8").includes("unregister")) fail("the retiring service worker is missing");
if (!assets.some((name) => name.endsWith(".woff2"))) fail("self-hosted fonts are missing");
if (!process.exitCode) console.log("build checks passed");
