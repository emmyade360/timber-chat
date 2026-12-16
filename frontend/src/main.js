import "@fontsource/manrope/latin-400.css";
import "@fontsource/manrope/latin-600.css";
import "@fontsource/manrope/latin-700.css";
import "@fontsource/manrope/latin-800.css";
import "./style.css";
import "./hero.css";

/* global __APK__ */
const apk = __APK__;
const link = document.getElementById("apk-link");
const meta = document.getElementById("apk-meta");

if (!apk) {
  // No APK published yet: no dead download link.
  link.removeAttribute("href");
  link.removeAttribute("download");
  link.setAttribute("aria-disabled", "true");
  link.classList.add("btn-disabled");
  link.textContent = "Coming soon";
  meta.textContent = "The Android app is almost ready. Check back soon.";
} else {
  const mb = (apk.size / (1024 * 1024)).toFixed(1);
  meta.textContent = `Version ${apk.version} · ${mb} MB · Android 7 or newer`;
  document.getElementById("apk-version").textContent = ` ${apk.version}`;
  document.getElementById("apk-sha").textContent = `APK SHA-256: ${apk.sha256}`;
}
