package com.margelo.nitro.app.t3uikit

import android.content.Context
import android.content.res.Configuration
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.view.View
import android.view.ViewGroup
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.LinearSmoothScroller
import androidx.recyclerview.widget.RecyclerView
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.EndAnchoredList
import com.margelo.nitro.renderer.HybridListView
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.NitroViewGroup
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.max
import kotlin.math.roundToInt

class HybridKeyboardInsetView
private constructor(
  private val host: KeyboardInsetHostView,
  override val nativeState: ViewState,
) : HybridKeyboardInsetViewSpec(), NativeView, ViewOperations by nativeState {
  override var anchorsToEnd: Boolean
    get() = host.anchorsToEnd
    set(value) {
      host.anchorsToEnd = value
    }

  override var contentRise: Double
    get() = host.contentRise.toDouble()
    set(value) {
      host.contentRise = value.toFloat()
    }

  override var showsNativeScrollToEnd: Boolean
    get() = host.showsNativeScrollToEnd
    set(value) {
      host.showsNativeScrollToEnd = value
    }

  override fun scrollToEnd(animated: Boolean) {
    host.scrollToNewest(animated)
  }

  override fun scrollToItem(index: Double, key: String, from: Double, animated: Boolean) {
    host.scrollToItem(index.roundToInt(), from, animated)
  }

  override fun setOnScrollStateChange(
    listener: Callback<(state: KeyboardInsetScrollState) -> Unit>?
  ) {
    host.onScrollStateChange = listener
  }

  override fun setOnKeyboardHeightChange(
    listener: Callback<(height: Double) -> Unit>?
  ) {
    host.onKeyboardHeightChange = listener
  }

  init {
    nativeState.bind(this)
  }

  companion object : HybridKeyboardInsetViewSpec.Companion {
    override fun constructor(): HybridKeyboardInsetView {
      val host = KeyboardInsetHostView(AndroidHost.context)
      return HybridKeyboardInsetView(host, ViewState(host))
    }
  }
}

private class KeyboardInsetHostView(context: Context) : NitroViewGroup(context) {
  private val density = context.resources.displayMetrics.density
  private val scrollToEndSizePx = (40 * density).roundToInt()
  private val scrollToEndThresholdPx = (320 * density).roundToInt()
  private val scrollToEndMarginPx = (16 * density).roundToInt()
  private val floatingKeyboardClearancePx = (8 * density).roundToInt()
  private val focusedInputTrailingMarginPx = (56 * density).roundToInt()
  private val scrollToEndButton = makeScrollToEndButton(context)
  private var scrollToEndShown = false

  private var imeWindowPx = 0
  private var navWindowPx = 0
  private var statusTopPx = 0
  // How far the riding children currently lift for the keyboard.
  private var imeBottomPx = 0
  private var boundList: EndAnchoredList? = null
  private var boundRecyclerView: RecyclerView? = null
  private var lastDistanceFromEndPx = 0
  private var userScrollLatched = false
  private var lastEmittedScrollState: KeyboardInsetScrollState? = null
  private var lastEmittedKeyboardHeight: Double? = null
  private var lastRevealedFocused: View? = null
  private var lastRevealedScrollHeight = -1
  private var lastRevealedImePx = -1

