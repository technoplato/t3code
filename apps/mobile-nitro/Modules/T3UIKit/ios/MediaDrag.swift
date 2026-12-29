internal import CryptoKit
internal import Foundation
internal import ImageIO
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit
internal import UniformTypeIdentifiers

private let maxSingleDragMediaBytes: Int64 = 150 * 1024 * 1024

enum T3MediaDragError: LocalizedError {
  case resolverUnavailable
  case timedOut
  case invalidURL(String)

  var errorDescription: String? {
    switch self {
    case .resolverUnavailable:
      return "Drag URL resolver is unavailable."
    case .timedOut:
      return "Timed out resolving signed asset URL for drag."
    case .invalidURL(let message):
      return message
    }
  }
}

func parseT3MediaDragURL(_ raw: String?) -> URL? {
  guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
        !trimmed.isEmpty
  else {
    return nil
  }
  if trimmed.hasPrefix("/") {
    return URL(fileURLWithPath: trimmed)
  }
  if trimmed.lowercased().hasPrefix("data:") {
    return URL(string: trimmed)
  }
  let clean: String
  if let hashIndex = trimmed.firstIndex(of: "#") {
    clean = String(trimmed[..<hashIndex])
  } else {
    clean = trimmed
  }
  guard !clean.isEmpty else { return nil }
  if let parsed = URL(string: clean), parsed.scheme != nil {
    return parsed
  }
  if clean.hasPrefix("/") {
    return URL(fileURLWithPath: clean)
  }
  return nil
}

/// Bridges on-demand drag URL requests from native `NSItemProvider` hydration to JS so chat pills
/// and Files rows never pre-mint signed `/_t3_assets/` URLs on mount or scroll.
actor T3MediaDragURLRegistry {
  static let shared = T3MediaDragURLRegistry()

  private var handler: (any Callback<(String, String, String), Void>)?
  private var pending: [String: CheckedContinuation<URL, Error>] = [:]
  private var timeouts: [String: Task<Void, Never>] = [:]

  func setHandler(_ next: (any Callback<(String, String, String), Void>)?) {
    handler = next
    if next == nil {
      for timeout in timeouts.values {
        timeout.cancel()
      }
      timeouts.removeAll()
      let waiters = pending.values
      pending.removeAll()
      for continuation in waiters {
        continuation.resume(throwing: CancellationError())
      }
    }
  }

  func resolveURL(resolverId: String, target: String, timeoutSeconds: Double = 15.0) async throws -> URL {
    guard let handler else {
      throw T3MediaDragError.resolverUnavailable
    }
    let requestId = UUID().uuidString
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<URL, Error>) in
        if Task.isCancelled {
          continuation.resume(throwing: CancellationError())
          return
        }
        pending[requestId] = continuation
        timeouts[requestId] = Task { [weak self] in
          let nanos = UInt64(max(1.0, timeoutSeconds) * 1_000_000_000)
          try? await Task.sleep(nanoseconds: nanos)
          guard !Task.isCancelled else { return }
          await self?.failRequest(requestId: requestId, error: T3MediaDragError.timedOut)
        }
        handler.callAndForget((requestId, resolverId, target))
      }
    } onCancel: {
      Task {
        await self.failRequest(requestId: requestId, error: CancellationError())
      }
    }
  }

  func completeRequest(requestId: String, urlString: String, errorMessage: String) {
    timeouts.removeValue(forKey: requestId)?.cancel()
    guard let continuation = pending.removeValue(forKey: requestId) else {
      return
    }
    if let parsed = parseT3MediaDragURL(urlString) {
      continuation.resume(returning: parsed)
    } else {
      let message = errorMessage.isEmpty ? "Unable to resolve signed asset URL." : errorMessage
      continuation.resume(throwing: T3MediaDragError.invalidURL(message))
    }
  }

  private func failRequest(requestId: String, error: Error) {
    timeouts.removeValue(forKey: requestId)?.cancel()
    guard let continuation = pending.removeValue(forKey: requestId) else {
      return
    }
    continuation.resume(throwing: error)
  }
}

