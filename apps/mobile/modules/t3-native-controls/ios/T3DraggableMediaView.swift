import CryptoKit
import ExpoModulesCore
import ImageIO
import UIKit
import UniformTypeIdentifiers

private let maxDragMediaBytes: Int64 = 150 * 1024 * 1024
private let maxStagedDragEntries = 24

/// Thread-safe disk staging & LRU cache for dragged media so animated GIFs, images, videos, and
/// PDFs preserve their exact bytes, filename, and extension across drop targets — even if the
/// source view unmounts or the image viewer closes before the receiving app finishes reading.
actor T3MediaDragStore {
  static let shared = T3MediaDragStore()

  private struct CachedEntry {
    let directory: URL
    let fileURL: URL
    var lastUsedAt: Date
  }

  private var entries: [String: CachedEntry] = [:]
  private var inFlight: [String: Task<URL, Error>] = [:]

  private static var cacheRoot: URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("t3-drag-media", isDirectory: true)
  }

  func stageFile(url: URL, fileName: String?, mimeType: String?) async throws -> URL {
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
        lastUsedAt: Date()
      )
      pruneIfNeeded()
      return fileURL
    } catch {
      inFlight.removeValue(forKey: key)
      throw error
    }
  }

  private func pruneIfNeeded() {
    guard entries.count > maxStagedDragEntries else { return }
    let sorted = entries.sorted { $0.value.lastUsedAt < $1.value.lastUsedAt }
    let excess = entries.count - maxStagedDragEntries
    for (key, entry) in sorted.prefix(excess) {
      entries.removeValue(forKey: key)
      try? FileManager.default.removeItem(at: entry.directory)
    }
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
    let mime = header.split(separator: ";", maxSplits: 1).first.map(String.init)?.trimmingCharacters(in: .whitespacesAndNewlines)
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
       let utType = UTType(imageType as String)
    {
      return utType
    }
    if let handle = try? FileHandle(forReadingFrom: fileURL) {
      defer { try? handle.close() }
      if let header = try? handle.read(upToCount: 512), !header.isEmpty,
         let sniffed = sniffUTType(header: header)
      {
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
    if bytes.count >= 6 {
      let ascii6 = String(decoding: bytes[0..<6], as: UTF8.self)
      if ascii6 == "GIF87a" || ascii6 == "GIF89a" { return .gif }
    }
    if bytes.count >= 8,
       bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4E, bytes[3] == 0x47,
       bytes[4] == 0x0D, bytes[5] == 0x0A, bytes[6] == 0x1A, bytes[7] == 0x0A
    {
      return .png
    }
    if bytes.count >= 3, bytes[0] == 0xFF, bytes[1] == 0xD8, bytes[2] == 0xFF {
      return .jpeg
    }
    if bytes.count >= 12 {
      let riff = String(decoding: bytes[0..<4], as: UTF8.self)
      let webp = String(decoding: bytes[8..<12], as: UTF8.self)
      if riff == "RIFF" && webp == "WEBP" { return .webP }
      let box = String(decoding: bytes[4..<8], as: UTF8.self)
      if box == "ftyp" {
        let brand = String(decoding: bytes[8..<12], as: UTF8.self)
        if brand == "qt  " { return .quickTimeMovie }
        if brand == "heic" || brand == "heix" || brand == "mif1" { return .heic }
        return .mpeg4Movie
      }
    }
    if bytes.count >= 5, String(decoding: bytes[0..<5], as: UTF8.self) == "%PDF-" {
      return .pdf
    }
    if let text = String(data: header, encoding: .utf8) {
      let trimmed = text
        .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}")))
        .lowercased()
      if trimmed.hasPrefix("<svg") || (trimmed.hasPrefix("<?xml") && trimmed.contains("<svg")) {
        return .svg
      }
      if trimmed.hasPrefix("<!doctype html") || trimmed.hasPrefix("<html") {
        return .html
      }
    }
    return nil
  }
}

