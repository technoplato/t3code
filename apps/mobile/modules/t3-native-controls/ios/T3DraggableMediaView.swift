import CryptoKit
import ExpoModulesCore
import ImageIO
import UIKit
import UniformTypeIdentifiers

private let maxDragMediaBytes: Int64 = 150 * 1024 * 1024
private let maxStagedDragEntries = 24
private let maxContextMenuHostWalkDepth = 4
private let hostBoundsMatchTolerance: CGFloat = 1.0
private let defaultLazyDragResolveTimeoutSeconds: Double = 15.0

func parseT3DragURL(_ rawValue: String?) -> URL? {
  guard let raw = rawValue?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
    return nil
  }
  if raw.hasPrefix("/") {
    return URL(fileURLWithPath: raw)
  }
  if raw.lowercased().hasPrefix("data:") {
    return URL(string: raw)
  }
  let cleanRaw = raw.split(separator: "#", maxSplits: 1).first.map(String.init) ?? raw
  if let direct = URL(string: cleanRaw), direct.scheme != nil {
    return direct
  }
  return nil
}

/// Walks up at most 4 superviews whose bounds match `directSuperview.bounds` (<= 1pt tolerance)
/// and prefers the ancestor hosting `UIContextMenuInteraction` (e.g. `@react-native-menu/menu`'s
/// `MenuView`), falling back to `directSuperview`. UIKit only fuses context-menu lift with
/// Split View drag-out when `UIContextMenuInteraction` and `UIDragInteraction` share one `UIView`.
enum T3DragInteractionHostResolver {
  @MainActor
  static func resolveHost(startingFrom directSuperview: UIView) -> UIView {
    let baseSize = directSuperview.bounds.size
    let hasBaseSize = baseSize.width > 0 && baseSize.height > 0
    var current: UIView? = directSuperview
    var depth = 0
    while let candidate = current, depth <= maxContextMenuHostWalkDepth {
      if depth > 0 {
        let size = candidate.bounds.size
        if hasBaseSize {
          if abs(size.width - baseSize.width) > hostBoundsMatchTolerance
            || abs(size.height - baseSize.height) > hostBoundsMatchTolerance {
            break
          }
        } else if size.width > hostBoundsMatchTolerance || size.height > hostBoundsMatchTolerance {
          break
        }
      }
      if candidate.interactions.contains(where: { $0 is UIContextMenuInteraction }) {
        return candidate
      }
      current = candidate.superview
      depth += 1
    }
    return directSuperview
  }
}

/// Coordinates on-demand signed `/_t3_assets/` URL resolution with JS when a file row or
/// Markdown file-link pill is lifted without pre-minting URLs on list mount/scroll.
actor T3DragURLRequestRegistry {
  static let shared = T3DragURLRequestRegistry()

  typealias Dispatcher = @Sendable (_ requestId: String, _ resolverId: String, _ target: String) -> Void

  private var dispatcher: Dispatcher?
  private var pending: [String: CheckedContinuation<URL, Error>] = [:]

  func setDispatcher(_ nextDispatcher: Dispatcher?) {
    dispatcher = nextDispatcher
    if nextDispatcher == nil {
      let waiters = pending.values
      pending.removeAll()
      for continuation in waiters {
        continuation.resume(throwing: CancellationError())
      }
    }
  }

  func completeRequest(requestId: String, uri: String?, errorMessage: String?) {
    guard let continuation = pending.removeValue(forKey: requestId) else {
      return
    }
    if let url = parseT3DragURL(uri) {
      continuation.resume(returning: url)
      return
    }
    let description = (errorMessage?.isEmpty == false)
      ? (errorMessage ?? "Unable to resolve drag URL.")
      : "Unable to resolve drag URL."
    continuation.resume(
      throwing: NSError(
        domain: "T3MediaDrag",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: description]
      )
    )
  }

  private func failPending(requestId: String, error: Error) {
    guard let continuation = pending.removeValue(forKey: requestId) else {
      return
    }
    continuation.resume(throwing: error)
  }

  func resolveURL(
    resolverId: String,
    target: String,
    timeoutSeconds: Double = defaultLazyDragResolveTimeoutSeconds
  ) async throws -> URL {
    guard let activeDispatcher = dispatcher else {
      throw URLError(.cannotLoadFromNetwork)
    }
    let requestId = UUID().uuidString
    let timeoutNanoseconds = UInt64(max(1.0, timeoutSeconds) * 1_000_000_000)
    let timeoutTask = Task {
      try await Task.sleep(nanoseconds: timeoutNanoseconds)
      await self.failPending(requestId: requestId, error: URLError(.timedOut))
    }
    defer { timeoutTask.cancel() }

    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        if Task.isCancelled {
          continuation.resume(throwing: CancellationError())
          return
        }
        pending[requestId] = continuation
        activeDispatcher(requestId, resolverId, target)
      }
    } onCancel: {
      Task {
        await self.failPending(requestId: requestId, error: CancellationError())
      }
    }
  }
}

