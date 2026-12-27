import AppIntents
import Foundation
#if canImport(T3NativeControls)
internal import T3NativeControls
#endif

@available(iOS 18.0, *)
enum T3ControlDestination: String, AppEnum {
  case newThread

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Destination"
  static let caseDisplayRepresentations: [T3ControlDestination: DisplayRepresentation] = [
    .newThread: "New Thread"
  ]
}

/// Control Center, Lock Screen, and Action Button control intent.
/// Conforms to `OpenIntent` and compiles into both the host app and widget extension targets so
/// iOS opens the containing app when the control is tapped.
@available(iOS 18.0, *)
struct OpenNewThreadControlIntent: OpenIntent {
  static let title: LocalizedStringResource = "New Thread"
  static let description = IntentDescription("Opens T3 Code straight to a new thread.")
  static let isDiscoverable = false

  @Parameter(title: "Destination", default: .newThread)
  var target: T3ControlDestination

  init() {}

  func perform() async throws -> some IntentResult {
    #if canImport(T3NativeControls)
    T3AppIntentNavigationStore.shared.enqueue(href: "/new")
    #endif
    return .result()
  }
}