  private val recyclerScrollListener = object : RecyclerView.OnScrollListener() {
    override fun onScrollStateChanged(recyclerView: RecyclerView, newState: Int) {
      if (newState == RecyclerView.SCROLL_STATE_DRAGGING) {
        userScrollLatched = true
      }
      emitScrollStateIfNeeded()
    }

    override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
      if (dy != 0 && recyclerView.scrollState == RecyclerView.SCROLL_STATE_DRAGGING) {
        userScrollLatched = true
      }
      emitScrollStateIfNeeded()
    }
  }

  private val recyclerLayoutListener =
    View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> emitScrollStateIfNeeded() }

  var onScrollStateChange: Callback<(state: KeyboardInsetScrollState) -> Unit>? = null
    set(value) {
      field = value
      lastEmittedScrollState = null
      emitScrollStateIfNeeded()
    }

  var onKeyboardHeightChange: Callback<(height: Double) -> Unit>? = null
    set(value) {
      field = value
      lastEmittedKeyboardHeight = null
      emitKeyboardHeightIfNeeded()
    }

  var anchorsToEnd: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      boundList?.anchorsToEnd = value
      if (!value) setScrollToEndVisible(false)
      applyInsetsToChildren()
    }

  var contentRise: Float = 0f
    set(value) {
      if (field == value) return
      field = value
      applyInsetsToChildren()
    }

  var showsNativeScrollToEnd: Boolean = true
    set(value) {
      if (field == value) return
      field = value
      setScrollToEndVisible(
        anchorsToEnd && showsNativeScrollToEnd && lastDistanceFromEndPx > scrollToEndThresholdPx
      )
    }

  init {
    addView(scrollToEndButton)
    scrollToEndButton.setOnClickListener {
      scrollToNewest(animated = true)
    }

    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      updateIme(insets)
      insets
    }

    ViewCompat.setWindowInsetsAnimationCallback(
      this,
      object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
        override fun onProgress(
          insets: WindowInsetsCompat,
          runningAnimations: MutableList<WindowInsetsAnimationCompat>,
        ): WindowInsetsCompat {
          updateIme(insets)
          return insets
        }
      },
    )
  }

  private fun makeScrollToEndButton(context: Context): ImageButton {
    val isDark =
      (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES
    val bg = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(if (isDark) 0xFF1F1F23.toInt() else 0xFFFFFFFF.toInt())
      setStroke((1 * density).roundToInt().coerceAtLeast(1), if (isDark) 0xFF3F3F46.toInt() else 0xFFE4E4E7.toInt())
    }
    return ImageButton(context).apply {
      background = bg
      scaleType = ImageView.ScaleType.CENTER_INSIDE
      elevation = 6f * density
      alpha = 0f
      visibility = View.GONE
      contentDescription = "Scroll to bottom"
      val iconRes = context.resources.getIdentifier("ic_t3_arrow_down", "drawable", context.packageName)
      if (iconRes != 0) {
        val drawable = context.resources.getDrawable(iconRes, context.theme)?.mutate()
        drawable?.setTint(if (isDark) 0xFFFAFAFA.toInt() else 0xFF18181B.toInt())
        setImageDrawable(drawable)
      }
    }
  }

  private fun setScrollToEndVisible(show: Boolean) {
    if (scrollToEndShown == show) return
    scrollToEndShown = show
    scrollToEndButton.animate().cancel()
    if (show) {
      scrollToEndButton.visibility = View.VISIBLE
      scrollToEndButton.animate().alpha(1f).setDuration(150).start()
    } else {
      scrollToEndButton.animate().alpha(0f).setDuration(120).withEndAction {
        if (!scrollToEndShown) scrollToEndButton.visibility = View.GONE
      }.start()
    }
  }

  private fun updateIme(insets: WindowInsetsCompat) {
    val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
    val statusTop = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
    if (imeWindowPx == ime && navWindowPx == nav && statusTopPx == statusTop) return
    imeWindowPx = ime
    navWindowPx = nav
    statusTopPx = statusTop
    emitKeyboardHeightIfNeeded()
    applyInsetsToChildren()
  }

  private fun emitKeyboardHeightIfNeeded() {
    val listener = onKeyboardHeightChange ?: return
    val overlapDp =
      ((imeWindowPx - navWindowPx).coerceAtLeast(0).toDouble() / density.toDouble() * 2.0)
        .roundToInt() / 2.0
    if (lastEmittedKeyboardHeight == overlapDp) return
    lastEmittedKeyboardHeight = overlapDp
    listener.callAndForget(overlapDp)
  }

  private fun lastContentChild(): View? {
    for (i in childCount - 1 downTo 0) {
      val child = getChildAt(i)
      if (child === scrollToEndButton) continue
      return child
    }
    return null
  }

  private fun isRiding(child: View): Boolean {
    if (child === scrollToEndButton || child is HybridListView.ListViewShell) return false
    val childHeight = child.height.takeIf { it > 0 } ?: child.measuredHeight
    if (height <= 0 || childHeight <= 0) return false
    if (childHeight < height - (48 * density).roundToInt()) return true
    // A full-screen composer is the last child and stays inset from the top bar and/or bottom
    // safe area (unlike a full-bleed background hero container spanning 0..height).
    return child === lastContentChild() && (child.top > 0 || child.bottom < height)
  }

  // The riding children lift together just far enough to keep floating chrome 8 dp above the
  // keyboard. A full-bleed docked tray resting flush at the bottom edge (gap == 0) owns its own
  // bottom padding and sits directly on the keyboard so no transparent strip opens underneath.
  private fun keyboardLiftPx(): Int {
    if (imeWindowPx <= navWindowPx) return 0
    var lowestGap = -1
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (!isRiding(child)) continue
      val gap = height - child.bottom
      if (lowestGap < 0 || gap < lowestGap) lowestGap = gap
    }
    if (lowestGap < 0) return imeWindowPx - navWindowPx
    val location = IntArray(2)
    getLocationInWindow(location)
    val belowView = (rootView.height - location[1] - height).coerceAtLeast(0)
    val clearancePx = if (lowestGap == 0) 0 else floatingKeyboardClearancePx
    return (imeWindowPx - belowView - lowestGap + clearancePx).coerceAtLeast(0)
  }

  private fun findListShell(root: ViewGroup): HybridListView.ListViewShell? {
    for (i in 0 until root.childCount) {
      val child = root.getChildAt(i)
      if (child === scrollToEndButton) continue
      if (child is HybridListView.ListViewShell) {
        return child
      }
      if (child is ViewGroup) {
        val found = findListShell(child)
        if (found != null) return found
      }
    }
    return null
  }

  private fun findRecyclerView(root: ViewGroup): RecyclerView? {
    for (i in 0 until root.childCount) {
      val child = root.getChildAt(i)
      if (child is RecyclerView) return child
      if (child is ViewGroup) {
        val found = findRecyclerView(child)
        if (found != null) return found
      }
    }
    return null
  }

  private fun syncBoundList() {
    val shell = findListShell(this)
    val found = shell?.endAnchoredList
    val recycler = shell?.let { findRecyclerView(it) }
    if (recycler !== boundRecyclerView) {
      boundRecyclerView?.removeOnScrollListener(recyclerScrollListener)
      boundRecyclerView?.removeOnLayoutChangeListener(recyclerLayoutListener)
      boundRecyclerView = recycler
      lastEmittedScrollState = null
      recycler?.addOnScrollListener(recyclerScrollListener)
      recycler?.addOnLayoutChangeListener(recyclerLayoutListener)
    }
    if (found !== boundList) {
      boundList?.setOnScrollDistanceFromEndChanged(null)
      boundList = found
      if (found != null) {
        found.anchorsToEnd = anchorsToEnd
        found.setOnScrollDistanceFromEndChanged { distPx ->
          lastDistanceFromEndPx = distPx
          setScrollToEndVisible(
            anchorsToEnd && showsNativeScrollToEnd && distPx > scrollToEndThresholdPx
          )
          emitScrollStateIfNeeded()
        }
      }
    }
  }

  fun scrollToNewest(animated: Boolean) {
    userScrollLatched = false
    if (anchorsToEnd) {
      boundList?.anchorsToEnd = true
    }
    boundList?.scrollToEnd(animated = animated)
    boundRecyclerView?.post { emitScrollStateIfNeeded() }
  }

  fun scrollToItem(index: Int, from: Double, animated: Boolean) {
    userScrollLatched = false
    val recycler = boundRecyclerView ?: return
    val lm = recycler.layoutManager as? LinearLayoutManager ?: return
    val itemCount = recycler.adapter?.itemCount ?: 0
    if (index < 0 || index >= itemCount) return
    boundList?.anchorsToEnd = false
    val clampedFrom = from.coerceIn(0.0, 1.0)
    if (animated && clampedFrom == 0.0) {
      val scroller =
        object : LinearSmoothScroller(recycler.context) {
          override fun getVerticalSnapPreference(): Int = SNAP_TO_START
        }
      scroller.targetPosition = index
      lm.startSmoothScroll(scroller)
      recycler.postDelayed({ emitScrollStateIfNeeded() }, 280L)
      return
    }
    lm.scrollToPositionWithOffset(index, 0)
    recycler.post {
      if (clampedFrom > 0.0) {
        val cell = lm.findViewByPosition(index)
        if (cell != null && cell.height > 0) {
          val shift = (cell.height * clampedFrom).roundToInt()
          if (shift > 0) {
            recycler.scrollBy(0, shift)
          }
        }
      }
      emitScrollStateIfNeeded()
    }
  }

  private fun emitScrollStateIfNeeded() {
    val listener = onScrollStateChange ?: return
    val recycler = boundRecyclerView ?: return
    if (recycler.height <= 0) return
    val lm = recycler.layoutManager as? LinearLayoutManager
    val itemCount = recycler.adapter?.itemCount ?: 0
    val usableTop = recycler.paddingTop
    val usableBottom = (recycler.height - recycler.paddingBottom).coerceAtLeast(usableTop + 1)

    val extent = recycler.computeVerticalScrollExtent()
    val range = recycler.computeVerticalScrollRange()
    val offset = recycler.computeVerticalScrollOffset()
    val thresholdPx = (24 * density).roundToInt()
    val startThresholdPx = (8 * density).roundToInt()

    var distFromEndPx = (range - offset - extent).coerceAtLeast(0)
    if (lm != null && itemCount > 0) {
      val lastView = lm.findViewByPosition(itemCount - 1)
      if (lastView != null) {
        distFromEndPx = (lm.getDecoratedBottom(lastView) - usableBottom).coerceAtLeast(0)
      }
    }
    var atStart = offset <= startThresholdPx
    if (lm != null && itemCount > 0) {
      val firstView = lm.findViewByPosition(0)
      atStart = firstView != null && lm.getDecoratedTop(firstView) >= usableTop - startThresholdPx
    }
    val atEnd = itemCount == 0 || distFromEndPx <= thresholdPx
    val overflows = !atStart || !atEnd || range > extent + startThresholdPx
    if (anchorsToEnd && atEnd && userScrollLatched && recycler.scrollState == RecyclerView.SCROLL_STATE_IDLE) {
      boundList?.anchorsToEnd = true
    }

    var topVisibleIndex = -1
    var topVisibleFrom = 0.0
    var visibleStartIndex = -1
    var visibleEndIndex = -1
    for (i in 0 until recycler.childCount) {
      val child = recycler.getChildAt(i) ?: continue
      val pos = recycler.getChildAdapterPosition(child)
      if (pos == RecyclerView.NO_POSITION) continue
      val top = lm?.getDecoratedTop(child) ?: child.top
      val bottom = lm?.getDecoratedBottom(child) ?: child.bottom
      if (bottom <= usableTop + 1 || top >= usableBottom - 1) continue
      if (visibleStartIndex < 0 || pos < visibleStartIndex) {
        visibleStartIndex = pos
        topVisibleIndex = pos
        val h = (bottom - top).coerceAtLeast(1)
        val rawFrom = ((usableTop - top).toDouble() / h.toDouble()).coerceIn(0.0, 1.0)
        topVisibleFrom = (rawFrom * 20.0).roundToInt() / 20.0
      }
      if (pos > visibleEndIndex) {
        visibleEndIndex = pos
      }
    }

    val next =
      KeyboardInsetScrollState(
        atStart = atStart,
        atEnd = atEnd,
        overflows = overflows,
        userScrolled = userScrollLatched,
        topVisibleKey = "",
        topVisibleIndex = topVisibleIndex.toDouble(),
        topVisibleFrom = topVisibleFrom,
        visibleStartIndex = visibleStartIndex.toDouble(),
        visibleEndIndex = visibleEndIndex.toDouble(),
      )
    if (lastEmittedScrollState == next) return
    lastEmittedScrollState = next
    listener.callAndForget(next)
  }

  private fun findEnclosingScrollView(view: View, stopAt: View): ScrollView? {
    var parent = view.parent
    while (parent is View && parent !== stopAt) {
      if (parent is ScrollView) return parent
      parent = parent.parent
    }
    return null
  }

  private fun clearRevealedInputTracking() {
    lastRevealedFocused = null
    lastRevealedScrollHeight = -1
    lastRevealedImePx = -1
  }

  private fun keepFocusedInputVisible(ridingChild: View?) {
    val focused = if (imeBottomPx > 0) ridingChild?.findFocus() else null
    if (focused == null || ridingChild == null) {
      clearRevealedInputTracking()
      return
    }
    val scrollView = findEnclosingScrollView(focused, ridingChild)
    val scrollHeight = scrollView?.height ?: 0
    val unchanged =
      focused === lastRevealedFocused &&
        scrollHeight == lastRevealedScrollHeight &&
        imeBottomPx == lastRevealedImePx
    if (scrollView == null || scrollHeight <= 0 || unchanged) return
    lastRevealedFocused = focused
    lastRevealedScrollHeight = scrollHeight
    lastRevealedImePx = imeBottomPx
    val desiredHeight = (focused.height + focusedInputTrailingMarginPx).coerceAtMost(scrollHeight)
    val rect = Rect(0, 0, focused.width.coerceAtLeast(1), desiredHeight.coerceAtLeast(1))
    scrollView.post {
      if (focused.isAttachedToWindow && focused.hasFocus()) {
        focused.requestRectangleOnScreen(rect, false)
      }
    }
  }

  private fun applyInsetsToChildren() {
    syncBoundList()
    imeBottomPx = keyboardLiftPx()

    var coveredPx = 0
    var revealedChild: View? = null
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (isRiding(child)) {
        val maxUpwardPx = (child.top - statusTopPx).coerceAtLeast(0)
        val clampedLiftPx = imeBottomPx.coerceAtMost(maxUpwardPx)
        child.translationY = -clampedLiftPx.toFloat()
        // A child floating nearer the top rides the keyboard too, but covers none of the list's end.
        if (height - child.bottom < child.top) {
          coveredPx = max(coveredPx, height - child.top + clampedLiftPx)
        }
        if (revealedChild == null && child.findFocus() != null) {
          revealedChild = child
        }
      }
    }
    keepFocusedInputVisible(revealedChild)
    // Content placed part-way down keeps that place in the space the composer and keyboard leave.
    val rise = -coveredPx * contentRise
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (child === scrollToEndButton || child is HybridListView.ListViewShell || isRiding(child)) {
        continue
      }
      val childHeight = child.height.takeIf { it > 0 } ?: child.measuredHeight
      if (height > 0 && childHeight >= height - (48 * density).roundToInt()) {
        child.translationY = rise
      }
    }

    // The list runs under the composer to the bottom edge, so its padding starts at the composer's
    // top edge. The composer's height alone leaves out the navigation inset it rests above.
    val listBottom = max(coveredPx, imeBottomPx)
    boundList?.setExtraBottomPaddingPx(listBottom)

    positionScrollToEndButton(listBottom)
  }

  private fun positionScrollToEndButton(listBottom: Int) {
    if (width <= 0 || height <= 0) return
    val left = width - scrollToEndSizePx - scrollToEndMarginPx
    val bottomClearance = listBottom + (12 * density).roundToInt()
    val top = (height - bottomClearance - scrollToEndSizePx).coerceAtLeast(0)
    scrollToEndButton.measure(
      MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
    )
    scrollToEndButton.layout(left, top, left + scrollToEndSizePx, top + scrollToEndSizePx)
    if (indexOfChild(scrollToEndButton) != childCount - 1) {
      scrollToEndButton.bringToFront()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    ViewCompat.requestApplyInsets(this)
    post { applyInsetsToChildren() }
  }

  override fun onViewAdded(child: View?) {
    super.onViewAdded(child)
    if (child !== scrollToEndButton) {
      post { applyInsetsToChildren() }
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val state = tag as? ViewState
    val desiredWidth = state?.layoutFrame?.width ?: 0.0
    val desiredHeight = state?.layoutFrame?.height ?: 0.0
    val w =
      if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED)
        (desiredWidth * density).roundToInt()
      else MeasureSpec.getSize(widthMeasureSpec)
    val h =
      if (MeasureSpec.getMode(heightMeasureSpec) == MeasureSpec.UNSPECIFIED)
        (desiredHeight * density).roundToInt()
      else MeasureSpec.getSize(heightMeasureSpec)
    setMeasuredDimension(w, h)
    for (index in 0 until childCount) {
      val child = getChildAt(index)
      if (child === scrollToEndButton) {
        child.measure(
          MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
          MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
        )
        continue
      }
      val childState = child.tag as? ViewState ?: continue
      val pixelWidth = (childState.layoutFrame.width * childState.density).roundToInt().coerceAtLeast(0)
      val pixelHeight = (childState.layoutFrame.height * childState.density).roundToInt().coerceAtLeast(0)
      child.measure(
        MeasureSpec.makeMeasureSpec(pixelWidth, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(pixelHeight, MeasureSpec.EXACTLY),
      )
    }
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    for (index in 0 until childCount) {
      val child = getChildAt(index)
      if (child === scrollToEndButton) continue
      val childState = child.tag as? ViewState ?: continue
      val x = (childState.layoutFrame.x * childState.density).roundToInt()
      val y = (childState.layoutFrame.y * childState.density).roundToInt()
      child.layout(x, y, x + child.measuredWidth, y + child.measuredHeight)
    }
    applyInsetsToChildren()
  }
}