/// Thread-safe disk staging & LRU cache for dragged media so animated GIFs, images, videos,
/// PDFs, and workspace files preserve their exact bytes, filename, and extension across drop
/// targets — even if the source view unmounts before the receiving app finishes reading.
actor T3MediaDragStore {
  static let shared = T3MediaDragStore()

  private struct CachedEntry {
    let directory: URL
    let fileURL: URL
    let byteSize: Int64
    var lastUsedAt: Date
  }

  private var entries: [String: CachedEntry] = [:]
  private var inFlight: [String: Task<URL, Error>] = [:]
  private var didHydrateDiskEntries = false

  private static var cacheRoot: URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("t3-drag-media", isDirectory: true)
  }

  func stageFile(url: URL, fileName: String?, mimeType: String?) async throws -> URL {
    hydrateDiskEntriesIfNeeded()
    let key = Self.cacheKey(url: url, fileName: fileName, mimeType: mimeType)

    if var cached = entries[key], FileManager.default.fileExists(atPath: cached.fileURL.path) {
      cached.lastUsedAt = Date()
      entries[key] = cached
      return cached.fileURL
    }
    entries.removeValue(forKey: key)

    if let existingTask = inFlight[key] {
      return try await existingTask.value
    }

    let task = Task<URL, Error> {
      try await Self.materialize(key: key, url: url, fileName: fileName, mimeType: mimeType)
    }
    inFlight[key] = task

    do {
      let fileURL = try await task.value
      inFlight.removeValue(forKey: key)
      entries[key] = CachedEntry(
        directory: fileURL.deletingLastPathComponent(),
        fileURL: fileURL,
        byteSize: Self.fileSize(at: fileURL),
        lastUsedAt: Date()
      )
      pruneIfNeeded(preservingKey: key)
      return fileURL
    } catch {
      inFlight.removeValue(forKey: key)
      throw error
    }
  }

  private func hydrateDiskEntriesIfNeeded() {
    guard !didHydrateDiskEntries else { return }
    didHydrateDiskEntries = true
    let fm = FileManager.default
    let root = Self.cacheRoot
    try? fm.createDirectory(at: root, withIntermediateDirectories: true)
    guard let subdirs = try? fm.contentsOfDirectory(
      at: root,
      includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey],
      options: [.skipsHiddenFiles]
    ) else {
      return
    }
    for subdir in subdirs {
      let key = subdir.lastPathComponent
      guard let children = try? fm.contentsOfDirectory(
        at: subdir,
        includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey],
        options: [.skipsHiddenFiles]
      ),
      let file = children.first else {
        try? fm.removeItem(at: subdir)
        continue
      }
      let values = try? file.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
      entries[key] = CachedEntry(
        directory: subdir,
        fileURL: file,
        byteSize: Int64(values?.fileSize ?? 0),
        lastUsedAt: values?.contentModificationDate ?? .distantPast
      )
    }
    pruneIfNeeded(preservingKey: nil)
  }

  private func pruneIfNeeded(preservingKey: String?) {
    var totalBytes = entries.values.reduce(Int64(0)) { $0 + $1.byteSize }
    guard entries.count > maxStagedDragEntries || totalBytes > maxDragMediaBytes else { return }
    let sorted = entries.sorted { $0.value.lastUsedAt < $1.value.lastUsedAt }
    for (key, entry) in sorted {
      guard entries.count > maxStagedDragEntries || totalBytes > maxDragMediaBytes else { break }
      if key == preservingKey { continue }
      entries.removeValue(forKey: key)
      totalBytes -= entry.byteSize
      try? FileManager.default.removeItem(at: entry.directory)
    }
  }

  private static func fileSize(at url: URL) -> Int64 {
    let values = try? url.resourceValues(forKeys: [.fileSizeKey])
    return Int64(values?.fileSize ?? 0)
  }

  private static func cacheKey(url: URL, fileName: String?, mimeType: String?) -> String {
    let raw = "\(url.absoluteString)\u{0}\(fileName ?? "")\u{0}\(mimeType ?? "")"
    let digest = SHA256.hash(data: Data(raw.utf8))
    return digest.prefix(12).map { String(format: "%02x", $0) }.joined()
  }

  private static func materialize(
    key: String,
    url: URL,
    fileName: String?,
    mimeType: String?
  ) async throws -> URL {
    try Task.checkCancellation()
    let directory = cacheRoot.appendingPathComponent(key, isDirectory: true)
    try? FileManager.default.removeItem(at: directory)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

    let temporaryDownload = directory.appendingPathComponent("payload.part")
    do {
      let responseMimeType: String?
      if url.isFileURL {
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        if let size = attributes[.size] as? NSNumber, size.int64Value > maxDragMediaBytes {
          throw URLError(.dataLengthExceedsMaximum)
        }
        try FileManager.default.copyItem(at: url, to: temporaryDownload)
        responseMimeType = nil
      } else if url.scheme?.lowercased() == "data" {
        let data = try Data(contentsOf: url)
        guard Int64(data.count) <= maxDragMediaBytes else {
          throw URLError(.dataLengthExceedsMaximum)
        }
        try data.write(to: temporaryDownload, options: .atomic)
        responseMimeType = parseDataURLMimeType(url.absoluteString)
      } else if let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" {
        var request = URLRequest(url: url)
        request.cachePolicy = .returnCacheDataElseLoad
        request.timeoutInterval = 30
        let (downloaded, response) = try await URLSession.shared.download(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
          try? FileManager.default.removeItem(at: downloaded)
          throw URLError(.badServerResponse)
        }
        let attributes = try? FileManager.default.attributesOfItem(atPath: downloaded.path)
        if let size = attributes?[.size] as? NSNumber, size.int64Value > maxDragMediaBytes {
          try? FileManager.default.removeItem(at: downloaded)
          throw URLError(.dataLengthExceedsMaximum)
        }
        try FileManager.default.moveItem(at: downloaded, to: temporaryDownload)
        responseMimeType = http.mimeType
      } else {
        throw URLError(.unsupportedURL)
      }

      try Task.checkCancellation()
      let detectedType = detectUTType(
        fileURL: temporaryDownload,
        fileName: fileName,
        sourceURL: url,
        mimeType: mimeType ?? responseMimeType
      )
      let finalName = T3MediaDragItemProvider.resolvedFileName(
        fileName: fileName,
        url: url,
        utType: detectedType
      )
      let destination = directory.appendingPathComponent(finalName)
      try FileManager.default.moveItem(at: temporaryDownload, to: destination)
      return destination
    } catch {
      try? FileManager.default.removeItem(at: directory)
      throw error
    }
  }

  private static func parseDataURLMimeType(_ raw: String) -> String? {
    guard raw.lowercased().hasPrefix("data:"), let comma = raw.firstIndex(of: ",") else {
      return nil
    }
    let header = raw[raw.index(raw.startIndex, offsetBy: 5)..<comma]
    let mime = header.split(separator: ";", maxSplits: 1).first
      .map(String.init)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return mime?.isEmpty == false ? mime : nil
  }

  private static func detectUTType(
    fileURL: URL,
    fileName: String?,
    sourceURL: URL,
    mimeType: String?
  ) -> UTType {
    if let source = CGImageSourceCreateWithURL(fileURL as CFURL, nil),
       CGImageSourceGetCount(source) > 0,
       let imageType = CGImageSourceGetType(source),
       let utType = UTType(imageType as String) {
      return utType
    }
    if let handle = try? FileHandle(forReadingFrom: fileURL) {
      defer { try? handle.close() }
      if let header = try? handle.read(upToCount: 512), !header.isEmpty,
         let sniffed = sniffUTType(header: header) {
        return sniffed
      }
    }
    return T3MediaDragItemProvider.resolvePrimaryType(
      url: sourceURL,
      fileName: fileName,
      mimeType: mimeType
    )
  }

  private static func sniffUTType(header: Data) -> UTType? {
    let bytes = [UInt8](header)
    return sniffBinaryUTType(bytes: bytes) ?? sniffTextUTType(bytes: bytes)
  }

  private static func sniffBinaryUTType(bytes: [UInt8]) -> UTType? {
    if bytes.count >= 6,
       let ascii6 = String(bytes: bytes[0..<6], encoding: .utf8),
       ascii6 == "GIF87a" || ascii6 == "GIF89a" {
      return .gif
    }
    if bytes.count >= 8,
       Array(bytes[0..<8]) == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
      return .png
    }
    if bytes.count >= 3, bytes[0] == 0xFF, bytes[1] == 0xD8, bytes[2] == 0xFF {
      return .jpeg
    }
    if bytes.count >= 12 {
      return sniffContainerUTType(bytes: bytes)
    }
    if bytes.count >= 5, String(bytes: bytes[0..<5], encoding: .utf8) == "%PDF-" {
      return .pdf
    }
    return nil
  }

  private static func sniffContainerUTType(bytes: [UInt8]) -> UTType? {
    if String(bytes: bytes[0..<4], encoding: .utf8) == "RIFF",
       String(bytes: bytes[8..<12], encoding: .utf8) == "WEBP" {
      return .webP
    }
    guard String(bytes: bytes[4..<8], encoding: .utf8) == "ftyp" else {
      if String(bytes: bytes[0..<5], encoding: .utf8) == "%PDF-" {
        return .pdf
      }
      return nil
    }
    let brand = String(bytes: bytes[8..<12], encoding: .utf8)
    if brand == "qt  " { return .quickTimeMovie }
    if brand == "heic" || brand == "heix" || brand == "mif1" { return .heic }
    return .mpeg4Movie
  }

  private static func sniffTextUTType(bytes: [UInt8]) -> UTType? {
    guard let text = String(bytes: bytes, encoding: .utf8) else {
      return nil
    }
    let trimmed = text
      .trimmingCharacters(
        in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))
      )
      .lowercased()
    if trimmed.hasPrefix("<svg") || (trimmed.hasPrefix("<?xml") && trimmed.contains("<svg")) {
      return .svg
    }
    if trimmed.hasPrefix("<!doctype html") || trimmed.hasPrefix("<html") {
      return .html
    }
    return nil
  }
}

