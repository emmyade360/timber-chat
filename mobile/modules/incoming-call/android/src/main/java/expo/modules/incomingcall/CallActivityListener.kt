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
    // Stop the incoming ringer immediately. Active-call actions stay posted until
    // JS applies the action and redraws the ongoing notification; canceling those
    // actions here made the notification disappear when the app was backgrounded.
    when (action.action) {
      "answer", "decline" -> IncomingCallNotifier.cancel(activity, action.callId)
    }
    IncomingCallState.post(action)
  }
}
