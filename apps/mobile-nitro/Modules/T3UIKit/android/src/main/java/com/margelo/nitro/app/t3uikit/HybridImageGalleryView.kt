package com.margelo.nitro.app.t3uikit

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import java.io.File
import java.net.URL
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class HybridImageGalleryView
private constructor(
  private val pager: PagingGalleryScrollView,
  override val nativeState: ViewState,
) : HybridImageGalleryViewSpec(), NativeView, ViewOperations by nativeState {
  private var appliedUrls: List<String> = emptyList()
  private var appliedInitialIndex = -1

  override var urls: Array<String> = emptyArray()
  override var initialIndex: Double = 0.0

  override fun afterUpdate() {
    nativeState.afterUpdate()
    val nextUrls = urls.toList()
    val targetIndex = max(0, initialIndex.toInt())
    if (nextUrls != appliedUrls || targetIndex != appliedInitialIndex) {
      val indexChanged = targetIndex != appliedInitialIndex
      appliedUrls = nextUrls
      appliedInitialIndex = targetIndex
      pager.configure(nextUrls, targetIndex, jumpToIndex = indexChanged)
    }
  }

  override fun setOnPageChange(listener: Callback<(index: Double) -> Unit>?) {
    pager.onPageChange = listener
  }

  init {
    nativeState.bind(this)
  }

  companion object : HybridImageGalleryViewSpec.Companion {
    override fun constructor(): HybridImageGalleryView {
      val pager = PagingGalleryScrollView(AndroidHost.context)
      return HybridImageGalleryView(pager, ViewState(pager))
    }
  }
}

private class PagingGalleryScrollView(context: Context) : HorizontalScrollView(context) {
  private val row = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL }
  private val slots = ArrayList<FrameLayout>()
  private val mountedPages = HashMap<Int, ZoomableImageView>()
  private var urls: List<String> = emptyList()
  private var currentPage = 0
  private var pendingPage: Int? = null
  var onPageChange: Callback<(index: Double) -> Unit>? = null

  init {
    isHorizontalScrollBarEnabled = false
    isFillViewport = true
    addView(
      row,
      ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      ),
    )
  }

  fun configure(nextUrls: List<String>, initialIndex: Int, jumpToIndex: Boolean) {
    val previousCount = urls.size
    urls = nextUrls
    if (urls.isEmpty()) {
      teardownAllPages()
      row.removeAllViews()
      slots.clear()
      currentPage = 0
      pendingPage = null
      return
    }

    val clamped = max(0, min(urls.size - 1, initialIndex))
    val countChanged = previousCount != urls.size
    if (countChanged) {
      teardownAllPages()
      row.removeAllViews()
      slots.clear()
      val pageWidth = if (width > 0) width else resources.displayMetrics.widthPixels
      for (index in urls.indices) {
        val slot = FrameLayout(context)
        row.addView(slot, LinearLayout.LayoutParams(pageWidth, ViewGroup.LayoutParams.MATCH_PARENT))
        slots.add(slot)
      }
      currentPage = clamped
      pendingPage = clamped
      requestLayout()
      if (width > 0) {
        post { applyPendingPageScroll() }
      }
    } else if (jumpToIndex && clamped != currentPage) {
      mountedPages[currentPage]?.resetZoom()
      currentPage = clamped
      if (width > 0) {
        smoothScrollTo(clamped * width, 0)
      } else {
        pendingPage = clamped
      }
    }

    reconcileSlidingWindow()
  }

  private fun reconcileSlidingWindow() {
    if (urls.isEmpty() || slots.isEmpty()) {
      teardownAllPages()
      return
    }
    val minFetch = max(0, currentPage - FETCH_WINDOW_RADIUS)
    val maxFetch = min(urls.size - 1, currentPage + FETCH_WINDOW_RADIUS)

    // Unmount and cancel pages outside ±2.
    val toRemove = mountedPages.keys.filter { it < minFetch || it > maxFetch }
    for (index in toRemove) {
      val page = mountedPages.remove(index) ?: continue
      page.cancelAndEvict()
      (page.parent as? ViewGroup)?.removeView(page)
    }

    // Mount pages inside ±2; decode bitmaps only inside ±1 and evict decoded bitmaps at ±2.
    for (index in minFetch..maxFetch) {
      val slot = slots.getOrNull(index) ?: continue
      val page = mountedPages[index] ?: ZoomableImageView(context).also { created ->
        mountedPages[index] = created
        slot.addView(
          created,
          FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
          ),
        )
      }
      val shouldDecode = abs(index - currentPage) <= DECODE_WINDOW_RADIUS
      page.configure(urls[index], shouldDecode)
    }
  }

  private fun teardownAllPages() {
    for (page in mountedPages.values) {
      page.cancelAndEvict()
      (page.parent as? ViewGroup)?.removeView(page)
    }
    mountedPages.clear()
  }

  override fun onDetachedFromWindow() {
    teardownAllPages()
    super.onDetachedFromWindow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w <= 0) return
    for (slot in slots) {
      val lp = slot.layoutParams
      if (lp.width != w) {
        lp.width = w
        slot.layoutParams = lp
      }
    }
    pendingPage = pendingPage ?: currentPage
    post { applyPendingPageScroll() }
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    super.onLayout(changed, l, t, r, b)
    applyPendingPageScroll()
  }

  private fun applyPendingPageScroll() {
    val target = pendingPage ?: return
    val w = width
    if (w <= 0 || urls.isEmpty()) return
    val firstSlot = slots.firstOrNull()
    if (firstSlot != null && firstSlot.width != w) return
    pendingPage = null
    val clamped = max(0, min(urls.size - 1, target))
    scrollTo(clamped * w, 0)
  }

  override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
    val active = mountedPages[currentPage]
    if (active != null && active.isZoomed) return false
    return super.onInterceptTouchEvent(ev)
  }

  override fun onTouchEvent(ev: MotionEvent): Boolean {
    val active = mountedPages[currentPage]
    if (active != null && active.isZoomed) return false
    val handled = super.onTouchEvent(ev)
    if (ev.action == MotionEvent.ACTION_UP || ev.action == MotionEvent.ACTION_CANCEL) {
      snapToNearestPage()
    }
    return handled
  }

  private fun snapToNearestPage() {
    val w = width
    if (w <= 0 || urls.isEmpty()) return
    val next = max(0, min(urls.size - 1, (scrollX.toFloat() / w).roundToInt()))
    smoothScrollTo(next * w, 0)
    if (next != currentPage) {
      mountedPages[currentPage]?.resetZoom()
      currentPage = next
      reconcileSlidingWindow()
      onPageChange?.callAndForget(next.toDouble())
    }
  }

  companion object {
    private const val FETCH_WINDOW_RADIUS = 2
    private const val DECODE_WINDOW_RADIUS = 1
  }
}

