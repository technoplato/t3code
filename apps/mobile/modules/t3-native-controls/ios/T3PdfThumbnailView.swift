import ExpoModulesCore
import PDFKit
import UIKit

/// Renders page 1 of a local or remote PDF as a cached retina thumbnail off the main thread.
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
  private var activeTask: URLSessionDataTask?
  private var loadGeneration = 0

  var uri: String? {
    didSet {
      if oldValue != uri {
        reload()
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

    let cacheKey = rawUri as NSString
    if let cachedImage = Self.thumbnailCache.object(forKey: cacheKey) {
      imageView.image = cachedImage
      spinner.stopAnimating()
      let pages = Self.pageCountCache.object(forKey: cacheKey)?.intValue ?? 1
      onPdfStatus(["status": "loaded", "pageCount": pages])
      return
    }

    imageView.image = nil
    spinner.startAnimating()
    let targetWidth: CGFloat = max(bounds.width, 320) * max(traitCollection.displayScale, 2.0)

    if url.isFileURL {
      Self.renderQueue.async { [weak self] in
        guard let document = PDFDocument(url: url),
              let result = Self.renderFirstPage(document: document, maxPixelWidth: targetWidth)
        else {
          DispatchQueue.main.async {
            guard let self, self.loadGeneration == generation else { return }
            self.spinner.stopAnimating()
            self.onPdfStatus(["status": "error", "pageCount": 0])
          }
          return
        }
        Self.thumbnailCache.setObject(result.image, forKey: cacheKey)
        Self.pageCountCache.setObject(NSNumber(value: result.pageCount), forKey: cacheKey)
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          self.spinner.stopAnimating()
          self.imageView.image = result.image
          self.onPdfStatus(["status": "loaded", "pageCount": result.pageCount])
        }
      }
      return
    }

    var request = URLRequest(url: url)
    request.cachePolicy = .returnCacheDataElseLoad
    request.timeoutInterval = 20
    let task = URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
      guard error == nil,
            let data,
            !data.isEmpty,
            (response as? HTTPURLResponse).map({ (200...299).contains($0.statusCode) }) ?? true
      else {
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          self.spinner.stopAnimating()
          self.onPdfStatus(["status": "error", "pageCount": 0])
        }
        return
      }
      Self.renderQueue.async { [weak self] in
        guard let document = PDFDocument(data: data),
              let result = Self.renderFirstPage(document: document, maxPixelWidth: targetWidth)
        else {
          DispatchQueue.main.async {
            guard let self, self.loadGeneration == generation else { return }
            self.spinner.stopAnimating()
            self.onPdfStatus(["status": "error", "pageCount": 0])
          }
          return
        }
        Self.thumbnailCache.setObject(result.image, forKey: cacheKey)
        Self.pageCountCache.setObject(NSNumber(value: result.pageCount), forKey: cacheKey)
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
