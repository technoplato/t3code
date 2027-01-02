import ExpoModulesCore
import PDFKit
import UIKit

/// Renders page 1 of a local or remote PDF as a cached retina thumbnail off the main thread.
/// Streams remote PDFs to disk via `downloadTask` into `T3PdfDiskCache` (never buffering
/// multi-tens-of-MB PDFs in RAM) so tapping a rendered tile opens in ~0 ms without OOM.
final class T3PdfThumbnailView: ExpoView {
  private static let thumbnailCache: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.countLimit = 32
    return cache
  }()
  private static let pageCountCache: NSCache<NSString, NSNumber> = {
    let cache = NSCache<NSString, NSNumber>()
    cache.countLimit = 64
    return cache
  }()
  private static let renderQueue = DispatchQueue(
    label: "com.t3code.pdf-thumbnail",
    qos: .userInitiated,
    attributes: .concurrent
  )

  let onPdfStatus = EventDispatcher()

  private let imageView = UIImageView()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private var activeTask: URLSessionDownloadTask?
  private var loadGeneration = 0
  private var reloadScheduled = false

  var uri: String? {
    didSet {
      if oldValue != uri {
        scheduleReload()
      }
    }
  }

  var cacheKey: String? {
    didSet {
      if oldValue != cacheKey {
        scheduleReload()
      }
    }
  }

  var fileName: String? {
    didSet {
      if oldValue != fileName, imageView.image == nil {
        scheduleReload()
      }
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    backgroundColor = .clear

    imageView.contentMode = .scaleAspectFit
    imageView.clipsToBounds = true
    imageView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(imageView)

    spinner.hidesWhenStopped = true
    spinner.translatesAutoresizingMaskIntoConstraints = false
    addSubview(spinner)

    NSLayoutConstraint.activate([
      imageView.topAnchor.constraint(equalTo: topAnchor),
      imageView.bottomAnchor.constraint(equalTo: bottomAnchor),
      imageView.leadingAnchor.constraint(equalTo: leadingAnchor),
      imageView.trailingAnchor.constraint(equalTo: trailingAnchor),
      spinner.centerXAnchor.constraint(equalTo: centerXAnchor),
      spinner.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }

  deinit {
    activeTask?.cancel()
  }

  /// Coalesces sequential Expo prop setters (`uri`, `cacheKey`, `fileName`) onto the next
  /// main runloop tick so downloads start once with the final `cacheKey` and `fileName`.
  private func scheduleReload() {
    guard !reloadScheduled else { return }
    reloadScheduled = true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.reloadScheduled = false
      self.reload()
    }
  }

  private func reload() {
    activeTask?.cancel()
    activeTask = nil
    loadGeneration += 1
    let generation = loadGeneration

    guard let rawUri = uri, !rawUri.isEmpty, let url = URL(string: rawUri) else {
      imageView.image = nil
      spinner.stopAnimating()
      return
    }

    let stableKey = (cacheKey?.isEmpty == false ? cacheKey! : rawUri)
    let memoryKey = stableKey as NSString
    if let cachedImage = Self.thumbnailCache.object(forKey: memoryKey) {
      imageView.image = cachedImage
      spinner.stopAnimating()
      let pages = Self.pageCountCache.object(forKey: memoryKey)?.intValue ?? 1
      onPdfStatus(["status": "loaded", "pageCount": pages])
      return
    }

    imageView.image = nil
    spinner.startAnimating()
    let targetWidth: CGFloat = max(bounds.width, 320) * max(traitCollection.displayScale, 2.0)
    let diskCacheKey = cacheKey?.isEmpty == false ? cacheKey : nil
    let preferredTitle = fileName ?? "Document.pdf"

    // Local file:// URL or pinned disk-cache hit: render off the main thread with zero network transfer.
    if url.isFileURL {
      renderFromFileURL(
        url,
        memoryKey: memoryKey,
        targetWidth: targetWidth,
        generation: generation,
        pinnedCacheKey: nil,
        deleteAfterRender: false
      )
      return
    }
    if let diskCacheKey, !T3PdfDiskCache.isExternalUrlKey(diskCacheKey),
       let cachedFileURL = T3PdfDiskCache.shared.pin(key: diskCacheKey) {
      renderFromFileURL(
        cachedFileURL,
        memoryKey: memoryKey,
        targetWidth: targetWidth,
        generation: generation,
        pinnedCacheKey: diskCacheKey,
        deleteAfterRender: false
      )
      return
    }

    var request = URLRequest(url: url)
    request.cachePolicy = .returnCacheDataElseLoad
    request.timeoutInterval = 60
    let task = URLSession.shared.downloadTask(with: request) { [weak self] tempLocation, response, error in
      guard error == nil,
            let tempLocation,
            let httpResponse = response as? HTTPURLResponse,
            (200...299).contains(httpResponse.statusCode)
      else {
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          self.spinner.stopAnimating()
          self.onPdfStatus(["status": "error", "pageCount": 0])
        }
        return
      }
      let etag = httpResponse.value(forHTTPHeaderField: "ETag")
      let lastModified = httpResponse.value(forHTTPHeaderField: "Last-Modified")

      // Move out of URLSession's ephemeral temp location immediately (it is deleted once this closure returns).
      let partURL = T3PdfDiskCache.shared.makePartFileURL()
      do {
        try FileManager.default.moveItem(at: tempLocation, to: partURL)
      } catch {
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          self.spinner.stopAnimating()
          self.onPdfStatus(["status": "error", "pageCount": 0])
        }
        return
      }

      Self.renderQueue.async { [weak self] in
        let rendered: (image: UIImage, pageCount: Int)? = autoreleasepool {
          guard let document = PDFDocument(url: partURL) else { return nil }
          return Self.renderFirstPage(document: document, maxPixelWidth: targetWidth)
        }
        guard let result = rendered else {
          try? FileManager.default.removeItem(at: partURL)
          DispatchQueue.main.async {
            guard let self, self.loadGeneration == generation else { return }
            self.spinner.stopAnimating()
            self.onPdfStatus(["status": "error", "pageCount": 0])
          }
          return
        }

        // Promote validated PDF atomically into shared disk cache so tapping opens in ~0 ms.
        if let diskCacheKey {
          do {
            _ = try T3PdfDiskCache.shared.promote(
              partFile: partURL,
              key: diskCacheKey,
              title: preferredTitle,
              etag: etag,
              lastModified: lastModified,
              pin: false
            )
          } catch {
            try? FileManager.default.removeItem(at: partURL)
          }
        } else {
          try? FileManager.default.removeItem(at: partURL)
        }

        Self.thumbnailCache.setObject(result.image, forKey: memoryKey)
        Self.pageCountCache.setObject(NSNumber(value: result.pageCount), forKey: memoryKey)
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          self.spinner.stopAnimating()
          self.imageView.image = result.image
          self.onPdfStatus(["status": "loaded", "pageCount": result.pageCount])
        }
      }
    }
    activeTask = task
    task.resume()
  }

  private func renderFromFileURL(
    _ fileURL: URL,
    memoryKey: NSString,
    targetWidth: CGFloat,
    generation: Int,
    pinnedCacheKey: String?,
    deleteAfterRender: Bool
  ) {
    Self.renderQueue.async { [weak self] in
      defer {
        if let pinnedCacheKey {
          T3PdfDiskCache.shared.unpin(key: pinnedCacheKey)
        }
        if deleteAfterRender {
          try? FileManager.default.removeItem(at: fileURL)
        }
      }
      let rendered: (image: UIImage, pageCount: Int)? = autoreleasepool {
        guard let document = PDFDocument(url: fileURL) else { return nil }
        return Self.renderFirstPage(document: document, maxPixelWidth: targetWidth)
      }
      guard let result = rendered else {
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          self.spinner.stopAnimating()
          self.onPdfStatus(["status": "error", "pageCount": 0])
        }
        return
      }
      Self.thumbnailCache.setObject(result.image, forKey: memoryKey)
      Self.pageCountCache.setObject(NSNumber(value: result.pageCount), forKey: memoryKey)
      DispatchQueue.main.async {
        guard let self, self.loadGeneration == generation else { return }
        self.spinner.stopAnimating()
        self.imageView.image = result.image
        self.onPdfStatus(["status": "loaded", "pageCount": result.pageCount])
      }
    }
  }

  private static func renderFirstPage(
    document: PDFDocument,
    maxPixelWidth: CGFloat
  ) -> (image: UIImage, pageCount: Int)? {
    guard document.pageCount > 0, let page = document.page(at: 0) else {
      return nil
    }
    let pageRect = page.bounds(for: .cropBox)
    guard pageRect.width > 0, pageRect.height > 0 else {
      return nil
    }
    let clampedWidth = min(max(maxPixelWidth, 320), 1200)
    let scale = clampedWidth / pageRect.width
    let targetSize = CGSize(
      width: round(pageRect.width * scale),
      height: round(pageRect.height * scale)
    )
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true
    let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
    let rendered = renderer.image { context in
      UIColor.white.setFill()
      context.fill(CGRect(origin: .zero, size: targetSize))
      let cgContext = context.cgContext
      cgContext.translateBy(x: 0, y: targetSize.height)
      cgContext.scaleBy(x: scale, y: -scale)
      cgContext.translateBy(x: -pageRect.minX, y: -pageRect.minY)
      page.draw(with: .cropBox, to: cgContext)
    }
    return (rendered, document.pageCount)
  }
}