/// Bounded temporary file staging for iOS drag-and-drop (`UIDragInteraction`).
/// Streams remote `/_t3_assets/` URLs straight to disk via `URLSession.shared.download(from:)`,
/// deduplicates concurrent requests per key, and evicts older entries beyond 24 files or 150 MB.
actor T3MediaDragStore {
  static let shared = T3MediaDragStore()

  private struct StagedEntry {
    let key: String
    let fileURL: URL
    let byteSize: Int64
    var lastAccessed: Date
  }

  private let maxEntryCount = 24
  private let maxTotalBytes: Int64 = maxSingleDragMediaBytes
  private let rootDirectory: URL
  private var entries: [String: StagedEntry] = [:]
  private var inFlight: [String: Task<URL, Error>] = [:]
  private var didHydrateExistingDiskEntries = false

  init() {
    rootDirectory = FileManager.default.temporaryDirectory
      .appendingPathComponent("t3-media-drag", isDirectory: true)
  }

  func stageFile(url: URL, fileName: String?, mimeType: String?) async throws -> URL {
    hydrateDiskStateIfNeeded()

    let key = Self.cacheKey(url: url, fileName: fileName, mimeType: mimeType)
    if var existing = entries[key] {
      if FileManager.default.fileExists(atPath: existing.fileURL.path) {
        existing.lastAccessed = Date()
        entries[key] = existing
        return existing.fileURL
      }
      entries.removeValue(forKey: key)
    }

    if let active = inFlight[key] {
      return try await active.value
    }

    let rootDir = rootDirectory
    let task = Task.detached(priority: .userInitiated) {
      try await Self.awaitStaging(
        url: url,
        key: key,
        fileName: fileName,
        mimeType: mimeType,
        rootDirectory: rootDir
      )
    }
    inFlight[key] = task

    do {
      let stagedURL = try await task.value
      inFlight.removeValue(forKey: key)
      let size = Self.fileSize(at: stagedURL)
      entries[key] = StagedEntry(
        key: key,
        fileURL: stagedURL,
        byteSize: size,
        lastAccessed: Date()
      )
      pruneIfNeeded(preservingKey: key)
      return stagedURL
    } catch {
      inFlight.removeValue(forKey: key)
      throw error
    }
  }

  private func hydrateDiskStateIfNeeded() {
    guard !didHydrateExistingDiskEntries else { return }
    didHydrateExistingDiskEntries = true
    let fm = FileManager.default
    try? fm.createDirectory(at: rootDirectory, withIntermediateDirectories: true)
    guard let subdirs = try? fm.contentsOfDirectory(
      at: rootDirectory,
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
      let file = children.first
      else {
        try? fm.removeItem(at: subdir)
        continue
      }
      let values = try? file.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
      let size = Int64(values?.fileSize ?? 0)
      let modified = values?.contentModificationDate ?? .distantPast
      entries[key] = StagedEntry(
        key: key,
        fileURL: file,
        byteSize: size,
        lastAccessed: modified
      )
    }
    pruneIfNeeded(preservingKey: nil)
  }

  private func pruneIfNeeded(preservingKey: String?) {
    var totalBytes = entries.values.reduce(Int64(0)) { $0 + $1.byteSize }
    guard entries.count > maxEntryCount || totalBytes > maxTotalBytes else { return }

    let sorted = entries.values.sorted { $0.lastAccessed < $1.lastAccessed }
    let fm = FileManager.default
    for entry in sorted {
      guard entries.count > maxEntryCount || totalBytes > maxTotalBytes else { break }
      if entry.key == preservingKey { continue }
      entries.removeValue(forKey: entry.key)
      totalBytes -= entry.byteSize
      try? fm.removeItem(at: entry.fileURL.deletingLastPathComponent())
    }
  }

  nonisolated private static func fileSize(at url: URL) -> Int64 {
    let values = try? url.resourceValues(forKeys: [.fileSizeKey])
    return Int64(values?.fileSize ?? 0)
  }

  nonisolated private static func cacheKey(url: URL, fileName: String?, mimeType: String?) -> String {
    let raw = "\(url.absoluteString)|\(fileName ?? "")|\(mimeType ?? "")"
    let digest = SHA256.hash(data: Data(raw.utf8))
    return digest.prefix(16).map { String(format: "%02x", $0) }.joined()
  }

  nonisolated private static func awaitStaging(
    url: URL,
    key: String,
    fileName: String?,
    mimeType: String?,
    rootDirectory: URL
  ) async throws -> URL {
    try Task.checkCancellation()
    let fm = FileManager.default
    try fm.createDirectory(at: rootDirectory, withIntermediateDirectories: true)
    let slotDir = rootDirectory.appendingPathComponent(key, isDirectory: true)
    try? fm.removeItem(at: slotDir)
    try fm.createDirectory(at: slotDir, withIntermediateDirectories: true)

    do {
      let rawFile = slotDir.appendingPathComponent("payload.tmp", isDirectory: false)
      var responseMimeType: String?

      if url.isFileURL {
        let attributes = try fm.attributesOfItem(atPath: url.path)
        if let size = attributes[.size] as? NSNumber, size.int64Value > maxSingleDragMediaBytes {
          throw URLError(.dataLengthExceedsMaximum)
        }
        try fm.copyItem(at: url, to: rawFile)
      } else if url.scheme?.lowercased() == "data" {
        let data = try Data(contentsOf: url)
        guard Int64(data.count) <= maxSingleDragMediaBytes else {
          throw URLError(.dataLengthExceedsMaximum)
        }
        try data.write(to: rawFile, options: .atomic)
        responseMimeType = parseDataURLMimeType(url.absoluteString)
      } else {
        let scheme = url.scheme?.lowercased() ?? ""
        guard scheme == "http" || scheme == "https" else {
          throw URLError(.unsupportedURL)
        }
        let (downloaded, response) = try await URLSession.shared.download(from: url)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
          try? fm.removeItem(at: downloaded)
          throw URLError(.badServerResponse)
        }
        let attributes = try? fm.attributesOfItem(atPath: downloaded.path)
        if let size = attributes?[.size] as? NSNumber, size.int64Value > maxSingleDragMediaBytes {
          try? fm.removeItem(at: downloaded)
          throw URLError(.dataLengthExceedsMaximum)
        }
        try fm.moveItem(at: downloaded, to: rawFile)
        responseMimeType = response.mimeType
      }

      try Task.checkCancellation()

      let effectiveMime = mimeType ?? responseMimeType
      let detectedType = detectType(
        at: rawFile,
        url: url,
        fileName: fileName,
        mimeType: effectiveMime
      )
      let finalName = T3MediaDragItemProvider.resolvedFileName(
        fileName: fileName,
        url: url,
        utType: detectedType
      )
      let destination = slotDir.appendingPathComponent(finalName, isDirectory: false)
      try fm.moveItem(at: rawFile, to: destination)
      return destination
    } catch {
      try? fm.removeItem(at: slotDir)
      throw error
    }
  }

  nonisolated private static func parseDataURLMimeType(_ raw: String) -> String? {
    guard raw.lowercased().hasPrefix("data:") else { return nil }
    let afterPrefix = raw.dropFirst(5)
    guard let terminator = afterPrefix.firstIndex(where: { $0 == ";" || $0 == "," }) else {
      return nil
    }
    let mime = String(afterPrefix[..<terminator]).trimmingCharacters(in: .whitespacesAndNewlines)
    return mime.isEmpty ? nil : mime
  }

  nonisolated private static func detectType(
    at fileURL: URL,
    url: URL,
    fileName: String?,
    mimeType: String?
  ) -> UTType {
    let hinted = T3MediaDragItemProvider.resolvePrimaryType(
      url: url,
      fileName: fileName,
      mimeType: mimeType
    )
    if hinted.conforms(to: .image) || hinted == .data {
      if let source = CGImageSourceCreateWithURL(fileURL as CFURL, nil),
         CGImageSourceGetCount(source) > 0,
         let rawType = CGImageSourceGetType(source) as String?,
         let cgType = UTType(rawType)
      {
        return cgType
      }
    }
    return hinted
  }
}

