import { askForNotificationsOnce, createChannels, registerDevice } from "./push.js";

/** Starts post-auth native setup without delaying the first rendered screen. */
export function startSession(services, { firstRun = false } = {}) {
  if (!services) return;
  createChannels().catch(() => {});
  if (firstRun) askForNotificationsOnce().catch(() => {});
  registerDevice(services.session).catch(() => {});
}
