package expo.modules.incomingcall

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

// Which notifications the person wants, kept natively so they apply while the app
// is closed: messages, message text (preview), contact requests and calls.
object NotifySettings {
  private const val PREFS = "timba_notify"
  val KEYS = listOf("messages", "preview", "requests", "calls", "updates")

  fun enabled(context: Context, key: String): Boolean =
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(key, true)

  fun set(context: Context, key: String, on: Boolean) {
    if (key in KEYS) context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(key, on).apply()
  }

  fun all(context: Context): Map<String, Boolean> = KEYS.associateWith { enabled(context, it) }
}

// Plain one-line notifications: contact requests, and calls when ringing is off.
object SimpleNotifier {
  // Versioned because Android freezes a channel's importance after creation.
  private const val CHANNEL_ID = "requests_v2"
  private const val ACTIVITY_CHANNEL_ID = "activities"
  private const val ACCENT = 0xFF2449D8.toInt()
  const val TARGET_PEOPLE = "people"
  const val TARGET_CHATS = "chats"

  fun show(context: Context, tag: String, title: String, text: String, target: String) {
    showOnChannel(context, CHANNEL_ID, "Contact requests", tag, title, text, target)
  }

  fun showActivity(context: Context, tag: String, title: String, text: String, target: String) {
    showOnChannel(context, ACTIVITY_CHANNEL_ID, "Chat activity", tag, title, text, target)
  }

  fun showExternal(context: Context, tag: String, title: String, text: String, url: String) {
    if (!url.startsWith("https://")) return
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(ACTIVITY_CHANNEL_ID) == null) {
      manager.createNotificationChannel(NotificationChannel(ACTIVITY_CHANNEL_ID, "Chat activity", NotificationManager.IMPORTANCE_DEFAULT))
    }
    val open = PendingIntent.getActivity(
      context,
      tag.hashCode(),
      Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val notification = NotificationCompat.Builder(context, ACTIVITY_CHANNEL_ID)
      .setSmallIcon(IncomingCallNotifier.smallIcon(context))
      .setColor(ACCENT)
      .setContentTitle(title)
      .setContentText(text)
      .setContentIntent(open)
      .setAutoCancel(true)
      .build()
    try { manager.notify(tag, 0, notification) } catch (error: SecurityException) { }
  }

  private fun showOnChannel(context: Context, channelId: String, channelName: String, tag: String, title: String, text: String, target: String) {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(channelId) == null) {
      val importance = if (channelId == CHANNEL_ID) NotificationManager.IMPORTANCE_HIGH else NotificationManager.IMPORTANCE_DEFAULT
      val channel = NotificationChannel(channelId, channelName, importance).apply {
        if (channelId == CHANNEL_ID) {
          enableVibration(true)
          vibrationPattern = longArrayOf(0, 180, 120, 180)
          setSound(android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION), android.media.AudioAttributes.Builder()
            .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build())
        }
      }
      manager.createNotificationChannel(channel)
    }
    val launch = (context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent())
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(MessageNotifier.EXTRA_CONVERSATION, target)
    val open = PendingIntent.getActivity(context, tag.hashCode(), launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val notification = NotificationCompat.Builder(context, channelId)
      .setSmallIcon(IncomingCallNotifier.smallIcon(context))
      .setColor(ACCENT)
      .setContentTitle(title)
      .setContentText(text)
      .setContentIntent(open)
      .setAutoCancel(true)
      .build()
    try {
      manager.notify(tag, 0, notification)
    } catch (error: SecurityException) {
    }
  }
}