/// Resolves the ancestor `UIView` that should host `UIDragInteraction`.
/// Prefers the nearest matching-bounds ancestor (`<=4` levels, `<=1.0pt` tolerance) that already
/// hosts `UIContextMenuInteraction` so long-press menus and Split View drags cooperate seamlessly.
enum T3DragInteractionHostResolver {
  @MainActor
  static func resolveHost(startingFrom base: UIView, maxDepth: Int = 4) -> UIView {
    let referenceBounds = base.bounds
    guard referenceBounds.width > 0, referenceBounds.height > 0 else {
      return base
    }
    var candidate: UIView = base
    for depth in 0...maxDepth {
      if candidate.interactions.contains(where: { $0 is UIContextMenuInteraction }) {
        return candidate
      }
      guard depth < maxDepth, let parent = candidate.superview else { break }
      let widthMatches = abs(parent.bounds.width - referenceBounds.width) <= 1.0
      let heightMatches = abs(parent.bounds.height - referenceBounds.height) <= 1.0
      guard widthMatches && heightMatches else { break }
      candidate = parent
    }
    return base
  }
}

/// Builds `NSItemProvider` + `UIDragItem` representations for images, animated GIFs, SVGs,
/// videos, audio, PDFs, Markdown, and generic host/workspace files.
enum T3MediaDragItemProvider {
  static func normalizeMime(_ mimeType: String?) -> String? {
    guard let raw = mimeType?.split(separator: ";", maxSplits: 1).first else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return trimmed.isEmpty ? nil : trimmed
  }

