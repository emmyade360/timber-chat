import InCallManager from "react-native-incall-manager";

// Earpiece/speaker routing, ringtone, ringback and the proximity sensor come from
// react-native-incall-manager. It is an older native module, so every call is
// guarded: if it misbehaves, the call itself still connects.
const guard = (action) => (...args) => {
  try {
    return action(...args);
  } catch (error) {
    console.warn("Call audio:", error?.message);
    return undefined;
  }
};

let started = false;

export const callAudio = {
  /** Call audio mode; with `ringback`, the caller hears a ringing tone until answered. */
  start: guard((media, ringback = false) => {
    if (started) return;
    started = true;
    InCallManager.start({ media: media === "video" ? "video" : "audio", ...(ringback ? { ringback: "_DTMF_" } : {}) });
    InCallManager.setKeepScreenOn(true);
    if (media === "video") InCallManager.setForceSpeakerphoneOn(true);
  }),
  stopRingback: guard(() => InCallManager.stopRingback()),
  stop: guard(() => {
    if (!started) return;
    started = false;
    InCallManager.stop();
  }),
  setSpeaker: guard((on) => InCallManager.setForceSpeakerphoneOn(on)),
  startRingtone: guard(() => InCallManager.startRingtone("_DEFAULT_", [0, 800, 400], "", 45)),
  stopRingtone: guard(() => InCallManager.stopRingtone()),
};
