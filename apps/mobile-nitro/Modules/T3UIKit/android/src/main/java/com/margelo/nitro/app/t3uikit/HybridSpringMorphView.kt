package com.margelo.nitro.app.t3uikit

import android.content.Context
import android.database.ContentObserver
import android.graphics.Outline
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.view.ViewOutlineProvider
import androidx.dynamicanimation.animation.DynamicAnimation
import androidx.dynamicanimation.animation.FloatValueHolder
import androidx.dynamicanimation.animation.SpringAnimation
import androidx.dynamicanimation.animation.SpringForce
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.NitroViewGroup
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.abs

class HybridSpringMorphView
private constructor(
  private val host: SpringMorphHostView,
  override val nativeState: ViewState,
) : HybridSpringMorphViewSpec(), NativeView, ViewOperations by nativeState {
  override var animateMorph: Boolean
    get() = host.animateMorph
    set(value) {
      host.animateMorph = value
    }

  override var morphCornerRadius: Double
    get() = host.morphCornerRadiusDp.toDouble()
    set(value) {
      host.morphCornerRadiusDp = value.toFloat().coerceAtLeast(0f)
    }

  override var pressed: Boolean
    get() = host.pressedState
    set(value) {
      host.setPressedState(value)
    }

  override var hoverEnabled: Boolean = false
  override var hoverShape: String = "capsule"
  override var hoverEffect: String = "automatic"
  override var hoverCornerRadius: Double = 12.0

  override var accessibilityHidden: Boolean
    get() = host.accessibilityHidden
    set(value) {
      host.accessibilityHidden = value
    }

  init {
    nativeState.bind(this)
  }

  companion object : HybridSpringMorphViewSpec.Companion {
    override fun constructor(): HybridSpringMorphView {
      val host = SpringMorphHostView(AndroidHost.context)
      return HybridSpringMorphView(host, ViewState(host))
    }
  }
}

/**
 * Android spring-morphing container driven by AndroidX SpringAnimation. Smoothly morphs
 * horizontal expansion/contraction and press scale on the UI thread while honoring system
 * Animator Duration Scale (Reduce Motion).
 */
private class SpringMorphHostView(context: Context) : NitroViewGroup(context) {
  var animateMorph: Boolean = true
  var morphCornerRadiusDp: Float = 0f
    set(value) {
      if (field == value) return
      field = value
      invalidateOutline()
    }
  var accessibilityHidden: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      importantForAccessibility =
        if (value) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    }
  var pressedState: Boolean = false
    private set

  private val handler = Handler(Looper.getMainLooper())
  private var reducedMotion = false
  private var morphAnim: SpringAnimation? = null
  private var scaleXAnim: SpringAnimation? = null
  private var scaleYAnim: SpringAnimation? = null
  private var lastWidth = 0

  private val animatorScaleObserver =
    object : ContentObserver(handler) {
      override fun onChange(selfChange: Boolean) {
        reducedMotion = readReducedMotion()
      }
    }

  init {
    clipToOutline = false
    outlineProvider =
      object : ViewOutlineProvider() {
        override fun getOutline(view: View, outline: Outline) {
          val radiusPx = morphCornerRadiusDp * resources.displayMetrics.density
          if (radiusPx > 0f) {
            outline.setRoundRect(0, 0, view.width, view.height, radiusPx)
          } else {
            outline.setRect(0, 0, view.width, view.height)
          }
        }
      }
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

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    val prev = lastWidth
    lastWidth = w
    if (
      !animateMorph ||
        !isAttachedToWindow ||
        prev <= 0 ||
        w <= 0 ||
        abs(w - prev) < 4 ||
        reducedMotion
    ) {
      return
    }
    morphAnim?.cancel()
    val startShift = (w - prev).toFloat() * 0.25f
    translationX = startShift
    alpha = 0.88f
    val anim =
      SpringAnimation(FloatValueHolder(startShift)).apply {
        spring =
          SpringForce(0f).apply {
            dampingRatio = 0.85f
            stiffness = 280f
          }
        addUpdateListener { _, value, _ ->
          translationX = value
          val progress =
            if (abs(startShift) > 0.01f) 1f - (abs(value) / abs(startShift)).coerceIn(0f, 1f)
            else 1f
          alpha = 0.88f + 0.12f * progress
        }
        addEndListener { _, _, _, _ ->
          translationX = 0f
          alpha = 1f
          morphAnim = null
        }
      }
    morphAnim = anim
    anim.start()
  }

  fun setPressedState(next: Boolean) {
    if (pressedState == next) return
    pressedState = next
    val target = if (next) 0.94f else 1f
    if (!isAttachedToWindow || reducedMotion) {
      scaleX = target
      scaleY = target
      return
    }
    scaleXAnim?.cancel()
    scaleYAnim?.cancel()
    val force =
      SpringForce(target).apply {
        dampingRatio = 0.82f
        stiffness = 420f
      }
    scaleXAnim =
      SpringAnimation(this, DynamicAnimation.SCALE_X, target).apply {
        spring = force
        start()
      }
    scaleYAnim =
      SpringAnimation(this, DynamicAnimation.SCALE_Y, target).apply {
        spring =
          SpringForce(target).apply {
            dampingRatio = 0.82f
            stiffness = 420f
          }
        start()
      }
  }

  override fun onDetachedFromWindow() {
    context.contentResolver.unregisterContentObserver(animatorScaleObserver)
    super.onDetachedFromWindow()
    morphAnim?.cancel()
    morphAnim = null
    scaleXAnim?.cancel()
    scaleXAnim = null
    scaleYAnim?.cancel()
    scaleYAnim = null
    translationX = 0f
    alpha = 1f
    scaleX = 1f
    scaleY = 1f
  }

  private fun readReducedMotion(): Boolean {
    val scale =
      runCatching {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
      }.getOrDefault(1f)
    return scale <= 0f
  }
}
