package expo.modules.incomingcall

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

// Call pushes are data-only so Android hands them to the app instead of drawing a plain
// banner: this rings natively without waiting for JavaScript to start. Every other
// message, and token refreshes, go through Expo exactly as before.
class CallMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    val callId = data["call_id"]?.takeIf { it.isNotBlank() && it.length <= 64 }
    when (data["type"]) {
      "call" -> if (callId != null && isFresh(remoteMessage)) {
        val caller = data["caller"]?.trim()?.take(40)?.ifBlank { null } ?: "Someone"
        val media = if (data["media"] == "video") "video" else "audio"
        val conversationId = data["conversation_id"]?.take(64) ?: ""
        IncomingCallNotifier.show(this, callId, caller, media, conversationId)
      }
      "call-ended" -> if (callId != null) IncomingCallNotifier.cancel(this, callId)
      else -> super.onMessageReceived(remoteMessage)
    }
  }

  // A push delayed past the ring window would ring for a call the visitor already gave up on.
  private fun isFresh(message: RemoteMessage): Boolean =
    message.sentTime == 0L || System.currentTimeMillis() - message.sentTime < IncomingCallNotifier.RING_MS
}
