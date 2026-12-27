import AppIntents
import Foundation
#if canImport(T3NativeControls)
internal import T3NativeControls
#endif

/// Parameter-free action for Shortcuts (including Add to Home Screen), Siri, Spotlight, and the
/// Action Button.
@available(iOS 18.0, *)
struct OpenNewThreadIntent: AppIntent {
  static let title: LocalizedStringResource = "New Thread"
  static let description = IntentDescription(
    "Opens T3 Code straight to a new thread.",
    categoryName: "Threads",
    searchKeywords: ["T3", "T3 Code", "new thread", "new chat", "compose", "agent"]
  )

  @available(iOS, introduced: 18.0, deprecated: 26.0)
  static var openAppWhenRun: Bool { true }

  @available(iOS 26.0, *)
  static var supportedModes: IntentModes { .foreground(.immediate) }

  func perform() async throws -> some IntentResult {
    #if canImport(T3NativeControls)
    T3AppIntentNavigationStore.shared.enqueue(href: "/new")
    #endif
    return .result()
  }
}

@available(iOS 18.0, *)
struct T3AppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: OpenNewThreadIntent(),
      phrases: [
        "New thread in \(.applicationName)",
        "Start a new thread in \(.applicationName)",
        "Start a chat in \(.applicationName)"
      ],
      shortTitle: "New Thread",
      systemImageName: "square.and.pencil"
    )
  }
}
