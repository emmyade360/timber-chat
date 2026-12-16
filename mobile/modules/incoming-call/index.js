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
  isRinging: safe((callId) => native.isRinging(callId), false),
  setShowOverLockScreen: safe((show) => native.setShowOverLockScreen(show), undefined),
  moveToBack: safe(() => native.moveToBack(), false),
  canUseFullScreenIntent: safe(() => native.canUseFullScreenIntent(), true),
  openFullScreenIntentSettings: safe(() => native.openFullScreenIntentSettings(), undefined),
  isIgnoringBatteryOptimizations: safe(() => native.isIgnoringBatteryOptimizations(), true),
  requestIgnoreBatteryOptimizations: safe(() => native.requestIgnoreBatteryOptimizations(), undefined),
  openAutoStartSettings: safe(() => native.openAutoStartSettings(), false),
  // Calls back with nothing: read the action with takePendingAction().
  addActionListener: (listener) => {
    if (!native) return { remove() {} };
    return native.addListener("onCallAction", listener);
  },
};
