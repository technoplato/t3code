package com.margelo.nitro.app.t3uikit

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.BitmapDrawable
import android.graphics.pdf.LoadParams
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import org.json.JSONArray
import org.json.JSONObject

/**
 * Bounded LRU disk cache under `cacheDir/t3-pdf-cache/` (150 MB / 40 PDFs) shared by `HybridPdfView`.
 * Never evicts pinned keys currently held by open PDF viewers.
 */
private object NitroPdfDiskCache {
  private const val MAX_BYTES: Long = 150L * 1024L * 1024L
  private const val MAX_ENTRIES: Int = 40
  private const val CACHE_DIR_NAME = "t3-pdf-cache"
  private const val MANIFEST_NAME = "manifest.json"

  private data class Entry(
    val key: String,
    val fileName: String,
    var sizeBytes: Long,
    var lastAccessedAtMs: Long,
    var etag: String?,
    var lastModified: String?,
  )

  private val lock = Any()
  private val entries = LinkedHashMap<String, Entry>()
  private val pinnedCounts = HashMap<String, Int>()
  private var initialized = false

  fun isExternalUrlKey(key: String): Boolean = key.startsWith("t3-pdf:url:")

  private fun cacheDir(): File {
    val dir = File(AndroidHost.context.cacheDir, CACHE_DIR_NAME)
    if (!dir.exists()) dir.mkdirs()
    return dir
  }

  private fun sha256Hex(key: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
    val sb = StringBuilder(digest.size * 2)
    for (byte in digest) {
      sb.append(String.format("%02x", byte))
    }
    return sb.toString()
  }

  private fun ensureInitializedLocked(dir: File) {
    if (initialized) return
    initialized = true
    val manifest = File(dir, MANIFEST_NAME)
    if (manifest.isFile) {
      runCatching {
        val array = JSONArray(manifest.readText(Charsets.UTF_8))
        for (i in 0 until array.length()) {
          val obj = array.optJSONObject(i) ?: continue
          val key = obj.optString("key", "")
          val fileName = obj.optString("fileName", "")
          if (key.isEmpty() || fileName.isEmpty()) continue
          val file = File(dir, fileName)
          if (!file.isFile) continue
          entries[key] = Entry(
            key = key,
            fileName = fileName,
            sizeBytes = obj.optLong("sizeBytes", file.length()),
            lastAccessedAtMs = obj.optLong("lastAccessedAtMs", file.lastModified()),
            etag = obj.optString("etag").takeIf { it.isNotEmpty() },
            lastModified = obj.optString("lastModified").takeIf { it.isNotEmpty() },
          )
        }
      }
    }
    dir.listFiles()?.forEach { child ->
      if (child.name.endsWith(".part")) {
        runCatching { child.delete() }
      }
    }
  }

  private fun saveManifestLocked(dir: File) {
    runCatching {
      val array = JSONArray()
      for (entry in entries.values) {
        val obj = JSONObject()
        obj.put("key", entry.key)
        obj.put("fileName", entry.fileName)
        obj.put("sizeBytes", entry.sizeBytes)
        obj.put("lastAccessedAtMs", entry.lastAccessedAtMs)
        if (entry.etag != null) obj.put("etag", entry.etag)
        if (entry.lastModified != null) obj.put("lastModified", entry.lastModified)
        array.put(obj)
      }
      val temp = File(dir, "$MANIFEST_NAME.tmp")
      temp.writeText(array.toString(), Charsets.UTF_8)
      val target = File(dir, MANIFEST_NAME)
      if (!temp.renameTo(target)) {
        target.writeText(array.toString(), Charsets.UTF_8)
        temp.delete()
      }
    }
  }

  private fun evictLocked(dir: File, protectKey: String? = null) {
    var totalBytes = 0L
    for (entry in entries.values) {
      totalBytes += max(0L, entry.sizeBytes)
    }
    if (totalBytes <= MAX_BYTES && entries.size <= MAX_ENTRIES) return

    val candidates = entries.values
      .filter { it.key != protectKey && (pinnedCounts[it.key] ?: 0) == 0 }
      .sortedWith(compareBy<Entry>({ it.lastAccessedAtMs }, { it.key }))

    var count = entries.size
    for (candidate in candidates) {
      if (totalBytes <= MAX_BYTES && count <= MAX_ENTRIES) break
      entries.remove(candidate.key)
      runCatching { File(dir, candidate.fileName).delete() }
      totalBytes = max(0L, totalBytes - max(0L, candidate.sizeBytes))
      count -= 1
    }
  }

