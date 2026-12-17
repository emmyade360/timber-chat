package expo.modules.incomingcall

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class IncomingCallModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("IncomingCall")

    Events("onCallAction", "onOpenConversation")

    OnCreate {
      IncomingCallState.listener = { sendEvent("onCallAction", mapOf<String, Any?>()) }
      OpenConversationState.listener = { sendEvent("onOpenConversation", mapOf<String, Any?>()) }
    }

    OnDestroy {
      IncomingCallState.listener = null
      OpenConversationState.listener = null
    }

    /** A chat whose notification was tapped, once. */
    Function("takeOpenConversation") {
      OpenConversationState.take()
    }

    /** `lines`: JSON [{ text, at, mine }], oldest first. */
    Function("showMessageNotification") { conversationId: String, title: String, lines: String, silent: Boolean ->
      MessageNotifier.show(context, conversationId, title.take(60), MessageNotifier.parseLines(lines), silent)
    }

    Function("showActivityNotification") { tag: String, title: String, text: String, target: String ->
      SimpleNotifier.showActivity(context, tag.take(80), title.take(60), text.take(200), target.take(80))
    }

    /** { messages, preview, requests, calls }: what the person wants to be notified about. */
    Function("getNotifySettings") {
      NotifySettings.all(context)
    }

    Function("setNotifySetting") { key: String, on: Boolean ->
      NotifySettings.set(context, key, on)
    }

    /** "sent" or "chirp"; quiet on silent, vibrate and during calls. */
    Function("playTone") { name: String, volume: Double ->
      Tones.play(context, name, volume.toFloat())
    }

    Function("preloadTones") {
      Tones.preload(context)
    }

    Function("clearAllNotifications") {
      MessageNotifier.clearAll(context)
    }

    Function("cancelMessageNotification") { conversationId: String ->
      MessageNotifier.cancel(context, conversationId)
    }

    Function("takePendingAction") {
      IncomingCallState.take()?.toMap()
    }

    Function("cancel") { callId: String ->
      IncomingCallNotifier.cancel(context, callId)
    }

    Function("showOngoingCallNotification") { callId: String, peer: String, media: String, muted: Boolean, speaker: Boolean ->
      IncomingCallNotifier.showOngoing(context, callId.take(80), peer.take(60), media, muted, speaker)
    }

    Function("cancelOngoingCallNotification") { callId: String ->
      IncomingCallNotifier.cancelOngoing(context, callId)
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

    /** True when battery optimisation can't delay TimbaChat's pushes. */
    Function("isIgnoringBatteryOptimizations") {
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      power.isIgnoringBatteryOptimizations(context.packageName)
    }

    /** Shows Android's own "Let app always run in background?" dialog. */
    Function("requestIgnoreBatteryOptimizations") {
      val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        context.startActivity(ask)
      } catch (error: Exception) {
        context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }

    /**
     * Opens the phone maker's Auto-start screen (Infinix/Tecno/itel, Xiaomi, Oppo,
     * Vivo, Huawei). Returns false when there is none and the app's own settings
     * page opened instead.
     */
    Function("openAutoStartSettings") {
      val screens = listOf(
        "com.transsion.phonemaster" to "com.cyin.himgr.autostart.AutoStartActivity",
        "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
        "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
        "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
        "com.oppo.safe" to "com.oppo.safe.permission.startup.StartupAppListActivity",
        "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
        "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity",
        "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
      )
      val opened = screens.any { (pkg, activity) ->
        val intent = Intent().setComponent(ComponentName(pkg, activity)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        intent.resolveActivity(context.packageManager) != null &&
          try {
            context.startActivity(intent)
            true
          } catch (error: Exception) {
            false // Some builds list the screen but refuse outside callers; try the next.
          }
      }
      if (!opened) {
        context.startActivity(
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
      }
      opened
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
