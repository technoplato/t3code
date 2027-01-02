import CryptoKit
import Foundation

/// Bounded LRU disk cache for downloaded PDFs under `Caches/t3-pdf-cache/`.
///
/// - Enforces both byte (150 MB) and entry-count (40 PDFs) ceilings.
/// - Writes atomically via same-directory `.part` files before moving into place.
/// - Tracks HTTP `ETag` / `Last-Modified` validators for external `http(s)://` URLs.
/// - Ref-counts active pinned keys so a PDF open in Quick Look or WebView is never evicted.
final class T3PdfDiskCache: @unchecked Sendable {
  static let shared = T3PdfDiskCache()

  static let defaultMaxBytes: Int64 = 150 * 1024 * 1024
  static let defaultMaxEntries: Int = 40

  private struct Entry: Codable {
    let key: String
    let digest: String
    let relativePath: String
    var sizeBytes: Int64
    var lastAccessedAtMs: Int64
    var etag: String?
    var lastModified: String?
  }

  private let queue = DispatchQueue(label: "com.t3code.pdf-disk-cache")
  private let fileManager = FileManager.default
  private let maxBytes: Int64
  private let maxEntries: Int
  let directoryURL: URL
  private let manifestURL: URL
  private var entries: [String: Entry] = [:]
  private var pinnedCounts: [String: Int] = [:]

  init(
    directoryURL: URL? = nil,
    maxBytes: Int64 = T3PdfDiskCache.defaultMaxBytes,
    maxEntries: Int = T3PdfDiskCache.defaultMaxEntries
  ) {
    let base = directoryURL
      ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        .appendingPathComponent("t3-pdf-cache", isDirectory: true)
    self.directoryURL = base
    self.manifestURL = base.appendingPathComponent("manifest.json", isDirectory: false)
    self.maxBytes = max(0, maxBytes)
    self.maxEntries = max(0, maxEntries)
    queue.sync {
      ensureDirectory()
      loadManifest()
      cleanupOrphanPartFiles()
    }
  }

  static func isExternalUrlKey(_ key: String) -> Bool {
    key.hasPrefix("t3-pdf:url:")
  }

  static func sha256Hex(_ value: String) -> String {
    let digest = SHA256.hash(data: Data(value.utf8))
    return digest.map { String(format: "%02x", $0) }.joined()
  }

