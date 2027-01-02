internal import CryptoKit
internal import Foundation
internal import NitroModules
internal import NitroUIRenderer
internal import PDFKit
internal import UIKit

/// Bounded LRU disk cache under `Caches/t3-pdf-cache/` (150 MB / 40 PDFs) shared by `HybridPdfView`.
private final class T3NitroPdfDiskCache: @unchecked Sendable {
  static let shared = T3NitroPdfDiskCache()
  private static let maxBytes: Int64 = 150 * 1024 * 1024
  private static let maxEntries: Int = 40

  private struct Entry: Codable {
    let key: String
    let digest: String
    let fileName: String
    var sizeBytes: Int64
    var lastAccessedAtMs: Int64
    var etag: String?
    var lastModified: String?
  }

  private let queue = DispatchQueue(label: "com.t3code.nitro-pdf-cache")
  private let fm = FileManager.default
  private let dirURL: URL
  private let manifestURL: URL
  private var entries: [String: Entry] = [:]
  private var pinnedCounts: [String: Int] = [:]

  private init() {
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    self.dirURL = caches.appendingPathComponent("t3-pdf-cache", isDirectory: true)
    self.manifestURL = dirURL.appendingPathComponent("manifest.json", isDirectory: false)
    queue.sync {
      try? fm.createDirectory(at: dirURL, withIntermediateDirectories: true)
      loadManifestLocked()
      cleanupPartsLocked()
    }
  }

  static func isExternalUrlKey(_ key: String) -> Bool {
    key.hasPrefix("t3-pdf:url:")
  }

