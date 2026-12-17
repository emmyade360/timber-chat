package expo.modules.incomingcall

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.os.Build
import android.os.PowerManager
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import java.util.UUID

data class CallAction(val callId: String, val caller: String, val action: String, val media: String, val conversationId: String) {
  fun toMap(): Map<String, String> =
    mapOf("callId" to callId, "caller" to caller, "action" to action, "media" to media, "conversationId" to conversationId)
}

// Hands a tapped call notification to JS: the module emits an event as a nudge and
// JS takes the action, so nothing is lost if JS starts after the activity.
object IncomingCallState {
  @Volatile private var pending: CallAction? = null
  @Volatile var listener: (() -> Unit)? = null

  fun post(action: CallAction) {
    pending = action
    listener?.invoke()
  }

  fun take(): CallAction? {
    val action = pending
    pending = null
    return action
  }
}

// The ringing call notification: full screen over the lock screen, the phone's own
// ringtone on a loop, Answer and Decline buttons, gone after 45 seconds.
object IncomingCallNotifier {
  const val RING_MS = 45_000L
  private const val ACTION_CALL = "expo.modules.incomingcall.CALL"
  private const val EXTRA_CALL_ID = "callId"
  private const val EXTRA_CALLER = "caller"
  private const val EXTRA_ACTION = "callAction"
  private const val EXTRA_NONCE = "callNonce"
  private const val EXTRA_MEDIA = "callMedia"
  private const val EXTRA_CONVERSATION = "callConversation"
  private const val CHANNEL_ID = "incoming_calls"
  private const val ONGOING_CHANNEL_ID = "ongoing_calls"
  private const val TAG = "incoming-call"
  private const val ONGOING_TAG = "ongoing-call"
  private const val ACCENT = 0xFF2449D8.toInt()
  private val VIBRATION = longArrayOf(0, 1000, 800)

