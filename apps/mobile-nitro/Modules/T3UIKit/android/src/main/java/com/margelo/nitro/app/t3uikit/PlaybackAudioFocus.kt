package com.margelo.nitro.app.t3uikit

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.margelo.nitro.renderer.AndroidHost
import java.util.IdentityHashMap

/**
 * Android's audio focus for everything the app plays. Music another app was playing resumes once
 * it is given back, which waits a second so seeks and back-to-back clips keep it. Main thread only.
 */
internal object PlaybackAudioFocus {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val owners = IdentityHashMap<Any, () -> Unit>()
  private var request: AudioFocusRequest? = null
  private val giveBack = Runnable { if (owners.isEmpty()) abandon() }

  private val headphonesGone = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = pauseOwners()
  }

  /**
   * Whether `owner` may play now. `onLost` then runs when a call, another app or headphones that
   * went away take the sound from it, and the owner no longer holds focus.
   */
  fun hold(owner: Any, onLost: () -> Unit): Boolean {
    mainHandler.removeCallbacks(giveBack)
    if (request == null && !acquire()) return false
    owners[owner] = onLost
    return true
  }

  fun release(owner: Any) {
    if (owners.remove(owner) == null || owners.isNotEmpty()) return
    mainHandler.postDelayed(giveBack, 1000L)
  }

  private fun acquire(): Boolean {
    val context = AndroidHost.context
    val next = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .build(),
      )
      .setOnAudioFocusChangeListener(
        { change ->
          if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            pauseOwners()
          }
        },
        mainHandler,
      )
      .build()
    val granted = context.getSystemService(AudioManager::class.java).requestAudioFocus(next)
    if (granted != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
    request = next
    ContextCompat.registerReceiver(
      context.applicationContext,
      headphonesGone,
      IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
      ContextCompat.RECEIVER_NOT_EXPORTED,
    )
    return true
  }

  private fun abandon() {
    val held = request ?: return
    request = null
    val context = AndroidHost.context
    context.getSystemService(AudioManager::class.java).abandonAudioFocusRequest(held)
    runCatching { context.applicationContext.unregisterReceiver(headphonesGone) }
  }

  private fun pauseOwners() {
    val paused = owners.values.toList()
    owners.clear()
    abandon()
    for (onLost in paused) onLost()
  }
}