  fun makePartFile(): File = synchronized(lock) {
    val dir = cacheDir()
    ensureInitializedLocked(dir)
    File(dir, "part-${UUID.randomUUID()}.part")
  }

  fun pin(key: String): File? {
    if (key.isEmpty()) return null
    return synchronized(lock) {
      val dir = cacheDir()
      ensureInitializedLocked(dir)
      val entry = entries[key] ?: return null
      val file = File(dir, entry.fileName)
      if (!file.isFile) {
        entries.remove(key)
        saveManifestLocked(dir)
        return null
      }
      entry.lastAccessedAtMs = System.currentTimeMillis()
      pinnedCounts[key] = (pinnedCounts[key] ?: 0) + 1
      saveManifestLocked(dir)
      file
    }
  }

  fun validators(key: String): Triple<String?, String?, File?> {
    if (key.isEmpty()) return Triple(null, null, null)
    return synchronized(lock) {
      val dir = cacheDir()
      ensureInitializedLocked(dir)
      val entry = entries[key] ?: return Triple(null, null, null)
      val file = File(dir, entry.fileName)
      if (!file.isFile) {
        entries.remove(key)
        saveManifestLocked(dir)
        return Triple(null, null, null)
      }
      Triple(entry.etag, entry.lastModified, file)
    }
  }

  fun touchValidators(key: String, etag: String?, lastModified: String?) {
    if (key.isEmpty()) return
    synchronized(lock) {
      val dir = cacheDir()
      ensureInitializedLocked(dir)
      val entry = entries[key] ?: return
      entry.lastAccessedAtMs = System.currentTimeMillis()
      if (!etag.isNullOrEmpty()) entry.etag = etag
      if (!lastModified.isNullOrEmpty()) entry.lastModified = lastModified
      saveManifestLocked(dir)
    }
  }

  fun unpin(key: String) {
    if (key.isEmpty()) return
    synchronized(lock) {
      val dir = cacheDir()
      ensureInitializedLocked(dir)
      val count = pinnedCounts[key] ?: return
      if (count <= 1) pinnedCounts.remove(key) else pinnedCounts[key] = count - 1
      evictLocked(dir)
      saveManifestLocked(dir)
    }
  }

  fun remove(key: String) {
    if (key.isEmpty()) return
    synchronized(lock) {
      val dir = cacheDir()
      ensureInitializedLocked(dir)
      val removed = entries.remove(key) ?: return
      if ((pinnedCounts[key] ?: 0) == 0) {
        runCatching { File(dir, removed.fileName).delete() }
      }
      saveManifestLocked(dir)
    }
  }

  fun promote(
    partFile: File,
    key: String,
    etag: String?,
    lastModified: String?,
    pin: Boolean,
  ): File = synchronized(lock) {
    val dir = cacheDir()
    ensureInitializedLocked(dir)
    val fileName = "${sha256Hex(key)}.pdf"
    val destination = File(dir, fileName)
    if (destination.exists() && (pinnedCounts[key] ?: 0) == 0) {
      destination.delete()
    }
    if (!destination.exists()) {
      if (!partFile.renameTo(destination)) {
        partFile.copyTo(destination, overwrite = true)
        partFile.delete()
      }
    } else {
      partFile.delete()
    }
    entries[key] = Entry(
      key = key,
      fileName = fileName,
      sizeBytes = destination.length(),
      lastAccessedAtMs = System.currentTimeMillis(),
      etag = etag,
      lastModified = lastModified,
    )
    if (pin) {
      pinnedCounts[key] = (pinnedCounts[key] ?: 0) + 1
    }
    evictLocked(dir, protectKey = key)
    saveManifestLocked(dir)
    destination
  }
}

