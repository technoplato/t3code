package com.margelo.nitro.app.t3uikit

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import kotlin.math.max

class HybridAudioPlayer : HybridAudioPlayerSpec() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var player: MediaPlayer? = null
  // Before first playback, NuPlayer can skip a seek to zero on audio-only files and keep
  // the previous offset. Send only the final position to MediaPlayer. Null means playback has begun.
  private var initialPositionMs: Int? = 0
  private var isLoaded = false
  private var didJustFinish = false
  private var errorMessage = ""
  private var playWhenLoaded = false
  private var rate = 1f
  private var appliedRate = 1f
  private var playsInBackground = false
  private var onSystemControl: Callback<(playing: Boolean) -> Unit>? = null
  private var listener: Callback<(status: AudioPlayerStatus) -> Unit>? = null

  private val ticker = object : Runnable {
    override fun run() {
      emitStatus()
      if (player?.isPlaying == true) {
        mainHandler.postDelayed(this, 250L)
      }
    }
  }

  override fun load(url: String) {
    mainHandler.post {
      cleanup()
      if (url.isBlank()) return@post
      try {
        val mp = MediaPlayer().apply {
          setAudioAttributes(
            AudioAttributes.Builder()
              .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
              .setUsage(AudioAttributes.USAGE_MEDIA)
              .build(),
          )
          if (playsInBackground) keepAwake(this)
          setDataSource(url)
          setOnPreparedListener {
            isLoaded = true
            if (playWhenLoaded) startPlaying() else emitStatus()
          }
          setOnCompletionListener {
            didJustFinish = true
            mainHandler.removeCallbacks(ticker)
            releaseFocus()
            emitStatus()
          }
          setOnErrorListener { _, _, _ ->
            errorMessage = "This audio could not be played."
            isLoaded = false
            mainHandler.removeCallbacks(ticker)
            releaseFocus()
            emitStatus()
            true
          }
          prepareAsync()
        }
        player = mp
        emitStatus()
      } catch (error: Throwable) {
        errorMessage = error.message ?: "This audio could not be played."
        emitStatus()
      }
    }
  }

  override fun play() {
    mainHandler.post {
      if (player == null) return@post
      if (isLoaded) startPlaying() else playWhenLoaded = true
    }
  }

  private fun startPlaying() {
    val mp = player ?: return
    playWhenLoaded = false
    if (!PlaybackAudioFocus.hold(this, ::pausedBySystem)) {
      pausedBySystem()
      return
    }
    didJustFinish = false
    val start = initialPositionMs ?: 0
    if (start > 0) runCatching { mp.seekTo(start) }
    runCatching { mp.start() }.onSuccess { initialPositionMs = null }
    applyRate(mp)
    mainHandler.removeCallbacks(ticker)
    mainHandler.postDelayed(ticker, 250L)
    emitStatus()
  }

  // MediaPlayer starts playing when its speed is set, so it is set only while it plays.
  private fun applyRate(mp: MediaPlayer) {
    if (rate == appliedRate) return
    runCatching { mp.playbackParams = mp.playbackParams.setSpeed(rate) }
      .onSuccess { appliedRate = rate }
  }

  override fun pause() {
    mainHandler.post {
      pausePlaying()
      releaseFocus()
      emitStatus()
    }
  }

  private fun pausePlaying() {
    playWhenLoaded = false
    val mp = player ?: return
    if (isLoaded && mp.isPlaying) runCatching { mp.pause() }
    mainHandler.removeCallbacks(ticker)
  }

  private fun pausedBySystem() {
    pausePlaying()
    emitStatus()
    onSystemControl?.callAndForget(false)
  }

  private fun releaseFocus() = PlaybackAudioFocus.release(this)

  override fun setRate(rate: Double) {
    mainHandler.post {
      if (rate <= 0) return@post
      this.rate = rate.toFloat()
      val mp = player ?: return@post
      if (isLoaded && mp.isPlaying) applyRate(mp)
      emitStatus()
    }
  }

  override fun setBackgroundPlayback(title: String, artist: String) {
    mainHandler.post {
      playsInBackground = title.isNotEmpty()
      if (playsInBackground) player?.let(::keepAwake)
    }
  }

  private fun keepAwake(mp: MediaPlayer) {
    runCatching { mp.setWakeMode(AndroidHost.context.applicationContext, PowerManager.PARTIAL_WAKE_LOCK) }
  }

  override fun setOnSystemControl(listener: Callback<(playing: Boolean) -> Unit>?) {
    mainHandler.post { onSystemControl = listener }
  }

  override fun seek(seconds: Double) {
    mainHandler.post {
      val mp = player ?: return@post
      if (!isLoaded) return@post
      didJustFinish = false
      val target = max(0, (seconds * 1000.0).toInt())
      if (initialPositionMs != null) {
        initialPositionMs = target
      } else {
        runCatching { mp.seekTo(target) }
      }
      emitStatus()
    }
  }

  override fun release() {
    mainHandler.post { cleanup() }
  }

  override fun setOnStatus(listener: Callback<(status: AudioPlayerStatus) -> Unit>?) {
    mainHandler.post {
      this.listener = listener
      emitStatus()
    }
  }

  private fun emitStatus() {
    val active = listener ?: return
    val mp = player
    val playing = if (isLoaded && mp != null) runCatching { mp.isPlaying }.getOrDefault(false) else false
    val current = if (isLoaded && mp != null) {
      runCatching { (initialPositionMs ?: mp.currentPosition) / 1000.0 }.getOrDefault(0.0)
    } else 0.0
    val duration = if (isLoaded && mp != null) runCatching { max(0, mp.duration) / 1000.0 }.getOrDefault(0.0) else 0.0
    active.callAndForget(
      AudioPlayerStatus(
        isLoaded = isLoaded,
        playing = playing,
        currentTime = current,
        duration = duration,
        didJustFinish = didJustFinish,
        error = errorMessage,
      ),
    )
  }

  private fun cleanup() {
    mainHandler.removeCallbacks(ticker)
    releaseFocus()
    runCatching { player?.stop() }
    runCatching { player?.release() }
    player = null
    initialPositionMs = 0
    playWhenLoaded = false
    appliedRate = 1f
    isLoaded = false
    didJustFinish = false
    errorMessage = ""
  }

  companion object : HybridAudioPlayerSpec.Companion {
    override fun constructor() = HybridAudioPlayer()
  }
}
