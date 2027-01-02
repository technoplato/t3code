import ImageIO
import QuickLook
import UIKit
import UniformTypeIdentifiers

private final class FilePreviewItem: NSObject, QLPreviewItem {
  var previewItemURL: URL?
  var previewItemTitle: String?
}

private final class FilePreviewController: QLPreviewController {
  var onAppear: (() -> Void)?
  var onDismiss: (() -> Void)?

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    onAppear?()
  }

  // Quick Look's own didDismiss callback can lag well behind the screen being tappable again,
  // so a tap on the thumbnail in that gap would land while JS still thinks the viewer is open.
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed { onDismiss?() }
  }
}

/// Result of preparing a file for native presentation or WebView display.
struct T3PreparedFile: Sendable {
  let fileURL: URL
  let cacheKey: String?
  let isCached: Bool
}

/// Throttled URLSession download runner emitting determinate/indeterminate progress
/// and supporting true task cancellation plus conditional ETag/304 revalidation.
final class T3FileDownloadRunner: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  private let lock = NSLock()
  private var session: URLSession?
  private var task: URLSessionDownloadTask?
  private var partFileURL: URL?
  private var cachedFallbackURL: URL?
  private var webLink: Bool = false
  private var cancelled = false
  private var finished = false
  private var lastEmitTime: TimeInterval = 0
  private var lastFraction: Double = -1
  private var onProgress: ((Int64, Int64) -> Void)?
  private var completion: ((Result<(fileURL: URL, mimeType: String?, etag: String?, lastModified: String?, notModified: Bool), Error>) -> Void)?

  func start(
    url: URL,
    destinationPartURL: URL,
    webLink: Bool,
    etag: String?,
    lastModified: String?,
    cachedFallbackURL: URL?,
    onProgress: @escaping (Int64, Int64) -> Void,
    completion: @escaping (Result<(fileURL: URL, mimeType: String?, etag: String?, lastModified: String?, notModified: Bool), Error>) -> Void
  ) {
    lock.lock()
    self.partFileURL = destinationPartURL
    self.cachedFallbackURL = cachedFallbackURL
    self.webLink = webLink
    self.onProgress = onProgress
    self.completion = completion

    var request = URLRequest(url: url)
    request.cachePolicy = .reloadIgnoringLocalCacheData
    if let etag, !etag.isEmpty {
      request.setValue(etag, forHTTPHeaderField: "If-None-Match")
    }
    if let lastModified, !lastModified.isEmpty {
      request.setValue(lastModified, forHTTPHeaderField: "If-Modified-Since")
    }

    let config = URLSessionConfiguration.default
    config.waitsForConnectivity = false
    let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    let task = session.downloadTask(with: request)
    self.session = session
    self.task = task
    let shouldCancelImmediately = cancelled
    lock.unlock()

    if shouldCancelImmediately {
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
    let part = partFileURL
    let handler = finished ? nil : completion
    finished = true
    completion = nil
    onProgress = nil
    task = nil
    session = nil
    lock.unlock()

    activeTask?.cancel()
    activeSession?.invalidateAndCancel()
    if let part {
      try? FileManager.default.removeItem(at: part)
    }
    handler?(.failure(URLError(.cancelled)))
  }

  private func finishWith(_ result: Result<(fileURL: URL, mimeType: String?, etag: String?, lastModified: String?, notModified: Bool), Error>) {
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
    guard !finished, !cancelled, let callback = onProgress else {
      lock.unlock()
      return
    }
    let now = ProcessInfo.processInfo.systemUptime
    let fraction = totalBytesExpectedToWrite > 0
      ? min(1.0, max(0.0, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)))
      : -1.0
    let isFirst = lastEmitTime == 0
    let isComplete = fraction >= 1.0
    let intervalElapsed = (now - lastEmitTime) >= 0.08
    let stepReached = fraction >= 0 && lastFraction >= 0 && abs(fraction - lastFraction) >= 0.01
    guard isFirst || isComplete || intervalElapsed || stepReached else {
      lock.unlock()
      return
    }
    lastEmitTime = now
    lastFraction = fraction
    lock.unlock()

    callback(totalBytesWritten, totalBytesExpectedToWrite)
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
    let destination = partFileURL
    let fallback = cachedFallbackURL
    let isWebLink = webLink
    lock.unlock()

    guard let response = downloadTask.response as? HTTPURLResponse else {
      finishWith(.failure(URLError(.badServerResponse)))
      return
    }

    if response.statusCode == 304, let fallback, FileManager.default.isReadableFile(atPath: fallback.path) {
      finishWith(.success((
        fileURL: fallback,
        mimeType: "application/pdf",
        etag: response.value(forHTTPHeaderField: "ETag"),
        lastModified: response.value(forHTTPHeaderField: "Last-Modified"),
        notModified: true
      )))
      return
    }

    guard (200..<300).contains(response.statusCode) else {
      let error = isWebLink
        ? T3NativeFilePresentation.webLinkMismatch
        : URLError(.badServerResponse)
      finishWith(.failure(error))
      return
    }

    guard let destination else {
      finishWith(.failure(URLError(.cannotCreateFile)))
      return
    }

    do {
      try? FileManager.default.removeItem(at: destination)
      try FileManager.default.moveItem(at: location, to: destination)
      let totalSize = (try? FileManager.default.attributesOfItem(atPath: destination.path)[.size] as? NSNumber)?.int64Value ?? 0
      if totalSize > 0 {
        lock.lock()
        let cb = onProgress
        lock.unlock()
        cb?(totalSize, totalSize)
      }
      finishWith(.success((
        fileURL: destination,
        mimeType: response.mimeType,
        etag: response.value(forHTTPHeaderField: "ETag"),
        lastModified: response.value(forHTTPHeaderField: "Last-Modified"),
        notModified: false
      )))
    } catch {
      try? FileManager.default.removeItem(at: destination)
      finishWith(.failure(error))
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let alreadyFinished = finished
    let part = partFileURL
    let fallback = cachedFallbackURL
    let wasCancelled = cancelled
    lock.unlock()

    if let error {
      if let part {
        try? FileManager.default.removeItem(at: part)
      }
      if wasCancelled {
        finishWith(.failure(URLError(.cancelled)))
        return
      }
      // If offline while revalidating an external cached PDF, serve the cached copy rather than failing.
      let nsError = error as NSError
      if nsError.code != NSURLErrorCancelled,
         let fallback,
         FileManager.default.isReadableFile(atPath: fallback.path) {
        finishWith(.success((
          fileURL: fallback,
          mimeType: "application/pdf",
          etag: nil,
          lastModified: nil,
          notModified: true
        )))
        return
      }
      finishWith(.failure(error))
      return
    }

    // URLSession may complete without calling didFinishDownloadingTo (e.g. HTTP 304/204);
    // always finish so finishTasksAndInvalidate() runs and callers never hang.
    guard !alreadyFinished else { return }
    if let part {
      try? FileManager.default.removeItem(at: part)
    }
    if let response = task.response as? HTTPURLResponse,
       response.statusCode == 304,
       let fallback,
       FileManager.default.isReadableFile(atPath: fallback.path) {
      finishWith(.success((
        fileURL: fallback,
        mimeType: "application/pdf",
        etag: response.value(forHTTPHeaderField: "ETag"),
        lastModified: response.value(forHTTPHeaderField: "Last-Modified"),
        notModified: true
      )))
      return
    }
    finishWith(.failure(URLError(.badServerResponse)))
  }
}