/// Shared Apple UIKit drag-item builder used by inline media views, file rows, Markdown file pills,
/// and the fullscreen image viewer.
enum T3MediaDragItemProvider {
  private static func utTypeForMime(_ raw: String) -> UTType? {
    switch raw.lowercased() {
    case "image/svg+xml":
      return .svg
    case "text/html":
      return .html
    case "text/markdown", "text/x-markdown":
      return UTType(filenameExtension: "md") ?? .plainText
    case "text/plain":
      return .plainText
    case "application/json":
      return .json
    case "application/pdf":
      return .pdf
    default:
      return UTType(mimeType: raw.lowercased())
    }
  }

  static func resolvePrimaryType(url: URL?, fileName: String?, mimeType: String?) -> UTType {
    if let fileName, !fileName.isEmpty {
      let ext = (fileName as NSString).pathExtension.lowercased()
      if !ext.isEmpty, let extType = UTType(filenameExtension: ext), !extType.isDynamic {
        return extType
      }
    }
    if let rawMime = mimeType?.split(separator: ";").first
      .map(String.init)?
      .trimmingCharacters(in: .whitespacesAndNewlines),
      !rawMime.isEmpty,
      let type = utTypeForMime(rawMime) {
      return type
    }
    if let fileName, !fileName.isEmpty {
      let ext = (fileName as NSString).pathExtension.lowercased()
      if !ext.isEmpty, let type = UTType(filenameExtension: ext) {
        return type
      }
    }
    if let url {
      let urlExt = url.pathExtension.lowercased()
      if !urlExt.isEmpty, let type = UTType(filenameExtension: urlExt) {
        return type
      }
      if url.scheme?.lowercased() == "data", let comma = url.absoluteString.firstIndex(of: ",") {
        let raw = url.absoluteString
        let header = raw[raw.index(raw.startIndex, offsetBy: 5)..<comma]
        if let dataMime = header.split(separator: ";", maxSplits: 1).first.map(String.init),
           !dataMime.isEmpty,
           let type = utTypeForMime(dataMime) {
          return type
        }
      }
    }
    return .data
  }