  static func sanitizedPdfFileName(_ rawTitle: String) -> String {
    let component = URL(fileURLWithPath: rawTitle).lastPathComponent as NSString
    let stem = component.deletingPathExtension
    var cleaned = String(stem.prefix(60))
      .components(separatedBy: .controlCharacters)
      .joined(separator: "_")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: ":", with: "_")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    while cleaned.utf8.count > 180 {
      cleaned.removeLast()
    }
    if cleaned.isEmpty || cleaned.allSatisfy({ $0 == "." }) {
      cleaned = "Document"
    }
    return "\(cleaned).pdf"
  }

  func containsURL(_ fileURL: URL) -> Bool {
    let standardizedDir = directoryURL.standardizedFileURL.path
    let standardizedFile = fileURL.standardizedFileURL.path
    return standardizedFile.hasPrefix(standardizedDir + "/")
  }

  /// Synchronous check for JS: true when a non-external revisioned PDF is already cached on disk.
  func hasReusableCachedFile(forKey key: String) -> Bool {
    guard !key.isEmpty, !Self.isExternalUrlKey(key) else { return false }
    return queue.sync {
      guard let entry = entries[key] else { return false }
      let fileURL = directoryURL.appendingPathComponent(entry.relativePath, isDirectory: false)
      return fileManager.isReadableFile(atPath: fileURL.path)
    }
  }

  func cachedFileURL(forKey key: String) -> URL? {
    guard !key.isEmpty else { return nil }
    return queue.sync {
      guard var entry = entries[key] else { return nil }
      let fileURL = directoryURL.appendingPathComponent(entry.relativePath, isDirectory: false)
      guard fileManager.isReadableFile(atPath: fileURL.path) else {
        entries.removeValue(forKey: key)
        saveManifestLocked()
        return nil
      }
      entry.lastAccessedAtMs = nowMs()
      entries[key] = entry
      saveManifestLocked()
      return fileURL
    }
  }

  func validators(forKey key: String) -> (etag: String?, lastModified: String?, fileURL: URL?) {
    guard !key.isEmpty else { return (nil, nil, nil) }
    return queue.sync {
      guard let entry = entries[key] else { return (nil, nil, nil) }
      let fileURL = directoryURL.appendingPathComponent(entry.relativePath, isDirectory: false)
      guard fileManager.isReadableFile(atPath: fileURL.path) else {
        entries.removeValue(forKey: key)
        saveManifestLocked()
        return (nil, nil, nil)
      }
      return (entry.etag, entry.lastModified, fileURL)
    }
  }

  /// Pins an existing cached file so LRU eviction cannot delete it while open.
  func pin(key: String) -> URL? {
    guard !key.isEmpty else { return nil }
    return queue.sync {
      guard var entry = entries[key] else { return nil }
      let fileURL = directoryURL.appendingPathComponent(entry.relativePath, isDirectory: false)
      guard fileManager.isReadableFile(atPath: fileURL.path) else {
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

  func unpin(key: String) {
    guard !key.isEmpty else { return }
    queue.sync {
      guard let count = pinnedCounts[key] else { return }
      if count <= 1 {
        pinnedCounts.removeValue(forKey: key)
      } else {
        pinnedCounts[key] = count - 1
      }
      evictIfNeededLocked()
      saveManifestLocked()
    }
  }

  func makePartFileURL() -> URL {
    queue.sync {
      ensureDirectory()
      return directoryURL.appendingPathComponent("part-\(UUID().uuidString).part", isDirectory: false)
    }
  }

  /// Atomically promotes a validated `.part` file into the bounded LRU cache.
  func promote(
    partFile: URL,
    key: String,
    title: String,
    etag: String? = nil,
    lastModified: String? = nil,
    pin: Bool = false
  ) throws -> URL {
    try queue.sync {
      ensureDirectory()
      let digest = Self.sha256Hex(key)
      let fileName = Self.sanitizedPdfFileName(title)
      let entryDir = directoryURL.appendingPathComponent(digest, isDirectory: true)
      try fileManager.createDirectory(at: entryDir, withIntermediateDirectories: true)
      let destination = entryDir.appendingPathComponent(fileName, isDirectory: false)

      if fileManager.fileExists(atPath: destination.path) {
        _ = try fileManager.replaceItemAt(destination, withItemAt: partFile)
      } else {
        // Remove any prior differently-named file inside this digest folder if unpinned.
        if let existing = entries[key] {
          let previous = directoryURL.appendingPathComponent(existing.relativePath, isDirectory: false)
          if previous.standardizedFileURL != destination.standardizedFileURL,
             pinnedCounts[key, default: 0] == 0 {
            try? fileManager.removeItem(at: previous)
          }
        }
        try fileManager.moveItem(at: partFile, to: destination)
      }

      let attributes = try? fileManager.attributesOfItem(atPath: destination.path)
      let sizeBytes = (attributes?[.size] as? NSNumber)?.int64Value ?? 0
      let relativePath = "\(digest)/\(fileName)"
      entries[key] = Entry(
        key: key,
        digest: digest,
        relativePath: relativePath,
        sizeBytes: sizeBytes,
        lastAccessedAtMs: nowMs(),
        etag: etag,
        lastModified: lastModified
      )
      if pin {
        pinnedCounts[key, default: 0] += 1
      }
      evictIfNeededLocked(protectingKey: key)
      saveManifestLocked()
      return destination
    }
  }

  /// Stores in-memory PDF bytes (e.g. from inline thumbnail rendering) atomically into the disk cache.
  @discardableResult
  func storeData(
    _ data: Data,
    key: String,
    title: String = "Document.pdf",
    etag: String? = nil,
    lastModified: String? = nil
  ) -> URL? {
    guard !key.isEmpty, !data.isEmpty, Int64(data.count) <= maxBytes else { return nil }
    let part = makePartFileURL()
    do {
      try data.write(to: part, options: .atomic)
      return try promote(
        partFile: part,
        key: key,
        title: title,
        etag: etag,
        lastModified: lastModified,
        pin: false
      )
    } catch {
      try? fileManager.removeItem(at: part)
      return nil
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

  // MARK: - Private helpers (must run on `queue`)

  private func ensureDirectory() {
    if !fileManager.fileExists(atPath: directoryURL.path) {
      try? fileManager.createDirectory(at: directoryURL, withIntermediateDirectories: true)
    }
  }

  private func nowMs() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1000.0)
  }

  private func loadManifest() {
    guard let data = try? Data(contentsOf: manifestURL),
          let decoded = try? JSONDecoder().decode([String: Entry].self, from: data)
    else {
      entries = [:]
      return
    }
    var valid: [String: Entry] = [:]
    for (key, entry) in decoded {
      let fileURL = directoryURL.appendingPathComponent(entry.relativePath, isDirectory: false)
      if fileManager.isReadableFile(atPath: fileURL.path) {
        valid[key] = entry
      }
    }
    entries = valid
  }

  private func saveManifestLocked() {
    guard let data = try? JSONEncoder().encode(entries) else { return }
    try? data.write(to: manifestURL, options: .atomic)
  }

  private func cleanupOrphanPartFiles() {
    guard let items = try? fileManager.contentsOfDirectory(
      at: directoryURL,
      includingPropertiesForKeys: nil
    ) else { return }
    for item in items where item.pathExtension == "part" {
      try? fileManager.removeItem(at: item)
    }
  }

  private func evictIfNeededLocked(protectingKey: String? = nil) {
    var totalBytes: Int64 = 0
    for entry in entries.values {
      totalBytes += max(0, entry.sizeBytes)
    }
    guard totalBytes > maxBytes || entries.count > maxEntries else { return }

    let evictable = entries.values
      .filter { entry in
        if entry.key == protectingKey { return false }
        return pinnedCounts[entry.key, default: 0] == 0
      }
      .sorted { lhs, rhs in
        if lhs.lastAccessedAtMs != rhs.lastAccessedAtMs {
          return lhs.lastAccessedAtMs < rhs.lastAccessedAtMs
        }
        return lhs.key < rhs.key
      }

    var currentCount = entries.count
    for candidate in evictable {
      if totalBytes <= maxBytes && currentCount <= maxEntries { break }
      entries.removeValue(forKey: candidate.key)
      let folderURL = directoryURL.appendingPathComponent(candidate.digest, isDirectory: true)
      try? fileManager.removeItem(at: folderURL)
      totalBytes = max(0, totalBytes - max(0, candidate.sizeBytes))
      currentCount -= 1
    }
  }
}