/// Shared Apple UIKit drag-item builder used by inline media views and the fullscreen image viewer.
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

  static func resolvePrimaryType(url: URL, fileName: String?, mimeType: String?) -> UTType {
    if let rawMime = mimeType?.split(separator: ";").first.map(String.init)?.trimmingCharacters(in: .whitespacesAndNewlines),
       !rawMime.isEmpty,
       let type = utTypeForMime(rawMime)
    {
      return type
    }
    if let fileName, !fileName.isEmpty {
      let ext = (fileName as NSString).pathExtension.lowercased()
      if !ext.isEmpty, let type = UTType(filenameExtension: ext) {
        return type
      }
    }
    let urlExt = url.pathExtension.lowercased()
    if !urlExt.isEmpty, let type = UTType(filenameExtension: urlExt) {
      return type
    }
    if url.scheme?.lowercased() == "data", let comma = url.absoluteString.firstIndex(of: ",") {
      let raw = url.absoluteString
      let header = raw[raw.index(raw.startIndex, offsetBy: 5)..<comma]
      if let dataMime = header.split(separator: ";", maxSplits: 1).first.map(String.init),
         !dataMime.isEmpty,
         let type = utTypeForMime(dataMime)
      {
        return type
      }
    }
    return .data
  }

  static func resolvedFileName(fileName: String?, url: URL, utType: UTType) -> String {
    let rawCandidate: String
    if let fileName, !fileName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      rawCandidate = (fileName as NSString).lastPathComponent
    } else if !url.lastPathComponent.isEmpty && url.lastPathComponent != "/" {
      rawCandidate = url.lastPathComponent
    } else {
      rawCandidate = "Media"
    }

    let cleaned = rawCandidate
      .components(separatedBy: .controlCharacters).joined(separator: "_")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: ":", with: "_")
      .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))

    let nsCleaned = cleaned as NSString
    let existingExt = nsCleaned.pathExtension
    let rawStem = existingExt.isEmpty ? cleaned : nsCleaned.deletingPathExtension
    var stem = String(rawStem.prefix(64)).trimmingCharacters(in: .whitespacesAndNewlines)
    while stem.utf8.count > 180 { stem.removeLast() }
    if stem.isEmpty { stem = "Media" }

    let preferredExt = utType.preferredFilenameExtension
    let finalExt: String
    if !existingExt.isEmpty, let existingType = UTType(filenameExtension: existingExt),
       existingType.conforms(to: utType) || utType.conforms(to: existingType)
    {
      finalExt = existingExt
    } else if let preferredExt, !preferredExt.isEmpty {
      finalExt = preferredExt
    } else {
      finalExt = existingExt
    }

    return finalExt.isEmpty ? stem : "\(stem).\(finalExt)"
  }

  @MainActor
  static func makeDragItem(url: URL, fileName: String?, mimeType: String?) -> UIDragItem {
    let primaryType = resolvePrimaryType(url: url, fileName: fileName, mimeType: mimeType)
    let resolvedName = resolvedFileName(fileName: fileName, url: url, utType: primaryType)
    let suggestedStem = (resolvedName as NSString).deletingPathExtension
    let provider = NSItemProvider()
    provider.suggestedName = suggestedStem.isEmpty ? resolvedName : suggestedStem

    // Begin staging immediately as soon as the drag lifts so the drop completes with zero lag.
    Task.detached(priority: .userInitiated) {
      _ = try? await T3MediaDragStore.shared.stageFile(url: url, fileName: fileName, mimeType: mimeType)
    }

    let isImage = primaryType.conforms(to: .image)
    let isVideo = primaryType.conforms(to: .movie)
      || primaryType.conforms(to: .video)
      || primaryType.conforms(to: .audiovisualContent)
    let isAudio = primaryType.conforms(to: .audio)
    let isPdf = primaryType.conforms(to: .pdf)
    let isGif = primaryType == .gif || primaryType.conforms(to: .gif)
    let isSvg = primaryType == .svg

    // 1. Primary file representation (preserves exact filename, animated GIF frames, video container, etc.).
    provider.registerFileRepresentation(
      forTypeIdentifier: primaryType.identifier,
      fileOptions: [],
      visibility: .all
    ) { completionHandler in
      let progress = Progress(totalUnitCount: 100)
      let task = Task.detached(priority: .userInitiated) {
        do {
          let staged = try await T3MediaDragStore.shared.stageFile(
            url: url,
            fileName: fileName,
            mimeType: mimeType
          )
          progress.completedUnitCount = 100
          completionHandler(staged, false, nil)
        } catch {
          completionHandler(nil, false, error)
        }
      }
      progress.cancellationHandler = { task.cancel() }
      return progress
    }

    // 2. Raw data representation for images, SVGs, and text/markup artifacts.
    // Never load videos, audio, or PDFs into memory here; receivers consume them via the file representation.
    if !isVideo && !isAudio && !isPdf {
      provider.registerDataRepresentation(
        forTypeIdentifier: primaryType.identifier,
        visibility: .all
      ) { completionHandler in
        let progress = Progress(totalUnitCount: 100)
        let task = Task.detached(priority: .userInitiated) {
          do {
            let staged = try await T3MediaDragStore.shared.stageFile(
              url: url,
              fileName: fileName,
              mimeType: mimeType
            )
            let data = try Data(contentsOf: staged, options: .mappedIfSafe)
            progress.completedUnitCount = 100
            completionHandler(data, nil)
          } catch {
            completionHandler(nil, error)
          }
        }
        progress.cancellationHandler = { task.cancel() }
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
              let staged = try await T3MediaDragStore.shared.stageFile(
                url: url,
                fileName: fileName,
                mimeType: mimeType
              )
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
          progress.cancellationHandler = { task.cancel() }
          return progress
        }
      }
    }

    let item = UIDragItem(itemProvider: provider)
    item.localObject = url
    return item
  }
}