  static func resolvedFileName(fileName: String?, url: URL?, utType: UTType) -> String {
    let rawCandidate: String
    if let fileName, !fileName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      rawCandidate = (fileName as NSString).lastPathComponent
    } else if let url, !url.lastPathComponent.isEmpty, url.lastPathComponent != "/" {
      rawCandidate = url.lastPathComponent
    } else {
      rawCandidate = "Media"
    }

    let cleaned = rawCandidate
      .components(separatedBy: .controlCharacters).joined(separator: "_")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: ":", with: "_")
      .trimmingCharacters(
        in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "."))
      )

    let nsCleaned = cleaned as NSString
    let existingExt = nsCleaned.pathExtension
    let rawStem = existingExt.isEmpty ? cleaned : nsCleaned.deletingPathExtension
    var stem = String(rawStem.prefix(80)).trimmingCharacters(in: .whitespacesAndNewlines)
    while stem.utf8.count > 180 { stem.removeLast() }
    if stem.isEmpty { stem = "Media" }

    let preferredExt = utType.preferredFilenameExtension
    let finalExt: String
    if !existingExt.isEmpty {
      if let existingType = UTType(filenameExtension: existingExt),
         existingType.conforms(to: utType) || utType.conforms(to: existingType) || utType == .data {
        finalExt = existingExt
      } else if let preferredExt, !preferredExt.isEmpty {
        finalExt = preferredExt
      } else {
        finalExt = existingExt
      }
    } else {
      finalExt = preferredExt ?? ""
    }

    return finalExt.isEmpty ? stem : "\(stem).\(finalExt)"
  }

  @MainActor
  static func makeDragItem(url: URL, fileName: String?, mimeType: String?) -> UIDragItem {
    let built = buildDragItem(
      immediateURL: url,
      fileName: fileName,
      mimeType: mimeType,
      resolveURL: { url }
    )
    built.item.localObject = url
    return built.item
  }

  @MainActor
  static func makeLazyDragItem(
    immediateURL: URL?,
    resolverId: String?,
    dragTarget: String?,
    fileName: String?,
    mimeType: String?
  ) -> (item: UIDragItem, prestageTask: Task<URL, Error>)? {
    if let immediateURL {
      let built = buildDragItem(
        immediateURL: immediateURL,
        fileName: fileName,
        mimeType: mimeType,
        resolveURL: { immediateURL }
      )
      return built
    }
    guard let resolverId, !resolverId.isEmpty,
          let dragTarget, !dragTarget.isEmpty
    else {
      return nil
    }
    return buildDragItem(
      immediateURL: nil,
      fileName: fileName,
      mimeType: mimeType,
      resolveURL: {
        try await T3DragURLRequestRegistry.shared.resolveURL(
          resolverId: resolverId,
          target: dragTarget
        )
      }
    )
  }

  @MainActor
  private static func buildDragItem(
    immediateURL: URL?,
    fileName: String?,
    mimeType: String?,
    resolveURL: @escaping @Sendable () async throws -> URL
  ) -> (item: UIDragItem, prestageTask: Task<URL, Error>) {
    let primaryType = resolvePrimaryType(url: immediateURL, fileName: fileName, mimeType: mimeType)
    let resolvedName = resolvedFileName(fileName: fileName, url: immediateURL, utType: primaryType)
    let suggestedStem = (resolvedName as NSString).deletingPathExtension
    let provider = NSItemProvider()
    provider.suggestedName = suggestedStem.isEmpty ? resolvedName : suggestedStem

    // Start resolving/staging on lift so bytes stream while the finger moves across Split View.
    let prestageTask = Task.detached(priority: .userInitiated) {
      let url = try await resolveURL()
      return try await T3MediaDragStore.shared.stageFile(
        url: url,
        fileName: resolvedName,
        mimeType: mimeType
      )
    }

    let stageOnce: @Sendable () async throws -> URL = {
      do {
        return try await prestageTask.value
      } catch is CancellationError {
        let url = try await resolveURL()
        return try await T3MediaDragStore.shared.stageFile(
          url: url,
          fileName: resolvedName,
          mimeType: mimeType
        )
      }
    }

    let isImage = primaryType.conforms(to: .image)
    let isVideo = primaryType.conforms(to: .movie)
      || primaryType.conforms(to: .video)
      || primaryType.conforms(to: .audiovisualContent)
    let isAudio = primaryType.conforms(to: .audio)
    let isPdf = primaryType.conforms(to: .pdf)
    let isGif = primaryType == .gif || primaryType.conforms(to: .gif)
    let isSvg = primaryType == .svg

    // 1. Primary file representation (preserves exact filename, animated GIF frames, PDF/video container, etc.).
    provider.registerFileRepresentation(
      forTypeIdentifier: primaryType.identifier,
      fileOptions: [],
      visibility: .all
    ) { completionHandler in
      let progress = Progress(totalUnitCount: 100)
      let task = Task.detached(priority: .userInitiated) {
        do {
          let staged = try await stageOnce()
          progress.completedUnitCount = 100
          completionHandler(staged, false, nil)
        } catch {
          completionHandler(nil, false, error)
        }
      }
      progress.cancellationHandler = {
        task.cancel()
        prestageTask.cancel()
      }
      return progress
    }

    // 2. Raw data representation for images, SVGs, and text/markup artifacts.
    // Never load videos, audio, or PDFs into memory here; receivers consume them via the file representation.
    if !isVideo && !isAudio && !isPdf && (isImage || primaryType.conforms(to: .text)) {
      provider.registerDataRepresentation(
        forTypeIdentifier: primaryType.identifier,
        visibility: .all
      ) { completionHandler in
        let progress = Progress(totalUnitCount: 100)
        let task = Task.detached(priority: .userInitiated) {
          do {
            let staged = try await stageOnce()
            let data = try Data(contentsOf: staged, options: .mappedIfSafe)
            progress.completedUnitCount = 100
            completionHandler(data, nil)
          } catch {
            completionHandler(nil, error)
          }
        }
        progress.cancellationHandler = {
          task.cancel()
          prestageTask.cancel()
        }
        return progress
      }

      // 3. Secondary PNG fallback ONLY for non-animated raster images (e.g. WebP/AVIF/HEIC)
      // so legacy drop targets still accept them. Animated GIFs, SVGs, and non-image files never convert to PNG.
      if isImage && !isGif && !isSvg && primaryType != .png && primaryType != .jpeg {
        provider.registerDataRepresentation(
          forTypeIdentifier: UTType.png.identifier,
          visibility: .all
        ) { completionHandler in
          let progress = Progress(totalUnitCount: 100)
          let task = Task.detached(priority: .userInitiated) {
            do {
              let staged = try await stageOnce()
              guard let image = UIImage(contentsOfFile: staged.path),
                    let pngData = image.pngData()
              else {
                throw URLError(.cannotDecodeContentData)
              }
              progress.completedUnitCount = 100
              completionHandler(pngData, nil)
            } catch {
              completionHandler(nil, error)
            }
          }
          progress.cancellationHandler = {
            task.cancel()
            prestageTask.cancel()
          }
          return progress
        }
      }
    }

    let item = UIDragItem(itemProvider: provider)
    return (item, prestageTask)
  }
}

