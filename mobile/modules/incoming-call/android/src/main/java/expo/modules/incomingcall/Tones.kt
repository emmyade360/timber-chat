package expo.modules.incomingcall

import android.content.ContentResolver
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.SoundPool
import android.net.Uri

// The app's two short message sounds, played in the app: a soft swoosh when you
// send, and the bird chirp when a message arrives. With the app in the background
// the chirp comes from the "Messages" notification channel instead (channelSound).
// Like the phone's own sounds they stay quiet on silent or vibrate, and on a call.
object Tones {
  private var pool: SoundPool? = null
  private val ids = mutableMapOf<String, Int>()
  private val ready = mutableSetOf<Int>()
  private val pending = mutableMapOf<Int, Float>()

  private fun res(name: String) = when (name) {
    "sent" -> R.raw.tone_sent
    "chirp" -> R.raw.tone_chirp
    else -> 0
  }

  /** The chirp as a notification channel sound. */
  fun channelSound(context: Context): Uri =
    Uri.parse("${ContentResolver.SCHEME_ANDROID_RESOURCE}://${context.packageName}/${R.raw.tone_chirp}")

  @Synchronized
  private fun pool(context: Context): SoundPool {
    pool?.let { return it }
    val attributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    val created = SoundPool.Builder().setMaxStreams(2).setAudioAttributes(attributes).build()
    created.setOnLoadCompleteListener { sounds, id, status ->
      synchronized(this) {
        if (status != 0) return@setOnLoadCompleteListener
        ready.add(id)
        pending.remove(id)?.let { volume -> sounds.play(id, volume, volume, 1, 0, 1f) }
      }
    }
    for (name in listOf("sent", "chirp")) ids[name] = created.load(context.applicationContext, res(name), 1)
    pool = created
    return created
  }

  /** Loads the sounds early, so the first one plays without a delay. */
  fun preload(context: Context) {
    pool(context)
  }

  @Synchronized
  fun play(context: Context, name: String, volume: Float) {
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    if (audio.ringerMode != AudioManager.RINGER_MODE_NORMAL) return
    if (audio.mode == AudioManager.MODE_IN_COMMUNICATION || audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_RINGTONE) return
    val sounds = pool(context)
    val id = ids[name] ?: return
    val level = volume.coerceIn(0f, 1f)
    if (id in ready) sounds.play(id, level, level, 1, 0, 1f) else pending[id] = level
  }
}
