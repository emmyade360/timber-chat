package expo.modules.incomingcall

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.ReactActivityLifecycleListener
import java.lang.ref.WeakReference

// Runs inside MainActivity before React starts, so a call tapped (or launched full
// screen) from the lock screen shows over it straight away.
class CallActivityListener : ReactActivityLifecycleListener {
  private var activityRef: WeakReference<Activity>? = null

  override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
    activityRef = WeakReference(activity)
    handle(activity, activity.intent)
  }

  override fun onNewIntent(intent: Intent): Boolean {
    activityRef?.get()?.let { handle(it, intent) }
    return false
  }

  private fun handle(activity: Activity, intent: Intent?) {
    intent?.getStringExtra(MessageNotifier.EXTRA_CONVERSATION)?.take(64)?.ifBlank { null }?.let { conversationId ->
      intent?.removeExtra(MessageNotifier.EXTRA_CONVERSATION)
      OpenConversationState.post(conversationId)
      return
    }
    val action = IncomingCallNotifier.readAction(activity, intent) ?: return
    IncomingCallNotifier.setShowOverLockScreen(activity, true)
    // Answer and Decline stop the ringing at once; active-call controls clear the
    // ongoing notification while JS applies the requested control.
    when (action.action) {
      "answer", "decline" -> IncomingCallNotifier.cancel(activity, action.callId)
      "end", "mute", "speaker" -> IncomingCallNotifier.cancelOngoing(activity, action.callId)
    }
    IncomingCallState.post(action)
  }
}