/// Non-layout marker child (mirroring `T3HoverEffectView`) that attaches a standard UIKit
/// `UIDragInteraction` onto the ancestor view hosting `UIContextMenuInteraction` (`MenuView`,
/// falling back to `superview`) so long-press context-menu lift and direct Split View drag fuse.
final class T3DraggableMediaView: ExpoView, UIDragInteractionDelegate {
  var uri: String? { didSet { if uri != oldValue { syncDragInteraction() } } }
  var resolverId: String? { didSet { if resolverId != oldValue { syncDragInteraction() } } }
  var dragTarget: String? { didSet { if dragTarget != oldValue { syncDragInteraction() } } }
  var fileName: String?
  var mimeType: String?
  var dragEnabled = true { didSet { if dragEnabled != oldValue { syncDragInteraction() } } }
  var cornerRadius: CGFloat = 0

  private weak var attachedTarget: UIView?
  private var dragInteraction: UIDragInteraction?
  private var superviewBoundsObservation: NSKeyValueObservation?
  private var activePrestageTasks: [Task<URL, Error>] = []

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isHidden = true
  }

  deinit {
    MainActor.assumeIsolated {
      superviewBoundsObservation?.invalidate()
      superviewBoundsObservation = nil
      detachDragInteraction()
    }
  }

  override func willMove(toSuperview newSuperview: UIView?) {
    if newSuperview == nil || newSuperview !== superview {
      superviewBoundsObservation?.invalidate()
      superviewBoundsObservation = nil
      detachDragInteraction()
    }
    super.willMove(toSuperview: newSuperview)
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    observeSuperviewBounds()
    syncDragInteraction()
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    if newWindow == nil {
      detachDragInteraction()
    }
    super.willMove(toWindow: newWindow)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncDragInteraction()
    if window != nil {
      // `@react-native-menu/menu` can install `UIContextMenuInteraction` one tick after mount.
      DispatchQueue.main.async { [weak self] in
        self?.syncDragInteraction()
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    syncDragInteraction()
  }

  private func observeSuperviewBounds() {
    superviewBoundsObservation?.invalidate()
    superviewBoundsObservation = nil
    guard let host = superview else { return }
    superviewBoundsObservation = host.observe(\.bounds, options: [.new]) { [weak self] _, _ in
      if Thread.isMainThread {
        MainActor.assumeIsolated { self?.syncDragInteraction() }
      } else {
        DispatchQueue.main.async { [weak self] in self?.syncDragInteraction() }
      }
    }
  }

  private var resolvedURL: URL? {
    parseT3DragURL(uri)
  }

  private var hasLazySource: Bool {
    guard let resolverId, !resolverId.isEmpty,
          let dragTarget, !dragTarget.isEmpty
    else {
      return false
    }
    return true
  }

  private func detachDragInteraction() {
    if let interaction = dragInteraction, let target = attachedTarget {
      target.removeInteraction(interaction)
    }
    dragInteraction = nil
    attachedTarget = nil
  }

  func syncDragInteraction() {
    guard dragEnabled,
          window != nil,
          let directSuperview = superview,
          resolvedURL != nil || hasLazySource
    else {
      detachDragInteraction()
      return
    }
    let target = T3DragInteractionHostResolver.resolveHost(startingFrom: directSuperview)
    if attachedTarget !== target {
      detachDragInteraction()
      let interaction = UIDragInteraction(delegate: self)
      // UIKit defaults `isEnabled` to false on iPhone; enable explicitly across iPhone, iPad, and Vision Pro.
      interaction.isEnabled = true
      target.addInteraction(interaction)
      attachedTarget = target
      dragInteraction = interaction
    } else {
      dragInteraction?.isEnabled = true
    }
  }

  private var isDirectSuperviewZoomed: Bool {
    guard let direct = superview else { return false }
    let scaleX = hypot(direct.transform.a, direct.transform.b)
    let scaleY = hypot(direct.transform.c, direct.transform.d)
    return scaleX > 1.02 || scaleY > 1.02
  }

  // MARK: UIDragInteractionDelegate

  func dragInteraction(
    _ interaction: UIDragInteraction,
    itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    guard dragEnabled, !isDirectSuperviewZoomed else { return [] }
    guard let built = T3MediaDragItemProvider.makeLazyDragItem(
      immediateURL: resolvedURL,
      resolverId: resolverId,
      dragTarget: dragTarget,
      fileName: fileName,
      mimeType: mimeType
    ) else {
      return []
    }
    activePrestageTasks.append(built.prestageTask)
    return [built.item]
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    previewForLifting item: UIDragItem,
    session: any UIDragSession
  ) -> UITargetedDragPreview? {
    guard let target = attachedTarget, target.window != nil, !target.bounds.isEmpty else {
      return nil
    }
    let parameters = UIDragPreviewParameters()
    parameters.backgroundColor = .clear
    let radius = cornerRadius > 0 ? cornerRadius : target.layer.cornerRadius
    if radius > 0 {
      parameters.visiblePath = UIBezierPath(
        roundedRect: target.bounds,
        cornerRadius: min(radius, target.bounds.width / 2, target.bounds.height / 2)
      )
    }
    return UITargetedDragPreview(view: target, parameters: parameters)
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    session: any UIDragSession,
    didEndWith operation: UIDropOperation
  ) {
    if operation == .cancel || operation == .forbidden {
      for task in activePrestageTasks {
        task.cancel()
      }
    }
    activePrestageTasks.removeAll()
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

private final class T3PillDragPreviewPayload {
  weak var containerView: UIView?
  let pillFrame: CGRect
  let pillImage: UIImage?
  let cornerRadius: CGFloat

  init(containerView: UIView, pillFrame: CGRect, pillImage: UIImage?, cornerRadius: CGFloat) {
    self.containerView = containerView
    self.pillFrame = pillFrame
    self.pillImage = pillImage
    self.cornerRadius = cornerRadius
  }
}

/// Non-layout sibling marker placed alongside `EnrichedMarkdownText` that attaches
/// `UIDragInteraction` onto each `ENRMMarkdownTextView` and `ENRMTableIOSGridView` segment and
/// activates ONLY when the touch hits a draggable file-link pill present in `links`.
final class T3MarkdownLinkDragView: ExpoView, UIDragInteractionDelegate {
  var resolverId: String? { didSet { if resolverId != oldValue { syncTextViewInteractions() } } }
  var links: [String: [String: String]] = [:] {
    didSet { syncTextViewInteractions() }
  }
  var dragEnabled = true { didSet { if dragEnabled != oldValue { syncTextViewInteractions() } } }

  private let attachedInteractions = NSMapTable<UIView, UIDragInteraction>.weakToStrongObjects()
  private var superviewBoundsObservation: NSKeyValueObservation?
  private var markdownSublayersObservation: NSKeyValueObservation?
  private weak var observedMarkdownView: UIView?
  private var activePrestageTasks: [Task<URL, Error>] = []

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isHidden = true
  }

  deinit {
    MainActor.assumeIsolated {
      invalidateObservations()
      detachAllInteractions()
    }
  }

  override func willMove(toSuperview newSuperview: UIView?) {
    if newSuperview == nil || newSuperview !== superview {
      invalidateObservations()
      detachAllInteractions()
    }
    super.willMove(toSuperview: newSuperview)
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    observeContainerHierarchy()
    syncTextViewInteractions()
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    if newWindow == nil {
      detachAllInteractions()
    }
    super.willMove(toWindow: newWindow)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    observeContainerHierarchy()
    syncTextViewInteractions()
    if window != nil {
      DispatchQueue.main.async { [weak self] in
        self?.observeContainerHierarchy()
        self?.syncTextViewInteractions()
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    syncTextViewInteractions()
  }

  private func invalidateObservations() {
    superviewBoundsObservation?.invalidate()
    superviewBoundsObservation = nil
    markdownSublayersObservation?.invalidate()
    markdownSublayersObservation = nil
    observedMarkdownView = nil
  }

  private func observeContainerHierarchy() {
    guard let container = superview else {
      invalidateObservations()
      return
    }
    if superviewBoundsObservation == nil {
      superviewBoundsObservation = container.observe(\.bounds, options: [.new]) { [weak self] _, _ in
        if Thread.isMainThread {
          MainActor.assumeIsolated {
            self?.observeMarkdownSiblingIfNeeded()
            self?.syncTextViewInteractions()
          }
        } else {
          DispatchQueue.main.async { [weak self] in
            self?.observeMarkdownSiblingIfNeeded()
            self?.syncTextViewInteractions()
          }
        }
      }
    }
    observeMarkdownSiblingIfNeeded()
  }

  private func observeMarkdownSiblingIfNeeded() {
    guard let container = superview else { return }
    let sibling = container.subviews.first { $0 !== self }
    guard sibling !== observedMarkdownView else { return }
    markdownSublayersObservation?.invalidate()
    markdownSublayersObservation = nil
    observedMarkdownView = sibling
    if let sibling {
      markdownSublayersObservation = sibling.layer.observe(\.sublayers, options: [.new]) { [weak self] _, _ in
        if Thread.isMainThread {
          MainActor.assumeIsolated { self?.syncTextViewInteractions() }
        } else {
          DispatchQueue.main.async { [weak self] in self?.syncTextViewInteractions() }
        }
      }
    }
  }

  private func detachAllInteractions() {
    let enumerator = attachedInteractions.keyEnumerator()
    while let targetView = enumerator.nextObject() as? UIView {
      if let interaction = attachedInteractions.object(forKey: targetView) {
        targetView.removeInteraction(interaction)
      }
    }
    attachedInteractions.removeAllObjects()
  }

  private func collectMarkdownInteractiveViews(in root: UIView, into result: inout [UIView]) {
    for child in root.subviews where child !== self {
      let className = NSStringFromClass(type(of: child))
      if className == "ENRMMarkdownTextView" || className == "ENRMTableIOSGridView" {
        result.append(child)
      } else {
        collectMarkdownInteractiveViews(in: child, into: &result)
      }
    }
  }

  private func syncTextViewInteractions() {
    guard dragEnabled,
          window != nil,
          let container = superview,
          let resolverId,
          !resolverId.isEmpty,
          !links.isEmpty
    else {
      detachAllInteractions()
      return
    }
    observeMarkdownSiblingIfNeeded()

    var discovered: [UIView] = []
    collectMarkdownInteractiveViews(in: container, into: &discovered)
    let discoveredSet = NSHashTable<UIView>.weakObjects()
    for targetView in discovered {
      discoveredSet.add(targetView)
      if let existing = attachedInteractions.object(forKey: targetView) {
        existing.isEnabled = true
      } else {
        let interaction = UIDragInteraction(delegate: self)
        interaction.isEnabled = true
        targetView.addInteraction(interaction)
        attachedInteractions.setObject(interaction, forKey: targetView)
      }
    }

    var stale: [UIView] = []
    let enumerator = attachedInteractions.keyEnumerator()
    while let targetView = enumerator.nextObject() as? UIView {
      if !discoveredSet.contains(targetView) {
        stale.append(targetView)
      }
    }
    for targetView in stale {
      if let interaction = attachedInteractions.object(forKey: targetView) {
        targetView.removeInteraction(interaction)
      }
      attachedInteractions.removeObject(forKey: targetView)
    }
  }

  private static func pillFrame(in textView: UITextView, characterIndex: Int) -> CGRect? {
    let layoutManager = textView.layoutManager
    let glyph = layoutManager.glyphIndexForCharacter(at: characterIndex)
    let size = layoutManager.attachmentSize(forGlyphAt: glyph)
    guard size.width > 0, size.height > 0 else { return nil }
    let line = layoutManager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
    let location = layoutManager.location(forGlyphAt: glyph)
    let inset = textView.textContainerInset
    return CGRect(
      x: inset.left + line.origin.x + location.x,
      y: inset.top + line.origin.y + location.y - size.height,
      width: size.width,
      height: size.height
    )
  }

  private static func renderedPillImage(
    attachment: NSTextAttachment,
    pillFrame: CGRect,
    in textView: UITextView,
    characterIndex: Int
  ) -> UIImage? {
    let isLifted = attachment.responds(to: NSSelectorFromString("lifted"))
      ? ((attachment.value(forKey: "lifted") as? Bool) ?? false)
      : false
    if isLifted {
      for subview in textView.subviews.reversed() {
        if let imageView = subview as? UIImageView,
           imageView.frame.intersects(pillFrame),
           let image = imageView.image {
          return image
        }
      }
    }
    return attachment.image(
      forBounds: CGRect(origin: .zero, size: pillFrame.size),
      textContainer: textView.textContainer,
      characterIndex: characterIndex
    )
  }

  private static func tableGridLinkHit(
    in gridView: UIView,
    point: CGPoint
  ) -> (url: String, frame: CGRect)? {
    let selector = NSSelectorFromString("linkAtPoint:")
    guard gridView.responds(to: selector) else { return nil }
    typealias LinkAtPointIMP = @convention(c) (AnyObject, Selector, CGPoint) -> Unmanaged<AnyObject>?
    let imp = gridView.method(for: selector)
    let fn = unsafeBitCast(imp, to: LinkAtPointIMP.self)
    guard let hit = fn(gridView, selector, point)?.takeUnretainedValue(),
          hit.responds(to: NSSelectorFromString("url")),
          hit.responds(to: NSSelectorFromString("frame")),
          let url = hit.value(forKey: "url") as? String,
          let frameValue = hit.value(forKey: "frame") as? NSValue
    else {
      return nil
    }
    let frame = frameValue.cgRectValue
    guard !frame.isEmpty, frame.insetBy(dx: -2, dy: -2).contains(point) else {
      return nil
    }
    return (url, frame)
  }

  private static func snapshotImage(of view: UIView, rect: CGRect) -> UIImage? {
    guard !rect.isEmpty, view.bounds.intersects(rect) else { return nil }
    let format = UIGraphicsImageRendererFormat.default()
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(size: rect.size, format: format)
    return renderer.image { context in
      context.cgContext.translateBy(x: -rect.origin.x, y: -rect.origin.y)
      view.drawHierarchy(in: view.bounds, afterScreenUpdates: false)
    }
  }

  // MARK: UIDragInteractionDelegate

  func dragInteraction(
    _ interaction: UIDragInteraction,
    itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    guard dragEnabled,
          let resolverId,
          !resolverId.isEmpty,
          !links.isEmpty,
          let hostView = interaction.view
    else {
      return []
    }

    let point = session.location(in: hostView)
    let linkURL: String
    let pillRect: CGRect
    let pillImage: UIImage?
    let cornerRadius: CGFloat

    if let textView = hostView as? UITextView {
      // Never hijack dragging an active multi-character text selection.
      if textView.selectedRange.length > 1 {
        return []
      }
      let inset = textView.textContainerInset
      let adjusted = CGPoint(x: point.x - inset.left, y: point.y - inset.top)
      let storage = textView.textStorage
      guard storage.length > 0 else { return [] }

      let charIndex = textView.layoutManager.characterIndex(
        for: adjusted,
        in: textView.textContainer,
        fractionOfDistanceBetweenInsertionPoints: nil
      )
      guard charIndex < storage.length,
            let attachment = storage.attribute(.attachment, at: charIndex, effectiveRange: nil) as? NSTextAttachment,
            NSStringFromClass(type(of: attachment)) == "ENRMLinkPillAttachment",
            let frame = Self.pillFrame(in: textView, characterIndex: charIndex),
            frame.insetBy(dx: -2, dy: -2).contains(point),
            let url = storage.attribute(NSAttributedString.Key("linkURL"), at: charIndex, effectiveRange: nil) as? String
      else {
        return []
      }
      linkURL = url
      pillRect = frame
      pillImage = Self.renderedPillImage(
        attachment: attachment,
        pillFrame: frame,
        in: textView,
        characterIndex: charIndex
      )
      cornerRadius = attachment.responds(to: NSSelectorFromString("cornerRadius"))
        ? ((attachment.value(forKey: "cornerRadius") as? CGFloat) ?? 6.0)
        : 6.0
    } else if NSStringFromClass(type(of: hostView)) == "ENRMTableIOSGridView",
              let tableHit = Self.tableGridLinkHit(in: hostView, point: point) {
      linkURL = tableHit.url
      pillRect = tableHit.frame
      pillImage = Self.snapshotImage(of: hostView, rect: tableHit.frame)
      cornerRadius = 6.0
    } else {
      return []
    }

    guard let linkMeta = links[linkURL] else {
      return []
    }

    let fileName = linkMeta["fileName"]
    let mimeType = linkMeta["mimeType"]
    let immediateURL = (linkURL.lowercased().hasPrefix("http://") || linkURL.lowercased().hasPrefix("https://"))
      ? parseT3DragURL(linkURL)
      : nil
    guard let built = T3MediaDragItemProvider.makeLazyDragItem(
      immediateURL: immediateURL,
      resolverId: resolverId,
      dragTarget: linkURL,
      fileName: fileName,
      mimeType: mimeType
    ) else {
      return []
    }

    built.item.localObject = T3PillDragPreviewPayload(
      containerView: hostView,
      pillFrame: pillRect,
      pillImage: pillImage,
      cornerRadius: cornerRadius
    )
    activePrestageTasks.append(built.prestageTask)
    return [built.item]
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    previewForLifting item: UIDragItem,
    session: any UIDragSession
  ) -> UITargetedDragPreview? {
    guard let payload = item.localObject as? T3PillDragPreviewPayload,
          let containerView = payload.containerView,
          containerView.window != nil,
          !payload.pillFrame.isEmpty
    else {
      return nil
    }
    let previewView = UIImageView(frame: CGRect(origin: .zero, size: payload.pillFrame.size))
    previewView.image = payload.pillImage
    previewView.contentMode = .scaleAspectFit
    previewView.backgroundColor = .secondarySystemBackground
    let parameters = UIDragPreviewParameters()
    parameters.backgroundColor = .secondarySystemBackground
    parameters.visiblePath = UIBezierPath(
      roundedRect: previewView.bounds,
      cornerRadius: max(4, payload.cornerRadius)
    )
    let target = UIDragPreviewTarget(
      container: containerView,
      center: CGPoint(x: payload.pillFrame.midX, y: payload.pillFrame.midY)
    )
    return UITargetedDragPreview(view: previewView, parameters: parameters, target: target)
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    session: any UIDragSession,
    didEndWith operation: UIDropOperation
  ) {
    if operation == .cancel || operation == .forbidden {
      for task in activePrestageTasks {
        task.cancel()
      }
    }
    activePrestageTasks.removeAll()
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