  private static func sha256Hex(_ key: String) -> String {
    SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  func makePartURL() -> URL {
    queue.sync {
      try? fm.createDirectory(at: dirURL, withIntermediateDirectories: true)
      return dirURL.appendingPathComponent("part-\(UUID().uuidString).part", isDirectory: false)
    }
  }

  func pin(key: String) -> URL? {
    guard !key.isEmpty else { return nil }
    return queue.sync {
      guard var entry = entries[key] else { return nil }
      let fileURL = dirURL.appendingPathComponent(entry.fileName, isDirectory: false)
      guard fm.isReadableFile(atPath: fileURL.path) else {
        entries.removeValue(forKey: key)
        saveManifestLocked()
        return nil
      }
      entry.lastAccessedAtMs = nowMs()
      entries[key] = entry
      pinnedCounts[key, default: 0] += 1
      saveManifestLocked()
      return fileURL
    }
  }

  func validators(forKey key: String) -> (etag: String?, lastModified: String?, fileURL: URL?) {
    guard !key.isEmpty else { return (nil, nil, nil) }
    return queue.sync {
      guard let entry = entries[key] else { return (nil, nil, nil) }
      let fileURL = dirURL.appendingPathComponent(entry.fileName, isDirectory: false)
      guard fm.isReadableFile(atPath: fileURL.path) else {
        entries.removeValue(forKey: key)
        saveManifestLocked()
        return (nil, nil, nil)
      }
      return (entry.etag, entry.lastModified, fileURL)
    }
  }

  func unpin(key: String) {
    guard !key.isEmpty else { return }
    queue.sync {
      guard let count = pinnedCounts[key] else { return }
      if count <= 1 {
        pinnedCounts.removeValue(forKey: key)
      } else {
        pinnedCounts[key] = count - 1
      }
      evictLocked()
      saveManifestLocked()
    }
  }

  func touchValidators(key: String, etag: String?, lastModified: String?) {
    guard !key.isEmpty else { return }
    queue.sync {
      guard var entry = entries[key] else { return }
      entry.lastAccessedAtMs = nowMs()
      if let etag, !etag.isEmpty { entry.etag = etag }
      if let lastModified, !lastModified.isEmpty { entry.lastModified = lastModified }
      entries[key] = entry
      saveManifestLocked()
    }
  }

  func remove(key: String) {
    guard !key.isEmpty else { return }
    queue.sync {
      guard let entry = entries.removeValue(forKey: key) else { return }
      if pinnedCounts[key, default: 0] == 0 {
        try? fm.removeItem(at: dirURL.appendingPathComponent(entry.fileName, isDirectory: false))
      }
      saveManifestLocked()
    }
  }

  func promote(
    partURL: URL,
    key: String,
    etag: String?,
    lastModified: String?,
    pin: Bool
  ) throws -> URL {
    try queue.sync {
      try fm.createDirectory(at: dirURL, withIntermediateDirectories: true)
      let digest = Self.sha256Hex(key)
      let fileName = "\(digest).pdf"
      let destination = dirURL.appendingPathComponent(fileName, isDirectory: false)
      if fm.fileExists(atPath: destination.path) {
        _ = try fm.replaceItemAt(destination, withItemAt: partURL)
      } else {
        try fm.moveItem(at: partURL, to: destination)
      }
      let sizeBytes = (try? fm.attributesOfItem(atPath: destination.path)[.size] as? NSNumber)?.int64Value ?? 0
      entries[key] = Entry(
        key: key,
        digest: digest,
        fileName: fileName,
        sizeBytes: sizeBytes,
        lastAccessedAtMs: nowMs(),
        etag: etag,
        lastModified: lastModified
      )
      if pin {
        pinnedCounts[key, default: 0] += 1
      }
      evictLocked(protectKey: key)
      saveManifestLocked()
      return destination
    }
  }

  private func nowMs() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1000.0)
  }

  private func loadManifestLocked() {
    guard let data = try? Data(contentsOf: manifestURL),
          let decoded = try? JSONDecoder().decode([String: Entry].self, from: data)
    else {
      entries = [:]
      return
    }
    var valid: [String: Entry] = [:]
    for (key, entry) in decoded {
      let url = dirURL.appendingPathComponent(entry.fileName, isDirectory: false)
      if fm.isReadableFile(atPath: url.path) {
        valid[key] = entry
      }
    }
    entries = valid
  }

  private func saveManifestLocked() {
    guard let data = try? JSONEncoder().encode(entries) else { return }
    try? data.write(to: manifestURL, options: .atomic)
  }

  private func cleanupPartsLocked() {
    guard let items = try? fm.contentsOfDirectory(at: dirURL, includingPropertiesForKeys: nil) else {
      return
    }
    for item in items where item.pathExtension == "part" {
      try? fm.removeItem(at: item)
    }
  }

  private func evictLocked(protectKey: String? = nil) {
    var totalBytes: Int64 = 0
    for entry in entries.values {
      totalBytes += max(0, entry.sizeBytes)
    }
    guard totalBytes > Self.maxBytes || entries.count > Self.maxEntries else { return }
    let candidates = entries.values
      .filter { $0.key != protectKey && pinnedCounts[$0.key, default: 0] == 0 }
      .sorted { lhs, rhs in
        if lhs.lastAccessedAtMs != rhs.lastAccessedAtMs {
          return lhs.lastAccessedAtMs < rhs.lastAccessedAtMs
        }
        return lhs.key < rhs.key
      }
    var count = entries.count
    for candidate in candidates {
      if totalBytes <= Self.maxBytes && count <= Self.maxEntries { break }
      entries.removeValue(forKey: candidate.key)
      try? fm.removeItem(at: dirURL.appendingPathComponent(candidate.fileName, isDirectory: false))
      totalBytes = max(0, totalBytes - max(0, candidate.sizeBytes))
      count -= 1
    }
  }
}

