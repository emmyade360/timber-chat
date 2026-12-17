package expo.modules.incomingcall

import android.os.Bundle
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

// Call and message pushes are data-only so Android hands them to the app instead of
// drawing a plain banner. Calls ring natively without waiting for JavaScript. A
// message shows "New message" at once, then a background JS task opens it on this
// phone and replaces that with the text and a Reply box. Every other push, and
// token refreshes, go through Expo exactly as before.
class CallMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    val callId = data["call_id"]?.takeIf { it.isNotBlank() && it.length <= 64 }
    when (data["type"]) {
      "call" -> if (callId != null && isFresh(remoteMessage)) {
        val caller = data["caller"]?.trim()?.take(40)?.ifBlank { null } ?: "Someone"
        val media = if (data["media"] == "video") "video" else "audio"
        val conversationId = data["conversation_id"]?.take(64) ?: ""
        if (NotifySettings.enabled(this, "calls")) {
          IncomingCallNotifier.show(this, callId, caller, media, conversationId)
          // Tell the caller it's ringing here ("Ringing…" instead of "Calling…").
          TimbaTaskService.start(this, "TimbaRinging", Bundle().apply {
            putString("call_id", callId)
            putString("conversation_id", conversationId)
          })
        } else {
          // Ringing is off: just say they called.
          val kind = if (media == "video") "video" else "voice"
          SimpleNotifier.show(this, "call-$callId", caller, "Missed $kind call", SimpleNotifier.TARGET_CHATS)
        }
      }
      "call-ended" -> if (callId != null) IncomingCallNotifier.cancel(this, callId)
      "message" -> onMessage(data)
      "friend-request", "friend-accepted" -> if (NotifySettings.enabled(this, "requests")) {
        val who = data["sender"]?.trim()?.take(40)?.ifBlank { null } ?: "Someone"
        val request = data["type"] == "friend-request"
        SimpleNotifier.show(
          this,
          if (request) "friend-requests" else "friend-accepted-$who",
          "TimberChat",
          if (request) "$who wants to connect" else "$who accepted your request",
          if (request) SimpleNotifier.TARGET_PEOPLE else SimpleNotifier.TARGET_CHATS,
        )
      }
      "group-invite" -> if (NotifySettings.enabled(this, "requests")) {
        val who = data["sender"]?.trim()?.take(40)?.ifBlank { null } ?: "Someone"
        val group = data["group"]?.trim()?.take(60)?.ifBlank { null } ?: "a group"
        SimpleNotifier.show(
          this,
          "group-invite-$group-$who",
          "TimberChat",
          "$who added you to $group",
          SimpleNotifier.TARGET_CHATS,
        )
      }
      "app-update" -> if (NotifySettings.enabled(this, "updates")) {
        val version = data["version"]?.trim()?.take(32)?.ifBlank { null } ?: return
        val url = data["url"]?.trim()?.take(512)?.ifBlank { null } ?: return
        SimpleNotifier.showExternal(this, "app-update-$version", "TimberChat update available", "Version $version is ready to download", url)
      }
      else -> super.onMessageReceived(remoteMessage)
    }
  }

  private fun onMessage(data: Map<String, String>) {
    val conversationId = data["conversation_id"]?.take(64)?.ifBlank { null } ?: return
    val sender = data["sender"]?.trim()?.take(40)?.ifBlank { null } ?: "Someone"
    // Something shows even if the JS task can't run; it only alerts once. With
    // message notifications off, the task still stores the message, silently.
    // With the app open, the app itself chirps once the message is stored.
    val alerted = NotifySettings.enabled(this, "messages") && !MessageNotifier.isShowing(this, conversationId) && !inForeground()
    if (alerted) {
      MessageNotifier.show(this, conversationId, sender, listOf(MessageNotifier.Line("New message", System.currentTimeMillis(), false)), silent = false)
    }
    val bundle = Bundle()
    data.forEach { (key, value) -> if (value.length <= 8192) bundle.putString(key, value) }
    bundle.putString("alerted", if (alerted) "1" else "0")
    TimbaTaskService.start(this, "TimbaMessage", bundle)
  }

  private fun inForeground(): Boolean {
    val state = android.app.ActivityManager.RunningAppProcessInfo()
    android.app.ActivityManager.getMyMemoryState(state)
    return state.importance == android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  // A push delayed past the ring window would ring for a call the visitor already gave up on.
  private fun isFresh(message: RemoteMessage): Boolean =
    message.sentTime == 0L || System.currentTimeMillis() - message.sentTime < IncomingCallNotifier.RING_MS
}
