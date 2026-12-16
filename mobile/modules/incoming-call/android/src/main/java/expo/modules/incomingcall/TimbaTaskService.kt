package expo.modules.incomingcall

import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

// Runs a short JS task (index.js registers them) without opening the app: opening
// a pushed message, or sending a reply typed into a notification.
class TimbaTaskService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val task = intent?.getStringExtra(EXTRA_TASK) ?: return null
    val data = intent.getBundleExtra(EXTRA_DATA) ?: Bundle()
    return HeadlessJsTaskConfig(task, Arguments.fromBundle(data), TIMEOUT_MS, true)
  }

  companion object {
    private const val EXTRA_TASK = "timbaTask"
    private const val EXTRA_DATA = "timbaData"
    private const val TIMEOUT_MS = 30_000L

    fun start(context: Context, task: String, data: Bundle) {
      val intent = Intent(context, TimbaTaskService::class.java).putExtra(EXTRA_TASK, task).putExtra(EXTRA_DATA, data)
      try {
        // Allowed from a high-priority push or a notification action, which is
        // when this runs; anything else is refused by Android and dropped.
        context.startService(intent)
        HeadlessJsTaskService.acquireWakeLockNow(context)
      } catch (error: IllegalStateException) {
      } catch (error: SecurityException) {
      }
    }
  }
}