/// Manages active cancellable file downloads shared by `FilePreviewModal` and `PdfPreview`.
final class T3FileDownloadManager: @unchecked Sendable {
  private let lock = NSLock()
  private var activeRunners: [String: T3FileDownloadRunner] = [:]

  func cancel(identifier: String) {
    lock.lock()
    let runner = activeRunners.removeValue(forKey: identifier)
    lock.unlock()
    runner?.cancel()
  }

  func cancelAll() {
    lock.lock()
    let runners = Array(activeRunners.values)
    activeRunners.removeAll()
    lock.unlock()
    for runner in runners {
      runner.cancel()
    }
  }

  func download(
    url: URL,
    title: String,
    identifier: String,
    webLink: Bool,
    cacheKey: String?,
    onProgress: @escaping (String, Int64, Int64) -> Void,
    completion: @escaping (Result<T3PreparedFile, Error>) -> Void
  ) {
    // Cancel any stale download with the same identifier first.
    cancel(identifier: identifier)

    // Fast path: reusable environment PDF already on disk in T3PdfDiskCache (~0 ms), pinned for caller.
    if let cacheKey, !cacheKey.isEmpty, !T3PdfDiskCache.isExternalUrlKey(cacheKey),
       let cachedURL = T3PdfDiskCache.shared.pin(key: cacheKey) {
      onProgress("ready", 0, 0)
      completion(.success(T3PreparedFile(fileURL: cachedURL, cacheKey: cacheKey, isCached: true)))
      return
    }

    // Local file:// URL (already in T3PdfDiskCache or local draft attachment).
    if url.isFileURL {
      if T3PdfDiskCache.shared.containsURL(url), FileManager.default.isReadableFile(atPath: url.path) {
        let pinnedKey: String? =
          if let cacheKey, !cacheKey.isEmpty, T3PdfDiskCache.shared.pin(key: cacheKey) != nil {
            cacheKey
          } else {
            nil
          }
        onProgress("ready", 0, 0)
        completion(.success(T3PreparedFile(fileURL: url, cacheKey: pinnedKey, isCached: pinnedKey != nil)))
        return
      }
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let prepared = try T3NativeFilePresentation.prepareLocalOrDataFile(
            url: url,
            title: title,
            webLink: webLink,
            cacheKey: cacheKey,
            pinInCache: true
          )
          onProgress("ready", 0, 0)
          completion(.success(prepared))
        } catch {
          completion(.failure(error))
        }
      }
      return
    }

    if url.scheme?.lowercased() == "data" {
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let prepared = try T3NativeFilePresentation.prepareLocalOrDataFile(
            url: url,
            title: title,
            webLink: webLink,
            cacheKey: cacheKey,
            pinInCache: true
          )
          onProgress("ready", 0, 0)
          completion(.success(prepared))
        } catch {
          completion(.failure(error))
        }
      }
      return
    }

    guard ["https", "http"].contains(url.scheme?.lowercased() ?? "") else {
      completion(.failure(URLError(.unsupportedURL)))
      return
    }

    let validators: (etag: String?, lastModified: String?, fileURL: URL?) =
      if let cacheKey, T3PdfDiskCache.isExternalUrlKey(cacheKey) {
        T3PdfDiskCache.shared.validators(forKey: cacheKey)
      } else {
        (nil, nil, nil)
      }

    let partURL: URL
    if let cacheKey, !cacheKey.isEmpty {
      partURL = T3PdfDiskCache.shared.makePartFileURL()
    } else {
      let tempDir = FileManager.default.temporaryDirectory
        .appendingPathComponent("t3-preview-\(UUID().uuidString)")
      try? FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
      partURL = tempDir.appendingPathComponent("original.part")
    }

    let runner = T3FileDownloadRunner()
    lock.lock()
    activeRunners[identifier] = runner
    lock.unlock()

    onProgress("downloading", 0, -1)
    runner.start(
      url: url,
      destinationPartURL: partURL,
      webLink: webLink,
      etag: validators.etag,
      lastModified: validators.lastModified,
      cachedFallbackURL: validators.fileURL,
      onProgress: { bytesWritten, totalBytes in
        onProgress("downloading", bytesWritten, totalBytes)
      },
      completion: { [weak self] result in
        self?.lock.lock()
        if self?.activeRunners[identifier] === runner {
          self?.activeRunners.removeValue(forKey: identifier)
        }
        self?.lock.unlock()

        switch result {
        case .failure(let error):
          if cacheKey == nil || cacheKey?.isEmpty == true {
            try? FileManager.default.removeItem(at: partURL.deletingLastPathComponent())
          }
          completion(.failure(error))
        case .success(let downloaded):
          if downloaded.notModified, let cacheKey {
            T3PdfDiskCache.shared.touchValidators(
              key: cacheKey,
              etag: downloaded.etag,
              lastModified: downloaded.lastModified
            )
            let pinnedURL = T3PdfDiskCache.shared.pin(key: cacheKey)
            onProgress("ready", 0, 0)
            completion(.success(T3PreparedFile(
              fileURL: pinnedURL ?? downloaded.fileURL,
              cacheKey: pinnedURL != nil ? cacheKey : nil,
              isCached: pinnedURL != nil
            )))
            return
          }
          DispatchQueue.global(qos: .userInitiated).async {
            do {
              let prepared = try T3NativeFilePresentation.finalizeDownloadedFile(
                downloadedPartURL: downloaded.fileURL,
                mimeType: downloaded.mimeType,
                title: title,
                webLink: webLink,
                cacheKey: cacheKey,
                etag: downloaded.etag,
                lastModified: downloaded.lastModified,
                pinInCache: true
              )
              onProgress("ready", 0, 0)
              completion(.success(prepared))
            } catch {
              try? FileManager.default.removeItem(at: downloaded.fileURL)
              if cacheKey == nil || cacheKey?.isEmpty == true {
                try? FileManager.default.removeItem(at: downloaded.fileURL.deletingLastPathComponent())
              }
              completion(.failure(error))
            }
          }
        }
      }
    )
  }
}

