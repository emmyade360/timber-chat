package expo.modules.incomingcall

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.core.app.RemoteInput

// Reply and Mark as read, pressed on a chat notification. The work itself (sealing
// and sending) happens in JS, in a background task, so it runs with the app closed.
class MessageActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val conversationId = intent.getStringExtra(MessageNotifier.EXTRA_CONVERSATION)?.take(64)?.ifBlank { null } ?: return
    when (intent.action) {
      MessageNotifier.ACTION_REPLY -> {
        val text = RemoteInput.getResultsFromIntent(intent)
          ?.getCharSequence(MessageNotifier.KEY_TEXT)
          ?.toString()
          ?.trim()
          ?.take(4000)
        if (text.isNullOrEmpty()) {
          MessageNotifier.redraw(context, conversationId)
          return
        }
        MessageNotifier.appendMine(context, conversationId, text)
        TimbaTaskService.start(context, "TimbaReply", Bundle().apply {
          putString("conversationId", conversationId)
          putString("text", text)
        })
      }
      MessageNotifier.ACTION_READ -> {
        MessageNotifier.cancel(context, conversationId)
        TimbaTaskService.start(context, "TimbaRead", Bundle().apply { putString("conversationId", conversationId) })
      }
    }
  }
}