/// Non-layout marker child (mirroring `T3HoverEffectView`) that attaches a standard UIKit
/// `UIDragInteraction` directly to its parent media view without disturbing Flexbox layout,
/// `MediaActionsMenu` (`UIContextMenuInteraction`), or `PresentationSource` transitions.
final class T3DraggableMediaView: ExpoView, UIDragInteractionDelegate {
  var uri: String? { didSet { if uri != oldValue { syncDragInteraction() } } }
  var fileName: String?
  var mimeType: String?
  var dragEnabled = true { didSet { if dragEnabled != oldValue { syncDragInteraction() } } }
  var cornerRadius: CGFloat = 0

  private weak var attachedTarget: UIView?
  private var dragInteraction: UIDragInteraction?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isHidden = true
  }

  deinit {
    MainActor.assumeIsolated { detachDragInteraction() }
  }

  override func willMove(toSuperview newSuperview: UIView?) {
    if newSuperview == nil || newSuperview !== attachedTarget {
      detachDragInteraction()
    }
    super.willMove(toSuperview: newSuperview)
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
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
  }

  private var resolvedURL: URL? {
    guard let raw = uri?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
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

  private func detachDragInteraction() {
    if let interaction = dragInteraction, let target = attachedTarget {
      target.removeInteraction(interaction)
    }
    dragInteraction = nil
    attachedTarget = nil
  }

  private func syncDragInteraction() {
    guard dragEnabled, window != nil, let target = superview, resolvedURL != nil else {
      detachDragInteraction()
      return
    }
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

  // MARK: UIDragInteractionDelegate

  func dragInteraction(
    _ interaction: UIDragInteraction,
    itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    guard dragEnabled, let url = resolvedURL else { return [] }
    return [T3MediaDragItemProvider.makeDragItem(url: url, fileName: fileName, mimeType: mimeType)]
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