/// A load faster than this zooms straight from the thumbnail without a spinner.
private let spinnerDelayNanoseconds: UInt64 = 250_000_000

/// Quick Look for PDFs and documents; images open in T3NativeImageViewer.
final class T3NativeFilePresentation: NSObject, QLPreviewControllerDataSource,
  QLPreviewControllerDelegate, UIAdaptivePresentationControllerDelegate {
  let identifier: String
  private var controller: FilePreviewController?
  private let completion: (Error?) -> Void
  private let onFinish: () -> Void
  private let onProgress: ((String, Int64, Int64) -> Void)?
  private weak var sources: T3PresentationSources?
  private let sourceIdentifier: String
  private var file: URL?
  private var pinnedCacheKey: String?
  private var ownsTemporaryDirectory = false
  private var item: FilePreviewItem?
  private var activeRunner: T3FileDownloadRunner?
  private var spinnerDelay: Task<Void, Never>?
  private var spinner: UIView?
  private var openError: Error?
  private var dismissRequested = false
  private var finished = false
  private var presenterRetryAttempts = 0
  private static let maxPresenterRetryAttempts = 35

  init(
    identifier: String,
    sources: T3PresentationSources,
    sourceIdentifier: String,
    onProgress: ((String, Int64, Int64) -> Void)? = nil,
    onFinish: @escaping () -> Void,
    completion: @escaping (Error?) -> Void
  ) {
    self.identifier = identifier
    self.sources = sources
    self.sourceIdentifier = sourceIdentifier
    self.onProgress = onProgress
    self.onFinish = onFinish
    self.completion = completion
    super.init()
  }

  /// Presents a cached/local file immediately (~0 ms) or streams download with progress before presenting.
  func present(
    url: URL,
    title: String,
    webLink: Bool,
    cacheKey: String?,
    presenterProvider: @escaping () -> UIViewController?
  ) {
    presenterRetryAttempts = 0

    // 1. Instant ~0 ms path when the PDF is already cached in T3PdfDiskCache (and not external).
    if let cacheKey, !cacheKey.isEmpty, !T3PdfDiskCache.isExternalUrlKey(cacheKey),
       let pinnedURL = T3PdfDiskCache.shared.pin(key: cacheKey) {
      self.pinnedCacheKey = cacheKey
      self.ownsTemporaryDirectory = false
      onProgress?("ready", 0, 0)
      settle(.success(T3PreparedFile(fileURL: pinnedURL, cacheKey: cacheKey, isCached: true)),
             title: title, presenterProvider: presenterProvider)
      return
    }

    // 2. Instant ~0 ms path when JS passes a file URL already inside T3PdfDiskCache (from downloadFile).
    if url.isFileURL, T3PdfDiskCache.shared.containsURL(url),
       FileManager.default.isReadableFile(atPath: url.path) {
      if let cacheKey, !cacheKey.isEmpty, T3PdfDiskCache.shared.pin(key: cacheKey) != nil {
        self.pinnedCacheKey = cacheKey
      }
      self.ownsTemporaryDirectory = false
      onProgress?("ready", 0, 0)
      settle(.success(T3PreparedFile(fileURL: url, cacheKey: self.pinnedCacheKey, isCached: true)),
             title: title, presenterProvider: presenterProvider)
      return
    }

    // 3. Instant ~0 ms ownership handoff for an already-prepared `t3-preview-*` temp file from `downloadFile`.
    if url.isFileURL, Self.isPreparedTempFileURL(url),
       FileManager.default.isReadableFile(atPath: url.path) {
      self.ownsTemporaryDirectory = true
      onProgress?("ready", 0, 0)
      settle(.success(T3PreparedFile(fileURL: url, cacheKey: nil, isCached: false)),
             title: title, presenterProvider: presenterProvider)
      return
    }

    // 4. Fallback: direct download with progress events and thumbnail spinner.
    spinnerDelay = Task { @MainActor [self] in
      try? await Task.sleep(nanoseconds: spinnerDelayNanoseconds)
      guard !Task.isCancelled else { return }
      showSpinner()
    }

    if url.isFileURL || url.scheme?.lowercased() == "data" {
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        let result: Result<T3PreparedFile, Error>
        do {
          result = .success(try Self.prepareLocalOrDataFile(
            url: url,
            title: title,
            webLink: webLink,
            cacheKey: cacheKey
          ))
        } catch {
          result = .failure(error)
        }
        DispatchQueue.main.async {
          guard let self else { return }
          self.settlePrepared(result, title: title, presenterProvider: presenterProvider)
        }
      }
      return
    }

    guard ["https", "http"].contains(url.scheme?.lowercased() ?? "") else {
      settle(.failure(URLError(.unsupportedURL)), title: title, presenterProvider: presenterProvider)
      return
    }

    let validators: (etag: String?, lastModified: String?, fileURL: URL?) =
      if let cacheKey, T3PdfDiskCache.isExternalUrlKey(cacheKey) {
        T3PdfDiskCache.shared.validators(forKey: cacheKey)
      } else {
        (nil, nil, nil)
      }

    let partURL: URL
    if let cacheKey, !cacheKey.isEmpty {
      partURL = T3PdfDiskCache.shared.makePartFileURL()
    } else {
      let tempDir = FileManager.default.temporaryDirectory
        .appendingPathComponent("t3-preview-\(UUID().uuidString)")
      try? FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
      partURL = tempDir.appendingPathComponent("original.part")
    }

    let runner = T3FileDownloadRunner()
    activeRunner = runner
    onProgress?("downloading", 0, -1)
    runner.start(
      url: url,
      destinationPartURL: partURL,
      webLink: webLink,
      etag: validators.etag,
      lastModified: validators.lastModified,
      cachedFallbackURL: validators.fileURL,
      onProgress: { [weak self] bytesWritten, totalBytes in
        self?.onProgress?("downloading", bytesWritten, totalBytes)
      },
      completion: { [weak self] downloadResult in
        DispatchQueue.global(qos: .userInitiated).async {
          let preparedResult: Result<T3PreparedFile, Error>
          switch downloadResult {
          case .failure(let error):
            if cacheKey == nil || cacheKey?.isEmpty == true {
              try? FileManager.default.removeItem(at: partURL.deletingLastPathComponent())
            }
            preparedResult = .failure(error)
          case .success(let downloaded):
            if downloaded.notModified, let cacheKey {
              T3PdfDiskCache.shared.touchValidators(
                key: cacheKey,
                etag: downloaded.etag,
                lastModified: downloaded.lastModified
              )
              preparedResult = .success(T3PreparedFile(
                fileURL: downloaded.fileURL,
                cacheKey: cacheKey,
                isCached: true
              ))
            } else {
              do {
                let prepared = try Self.finalizeDownloadedFile(
                  downloadedPartURL: downloaded.fileURL,
                  mimeType: downloaded.mimeType,
                  title: title,
                  webLink: webLink,
                  cacheKey: cacheKey,
                  etag: downloaded.etag,
                  lastModified: downloaded.lastModified
                )
                preparedResult = .success(prepared)
              } catch {
                try? FileManager.default.removeItem(at: downloaded.fileURL)
                if cacheKey == nil || cacheKey?.isEmpty == true {
                  try? FileManager.default.removeItem(at: downloaded.fileURL.deletingLastPathComponent())
                }
                preparedResult = .failure(error)
              }
            }
          }
          DispatchQueue.main.async {
            guard let self else { return }
            self.activeRunner = nil
            self.settlePrepared(preparedResult, title: title, presenterProvider: presenterProvider)
          }
        }
      }
    )
  }

  private func settlePrepared(
    _ result: Result<T3PreparedFile, Error>,
    title: String,
    presenterProvider: @escaping () -> UIViewController?
  ) {
    if case .success(let prepared) = result {
      if prepared.isCached, let key = prepared.cacheKey, !key.isEmpty,
         T3PdfDiskCache.shared.pin(key: key) != nil {
        self.pinnedCacheKey = key
        self.ownsTemporaryDirectory = false
      } else {
        self.ownsTemporaryDirectory = !T3PdfDiskCache.shared.containsURL(prepared.fileURL)
      }
      onProgress?("ready", 0, 0)
    }
    settle(result, title: title, presenterProvider: presenterProvider)
  }

  private func settle(
    _ result: Result<T3PreparedFile, Error>,
    title: String,
    presenterProvider: @escaping () -> UIViewController?
  ) {
    guard !finished, controller == nil, !dismissRequested else {
      if case .success(let prepared) = result {
        cleanupUnused(prepared)
      }
      return
    }
    switch result {
    case .success(let prepared):
      let file = prepared.fileURL
      // Quick Look knows which formats it renders; refuse before presenting so the caller
      // can fall back instead of showing an "unsupported format" page.
      guard QLPreviewController.canPreview(file as NSURL) else {
        cleanupUnused(prepared)
        openError = NSError(
          domain: "T3NativePresentation",
          code: 3,
          userInfo: [NSLocalizedDescriptionKey: "This file type cannot be previewed on this device."]
        )
        finish()
        return
      }
      self.file = file
      show(file: file, title: title, presenterProvider: presenterProvider)
    case .failure(let error):
      openError = error
      finish()
    }
  }

  private func cleanupUnused(_ prepared: T3PreparedFile) {
    if let pinnedKey = pinnedCacheKey {
      T3PdfDiskCache.shared.unpin(key: pinnedKey)
      pinnedCacheKey = nil
    }
    if !prepared.isCached && !T3PdfDiskCache.shared.containsURL(prepared.fileURL) {
      Self.removeTemporaryDirectory(for: prepared.fileURL)
    }
  }

  private func show(file: URL, title: String, presenterProvider: @escaping () -> UIViewController?) {
    guard !finished, !dismissRequested, controller == nil else { return }
    cancelLoading()

    guard let rawPresenter = presenterProvider() else {
      if presenterRetryAttempts < Self.maxPresenterRetryAttempts {
        presenterRetryAttempts += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [weak self] in
          self?.show(file: file, title: title, presenterProvider: presenterProvider)
        }
        return
      }
      openError = URLError(.cannotLoadFromNetwork)
      finish()
      return
    }

    // Walk up past any dismissing modal (e.g. RN's PDF loading <Modal>) to find the true presenter.
    var candidate = rawPresenter
    while candidate.isBeingDismissed, let parent = candidate.presentingViewController {
      candidate = parent
    }

    let blockingChild = candidate.presentedViewController
    let transitionBusy =
      candidate.isBeingDismissed ||
      candidate.isBeingPresented ||
      blockingChild != nil

    if transitionBusy {
      if presenterRetryAttempts >= Self.maxPresenterRetryAttempts {
        openError = URLError(.cannotLoadFromNetwork)
        finish()
        return
      }
      presenterRetryAttempts += 1
      let coordinator = blockingChild?.transitionCoordinator ?? candidate.transitionCoordinator
      if let coordinator {
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
          DispatchQueue.main.async {
            self?.show(file: file, title: title, presenterProvider: presenterProvider)
          }
        }
      } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [weak self] in
          self?.show(file: file, title: title, presenterProvider: presenterProvider)
        }
      }
      return
    }

    let item = FilePreviewItem()
    item.previewItemURL = file
    item.previewItemTitle = title
    self.item = item
    let preview = FilePreviewController()
    preview.delegate = self
    preview.dataSource = self
    preview.onAppear = { [weak self] in self?.resumePendingDismissal() }
    preview.onDismiss = { [weak self] in self?.finish() }
    controller = preview
    candidate.present(preview, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      self?.resumePendingDismissal()
    }
    preview.presentationController?.delegate = self

    // Verify UIKit actually accepted presentation; never leave `filePresentation` stranded non-nil.
    DispatchQueue.main.async { [weak self, weak preview] in
      guard let self, let preview, !self.finished, self.controller === preview else { return }
      if preview.presentingViewController == nil && !preview.isBeingPresented {
        self.openError = URLError(.cannotLoadFromNetwork)
        self.finish()
      }
    }
  }

  /// Shows over the tapped thumbnail that a slow open is on its way.
  private func showSpinner() {
    guard !finished, controller == nil, spinner == nil,
      let source = sources?.view(for: sourceIdentifier),
      let window = source.window
    else { return }
    let backing = UIView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
    backing.backgroundColor = UIColor.black.withAlphaComponent(0.55)
    backing.layer.cornerRadius = 22
    backing.isUserInteractionEnabled = false
    let indicator = UIActivityIndicatorView(style: .medium)
    indicator.color = .white
    indicator.center = CGPoint(x: 22, y: 22)
    indicator.startAnimating()
    backing.addSubview(indicator)
    backing.center = source.convert(CGPoint(x: source.bounds.midX, y: source.bounds.midY), to: window)
    window.addSubview(backing)
    spinner = backing
  }

  private func cancelLoading() {
    activeRunner?.cancel()
    activeRunner = nil
    spinnerDelay?.cancel()
    spinnerDelay = nil
    spinner?.removeFromSuperview()
    spinner = nil
  }

  func dismiss() {
    dismissRequested = true
    guard !finished else { return }
    guard let controller else { finish(); return }
    // Drain Close from viewDidAppear after opening or cancelling an interactive dismissal.
    // Starting a second modal transition while UIKit is settling the first can strand it.
    guard !controller.isBeingPresented, !controller.isBeingDismissed else { return }
    controller.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { [self] in finish() }
  }

  /// Ends immediately when a new file presentation preempts this one (cancelling any in-flight download).
  func finishImmediately() {
    dismissRequested = true
    guard !finished else { return }
    controller?.presentingViewController?.dismiss(animated: false)
    finish()
  }

  private func resumePendingDismissal() {
    // Appearance callbacks run before UIKit has cleared the current transition.
    DispatchQueue.main.async { [weak self] in
      if self?.dismissRequested == true { self?.dismiss() }
    }
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { item == nil ? 0 : 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
    item ?? FilePreviewItem()
  }

  private var sourceView: UIView? {
    UIAccessibility.isReduceMotionEnabled ? nil : sources?.view(for: sourceIdentifier)
  }

  func previewController(_ controller: QLPreviewController, transitionViewFor item: QLPreviewItem) -> UIView? {
    sourceView
  }

  func previewController(_ controller: QLPreviewController, frameFor item: QLPreviewItem,
                         inSourceView view: AutoreleasingUnsafeMutablePointer<UIView?>) -> CGRect {
    guard let source = sourceView else { return .zero }
    view.pointee = source
    return source.bounds
  }

  func previewControllerDidDismiss(_ controller: QLPreviewController) { finish() }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { finish() }

  private func finish() {
    guard !finished else { return }
    finished = true
    cancelLoading()
    if let pinnedKey = pinnedCacheKey {
      T3PdfDiskCache.shared.unpin(key: pinnedKey)
      pinnedCacheKey = nil
    }
    if let file, ownsTemporaryDirectory, !T3PdfDiskCache.shared.containsURL(file) {
      Self.removeTemporaryDirectory(for: file)
    }
    file = nil
    item = nil
    controller = nil
    DispatchQueue.main.async { [completion, openError] in completion(openError) }
    // After queueing the completion, so a new presentation JS starts on seeing this lands behind it.
    onFinish()
  }

  nonisolated private static func removeTemporaryDirectory(for file: URL) {
    try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
  }

  nonisolated static func isPreparedTempFileURL(_ file: URL) -> Bool {
    guard file.isFileURL else { return false }
    let parent = file.deletingLastPathComponent().standardizedFileURL
    let tempRoot = FileManager.default.temporaryDirectory.standardizedFileURL
    return parent.deletingLastPathComponent().path == tempRoot.path
      && parent.lastPathComponent.hasPrefix("t3-preview-")
  }

  /// Releases a pin or temporary preview directory obtained via `downloadFile`.
  nonisolated static func releaseDownloadedFile(localUri: String, cacheKey: String?) {
    if let cacheKey, !cacheKey.isEmpty {
      T3PdfDiskCache.shared.unpin(key: cacheKey)
    }
    if let url = URL(string: localUri),
       isPreparedTempFileURL(url),
       !T3PdfDiskCache.shared.containsURL(url) {
      removeTemporaryDirectory(for: url)
    }
  }

  /// A link named like a file can serve a page about it (a forge's file view), or an error when it
  /// needs the browser's login. JS matches this message and opens the link in the browser.
  nonisolated static var webLinkMismatch: Error {
    NSError(
      domain: "T3NativePresentation",
      code: 4,
      userInfo: [NSLocalizedDescriptionKey: "The link did not serve the file."]
    )
  }

  /// Servers also label real documents text/html, so the bytes have to look like markup too.
  nonisolated private static func startsLikeMarkup(_ file: URL) throws -> Bool {
    let handle = try FileHandle(forReadingFrom: file)
    defer { try? handle.close() }
    var bytes = (try handle.read(upToCount: 1024) ?? Data()).makeIterator()
    // Decode up to the first visible character only: the read can split a later one, and the page may not be UTF-8.
    var decoder = UTF8()
    while true {
      switch decoder.decode(&bytes) {
      case .scalarValue(let scalar):
        if scalar.properties.isWhitespace || scalar == "\u{FEFF}" { continue }
        return scalar == "<"
      case .emptyInput: return true
      case .error: return false
      }
    }
  }

  /// Prepares a local `file://` or `data:` URL into a previewable copy (not mutating source).
  nonisolated static func prepareLocalOrDataFile(
    url: URL,
    title: String,
    webLink: Bool,
    cacheKey: String?,
    pinInCache: Bool = false
  ) throws -> T3PreparedFile {
    let directory = FileManager.default.temporaryDirectory
      .appendingPathComponent("t3-preview-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let download = directory.appendingPathComponent("original")
    do {
      let mimeType: String?
      if url.isFileURL {
        try FileManager.default.copyItem(at: url, to: download)
        mimeType = nil
      } else {
        try Data(contentsOf: url).write(to: download, options: .atomic)
        mimeType = url.absoluteString.lowercased().hasPrefix("data:image/svg+xml")
          ? "image/svg+xml"
          : nil
      }
      let prepared = try finalizeDownloadedFile(
        downloadedPartURL: download,
        mimeType: mimeType,
        title: title,
        webLink: webLink,
        cacheKey: cacheKey,
        etag: nil,
        lastModified: nil,
        pinInCache: pinInCache
      )
      if prepared.isCached {
        try? FileManager.default.removeItem(at: directory)
      }
      return prepared
    } catch {
      try? FileManager.default.removeItem(at: directory)
      throw error
    }
  }

  /// Detects file type, enforces `webLink` markup safety, and promotes PDFs into `T3PdfDiskCache`.
  nonisolated static func finalizeDownloadedFile(
    downloadedPartURL: URL,
    mimeType: String?,
    title: String,
    webLink: Bool,
    cacheKey: String?,
    etag: String?,
    lastModified: String?,
    pinInCache: Bool = false
  ) throws -> T3PreparedFile {
    let filename = URL(fileURLWithPath: title).lastPathComponent as NSString
    let originalExtension = filename.pathExtension
    var type: UTType?
    if let image = CGImageSourceCreateWithURL(downloadedPartURL as CFURL, nil),
       CGImageSourceGetCount(image) > 0, let imageType = CGImageSourceGetType(image),
       let detectedType = UTType(imageType as String) {
      type = detectedType
    } else if CGPDFDocument(downloadedPartURL as CFURL) != nil {
      type = .pdf
    } else if originalExtension.lowercased() == "svg" || mimeType == "image/svg+xml" {
      type = .svg
    } else if webLink,
              ["text/html", "application/xhtml+xml"].contains(mimeType?.lowercased() ?? ""),
              try startsLikeMarkup(downloadedPartURL) {
      throw webLinkMismatch
    }

    // Promote validated PDFs into the bounded LRU disk cache when a stable cacheKey is supplied.
    if type == .pdf, let cacheKey, !cacheKey.isEmpty {
      let cachedURL = try T3PdfDiskCache.shared.promote(
        partFile: downloadedPartURL,
        key: cacheKey,
        title: title,
        etag: etag,
        lastModified: lastModified,
        pin: pinInCache
      )
      return T3PreparedFile(fileURL: cachedURL, cacheKey: cacheKey, isCached: true)
    }

    let fileExtension: String
    if let type {
      fileExtension = UTType(filenameExtension: originalExtension) == type
        ? originalExtension : type.preferredFilenameExtension ?? originalExtension
    } else {
      fileExtension = originalExtension
    }
    let stem = filename.deletingPathExtension
    var name = String(stem.prefix(60))
      .components(separatedBy: .controlCharacters)
      .joined(separator: "_")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: ":", with: "_")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    while name.utf8.count > 200 { name.removeLast() }
    let baseName = (name.isEmpty || name.allSatisfy({ $0 == "." })) ? "Preview" : name
    let directory: URL
    if T3PdfDiskCache.shared.containsURL(downloadedPartURL) {
      directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("t3-preview-\(UUID().uuidString)")
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    } else {
      directory = downloadedPartURL.deletingLastPathComponent()
    }
    let file = directory.appendingPathComponent(
      fileExtension.isEmpty ? baseName : "\(baseName).\(fileExtension)")
    try FileManager.default.moveItem(at: downloadedPartURL, to: file)
    return T3PreparedFile(fileURL: file, cacheKey: nil, isCached: false)
  }

  /// Copy original bytes so image gallery preview and sharing do not mutate a draft or workspace file.
  nonisolated static func prepareFile(url: URL, title: String, webLink: Bool = false) async throws -> URL {
    try Task.checkCancellation()
    if url.isFileURL || url.scheme?.lowercased() == "data" {
      let prepared = try prepareLocalOrDataFile(
        url: url,
        title: title,
        webLink: webLink,
        cacheKey: nil
      )
      try Task.checkCancellation()
      return prepared.fileURL
    }
    guard ["https", "http"].contains(url.scheme?.lowercased() ?? "") else {
      throw URLError(.unsupportedURL)
    }
    let directory = FileManager.default.temporaryDirectory
      .appendingPathComponent("t3-preview-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    do {
      let download = directory.appendingPathComponent("original")
      let (temporaryFile, response) = try await URLSession.shared.download(from: url)
      guard let httpResponse = response as? HTTPURLResponse,
            (200..<300).contains(httpResponse.statusCode)
      else {
        try? FileManager.default.removeItem(at: temporaryFile)
        throw webLink ? webLinkMismatch : URLError(.badServerResponse)
      }
      try FileManager.default.moveItem(at: temporaryFile, to: download)
      try Task.checkCancellation()
      let prepared = try finalizeDownloadedFile(
        downloadedPartURL: download,
        mimeType: httpResponse.mimeType,
        title: title,
        webLink: webLink,
        cacheKey: nil,
        etag: nil,
        lastModified: nil
      )
      return prepared.fileURL
    } catch {
      try? FileManager.default.removeItem(at: directory)
      throw error
    }
  }
}
