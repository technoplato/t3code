package com.margelo.nitro.app.t3uikit

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import java.util.Locale
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

class HybridSpeechSynthesizer : HybridSpeechSynthesizerSpec() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var engine: TextToSpeech? = null
  private var isReady = false
  private val waiting = mutableListOf<(TextToSpeech?) -> Unit>()
  // Speech asked for while the engine starts is dropped when `stop` comes first.
  private var stops = 0
  private var onProgress: Callback<(progress: SpeechProgress) -> Unit>? = null
  private var onInterrupted: Callback<() -> Unit>? = null

  override fun getVoices(): Promise<Array<SystemVoice>> =
    Promise.async {
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          withEngine { tts -> if (cont.isActive) cont.resume(describe(installedVoices(tts))) }
        }
      }
    }

  override fun speak(
    utterance: Double,
    text: String,
    voice: String,
    language: String,
    rate: Double,
  ) {
    mainHandler.post {
      val asked = stops
      withEngine { tts ->
        if (asked != stops) return@withEngine
        if (tts == null) {
          fail(utterance)
          return@withEngine
        }
        if (!PlaybackAudioFocus.hold(this, ::interrupted)) {
          interrupted()
          return@withEngine
        }
        chooseVoice(tts, voice, language)
        tts.setSpeechRate(rate.toFloat())
        val queued = tts.speak(text, TextToSpeech.QUEUE_ADD, Bundle(), utterance.toString())
        if (queued != TextToSpeech.SUCCESS) {
          // The engine's process is gone; the next reading starts a new one.
          shutDown()
          PlaybackAudioFocus.release(this)
          fail(utterance)
        }
      }
    }
  }

  override fun pause() = stop()

  override fun resume() {}

  override fun stop() {
    mainHandler.post {
      stops++
      engine?.takeIf { isReady }?.stop()
      PlaybackAudioFocus.release(this)
    }
  }

  override fun setOnProgress(listener: Callback<(progress: SpeechProgress) -> Unit>?) {
    mainHandler.post { onProgress = listener }
  }

  override fun setOnInterrupted(listener: Callback<() -> Unit>?) {
    mainHandler.post { onInterrupted = listener }
  }

  private fun interrupted() {
    stops++
    engine?.takeIf { isReady }?.stop()
    onInterrupted?.callAndForget()
  }

  private fun withEngine(action: (TextToSpeech?) -> Unit) {
    if (isReady) {
      action(engine)
      return
    }
    waiting.add(action)
    if (engine != null) return
    engine = TextToSpeech(AndroidHost.context.applicationContext) { status ->
      mainHandler.post {
        if (status == TextToSpeech.SUCCESS) {
          isReady = true
          engine?.setOnUtteranceProgressListener(progressListener)
        } else {
          shutDown()
        }
        val actions = waiting.toList()
        waiting.clear()
        for (each in actions) each(engine)
      }
    }
  }

  private fun shutDown() {
    runCatching { engine?.shutdown() }
    engine = null
    isReady = false
  }

  private val progressListener = object : UtteranceProgressListener() {
    override fun onStart(utteranceId: String) {}

    override fun onRangeStart(utteranceId: String, start: Int, end: Int, frame: Int) =
      report(utteranceId.toDouble(), charIndex = start, ended = false)

    override fun onDone(utteranceId: String) =
      report(utteranceId.toDouble(), charIndex = -1, ended = true)

    @Deprecated("Replaced by the overload with an error code, which not every engine calls")
    override fun onError(utteranceId: String) = fail(utteranceId.toDouble())
  }

  private fun fail(utterance: Double) =
    report(utterance, charIndex = -1, ended = true, error = "Text to speech failed.")

  private fun report(utterance: Double, charIndex: Int, ended: Boolean, error: String = "") {
    mainHandler.post {
      onProgress?.callAndForget(
        SpeechProgress(
          utterance = utterance,
          charIndex = charIndex.toDouble(),
          ended = ended,
          error = error,
        ),
      )
    }
  }

  private fun installedVoices(tts: TextToSpeech?): List<Voice> =
    runCatching { tts?.voices }.getOrNull().orEmpty().filterNotNull().filter {
      !it.isNetworkConnectionRequired &&
        it.features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) != true
    }

  /** Android names voices with codes such as `en-us-x-tpd-local`, so they are numbered by language. */
  private fun describe(voices: List<Voice>): Array<SystemVoice> =
    voices.groupBy { it.locale }.flatMap { (locale, group) ->
      group.sortedBy { it.name }.mapIndexed { index, voice ->
        SystemVoice(
          identifier = voice.name,
          name = if (group.size == 1) locale.displayName else "${locale.displayName} · ${index + 1}",
          language = locale.toLanguageTag(),
        )
      }
    }.toTypedArray()

  private fun chooseVoice(tts: TextToSpeech, voice: String, language: String) {
    val chosen = installedVoices(tts).firstOrNull { it.name == voice }
    if (chosen != null && tts.setVoice(chosen) == TextToSpeech.SUCCESS) return
    val locale = if (language.isEmpty()) Locale.getDefault() else Locale.forLanguageTag(language)
    if (tts.setLanguage(locale) >= TextToSpeech.LANG_AVAILABLE) return
    runCatching { tts.defaultVoice }.getOrNull()?.let { tts.setVoice(it) }
  }

  companion object : HybridSpeechSynthesizerSpec.Companion {
    override fun constructor() = HybridSpeechSynthesizer()
  }
}
