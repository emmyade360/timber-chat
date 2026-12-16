package expo.modules.incomingcall

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class IncomingCallModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("IncomingCall")

    Events("onCallAction")

    OnCreate {
      IncomingCallState.listener = { sendEvent("onCallAction", mapOf<String, Any?>()) }
    }

    OnDestroy {
      IncomingCallState.listener = null
    }

    Function("takePendingAction") {
      IncomingCallState.take()?.toMap()
    }

    Function("cancel") { callId: String ->
      IncomingCallNotifier.cancel(context, callId)
    }

    Function("isRinging") { callId: String ->
      IncomingCallNotifier.isShowing(context, callId)
    }

    Function("setShowOverLockScreen") { show: Boolean ->
      val activity = appContext.currentActivity
      activity?.runOnUiThread { IncomingCallNotifier.setShowOverLockScreen(activity, show) }
      Unit
    }

    Function("moveToBack") {
      appContext.currentActivity?.moveTaskToBack(true) ?: false
    }

    Function("canUseFullScreenIntent") {
      IncomingCallNotifier.canUseFullScreen(context)
    }

    Function("openFullScreenIntentSettings") {
      val intent = if (Build.VERSION.SDK_INT >= 34) {
        Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}"))
      } else {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      }
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }
}
