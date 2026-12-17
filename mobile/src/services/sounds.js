import { AppState } from "react-native";
import { incomingCall } from "../../modules/incoming-call";

// Message sounds while the app is open. (With it in the background, the chirp
// comes from the "Messages" notification channel.) The native side keeps them
// quiet on silent or vibrate and during calls.
export const sounds = {
  preload: () => incomingCall.preloadTones(),
  /** A soft swoosh as your message leaves. */
  sent: () => incomingCall.playTone("sent", 1),
  /** The bird chirp for new messages at full notification volume. */
  received(conversations) {
    if (AppState.currentState !== "active" || !conversations.length) return;
    if (!incomingCall.getNotifySettings().messages) return;
    incomingCall.playTone("chirp", 1);
  },
};
