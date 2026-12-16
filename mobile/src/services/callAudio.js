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
let speakerOn = false;

export const callAudio = {
  /** Call audio mode; with `ringback`, the caller hears a ringing tone until answered. */
  start: guard((media, ringback = false) => {
    if (started) return;
    started = true;
    InCallManager.start({ media: media === "video" ? "video" : "audio", ...(ringback ? { ringback: "_DTMF_" } : {}) });
    InCallManager.setKeepScreenOn(true);
    // Video calls start on the loudspeaker, voice calls on the earpiece.
    speakerOn = media === "video";
    InCallManager.setForceSpeakerphoneOn(speakerOn);
  }),
  stopRingback: guard(() => InCallManager.stopRingback()),
  stop: guard(() => {
    if (!started) return;
    started = false;
    speakerOn = false;
    InCallManager.stop();
  }),
  setSpeaker: guard((on) => {
    speakerOn = !!on;
    InCallManager.setForceSpeakerphoneOn(speakerOn);
  }),
  /** Whether the loudspeaker is on, kept here so it survives the call screen being minimised. */
  isSpeakerOn: () => speakerOn,
  startRingtone: guard(() => InCallManager.startRingtone("_DEFAULT_", [0, 800, 400], "", 45)),
  stopRingtone: guard(() => InCallManager.stopRingtone()),
};