class HybridPdfView
private constructor(
  private val scrollView: ScrollView,
  private val container: LinearLayout,
  override val nativeState: ViewState,
) : HybridPdfViewSpec(), NativeView, ViewOperations by nativeState {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var loadedUrl = ""
  private var loadedCacheKey = ""
  private var appliedPassword = ""
  private val resourceLock = Any()
  @Volatile private var loadGeneration = 0L
  private var cachedFile: File? = null
  private var ownedTempFile: File? = null
  private var pinnedCacheKey: String? = null
  private var activeConnection: HttpURLConnection? = null
  private var onProgressListener: Callback<(bytesWritten: Double, totalBytes: Double) -> Unit>? = null
  private var onLoadEndListener: Callback<(pageCount: Double) -> Unit>? = null
  private var onPasswordRequiredListener: Callback<(incorrect: Boolean) -> Unit>? = null
  private var onErrorListener: Callback<(message: String) -> Unit>? = null
  private var onLinkPressListener: Callback<(url: String) -> Unit>? = null

  override var url: String = ""
  override var title: String = ""
  override var cacheKey: String = ""
  override var password: String = ""
  override var initialPage: Double = 1.0

  override fun setOnProgress(
    listener: Callback<(bytesWritten: Double, totalBytes: Double) -> Unit>?,
  ) {
    onProgressListener = listener
  }

  override fun setOnLoadEnd(listener: Callback<(pageCount: Double) -> Unit>?) {
    onLoadEndListener = listener
    if (listener == null) releaseIfClosed()
  }

  override fun setOnPasswordRequired(listener: Callback<(incorrect: Boolean) -> Unit>?) {
    onPasswordRequiredListener = listener
  }

  override fun setOnError(listener: Callback<(message: String) -> Unit>?) {
    onErrorListener = listener
  }

  override fun setOnLinkPress(listener: Callback<(url: String) -> Unit>?) {
    onLinkPressListener = listener
  }

  override fun afterUpdate() {
    nativeState.afterUpdate()
    if (url != loadedUrl || cacheKey != loadedCacheKey) {
      loadedUrl = url
      loadedCacheKey = cacheKey
      appliedPassword = password
      loadPdf(url, cacheKey, password, initialPage.toInt())
    } else if (password != appliedPassword) {
      appliedPassword = password
      val existing = synchronized(resourceLock) { cachedFile }
      if (existing != null) {
        renderFile(existing, password, initialPage.toInt(), ++loadGeneration)
      }
    }
  }

  private fun hasPdfHeader(file: File): Boolean = runCatching {
    if (!file.isFile || file.length() < 5L) return false
    val header = ByteArray(5)
    FileInputStream(file).use { input ->
      if (input.read(header) < 5) return false
    }
    header[0] == '%'.code.toByte() &&
      header[1] == 'P'.code.toByte() &&
      header[2] == 'D'.code.toByte() &&
      header[3] == 'F'.code.toByte() &&
      header[4] == '-'.code.toByte()
  }.getOrDefault(false)

  private fun claimPin(key: String, gen: Long): Boolean = synchronized(resourceLock) {
    if (loadGeneration != gen) {
      NitroPdfDiskCache.unpin(key)
      return false
    }
    pinnedCacheKey?.let { NitroPdfDiskCache.unpin(it) }
    pinnedCacheKey = key
    true
  }

  private fun setOwnedTempFile(file: File, gen: Long): Boolean = synchronized(resourceLock) {
    if (loadGeneration != gen) {
      runCatching { file.delete() }
      return false
    }
    ownedTempFile?.let { previous ->
      if (previous != file) runCatching { previous.delete() }
    }
    ownedTempFile = file
    true
  }

  private fun releasePreviousDownload() {
    val connToDisconnect: HttpURLConnection?
    val tempToDelete: File?
    synchronized(resourceLock) {
      connToDisconnect = activeConnection
      activeConnection = null
      pinnedCacheKey?.let { NitroPdfDiskCache.unpin(it) }
      pinnedCacheKey = null
      tempToDelete = ownedTempFile
      ownedTempFile = null
      cachedFile = null
    }
    runCatching { connToDisconnect?.disconnect() }
    tempToDelete?.let { runCatching { it.delete() } }
  }

  private fun loadPdf(urlString: String, rawCacheKey: String, pwd: String, startPage: Int) {
    val gen = ++loadGeneration
    mainHandler.post { container.removeAllViews() }
    releasePreviousDownload()
    if (urlString.isBlank()) return
    val normalizedKey = rawCacheKey.trim()

    ioExecutor.execute {
      var partFile: File? = null
      try {
        val file = when {
          urlString.startsWith("file://") -> {
            File(Uri.parse(urlString).path ?: "")
          }
          urlString.startsWith("content://") -> {
            val contentTemp = File.createTempFile("t3pdf_content_", ".pdf", AndroidHost.context.cacheDir)
            partFile = contentTemp
            val input = AndroidHost.context.contentResolver.openInputStream(Uri.parse(urlString))
              ?: throw IllegalStateException("Could not open PDF URI.")
            input.use { stream ->
              FileOutputStream(contentTemp).use { output ->
                stream.copyTo(output)
              }
            }
            if (loadGeneration != gen) {
              runCatching { contentTemp.delete() }
              return@execute
            }
            if (!hasPdfHeader(contentTemp)) {
              runCatching { contentTemp.delete() }
              mainHandler.post {
                if (loadGeneration == gen) {
                  onErrorListener?.callAndForget("The file is not a valid PDF.")
                }
              }
              return@execute
            }
            if (!setOwnedTempFile(contentTemp, gen)) return@execute
            partFile = null
            contentTemp
          }
          normalizedKey.isNotEmpty() && !NitroPdfDiskCache.isExternalUrlKey(normalizedKey) -> {
            val hit = NitroPdfDiskCache.pin(normalizedKey)
            if (hit != null) {
              if (!hasPdfHeader(hit)) {
                NitroPdfDiskCache.unpin(normalizedKey)
                NitroPdfDiskCache.remove(normalizedKey)
                partFile = NitroPdfDiskCache.makePartFile()
                downloadStream(urlString, partFile, normalizedKey, null, null, null, gen)
              } else {
                if (!claimPin(normalizedKey, gen)) return@execute
                hit
              }
            } else {
              partFile = NitroPdfDiskCache.makePartFile()
              downloadStream(urlString, partFile, normalizedKey, null, null, null, gen)
            }
          }
          else -> {
            val validators = if (normalizedKey.isNotEmpty() && NitroPdfDiskCache.isExternalUrlKey(normalizedKey)) {
              NitroPdfDiskCache.validators(normalizedKey)
            } else {
              Triple(null, null, null)
            }
            partFile = if (normalizedKey.isNotEmpty()) {
              NitroPdfDiskCache.makePartFile()
            } else {
              File.createTempFile("t3pdf_", ".part", AndroidHost.context.cacheDir)
            }
            downloadStream(
              urlString,
              partFile,
              normalizedKey,
              validators.first,
              validators.second,
              validators.third,
              gen,
            )
          }
        }
        if (file == null || loadGeneration != gen) return@execute
        synchronized(resourceLock) {
          if (loadGeneration != gen) return@execute
          cachedFile = file
        }
        renderFile(file, pwd, startPage, gen)
      } catch (error: Throwable) {
        partFile?.let { runCatching { it.delete() } }
        mainHandler.post {
          if (loadGeneration == gen) {
            onErrorListener?.callAndForget(error.message ?: "Could not load PDF.")
          }
        }
      }
    }
  }

  private fun downloadStream(
    urlString: String,
    partFile: File,
    normalizedKey: String,
    etag: String?,
    lastModified: String?,
    cachedFallback: File?,
    gen: Long,
  ): File? {
    val conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
      connectTimeout = 15_000
      readTimeout = 30_000
      if (!etag.isNullOrEmpty()) setRequestProperty("If-None-Match", etag)
      if (!lastModified.isNullOrEmpty()) setRequestProperty("If-Modified-Since", lastModified)
    }
    synchronized(resourceLock) {
      if (loadGeneration != gen) {
        runCatching { conn.disconnect() }
        partFile.delete()
        return null
      }
      activeConnection = conn
    }
    try {
      val status = conn.responseCode
      if (status == HttpURLConnection.HTTP_NOT_MODIFIED && cachedFallback != null && cachedFallback.isFile) {
        partFile.delete()
        if (!hasPdfHeader(cachedFallback)) {
          if (normalizedKey.isNotEmpty()) NitroPdfDiskCache.remove(normalizedKey)
          mainHandler.post {
            if (loadGeneration == gen) onErrorListener?.callAndForget("The PDF could not be opened.")
          }
          return null
        }
        if (normalizedKey.isNotEmpty()) {
          NitroPdfDiskCache.touchValidators(
            normalizedKey,
            conn.getHeaderField("ETag"),
            conn.getHeaderField("Last-Modified"),
          )
          val pinned = NitroPdfDiskCache.pin(normalizedKey)
          if (pinned != null) {
            if (!claimPin(normalizedKey, gen)) return null
            return pinned
          }
          return cachedFallback
        }
        return cachedFallback
      }
      if (status !in 200..299) {
        partFile.delete()
        mainHandler.post {
          if (loadGeneration == gen) onErrorListener?.callAndForget("HTTP $status")
        }
        return null
      }

      val totalBytes = conn.contentLengthLong
      var bytesWritten = 0L
      var lastEmitMs = 0L
      var lastFraction = -1.0

      fun emitProgress(force: Boolean) {
        val now = SystemClock.uptimeMillis()
        val fraction = if (totalBytes > 0L) {
          min(1.0, max(0.0, bytesWritten.toDouble() / totalBytes.toDouble()))
        } else {
          -1.0
        }
        val elapsed = (now - lastEmitMs) >= 80L
        val step = fraction >= 0.0 && lastFraction >= 0.0 && abs(fraction - lastFraction) >= 0.01
        if (!force && lastEmitMs != 0L && !elapsed && !step) return
        lastEmitMs = now
        lastFraction = fraction
        val writtenDouble = bytesWritten.toDouble()
        val totalDouble = totalBytes.toDouble()
        mainHandler.post {
          if (loadGeneration == gen) {
            onProgressListener?.callAndForget(writtenDouble, totalDouble)
          }
        }
      }

      emitProgress(force = true)
      val buffer = ByteArray(16 * 1024)
      conn.inputStream.use { input ->
        FileOutputStream(partFile).use { output ->
          while (true) {
            if (loadGeneration != gen) {
              partFile.delete()
              return null
            }
            val read = input.read(buffer)
            if (read == -1) break
            output.write(buffer, 0, read)
            bytesWritten += read
            emitProgress(force = false)
          }
        }
      }
      if (loadGeneration != gen) {
        partFile.delete()
        return null
      }
      emitProgress(force = true)

      // Reject non-PDF responses (e.g. login HTML or error bodies) before promoting into disk cache.
      if (!hasPdfHeader(partFile)) {
        partFile.delete()
        mainHandler.post {
          if (loadGeneration == gen) {
            onErrorListener?.callAndForget("The server did not return a PDF.")
          }
        }
        return null
      }

      if (normalizedKey.isNotEmpty()) {
        val promoted = NitroPdfDiskCache.promote(
          partFile = partFile,
          key = normalizedKey,
          etag = conn.getHeaderField("ETag"),
          lastModified = conn.getHeaderField("Last-Modified"),
          pin = true,
        )
        if (!claimPin(normalizedKey, gen)) return null
        return promoted
      }

      if (!setOwnedTempFile(partFile, gen)) return null
      return partFile
    } catch (error: Throwable) {
      partFile.delete()
      if (loadGeneration == gen && cachedFallback != null && cachedFallback.isFile && hasPdfHeader(cachedFallback)) {
        if (normalizedKey.isNotEmpty()) {
          val pinned = NitroPdfDiskCache.pin(normalizedKey)
          if (pinned != null) {
            if (!claimPin(normalizedKey, gen)) return null
            return pinned
          }
        }
        return cachedFallback
      }
      throw error
    } finally {
      synchronized(resourceLock) {
        if (activeConnection === conn) activeConnection = null
      }
      runCatching { conn.disconnect() }
    }
  }

  private fun renderFile(file: File, pwd: String, startPage: Int, gen: Long) {
    ioExecutor.execute {
      var fd: ParcelFileDescriptor? = null
      var renderer: PdfRenderer? = null
      try {
        fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        renderer = if (Build.VERSION.SDK_INT >= 35 && pwd.isNotEmpty()) {
          val params = LoadParams.Builder().setPassword(pwd).build()
          PdfRenderer(fd, params)
        } else {
          PdfRenderer(fd)
        }
        val count = renderer.pageCount
        val targetWidth = max(AndroidHost.context.resources.displayMetrics.widthPixels, 720)
        val limit = min(count, 80)
        val firstPage = if (startPage in 1..limit) startPage else 1
        val gap = (8 * scrollView.resources.displayMetrics.density).toInt()
        var shown = false
        val show = {
          shown = true
          onLoadEndListener?.callAndForget(count.toDouble())
        }
        if (limit == 0) mainHandler.post { if (loadGeneration == gen) show() }
        for (i in 0 until limit) {
          if (loadGeneration != gen) return@execute
          val bitmap = renderer.openPage(i).use { page ->
            val scale = targetWidth.toFloat() / max(page.width, 1).toFloat()
            val height = max((page.height * scale).toInt(), 1)
            val bitmap = Bitmap.createBitmap(targetWidth, height, Bitmap.Config.ARGB_8888)
            bitmap.eraseColor(Color.WHITE)
            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            bitmap
          }
          mainHandler.post {
            if (loadGeneration != gen) {
              bitmap.recycle()
              return@post
            }
            if (i == 0) container.removeAllViews()
            val imageView = ImageView(scrollView.context).apply {
              setImageBitmap(bitmap)
              adjustViewBounds = true
              scaleType = ImageView.ScaleType.FIT_CENTER
              setBackgroundColor(Color.WHITE)
              layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
              ).apply {
                if (i > 0) topMargin = gap
              }
            }
            container.addView(imageView)
            if (shown || i + 1 < firstPage) return@post
            if (firstPage == 1) {
              show()
              return@post
            }
            scrollView.post {
              if (shown || loadGeneration != gen) return@post
              // The jump falls short until enough pages follow the target page.
              val top = container.getChildAt(firstPage - 1).top
              scrollView.scrollTo(0, top)
              if (scrollView.scrollY == top || i == limit - 1) show()
            }
          }
        }
      } catch (_: SecurityException) {
        mainHandler.post {
          if (loadGeneration == gen) {
            onPasswordRequiredListener?.callAndForget(pwd.isNotEmpty())
          }
        }
      } catch (error: Throwable) {
        // Evict corrupted cached PDF atomically under resourceLock so a newer generation is never touched.
        val corruptKey = synchronized(resourceLock) {
          if (loadGeneration == gen) {
            val key = pinnedCacheKey
            if (key != null) {
              pinnedCacheKey = null
              cachedFile = null
            }
            key
          } else {
            null
          }
        }
        if (corruptKey != null) {
          NitroPdfDiskCache.unpin(corruptKey)
          NitroPdfDiskCache.remove(corruptKey)
        }
        mainHandler.post {
          if (loadGeneration == gen) {
            // Stops a queued jump: its page is gone and the load did not finish.
            loadGeneration++
            container.removeAllViews()
            onErrorListener?.callAndForget(error.message ?: "The PDF could not be rendered.")
          }
        }
      } finally {
        runCatching { renderer?.close() }
        runCatching { fd?.close() }
      }
    }
  }

  /**
   * Stops drawing and frees the pages once the PDF is closed. Cached files stay in `NitroPdfDiskCache`
   * (only unpinned) so reopening an unchanged PDF opens instantaneously.
   */
  private fun releaseIfClosed() {
    mainHandler.post {
      if (onLoadEndListener != null || scrollView.isAttachedToWindow) return@post
      loadGeneration++
      loadedUrl = ""
      loadedCacheKey = ""
      releasePreviousDownload()
      for (i in 0 until container.childCount) {
        ((container.getChildAt(i) as ImageView).drawable as BitmapDrawable).bitmap.recycle()
      }
      container.removeAllViews()
    }
  }

  init {
    nativeState.bind(this)
    scrollView.addOnAttachStateChangeListener(
      object : View.OnAttachStateChangeListener {
        override fun onViewAttachedToWindow(view: View) = Unit

        override fun onViewDetachedFromWindow(view: View) = releaseIfClosed()
      },
    )
  }

  companion object : HybridPdfViewSpec.Companion {
    private val ioExecutor = Executors.newFixedThreadPool(3)

    override fun constructor(): HybridPdfView {
      val context = AndroidHost.context
      val container = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
      }
      val scrollView = ScrollView(context).apply {
        isFillViewport = true
        addView(
          container,
          ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
          ),
        )
      }
      return HybridPdfView(scrollView, container, ViewState(scrollView))
    }
  }
}