  static func utTypeForMime(_ mimeType: String?) -> UTType? {
    guard let mime = normalizeMime(mimeType) else { return nil }
    if mime == "image/svg+xml" { return .svg }
    if mime == "application/pdf" { return .pdf }
    if mime == "image/gif" { return .gif }
    if mime == "image/png" { return .png }
    if mime == "image/jpeg" || mime == "image/jpg" { return .jpeg }
    if mime == "image/webp" { return .webP }
    if mime == "image/heic" { return .heic }
    if mime == "image/heif" { return .heif }
    if mime == "text/markdown" || mime == "text/x-markdown" {
      return UTType(filenameExtension: "md") ?? .plainText
    }
    return UTType(mimeType: mime)
  }

  static func resolvePrimaryType(url: URL?, fileName: String?, mimeType: String?) -> UTType {
    if let byMime = utTypeForMime(mimeType), byMime != .data {
      return byMime
    }
    if let fileName {
      let ext = (fileName as NSString).pathExtension.lowercased()
      if !ext.isEmpty, let byExt = UTType(filenameExtension: ext) {
        return byExt
      }
    }
    if let url {
      let ext = url.pathExtension.lowercased()
      if !ext.isEmpty, let byExt = UTType(filenameExtension: ext) {
        return byExt
      }
      if url.scheme?.lowercased() == "data" {
        let raw = url.absoluteString
        if let comma = raw.firstIndex(of: ","), raw.count > 5 {
          let header = raw[raw.index(raw.startIndex, offsetBy: 5)..<comma]
          if let dataMime = header.split(separator: ";", maxSplits: 1).first.map(String.init),
             !dataMime.isEmpty,
             let type = utTypeForMime(dataMime)
          {
            return type
          }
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
         existingType.conforms(to: utType) || utType.conforms(to: existingType) || utType == .data
      {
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
      return buildDragItem(
        immediateURL: immediateURL,
        fileName: fileName,
        mimeType: mimeType,
        resolveURL: { immediateURL }
      )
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
        try await T3MediaDragURLRegistry.shared.resolveURL(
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

    return (UIDragItem(itemProvider: provider), prestageTask)
  }
}

final class HybridDraggableMediaView: HybridDraggableMediaViewSpec {
  typealias AllowedChildrenType = any View

  let view = DraggableMediaHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var url: String = "" {
    didSet { view.urlString = url }
  }
  var resolverId: String = "" {
    didSet { view.resolverId = resolverId }
  }
  var dragTarget: String = "" {
    didSet { view.dragTarget = dragTarget }
  }
  var fileName: String = "" {
    didSet { view.fileName = fileName }
  }
  var mimeType: String = "" {
    didSet { view.mimeType = mimeType }
  }
  var dragEnabled: Bool = true {
    didSet { view.dragEnabled = dragEnabled }
  }
  var dragCornerRadius: Double = 10 {
    didSet { view.cornerRadius = CGFloat(dragCornerRadius) }
  }
}

final class DraggableMediaHostView: UIView, UIDragInteractionDelegate {
  var urlString = "" { didSet { if urlString != oldValue { syncDragInteraction() } } }
  var resolverId = "" { didSet { if resolverId != oldValue { syncDragInteraction() } } }
  var dragTarget = "" { didSet { if dragTarget != oldValue { syncDragInteraction() } } }
  var fileName = ""
  var mimeType = ""
  var dragEnabled = true { didSet { if dragEnabled != oldValue { syncDragInteraction() } } }
  var cornerRadius: CGFloat = 10

  private weak var attachedHostView: UIView?
  private var dragInteraction: UIDragInteraction?
  private var activePrestageTasks: [Task<URL, Error>] = []

  deinit {
    MainActor.assumeIsolated {
      detachInteraction()
    }
  }

  override func willMove(toSuperview newSuperview: UIView?) {
    if newSuperview == nil || newSuperview !== superview {
      detachInteraction()
    }
    super.willMove(toSuperview: newSuperview)
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    syncDragInteraction()
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    if newWindow == nil {
      detachInteraction()
    }
    super.willMove(toWindow: newWindow)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncDragInteraction()
    if window != nil {
      DispatchQueue.main.async { [weak self] in
        self?.syncDragInteraction()
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    syncDragInteraction()
  }

  private func hasValidSource() -> Bool {
    parseT3MediaDragURL(urlString) != nil || (!resolverId.isEmpty && !dragTarget.isEmpty)
  }

  private func detachInteraction() {
    if let interaction = dragInteraction, let host = attachedHostView {
      host.removeInteraction(interaction)
    }
    dragInteraction = nil
    attachedHostView = nil
  }

  private func syncDragInteraction() {
    let shouldEnable = dragEnabled && window != nil && hasValidSource()
    guard shouldEnable else {
      detachInteraction()
      return
    }
    let host = T3DragInteractionHostResolver.resolveHost(startingFrom: self)
    if attachedHostView !== host {
      detachInteraction()
      let interaction = UIDragInteraction(delegate: self)
      interaction.isEnabled = true
      host.addInteraction(interaction)
      dragInteraction = interaction
      attachedHostView = host
    } else {
      dragInteraction?.isEnabled = true
    }
  }

  private static func isActivelyPinchZoomed(_ view: UIView) -> Bool {
    var cursor: UIView? = view
    for _ in 0..<4 {
      guard let current = cursor else { break }
      let t = current.transform
      let scaleX = hypot(t.a, t.c)
      let scaleY = hypot(t.b, t.d)
      if scaleX > 1.02 || scaleY > 1.02 {
        return true
      }
      cursor = current.superview
    }
    return false
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    guard dragEnabled else { return [] }
    if let host = attachedHostView, Self.isActivelyPinchZoomed(host) {
      return []
    }
    guard let built = T3MediaDragItemProvider.makeLazyDragItem(
      immediateURL: parseT3MediaDragURL(urlString),
      resolverId: resolverId.isEmpty ? nil : resolverId,
      dragTarget: dragTarget.isEmpty ? nil : dragTarget,
      fileName: fileName.isEmpty ? nil : fileName,
      mimeType: mimeType.isEmpty ? nil : mimeType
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
    guard let targetView = attachedHostView ?? interaction.view,
          targetView.window != nil,
          !targetView.bounds.isEmpty
    else {
      return nil
    }
    let parameters = UIDragPreviewParameters()
    parameters.backgroundColor = .clear
    let radius = cornerRadius > 0 ? cornerRadius : targetView.layer.cornerRadius
    if radius > 0 {
      parameters.visiblePath = UIBezierPath(
        roundedRect: targetView.bounds,
        cornerRadius: radius
      )
    }
    return UITargetedDragPreview(view: targetView, parameters: parameters)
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
