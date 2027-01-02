package com.margelo.nitro.app.t3uikit

import android.content.Context
import android.database.ContentObserver
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.View
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class HybridLevelBarsView
private constructor(
  private val host: LevelBarsCanvasView,
  override val nativeState: ViewState,
) : HybridLevelBarsViewSpec(), NativeView, ViewOperations by nativeState {
  override var barCount: Double
    get() = host.barCount.toDouble()
    set(value) {
      host.barCount = max(0, value.roundToInt())
    }

  override var barWidth: Double
    get() = host.barWidthDp.toDouble()
    set(value) {
      host.barWidthDp = max(1f, value.toFloat())
    }

  override var barColor: String
    get() = host.barColorCss
    set(value) {
      host.setBarColorCss(value)
    }

  override var barAlpha: Double
    get() = host.barAlpha.toDouble()
    set(value) {
      host.barAlpha = value.toFloat().coerceIn(0f, 1f)
    }

  override fun setLevels(levels: DoubleArray) {
    host.post { host.setLevels(levels) }
  }

  init {
    nativeState.bind(this)
  }

  companion object : HybridLevelBarsViewSpec.Companion {
    override fun constructor(): HybridLevelBarsView {
      val host = LevelBarsCanvasView(AndroidHost.context)
      return HybridLevelBarsView(host, ViewState(host))
    }
  }
}

/**
 * Hardware-accelerated Android Canvas sound meter. Eases smoothly toward incoming 80 ms levels
 * over 100 ms (matching apps/mobile's quadratic ease-out) and stops scheduling frames the moment
 * every bar settles, costing zero CPU while idle.
 */
private class LevelBarsCanvasView(context: Context) : View(context) {
  companion object {
    private const val EASE_DURATION_MS = 100L
    private const val MIN_BAR_HEIGHT_DP = 2f
  }

  private val handler = Handler(Looper.getMainLooper())
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val rect = RectF()
  private var targetLevels = FloatArray(0)
  private var startLevels = FloatArray(0)
  private var shownLevels = FloatArray(0)
  private var animStartMs = 0L
  private var animating = false
  private var reducedMotion = false
  private var baseColor = Color.WHITE

  private val animatorScaleObserver =
    object : ContentObserver(handler) {
      override fun onChange(selfChange: Boolean) {
        reducedMotion = readReducedMotion()
      }
    }

  var barCount: Int = 0
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }

  var barWidthDp: Float = 2.5f
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }

  var barColorCss: String = ""
    private set

  var barAlpha: Float = 1f
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }

  private val tick =
    object : Runnable {
      override fun run() {
        val elapsed = SystemClock.uptimeMillis() - animStartMs
        val rawT = (elapsed.toFloat() / EASE_DURATION_MS.toFloat()).coerceIn(0f, 1f)
        // Quadratic ease-out: 1 - (1 - t)^2
        val eased = 1f - (1f - rawT) * (1f - rawT)
        val count = targetLevels.size
        if (shownLevels.size != count) shownLevels = FloatArray(count)
        for (i in 0 until count) {
          val from = if (i < startLevels.size) startLevels[i] else 0f
          shownLevels[i] = from + (targetLevels[i] - from) * eased
        }
        invalidate()
        if (rawT < 1f && isAttachedToWindow) {
          postOnAnimation(this)
        } else {
          animating = false
        }
      }
    }

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  fun setBarColorCss(value: String) {
    if (barColorCss == value) return
    barColorCss = value
    baseColor = parseLevelBarColor(value) ?: Color.WHITE
    invalidate()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    reducedMotion = readReducedMotion()
    context.contentResolver.registerContentObserver(
      Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
      false,
      animatorScaleObserver,
    )
  }

  fun setLevels(next: DoubleArray) {
    val count = next.size
    val parsed = FloatArray(count) { index ->
      val sample = next[index]
      if (sample.isFinite()) sample.toFloat().coerceIn(0f, 1f) else 0f
    }
    if (reducedMotion || !isAttachedToWindow || shownLevels.size != count) {
      removeCallbacks(tick)
      animating = false
      targetLevels = parsed
      startLevels = parsed.copyOf()
      shownLevels = parsed.copyOf()
      invalidate()
      return
    }
    startLevels = shownLevels.copyOf()
    targetLevels = parsed
    animStartMs = SystemClock.uptimeMillis()
    if (!animating) {
      animating = true
      postOnAnimation(tick)
    }
  }

  override fun onDetachedFromWindow() {
    context.contentResolver.unregisterContentObserver(animatorScaleObserver)
    super.onDetachedFromWindow()
    removeCallbacks(tick)
    animating = false
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val viewWidth = width.toFloat()
    val viewHeight = height.toFloat()
    if (viewWidth <= 0f || viewHeight <= 0f) return

    val density = resources.displayMetrics.density
    val barPx = max(1f, barWidthDp * density)
    val minHeightPx = min(viewHeight, MIN_BAR_HEIGHT_DP * density)
    val desired = if (barCount > 0) barCount else max(1, (viewWidth / (5f * density)).toInt())
    val count = if (shownLevels.isEmpty()) desired else min(desired, shownLevels.size)
    if (count <= 0) return

    val step = if (count > 1) (viewWidth - barPx) / (count - 1).toFloat() else 0f
    val first = max(0, shownLevels.size - count)
    val radius = barPx * 0.5f
    val red = Color.red(baseColor)
    val green = Color.green(baseColor)
    val blue = Color.blue(baseColor)

    for (index in 0 until count) {
      val sampleIndex = first + index
      val level = if (sampleIndex < shownLevels.size) shownLevels[sampleIndex] else 0f
      val alpha = ((0.22f + level * 0.78f) * barAlpha * 255f).roundToInt().coerceIn(0, 255)
      val barHeight = minHeightPx + level * (viewHeight - minHeightPx)
      val left = index * step
      val top = (viewHeight - barHeight) * 0.5f
      paint.color = Color.argb(alpha, red, green, blue)
      rect.set(left, top, left + barPx, top + barHeight)
      canvas.drawRoundRect(rect, radius, radius, paint)
    }
  }

  private fun readReducedMotion(): Boolean {
    val scale =
      runCatching {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
      }.getOrDefault(1f)
    return scale <= 0f
  }

  private fun parseLevelBarColor(raw: String): Int? {
    val text = raw.trim()
    if (text.isEmpty()) return null
    if (text.startsWith("#")) {
      return runCatching {
        if (text.length == 9) {
          val rrggbb = text.substring(1, 7)
          val aa = text.substring(7, 9)
          Color.parseColor("#$aa$rrggbb")
        } else {
          Color.parseColor(text)
        }
      }.getOrNull()
    }
    if (text.startsWith("rgba(") || text.startsWith("rgb(")) {
      val inside = text.substringAfter('(').substringBeforeLast(')').split(',')
      if (inside.size >= 3) {
        val r = inside[0].trim().toFloatOrNull()?.roundToInt()?.coerceIn(0, 255) ?: return null
        val g = inside[1].trim().toFloatOrNull()?.roundToInt()?.coerceIn(0, 255) ?: return null
        val b = inside[2].trim().toFloatOrNull()?.roundToInt()?.coerceIn(0, 255) ?: return null
        val a =
          if (inside.size >= 4) {
            ((inside[3].trim().toFloatOrNull() ?: 1f).coerceIn(0f, 1f) * 255f).roundToInt()
          } else {
            255
          }
        return Color.argb(a, r, g, b)
      }
    }
    return null
  }
}
