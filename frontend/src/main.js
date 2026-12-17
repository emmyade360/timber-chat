import "@fontsource/manrope/latin-400.css";
import "@fontsource/manrope/latin-700.css";
import "@fontsource/manrope/latin-800.css";
import "./style.css";
import "./hero.css";

/* global __APK__ */
const apk = __APK__;
const link = document.getElementById("apk-link");
const meta = document.getElementById("apk-meta");
const notifyForm = document.getElementById("notify-form");
const notifyStatus = document.getElementById("notify-status");

/** A new version shows a slim bar at the top until it's dismissed; the next version brings it back. */
const NEW_FOR_DAYS = 30;
const SEEN_KEY = "timbachat-update-seen";

function showUpdate() {
  const bar = document.getElementById("update");
  const age = Date.now() - Date.parse(apk.published);
  let seen = null;
  try {
    seen = localStorage.getItem(SEEN_KEY);
  } catch {}
  if (!(age < NEW_FOR_DAYS * 864e5) || seen === apk.version) return;
  document.getElementById("update-text").textContent = apk.notes
    ? `TimberChat ${apk.version}: ${apk.notes}`
    : `TimberChat ${apk.version} is out.`;
  bar.hidden = false;
  document.getElementById("update-close").addEventListener("click", () => {
    bar.hidden = true;
    try {
      localStorage.setItem(SEEN_KEY, apk.version);
    } catch {}
  });
}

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
  showUpdate();
}

notifyForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = notifyForm.querySelector("button");
  const data = Object.fromEntries(new FormData(notifyForm));
  button.disabled = true;
  notifyStatus.textContent = "Saving…";
  try {
    const response = await fetch("/api/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Please try again.");
    notifyForm.reset();
    notifyStatus.textContent = "You’re on the list. We’ll email you when an update ships.";
  } catch (error) {
    notifyStatus.textContent = error.message || "Couldn’t save that email. Please try again.";
  } finally {
    button.disabled = false;
  }
});