private class ZoomableImageView(context: Context) : ImageView(context) {
  private var zoomScale = 1f
  private var panX = 0f
  private var panY = 0f
  private var lastX = 0f
  private var lastY = 0f
  private var fetchGeneration = 0L
  private var decodeGeneration = 0L
  private var inFlightFetchUrl: String? = null
  private var inFlightDecodeUrl: String? = null
  private var currentUrl = ""
  private var rawBytes: ByteArray? = null
  private var shouldDecode = false
  private var hasBitmap = false

  val isZoomed: Boolean get() = zoomScale > 1.01f

  private val scaleDetector = ScaleGestureDetector(
    context,
    object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
      override fun onScale(detector: ScaleGestureDetector): Boolean {
        zoomScale = (zoomScale * detector.scaleFactor).coerceIn(1f, 5f)
        if (zoomScale <= 1.01f) {
          zoomScale = 1f
          panX = 0f
          panY = 0f
        }
        applyTransform()
        return true
      }
    },
  )

  private val gestureDetector = GestureDetector(
    context,
    object : GestureDetector.SimpleOnGestureListener() {
      override fun onDoubleTap(e: MotionEvent): Boolean {
        if (isZoomed) {
          resetZoom()
        } else {
          zoomScale = 2.5f
          // The view scales about its center, so this pan keeps the tapped point under the finger.
          panX = (e.x - width * 0.5f) * (1f - zoomScale)
          panY = (e.y - height * 0.5f) * (1f - zoomScale)
          applyTransform()
        }
        return true
      }
    },
  )

  init {
    scaleType = ScaleType.FIT_CENTER
  }

  fun resetZoom() {
    zoomScale = 1f
    panX = 0f
    panY = 0f
    applyTransform()
  }

  fun cancelAndEvict() {
    fetchGeneration++
    inFlightFetchUrl = null
    rawBytes = null
    evictBitmap()
  }

  fun evictBitmap() {
    decodeGeneration++
    inFlightDecodeUrl = null
    if (hasBitmap) {
      hasBitmap = false
      setImageBitmap(null)
    }
    resetZoom()
  }

  private fun applyTransform() {
    scaleX = zoomScale
    scaleY = zoomScale
    // FIT_CENTER letterboxes the image, so pan only as far as the image itself overflows the view.
    var imageWidth = width.toFloat()
    var imageHeight = height.toFloat()
    val intrinsicWidth = drawable?.intrinsicWidth ?: 0
    val intrinsicHeight = drawable?.intrinsicHeight ?: 0
    if (intrinsicWidth > 0 && intrinsicHeight > 0) {
      val fit = min(imageWidth / intrinsicWidth, imageHeight / intrinsicHeight)
      imageWidth = intrinsicWidth * fit
      imageHeight = intrinsicHeight * fit
    }
    val maxX = max(0f, (imageWidth * zoomScale - width) * 0.5f)
    val maxY = max(0f, (imageHeight * zoomScale - height) * 0.5f)
    panX = panX.coerceIn(-maxX, maxX)
    panY = panY.coerceIn(-maxY, maxY)
    translationX = panX
    translationY = panY
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    // Local coordinates shift with this view's own zoom and pan, which the detector would read as
    // finger movement. Parent coordinates stay put under a still finger.
    val stableEvent = MotionEvent.obtain(event)
    stableEvent.transform(matrix)
    scaleDetector.onTouchEvent(stableEvent)
    stableEvent.recycle()
    gestureDetector.onTouchEvent(event)
    if (isZoomed || event.pointerCount > 1) {
      parent?.requestDisallowInterceptTouchEvent(true)
    }
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        lastX = event.x
        lastY = event.y
      }
      MotionEvent.ACTION_MOVE -> {
        if (isZoomed && !scaleDetector.isInProgress) {
          panX += event.x - lastX
          panY += event.y - lastY
          applyTransform()
        }
        lastX = event.x
        lastY = event.y
      }
    }
    return true
  }

  fun configure(urlString: String, shouldDecode: Boolean) {
    this.shouldDecode = shouldDecode
    if (currentUrl != urlString) {
      currentUrl = urlString
      rawBytes = null
      inFlightFetchUrl = null
      evictBitmap()
      fetchGeneration++
      if (urlString.isBlank()) return
      startFetch(urlString, fetchGeneration)
      return
    }

    if (!shouldDecode) {
      evictBitmap()
      return
    }

    if (!hasBitmap) {
      val cachedBytes = rawBytes
      if (cachedBytes != null) {
        if (inFlightDecodeUrl != urlString) {
          startDecode(cachedBytes, urlString, ++decodeGeneration)
        }
      } else if (urlString.isNotBlank() && inFlightFetchUrl != urlString) {
        startFetch(urlString, ++fetchGeneration)
      }
    }
  }

  private fun decodeSampledBitmap(bytes: ByteArray, urlString: String): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth > 0 && bounds.outHeight > 0) {
      var inSampleSize = 1
      val maxDim = max(bounds.outWidth, bounds.outHeight)
      while (maxDim / (inSampleSize * 2) >= MAX_BITMAP_EDGE_PX) {
        inSampleSize *= 2
      }
      val decodeOptions = BitmapFactory.Options().apply {
        this.inSampleSize = inSampleSize
        this.inPreferredConfig = Bitmap.Config.ARGB_8888
      }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOptions)?.let { return it }
    }
    val isSvg =
      urlString.startsWith("data:image/svg+xml", ignoreCase = true) ||
        urlString.contains(".svg", ignoreCase = true) ||
        String(bytes, 0, min(bytes.size, 256), Charsets.UTF_8).contains("<svg")
    if (isSvg) {
      val png = runCatching { SvgRasterizer.rasterizeToPng(String(bytes, Charsets.UTF_8), 1600) }.getOrNull()
      if (png != null) return BitmapFactory.decodeByteArray(png, 0, png.size)
    }
    return null
  }

  private fun startFetch(urlString: String, gen: Long) {
    inFlightFetchUrl = urlString
    ioExecutor.execute {
      val bytes = runCatching {
        when {
          urlString.startsWith("data:", ignoreCase = true) -> {
            val comma = urlString.indexOf(',')
            if (comma > 0) {
              val meta = urlString.substring(5, comma)
              val payload = urlString.substring(comma + 1).substringBefore('#')
              if (meta.contains(";base64", ignoreCase = true)) {
                Base64.decode(Uri.decode(payload), Base64.DEFAULT)
              } else {
                Uri.decode(payload).toByteArray(Charsets.UTF_8)
              }
            } else {
              null
            }
          }
          urlString.startsWith("file://") -> {
            File(Uri.parse(urlString).path ?: "").takeIf { it.isFile }?.readBytes()
          }
          else -> {
            URL(urlString).openStream().use { it.readBytes() }
          }
        }
      }.getOrNull()
      mainHandler.post {
        if (fetchGeneration != gen || currentUrl != urlString) return@post
        inFlightFetchUrl = null
        rawBytes = bytes
        if (bytes != null && shouldDecode && !hasBitmap && inFlightDecodeUrl != urlString) {
          startDecode(bytes, urlString, ++decodeGeneration)
        }
      }
    }
  }

  private fun startDecode(bytes: ByteArray, urlString: String, gen: Long) {
    inFlightDecodeUrl = urlString
    ioExecutor.execute {
      val bitmap = runCatching { decodeSampledBitmap(bytes, urlString) }.getOrNull()
      mainHandler.post {
        if (decodeGeneration != gen || currentUrl != urlString) return@post
        inFlightDecodeUrl = null
        if (bitmap != null && shouldDecode) {
          hasBitmap = true
          setImageBitmap(bitmap)
          applyTransform()
        }
      }
    }
  }

  companion object {
    private const val MAX_BITMAP_EDGE_PX = 2048
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newFixedThreadPool(2)
  }
}