  fun show(context: Context, callId: String, caller: String, media: String, conversationId: String) {
    // Only intents carrying this nonce may open the call screen, so no other app can.
    val nonce = UUID.randomUUID().toString()
    prefs(context).edit().putString("callId", callId).putString("nonce", nonce).apply()
    ensureChannel(context)

    val open = callIntent(context, callId, caller, media, conversationId, "show", nonce, 0)
    val answer = callIntent(context, callId, caller, media, conversationId, "answer", nonce, 1)
    val decline = callIntent(context, callId, caller, media, conversationId, "decline", nonce, 2)
    val video = media == "video"

    val base = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(smallIcon(context))
      .setColor(ACCENT)
      .setContentTitle(caller)
      .setContentText(if (video) "Incoming video call" else "Incoming voice call")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setAutoCancel(false)
      .setTimeoutAfter(RING_MS)
      .setContentIntent(open)
      .setFullScreenIntent(open, true)
      .setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), AudioManager.STREAM_RING)
      .setVibrate(VIBRATION)

    val notification = try {
      val person = Person.Builder().setName(caller).setImportant(true).build()
      base.setStyle(NotificationCompat.CallStyle.forIncomingCall(person, decline, answer).setIsVideo(video)).build()
    } catch (error: Exception) {
      base.setStyle(null)
        .addAction(0, "Decline", decline)
        .addAction(0, "Answer", answer)
        .build()
    }
    // Repeat the ringtone until the call is answered, declined or cancelled.
    notification.flags = notification.flags or Notification.FLAG_INSISTENT
    post(context, callId, notification)
    wakeScreen(context)
  }

  /**
   * Lights a dark screen for a few seconds. The full-screen call normally does this,
   * but Android 14+ can withhold full-screen permission, and then only a banner
   * would appear on a phone that stays dark.
   */
  @Suppress("DEPRECATION")
  private fun wakeScreen(context: Context) {
    val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    if (power.isInteractive) return
    try {
      power.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP, "timbachat:ring")
        .acquire(10_000L)
    } catch (error: Exception) {
      // Some phones refuse screen wake locks; the notification still rings.
    }
  }

  fun cancel(context: Context, callId: String) {
    manager(context).cancel(TAG, notificationId(callId))
    val prefs = prefs(context)
    if (prefs.getString("callId", null) == callId) prefs.edit().clear().apply()
  }

  /** Keeps End, Mute and Speaker available from Android's notification shade. */
  fun showOngoing(context: Context, callId: String, peer: String, media: String, muted: Boolean, speaker: Boolean) {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return
    ensureOngoingChannel(context)
    val nonce = UUID.randomUUID().toString()
    prefs(context).edit().putString("callId", callId).putString("nonce", nonce).apply()
    val text = if (media == "video") "Video call with $peer" else "Voice call with $peer"
    val notification = NotificationCompat.Builder(context, ONGOING_CHANNEL_ID)
      .setSmallIcon(smallIcon(context))
      .setColor(ACCENT)
      .setContentTitle("TimbaChat call")
      .setContentText(text)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setContentIntent(callIntent(context, callId, peer, media, "", "show", nonce, 10))
      .addAction(0, if (muted) "Unmute" else "Mute", callIntent(context, callId, peer, media, "", "mute", nonce, 11))
      .addAction(0, if (speaker) "Earpiece" else "Speaker", callIntent(context, callId, peer, media, "", "speaker", nonce, 12))
      .addAction(0, "End", callIntent(context, callId, peer, media, "", "end", nonce, 13))
      .build()
    try { manager(context).notify(ONGOING_TAG, notificationId(callId), notification) } catch (error: SecurityException) { }
  }

  fun cancelOngoing(context: Context, callId: String) {
    manager(context).cancel(ONGOING_TAG, notificationId(callId))
  }

  fun isShowing(context: Context, callId: String): Boolean =
    manager(context).activeNotifications.any { it.tag == TAG && it.id == notificationId(callId) }

  fun canUseFullScreen(context: Context): Boolean =
    if (Build.VERSION.SDK_INT >= 34) manager(context).canUseFullScreenIntent() else true

  // Returns the call action if this intent came from our own notification.
  fun readAction(context: Context, intent: Intent?): CallAction? {
    if (intent?.action != ACTION_CALL) return null
    val callId = intent.getStringExtra(EXTRA_CALL_ID) ?: return null
    val nonce = intent.getStringExtra(EXTRA_NONCE) ?: return null
    val prefs = prefs(context)
    if (prefs.getString("callId", null) != callId || prefs.getString("nonce", null) != nonce) return null
    intent.removeExtra(EXTRA_NONCE)
    return CallAction(
      callId,
      intent.getStringExtra(EXTRA_CALLER) ?: "Someone",
      intent.getStringExtra(EXTRA_ACTION) ?: "show",
      intent.getStringExtra(EXTRA_MEDIA) ?: "audio",
      intent.getStringExtra(EXTRA_CONVERSATION) ?: "",
    )
  }

  // Lets the call screen appear over the lock screen and wake the display, only while a call is up.
  @Suppress("DEPRECATION")
  fun setShowOverLockScreen(activity: Activity, show: Boolean) {
    if (Build.VERSION.SDK_INT >= 27) {
      activity.setShowWhenLocked(show)
      activity.setTurnScreenOn(show)
    } else {
      val flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
      if (show) activity.window.addFlags(flags) else activity.window.clearFlags(flags)
    }
    if (show) {
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    } else {
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  private fun callIntent(
    context: Context, callId: String, caller: String, media: String, conversationId: String,
    action: String, nonce: String, requestCode: Int,
  ): PendingIntent {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
    val intent = Intent(ACTION_CALL).apply {
      component = launch?.component
      setPackage(context.packageName)
      putExtra(EXTRA_CALL_ID, callId)
      putExtra(EXTRA_CALLER, caller)
      putExtra(EXTRA_ACTION, action)
      putExtra(EXTRA_NONCE, nonce)
      putExtra(EXTRA_MEDIA, media)
      putExtra(EXTRA_CONVERSATION, conversationId)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    return PendingIntent.getActivity(context, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    val manager = manager(context)
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val attributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    val channel = NotificationChannel(CHANNEL_ID, "Incoming calls", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "TimbaChat voice and video calls"
      setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), attributes)
      enableVibration(true)
      vibrationPattern = VIBRATION
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    manager.createNotificationChannel(channel)
  }

  private fun ensureOngoingChannel(context: Context) {
    if (Build.VERSION.SDK_INT < 26 || manager(context).getNotificationChannel(ONGOING_CHANNEL_ID) != null) return
    val channel = NotificationChannel(ONGOING_CHANNEL_ID, "Active calls", NotificationManager.IMPORTANCE_LOW).apply {
      description = "Active TimbaChat calls and controls"
      setSound(null, null)
      enableVibration(false)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    manager(context).createNotificationChannel(channel)
  }


  @SuppressLint("MissingPermission")
  private fun post(context: Context, callId: String, notification: Notification) {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return
    manager(context).notify(TAG, notificationId(callId), notification)
  }

  @SuppressLint("DiscouragedApi")
  internal fun smallIcon(context: Context): Int {
    val id = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    return if (id != 0) id else context.applicationInfo.icon
  }

  private fun notificationId(callId: String) = callId.hashCode()

  private fun manager(context: Context) = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun prefs(context: Context): SharedPreferences =
    context.getSharedPreferences("incoming_call", Context.MODE_PRIVATE)
}