private final class NitroPdfDownloadRunner: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  private let lock = NSLock()
  private var session: URLSession?
  private var task: URLSessionDownloadTask?
  private var partURL: URL?
  private var fallbackURL: URL?
  private var cancelled = false
  private var finished = false
  private var lastEmitTime: TimeInterval = 0
  private var lastFraction: Double = -1
  private var onProgress: ((Int64, Int64) -> Void)?
  private var completion: ((Result<(fileURL: URL, etag: String?, lastModified: String?, notModified: Bool), Error>) -> Void)?

  func start(
    url: URL,
    partURL: URL,
    etag: String?,
    lastModified: String?,
    fallbackURL: URL?,
    onProgress: @escaping (Int64, Int64) -> Void,
    completion: @escaping (Result<(fileURL: URL, etag: String?, lastModified: String?, notModified: Bool), Error>) -> Void
  ) {
    lock.lock()
    self.partURL = partURL
    self.fallbackURL = fallbackURL
    self.onProgress = onProgress
    self.completion = completion

    var request = URLRequest(url: url)
    request.cachePolicy = .reloadIgnoringLocalCacheData
    if let etag, !etag.isEmpty { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
    if let lastModified, !lastModified.isEmpty {
      request.setValue(lastModified, forHTTPHeaderField: "If-Modified-Since")
    }

    let config = URLSessionConfiguration.default
    config.waitsForConnectivity = false
    let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    let task = session.downloadTask(with: request)
    self.session = session
    self.task = task
    let cancelNow = cancelled
    lock.unlock()

    if cancelNow {
      cancel()
      return
    }
    task.resume()
  }

  func cancel() {
    lock.lock()
    cancelled = true
    let activeTask = task
    let activeSession = session
    let part = partURL
    finished = true
    completion = nil
    onProgress = nil
    task = nil
    session = nil
    lock.unlock()

    activeTask?.cancel()
    activeSession?.invalidateAndCancel()
    if let part { try? FileManager.default.removeItem(at: part) }
  }

  private func finish(_ result: Result<(fileURL: URL, etag: String?, lastModified: String?, notModified: Bool), Error>) {
    lock.lock()
    guard !finished else {
      lock.unlock()
      return
    }
    finished = true
    let handler = completion
    let activeSession = session
    completion = nil
    onProgress = nil
    task = nil
    session = nil
    lock.unlock()

    activeSession?.finishTasksAndInvalidate()
    handler?(result)
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didWriteData bytesWritten: Int64,
    totalBytesWritten: Int64,
    totalBytesExpectedToWrite: Int64
  ) {
    lock.lock()
    guard !finished, !cancelled, let cb = onProgress else {
      lock.unlock()
      return
    }
    let now = ProcessInfo.processInfo.systemUptime
    let fraction = totalBytesExpectedToWrite > 0
      ? min(1.0, max(0.0, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)))
      : -1.0
    let isFirst = lastEmitTime == 0
    let isComplete = fraction >= 1.0
    let elapsed = (now - lastEmitTime) >= 0.08
    let step = fraction >= 0 && lastFraction >= 0 && abs(fraction - lastFraction) >= 0.01
    guard isFirst || isComplete || elapsed || step else {
      lock.unlock()
      return
    }
    lastEmitTime = now
    lastFraction = fraction
    lock.unlock()
    cb(totalBytesWritten, totalBytesExpectedToWrite)
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {
    lock.lock()
    if finished || cancelled {
      lock.unlock()
      return
    }
    let destination = partURL
    let fallback = fallbackURL
    lock.unlock()

    guard let http = downloadTask.response as? HTTPURLResponse else {
      finish(.failure(URLError(.badServerResponse)))
      return
    }
    if http.statusCode == 304, let fallback, FileManager.default.isReadableFile(atPath: fallback.path) {
      finish(.success((
        fileURL: fallback,
        etag: http.value(forHTTPHeaderField: "ETag"),
        lastModified: http.value(forHTTPHeaderField: "Last-Modified"),
        notModified: true
      )))
      return
    }
    guard (200..<300).contains(http.statusCode) else {
      finish(.failure(NSError(
        domain: "HybridPdfView",
        code: http.statusCode,
        userInfo: [NSLocalizedDescriptionKey: "HTTP \(http.statusCode)"]
      )))
      return
    }
    guard let destination else {
      finish(.failure(URLError(.cannotCreateFile)))
      return
    }
    do {
      try? FileManager.default.removeItem(at: destination)
      try FileManager.default.moveItem(at: location, to: destination)
      let size = (try? FileManager.default.attributesOfItem(atPath: destination.path)[.size] as? NSNumber)?.int64Value ?? 0
      if size > 0 {
        lock.lock()
        let cb = onProgress
        lock.unlock()
        cb?(size, size)
      }
      finish(.success((
        fileURL: destination,
        etag: http.value(forHTTPHeaderField: "ETag"),
        lastModified: http.value(forHTTPHeaderField: "Last-Modified"),
        notModified: false
      )))
    } catch {
      try? FileManager.default.removeItem(at: destination)
      finish(.failure(error))
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let alreadyFinished = finished
    let part = partURL
    let fallback = fallbackURL
    let wasCancelled = cancelled
    lock.unlock()

    if let error {
      if let part { try? FileManager.default.removeItem(at: part) }
      if wasCancelled { return }
      let nsError = error as NSError
      if nsError.code == NSURLErrorCancelled { return }
      if let fallback, FileManager.default.isReadableFile(atPath: fallback.path) {
        finish(.success((fileURL: fallback, etag: nil, lastModified: nil, notModified: true)))
        return
      }
      finish(.failure(error))
      return
    }

    // URLSession can finish without invoking didFinishDownloadingTo (e.g. HTTP 304/204).
    // Always settle so finishTasksAndInvalidate() breaks the session delegate retain cycle.
    guard !alreadyFinished else { return }
    if let part { try? FileManager.default.removeItem(at: part) }
    if let http = task.response as? HTTPURLResponse,
       http.statusCode == 304,
       let fallback,
       FileManager.default.isReadableFile(atPath: fallback.path) {
      finish(.success((
        fileURL: fallback,
        etag: http.value(forHTTPHeaderField: "ETag"),
        lastModified: http.value(forHTTPHeaderField: "Last-Modified"),
        notModified: true
      )))
      return
    }
    finish(.failure(URLError(.badServerResponse)))
  }
}

final class HybridPdfView: HybridPdfViewSpec {
  typealias AllowedChildrenType = Never

  let view = PdfHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var url: String = ""
  var title: String = "" {
    didSet { view.documentTitle = title }
  }
  var cacheKey: String = ""
  var password: String = ""
  var initialPage: Double = 1

  private var loadedURL = ""
  private var loadedCacheKey = ""
  private var appliedPassword = ""

  func afterUpdate() throws {
    view.documentTitle = title
    if view.consumeReleasedFlag() || url != loadedURL || cacheKey != loadedCacheKey {
      loadedURL = url
      loadedCacheKey = cacheKey
      appliedPassword = password
      view.load(urlString: url, cacheKey: cacheKey, password: password, initialPage: Int(initialPage))
    } else if password != appliedPassword {
      appliedPassword = password
      view.unlock(password: password, initialPage: Int(initialPage))
    }
  }

  func setOnProgress(listener: (any Callback<(Double, Double), Void>)?) throws {
    view.onProgress = listener
  }

  func setOnLoadEnd(listener: (any Callback<(Double), Void>)?) throws {
    view.onLoadEnd = listener
    if listener == nil {
      view.releaseIfClosed()
    }
  }

  func setOnPasswordRequired(listener: (any Callback<(Bool), Void>)?) throws {
    view.onPasswordRequired = listener
  }

  func setOnError(listener: (any Callback<(String), Void>)?) throws {
    view.onError = listener
  }

  func setOnLinkPress(listener: (any Callback<(String), Void>)?) throws {
    view.onLinkPress = listener
  }
}

final class PdfHostView: UIView, PDFViewDelegate, UIDragInteractionDelegate {
  private let pdfView = PDFView()
  private let dragHandle = UIVisualEffectView(effect: UIBlurEffect(style: .systemThinMaterial))
  private let dragHandleIcon = UIImageView()
  private var downloadRunner: NitroPdfDownloadRunner?
  private var pinnedCacheKey: String?
  private var ownedTempFileURL: URL?
  private var lockedDocument: PDFDocument?
  private var currentSourceURL: URL?
  private var loadGeneration: UInt64 = 0
  private var wasReleased = false

  var documentTitle = ""
  var onProgress: (any Callback<(Double, Double), Void>)?
  var onLoadEnd: (any Callback<(Double), Void>)?
  var onPasswordRequired: (any Callback<(Bool), Void>)?
  var onError: (any Callback<(String), Void>)?
  var onLinkPress: (any Callback<(String), Void>)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    pdfView.autoScales = true
    pdfView.displayMode = .singlePageContinuous
    pdfView.displayDirection = .vertical
    pdfView.backgroundColor = .clear
    pdfView.delegate = self
    addSubview(pdfView)

    // Dedicated floating drag pill so dragging out to Split View never fights PDFKit scroll or text selection.
    dragHandle.clipsToBounds = true
    dragHandle.layer.cornerRadius = 18
    dragHandle.layer.cornerCurve = .continuous
    dragHandle.layer.borderWidth = 0.5
    dragHandle.layer.borderColor = UIColor.separator.withAlphaComponent(0.35).cgColor
    dragHandle.isHidden = true
    dragHandle.isAccessibilityElement = true
    dragHandle.accessibilityTraits = .button
    dragHandle.accessibilityLabel = "Drag PDF"

    let symbolConfig = UIImage.SymbolConfiguration(pointSize: 15, weight: .medium)
    dragHandleIcon.image = UIImage(systemName: "doc.on.doc", withConfiguration: symbolConfig)
    dragHandleIcon.tintColor = .label
    dragHandleIcon.contentMode = .center
    dragHandle.contentView.addSubview(dragHandleIcon)

    let dragInteraction = UIDragInteraction(delegate: self)
    dragInteraction.isEnabled = true
    dragHandle.addInteraction(dragInteraction)
    addSubview(dragHandle)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    downloadRunner?.cancel()
    if let pinnedCacheKey {
      T3NitroPdfDiskCache.shared.unpin(key: pinnedCacheKey)
    }
    if let ownedTempFileURL {
      try? FileManager.default.removeItem(at: ownedTempFileURL)
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil && onLoadEnd == nil {
      releaseIfClosed()
    }
  }

  func consumeReleasedFlag() -> Bool {
    guard wasReleased else { return false }
    wasReleased = false
    return true
  }

  func releaseIfClosed() {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.onLoadEnd == nil, self.window == nil else { return }
      self.loadGeneration &+= 1
      self.wasReleased = true
      self.lockedDocument = nil
      self.currentSourceURL = nil
      self.pdfView.document = nil
      self.dragHandle.isHidden = true
      self.releasePreviousResources()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    pdfView.frame = bounds
    let handleSize: CGFloat = 36
    let topOffset = max(safeAreaInsets.top, 8) + 8
    let x = effectiveUserInterfaceLayoutDirection == .rightToLeft
      ? max(12, safeAreaInsets.left + 12)
      : bounds.width - max(12, safeAreaInsets.right + 12) - handleSize
    dragHandle.frame = CGRect(x: x, y: topOffset, width: handleSize, height: handleSize)
    dragHandleIcon.frame = dragHandle.contentView.bounds
  }

  private func releasePreviousResources() {
    downloadRunner?.cancel()
    downloadRunner = nil
    if let pinnedCacheKey {
      T3NitroPdfDiskCache.shared.unpin(key: pinnedCacheKey)
      self.pinnedCacheKey = nil
    }
    if let ownedTempFileURL {
      try? FileManager.default.removeItem(at: ownedTempFileURL)
      self.ownedTempFileURL = nil
    }
  }

  func load(urlString: String, cacheKey: String, password: String, initialPage: Int) {
    releasePreviousResources()
    lockedDocument = nil
    currentSourceURL = nil
    pdfView.document = nil
    dragHandle.isHidden = true
    loadGeneration &+= 1
    let generation = loadGeneration

    guard !urlString.isEmpty, let url = parseT3MediaDragURL(urlString) ?? URL(string: urlString) else { return }
    currentSourceURL = url
    let normalizedKey = cacheKey.trimmingCharacters(in: .whitespacesAndNewlines)

    if url.isFileURL {
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        let document = PDFDocument(url: url)
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          guard let document else {
            self.onError?.callAndForget("Could not read PDF file.")
            return
          }
          self.openDocument(document, password: password, initialPage: initialPage)
        }
      }
      return
    }

    // Fast path: reusable environment PDF already cached in T3NitroPdfDiskCache (~0 ms).
    if !normalizedKey.isEmpty, !T3NitroPdfDiskCache.isExternalUrlKey(normalizedKey),
       let cachedURL = T3NitroPdfDiskCache.shared.pin(key: normalizedKey) {
      pinnedCacheKey = normalizedKey
      currentSourceURL = cachedURL
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        let document = PDFDocument(url: cachedURL)
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          guard let document else {
            self.releasePreviousResources()
            T3NitroPdfDiskCache.shared.remove(key: normalizedKey)
            self.onError?.callAndForget("The PDF could not be opened. It may be damaged.")
            return
          }
          self.openDocument(document, password: password, initialPage: initialPage)
        }
      }
      return
    }

    let validators: (etag: String?, lastModified: String?, fileURL: URL?) =
      if !normalizedKey.isEmpty, T3NitroPdfDiskCache.isExternalUrlKey(normalizedKey) {
        T3NitroPdfDiskCache.shared.validators(forKey: normalizedKey)
      } else {
        (nil, nil, nil)
      }

    let partURL = !normalizedKey.isEmpty
      ? T3NitroPdfDiskCache.shared.makePartURL()
      : FileManager.default.temporaryDirectory.appendingPathComponent("t3-nitro-pdf-\(UUID().uuidString).part")

    let runner = NitroPdfDownloadRunner()
    downloadRunner = runner
    runner.start(
      url: url,
      partURL: partURL,
      etag: validators.etag,
      lastModified: validators.lastModified,
      fallbackURL: validators.fileURL,
      onProgress: { [weak self] bytesWritten, totalBytes in
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          self.onProgress?.callAndForget(Double(bytesWritten), Double(totalBytes))
        }
      },
      completion: { [weak self] result in
        DispatchQueue.global(qos: .userInitiated).async {
          switch result {
          case .failure(let error):
            DispatchQueue.main.async {
              guard let self, self.loadGeneration == generation else { return }
              self.downloadRunner = nil
              self.onError?.callAndForget(error.localizedDescription)
            }
          case .success(let downloaded):
            let finalURL: URL
            var newPinnedKey: String?
            var newTempFile: URL?
            let document: PDFDocument?
            if downloaded.notModified, !normalizedKey.isEmpty {
              T3NitroPdfDiskCache.shared.touchValidators(
                key: normalizedKey,
                etag: downloaded.etag,
                lastModified: downloaded.lastModified
              )
              if let pinnedURL = T3NitroPdfDiskCache.shared.pin(key: normalizedKey) {
                finalURL = pinnedURL
                newPinnedKey = normalizedKey
              } else {
                finalURL = downloaded.fileURL
              }
              document = PDFDocument(url: finalURL)
              if document == nil {
                if let newPinnedKey {
                  T3NitroPdfDiskCache.shared.unpin(key: newPinnedKey)
                }
                T3NitroPdfDiskCache.shared.remove(key: normalizedKey)
                DispatchQueue.main.async {
                  guard let self, self.loadGeneration == generation else { return }
                  self.downloadRunner = nil
                  self.onError?.callAndForget("The PDF could not be opened. It may be damaged.")
                }
                return
              }
            } else if !normalizedKey.isEmpty {
              // Validate PDF bytes BEFORE promoting into disk cache so HTML/error pages never poison cache.
              let validated = autoreleasepool { PDFDocument(url: downloaded.fileURL) != nil }
              guard validated else {
                try? FileManager.default.removeItem(at: downloaded.fileURL)
                DispatchQueue.main.async {
                  guard let self, self.loadGeneration == generation else { return }
                  self.downloadRunner = nil
                  self.onError?.callAndForget("The PDF could not be opened. It may be damaged.")
                }
                return
              }
              do {
                finalURL = try T3NitroPdfDiskCache.shared.promote(
                  partURL: downloaded.fileURL,
                  key: normalizedKey,
                  etag: downloaded.etag,
                  lastModified: downloaded.lastModified,
                  pin: true
                )
                newPinnedKey = normalizedKey
              } catch {
                try? FileManager.default.removeItem(at: downloaded.fileURL)
                DispatchQueue.main.async {
                  guard let self, self.loadGeneration == generation else { return }
                  self.downloadRunner = nil
                  self.onError?.callAndForget(error.localizedDescription)
                }
                return
              }
              document = PDFDocument(url: finalURL)
            } else {
              finalURL = downloaded.fileURL
              newTempFile = downloaded.fileURL
              document = PDFDocument(url: finalURL)
            }

            DispatchQueue.main.async {
              guard let self, self.loadGeneration == generation else {
                if let newPinnedKey { T3NitroPdfDiskCache.shared.unpin(key: newPinnedKey) }
                if let newTempFile { try? FileManager.default.removeItem(at: newTempFile) }
                return
              }
              self.downloadRunner = nil
              self.pinnedCacheKey = newPinnedKey
              self.ownedTempFileURL = newTempFile
              self.currentSourceURL = finalURL
              guard let document else {
                if let newPinnedKey {
                  self.releasePreviousResources()
                  T3NitroPdfDiskCache.shared.remove(key: newPinnedKey)
                }
                self.onError?.callAndForget("The PDF could not be opened. It may be damaged.")
                return
              }
              self.openDocument(document, password: password, initialPage: initialPage)
            }
          }
        }
      }
    )
  }

  func unlock(password: String, initialPage: Int) {
    guard let document = lockedDocument else { return }
    guard !password.isEmpty else {
      onPasswordRequired?.callAndForget(false)
      return
    }
    if document.unlock(withPassword: password) {
      lockedDocument = nil
      present(document: document, initialPage: initialPage)
    } else {
      onPasswordRequired?.callAndForget(true)
    }
  }

  private func openDocument(_ document: PDFDocument, password: String, initialPage: Int) {
    if document.isLocked {
      if !password.isEmpty && document.unlock(withPassword: password) {
        present(document: document, initialPage: initialPage)
      } else {
        lockedDocument = document
        onPasswordRequired?.callAndForget(!password.isEmpty)
      }
      return
    }
    present(document: document, initialPage: initialPage)
  }

  private func present(document: PDFDocument, initialPage: Int) {
    pdfView.document = document
    pdfView.autoScales = true
    dragHandle.isHidden = currentSourceURL == nil
    let count = document.pageCount
    if count > 0 {
      let targetIndex = max(0, min(count - 1, initialPage - 1))
      if let page = document.page(at: targetIndex) {
        pdfView.go(to: page)
      }
    }
    onLoadEnd?.callAndForget(Double(count))
  }

  func pdfViewWillClick(onLink sender: PDFView, with url: URL) {
    if let onLinkPress {
      onLinkPress.callAndForget(url.absoluteString)
      return
    }
    if let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) {
      UIApplication.shared.open(url)
    }
  }

  // MARK: UIDragInteractionDelegate

  func dragInteraction(
    _ interaction: UIDragInteraction,
    itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    guard pdfView.document != nil, let url = currentSourceURL else { return [] }
    let trimmedTitle = documentTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    let fileName = trimmedTitle.isEmpty ? "Document.pdf" : trimmedTitle
    return [
      T3MediaDragItemProvider.makeDragItem(
        url: url,
        fileName: fileName,
        mimeType: "application/pdf"
      ),
    ]
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    previewForLifting item: UIDragItem,
    session: any UIDragSession
  ) -> UITargetedDragPreview? {
    guard dragHandle.window != nil, !dragHandle.bounds.isEmpty else { return nil }
    let parameters = UIDragPreviewParameters()
    parameters.backgroundColor = .clear
    parameters.visiblePath = UIBezierPath(roundedRect: dragHandle.bounds, cornerRadius: 18)
    return UITargetedDragPreview(view: dragHandle, parameters: parameters)
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    sessionAllowsMoveOperation session: any UIDragSession
  ) -> Bool {
    false
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    sessionIsRestrictedToDraggingApplication session: any UIDragSession
  ) -> Bool {
    false
  }
}
