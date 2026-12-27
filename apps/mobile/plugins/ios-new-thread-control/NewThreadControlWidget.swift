import AppIntents
import SwiftUI
import WidgetKit

/// New Thread control for the Lock Screen, Control Center, and Action Button.
@available(iOS 18.0, *)
struct NewThreadControlWidget: ControlWidget {
  static let kind = "T3NewThreadControl"

  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: Self.kind) {
      ControlWidgetButton(action: OpenNewThreadControlIntent()) {
        Label("New Thread", systemImage: "square.and.pencil")
      }
    }
    .displayName("New Thread")
    .description("Opens T3 Code straight to a new thread.")
  }
}
