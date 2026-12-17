import { requireOptionalNativeModule } from "expo";

// Native incoming-call screen (Android): full screen over the lock screen, the
// phone's ringtone, Answer and Decline. Optional so a build without it still runs.
const native = requireOptionalNativeModule("IncomingCall");

const safe = (fn, fallback) => (...args) => {
  try {
    return native ? fn(...args) : fallback;
  } catch (error) {
    console.warn("Incoming call:", error?.message);
    return fallback;
  }
};

export const incomingCall = {
  available: Boolean(native),
  takePendingAction: safe(() => native.takePendingAction(), null),
  cancel: safe((callId) => native.cancel(callId), undefined),
  showOngoingCallNotification: safe((callId, peer, media, muted, speaker) => native.showOngoingCallNotification(callId, peer, media, !!muted, !!speaker), undefined),
  cancelOngoingCallNotification: safe((callId) => native.cancelOngoingCallNotification(callId), undefined),
  isRinging: safe((callId) => native.isRinging(callId), false),
  setShowOverLockScreen: safe((show) => native.setShowOverLockScreen(show), undefined),
  moveToBack: safe(() => native.moveToBack(), false),
  canUseFullScreenIntent: safe(() => native.canUseFullScreenIntent(), true),
  openFullScreenIntentSettings: safe(() => native.openFullScreenIntentSettings(), undefined),
  isIgnoringBatteryOptimizations: safe(() => native.isIgnoringBatteryOptimizations(), true),
  requestIgnoreBatteryOptimizations: safe(() => native.requestIgnoreBatteryOptimizations(), undefined),
  openAutoStartSettings: safe(() => native.openAutoStartSettings(), false),
  getNotifySettings: safe(() => native.getNotifySettings(), { messages: true, preview: true, requests: true, calls: true }),
  setNotifySetting: safe((key, on) => native.setNotifySetting(key, !!on), undefined),
  takeOpenConversation: safe(() => native.takeOpenConversation(), null),
  showMessageNotification: safe((conversationId, title, lines, silent) => native.showMessageNotification(conversationId, title, JSON.stringify(lines), !!silent), undefined),
  showActivityNotification: safe((tag, title, text, target) => native.showActivityNotification(tag, title, text, target), undefined),
  /** Message sounds: "sent" (soft swoosh) or "chirp" (incoming). Silent on silent mode and calls. */
  playTone: safe((name, volume = 1) => native.playTone(name, volume), undefined),
  preloadTones: safe(() => native.preloadTones(), undefined),
  /** Sign-out: removes every notification and the message text kept for them. */
  clearAllNotifications: safe(() => native.clearAllNotifications(), undefined),
  cancelMessageNotification: safe((conversationId) => native.cancelMessageNotification(conversationId), undefined),
  addOpenConversationListener: (listener) => {
    if (!native) return { remove() {} };
    return native.addListener("onOpenConversation", listener);
  },
  // Calls back with nothing: read the action with takePendingAction().
  addActionListener: (listener) => {
    if (!native) return { remove() {} };
    return native.addListener("onCallAction", listener);
  },
};
