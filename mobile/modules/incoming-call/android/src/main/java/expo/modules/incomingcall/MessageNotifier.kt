package expo.modules.incomingcall

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

// One notification per chat, drawn by the app so it can show the text (opened on
// this phone, never by the server), with a Reply box and Mark as read.
object MessageNotifier {
  data class Line(val text: String, val at: Long, val mine: Boolean)

  // The channel with the chirp. A channel's sound is fixed once created, so the
  // older silent-default "messages" channel is replaced.
  const val CHANNEL_ID = "messages_loud"
  private val OLD_CHANNEL_IDS = listOf("messages", "messages_chirp")
  const val ACTION_REPLY = "expo.modules.incomingcall.REPLY"
  const val ACTION_READ = "expo.modules.incomingcall.READ"
  const val EXTRA_CONVERSATION = "timbaConversation"
  const val KEY_TEXT = "timbaReply"
  private const val TAG = "chat"
  private const val ACCENT = 0xFF2449D8.toInt()
  private const val PREFS = "timba_message_notifications"
  private const val MAX_LINES = 8

  private fun id(conversationId: String) = conversationId.hashCode()

  private fun manager(context: Context) = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun allowed(context: Context): Boolean =
    Build.VERSION.SDK_INT < 33 ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < 26 || manager(context).getNotificationChannel(CHANNEL_ID) != null) return
    OLD_CHANNEL_IDS.forEach { manager(context).deleteNotificationChannel(it) }
    val sound = android.media.AudioAttributes.Builder()
      .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
      .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    val channel = NotificationChannel(CHANNEL_ID, "Messages", NotificationManager.IMPORTANCE_HIGH).apply {
      setSound(Tones.channelSound(context), sound)
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 200, 120, 200)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
    }
    manager(context).createNotificationChannel(channel)
  }

  fun isShowing(context: Context, conversationId: String): Boolean =
    manager(context).activeNotifications.any { it.tag == TAG && it.id == id(conversationId) }

  /** Shows or replaces one chat's notification. `silent` updates it without sound. */
  fun show(context: Context, conversationId: String, title: String, lines: List<Line>, silent: Boolean) {
    if (!allowed(context) || lines.isEmpty()) return
    ensureChannel(context)
    val shown = lines.takeLast(MAX_LINES)
    save(context, conversationId, title, shown)

    val me = Person.Builder().setName("You").build()
    val them = Person.Builder().setName(title).setKey(conversationId).build()
    val style = NotificationCompat.MessagingStyle(me)
    shown.forEach { style.addMessage(it.text, it.at, if (it.mine) null else them) }

    val reply = NotificationCompat.Action.Builder(0, "Reply", action(context, conversationId, ACTION_REPLY, mutable = true))
      .addRemoteInput(RemoteInput.Builder(KEY_TEXT).setLabel("Reply to $title").build())
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
      .setShowsUserInterface(false)
      .build()
    val read = NotificationCompat.Action.Builder(0, "Mark as read", action(context, conversationId, ACTION_READ, mutable = false))
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
      .setShowsUserInterface(false)
      .build()

    val hidden = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(IncomingCallNotifier.smallIcon(context))
      .setColor(ACCENT)
      .setContentTitle("TimbaChat")
      .setContentText("New message")
      .build()

    val notification = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(IncomingCallNotifier.smallIcon(context))
      .setColor(ACCENT)
      .setStyle(style)
      .setContentTitle(title)
      .setContentText(shown.last().text)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(hidden)
      .setContentIntent(open(context, conversationId))
      .setAutoCancel(true)
      .setSilent(silent)
      .setOnlyAlertOnce(silent)
      .addAction(reply)
      .addAction(read)
      .build()
    try {
      manager(context).notify(TAG, id(conversationId), notification)
    } catch (error: SecurityException) {
      // Notifications were turned off between the check and the post.
    }
  }

  /** The reply shows straight away, before it is sent, as Android expects. */
  fun appendMine(context: Context, conversationId: String, text: String) {
    val (title, lines) = load(context, conversationId) ?: ("TimbaChat" to emptyList())
    show(context, conversationId, title, lines + Line(text, System.currentTimeMillis(), true), silent = true)
  }

  /** Redraws the last version, e.g. to stop the reply spinner after an empty reply. */
  fun redraw(context: Context, conversationId: String) {
    val (title, lines) = load(context, conversationId) ?: return
    show(context, conversationId, title, lines, silent = true)
  }

  fun cancel(context: Context, conversationId: String) {
    manager(context).cancel(TAG, id(conversationId))
    prefs(context).edit().remove(conversationId).apply()
  }

  /** Signing out: every notification goes, with the message text kept to redraw them. */
  fun clearAll(context: Context) {
    manager(context).cancelAll()
    prefs(context).edit().clear().apply()
  }

  fun parseLines(json: String): List<Line> {
    val array = JSONArray(json)
    return (0 until array.length()).mapNotNull { index ->
      val item = array.optJSONObject(index)
      val text = item?.optString("text")?.take(1000) ?: ""
      if (item == null || text.isBlank()) null else Line(text, item.optLong("at", System.currentTimeMillis()), item.optBoolean("mine"))
    }
  }

  private fun save(context: Context, conversationId: String, title: String, lines: List<Line>) {
    val array = JSONArray()
    lines.forEach { array.put(JSONObject().put("text", it.text).put("at", it.at).put("mine", it.mine)) }
    prefs(context).edit().putString(conversationId, JSONObject().put("title", title).put("lines", array).toString()).apply()
  }

  private fun load(context: Context, conversationId: String): Pair<String, List<Line>>? {
    val raw = prefs(context).getString(conversationId, null) ?: return null
    return try {
      val saved = JSONObject(raw)
      saved.optString("title", "TimbaChat") to parseLines(saved.optJSONArray("lines")?.toString() ?: "[]")
    } catch (error: Exception) {
      null
    }
  }

  private fun action(context: Context, conversationId: String, action: String, mutable: Boolean): PendingIntent {
    val intent = Intent(context, MessageActionReceiver::class.java)
      .setAction(action)
      .putExtra(EXTRA_CONVERSATION, conversationId)
    // A reply needs a mutable intent so Android can attach the typed text.
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE)
    val code = id(conversationId) * 4 + if (action == ACTION_REPLY) 1 else 2
    return PendingIntent.getBroadcast(context, code, intent, flags)
  }

  private fun open(context: Context, conversationId: String): PendingIntent {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(EXTRA_CONVERSATION, conversationId)
    return PendingIntent.getActivity(context, id(conversationId) * 4 + 3, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }
}

// Hands a tapped chat notification to JS, like IncomingCallState does for calls.
object OpenConversationState {
  @Volatile private var pending: String? = null
  @Volatile var listener: (() -> Unit)? = null

  fun post(conversationId: String) {
    pending = conversationId
    listener?.invoke()
  }

  fun take(): String? {
    val value = pending
    pending = null
    return value
  }
}
