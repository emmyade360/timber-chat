import { AppState } from "react-native";
import { incomingCall } from "../../modules/incoming-call";
import { openConversation } from "./push";

// Message sounds while the app is open. (With it in the background, the chirp
// comes from the "Messages" notification channel.) The native side keeps them
// quiet on silent or vibrate and during calls.
export const sounds = {
  preload: () => incomingCall.preloadTones(),
  /** A soft swoosh as your message leaves. */
  sent: () => incomingCall.playTone("sent", 0.8),
  /** The bird chirp for new messages: full volume, a little softer in the chat you're reading. */
  received(conversations) {
    if (AppState.currentState !== "active" || !conversations.length) return;
    if (!incomingCall.getNotifySettings().messages) return;
    const reading = conversations.every((conversation) => conversation === openConversation());
    incomingCall.playTone("chirp", reading ? 0.55 : 1);
  },
};
