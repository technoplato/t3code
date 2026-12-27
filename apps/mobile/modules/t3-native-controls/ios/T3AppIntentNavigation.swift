import Foundation

/// Buffers in-process App Intent navigation targets until JS subscribes, then emits them live.
/// Compiled into `T3NativeControls` so `AppIntent` / `OpenIntent` types in the host app can hand
/// `/new` straight to React Navigation without bouncing through the public URL scheme.
public final class T3AppIntentNavigationStore: @unchecked Sendable {
  public static let shared = T3AppIntentNavigationStore()

  private let lock = NSLock()
  private var pendingHrefs: [String] = []
  private var listener: ((String) -> Void)?
  private var listenerToken: ObjectIdentifier?

  public func enqueue(href: String) {
    let trimmed = href.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    let activeListener: ((String) -> Void)? = lock.withLock {
      if let listener {
        return listener
      }
      pendingHrefs.append(trimmed)
      return nil
    }
    activeListener?(trimmed)
  }

  func startListening(owner: AnyObject, _ listener: @escaping (String) -> Void) -> [String] {
    let token = ObjectIdentifier(owner)
    return lock.withLock {
      self.listener = listener
      self.listenerToken = token
      defer { pendingHrefs.removeAll() }
      return pendingHrefs
    }
  }

  func stopListening(owner: AnyObject) {
    let token = ObjectIdentifier(owner)
    lock.withLock {
      guard listenerToken == token else { return }
      listener = nil
      listenerToken = nil
    }
  }
}
