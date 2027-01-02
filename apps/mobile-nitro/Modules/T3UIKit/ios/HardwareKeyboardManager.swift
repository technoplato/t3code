internal import Foundation
internal import ObjectiveC
internal import NitroModules
public import UIKit

private struct T3CustomShortcutBinding: Decodable {
  let command: String
  let key: String
  let meta: Bool
  let ctrl: Bool
  let alt: Bool
  let shift: Bool
  let mod: Bool
  let title: String?
}

/// Global hardware keyboard command manager for T3 Nitro.
/// `AppDelegate` exposes its `keyCommands` so shortcuts work across every tab, pushed screen,
/// focused text field, and presented sheet without injecting hidden first-responder views.
@MainActor
public final class T3HardwareKeyboardManager {
  public static let shared = T3HardwareKeyboardManager()
  public static let commandSelector = Selector(("handleT3HardwareKeyboardCommand:"))

  private var enabledCommands = Set<String>()
  private var customBindings: [String: T3CustomShortcutBinding] = [:]
  private var listener: (any Callback<(String), Void>)?
  private var captureActive = false
  private var captureListener: (any Callback<(String), Void>)?
  private var cachedCommands: [UIKeyCommand]?
  private var jumpModifierMonitor: T3JumpModifierMonitor?
  private var jumpModifierReported = false

  private init() {}

  func configure(enabledCommands: [String], onCommand: (any Callback<(String), Void>)?) {
    let next = Set(enabledCommands)
    self.listener = onCommand
    ensureMonitor()
    if next != self.enabledCommands {
      self.enabledCommands = next
      self.cachedCommands = nil
    }
  }

  func setCustomBindings(json: String) {
    guard let data = json.data(using: .utf8),
      let decoded = try? JSONDecoder().decode([T3CustomShortcutBinding].self, from: data)
    else {
      customBindings = [:]
      cachedCommands = nil
      return
    }
    var next: [String: T3CustomShortcutBinding] = [:]
    for entry in decoded {
      next[entry.command] = entry
    }
    customBindings = next
    cachedCommands = nil
  }

  func setCapture(active: Bool, onCapturedShortcut: (any Callback<(String), Void>)?) {
    ensureMonitor()
    captureActive = active
    captureListener = active ? onCapturedShortcut : nil
    cachedCommands = nil
    jumpModifierMonitor?.setCaptureHandler(
      active
        ? { [weak self] shortcut in
            MainActor.assumeIsolated {
              self?.captureListener?.callAndForget(shortcut)
            }
          }
        : nil
    )
  }

  private func ensureMonitor() {
    if jumpModifierMonitor == nil {
      jumpModifierMonitor = T3JumpModifierMonitor { held in
        MainActor.assumeIsolated { T3HardwareKeyboardManager.shared.jumpModifierChanged(held) }
      }
    }
  }

  public func keyCommands() -> [UIKeyCommand]? {
    if captureActive { return nil }
    guard listener != nil, !enabledCommands.isEmpty else { return nil }
    if let cachedCommands { return cachedCommands }
    var commands: [UIKeyCommand] = []
    let add = { (id: String, defaultInput: String, defaultModifiers: UIKeyModifierFlags, title: String) in
      guard self.enabledCommands.contains(id) else { return }
      let resolvedInput: String
      let resolvedModifiers: UIKeyModifierFlags
      if let custom = self.customBindings[id] {
        guard let mappedInput = Self.uiKeyInput(for: custom.key) else { return }
        resolvedInput = mappedInput
        resolvedModifiers = Self.uiKeyModifiers(for: custom)
      } else {
        resolvedInput = defaultInput
        resolvedModifiers = defaultModifiers
      }
      let command = UIKeyCommand(
        title: title,
        image: nil,
        action: Self.commandSelector,
        input: resolvedInput,
        modifierFlags: resolvedModifiers,
        propertyList: id)
      command.discoverabilityTitle = title
      command.wantsPriorityOverSystemBehavior = true
      commands.append(command)
    }

    add("commandPalette", "k", .command, "Command Palette")
    add("newTask", "n", .command, "New Thread")
    if UIApplication.shared.supportsMultipleScenes {
      add("newWindow", "n", [.command, .shift], "New Window")
    }
    add("focusSearch", "f", .command, "Find")
    add("paletteNext", UIKeyCommand.inputDownArrow, [], "Next Result")
    add("palettePrevious", UIKeyCommand.inputUpArrow, [], "Previous Result")
    add("paletteSubmit", "\r", [], "Select Result")
    add("paletteDismiss", UIKeyCommand.inputEscape, [], "Close Command Palette")
    add("previousImage", UIKeyCommand.inputLeftArrow, [], "Previous Image")
    add("nextImage", UIKeyCommand.inputRightArrow, [], "Next Image")
    add("back", "[", .command, "Back")
    add("files", "f", [.command, .shift], "Open Files")
    add("terminal", "t", [.command, .shift], "Open Terminal")
    add("review", "r", [.command, .shift], "Open Review")
    add("copyThreadReference", "c", [.command, .shift], "Copy PR Link or Thread")
    add("toggleSidebar", "\\", .command, "Toggle Sidebar")
    add("toggleInspector", "i", [.command, .alternate], "Toggle Inspector")
    add(
      "toggleFullscreenComposer",
      "x",
      [.command, .alternate],
      "Toggle Full-Screen Composer")
    add(
      "toggleCaptainThreads",
      "f",
      [.command, .alternate],
      "Toggle Live Threads on Captain Card")
    add(
      "toggleTandemListen",
      "l",
      [.command, .alternate],
      "Toggle Tandem Listen")
    if !enabledCommands.contains("paletteDismiss") {
      add("exitFullscreenComposer", UIKeyCommand.inputEscape, [], "Exit Full-Screen Composer")
    }
    add("cycleHost", "h", [.command, .shift], "Next Machine")
    add("previousMessage", UIKeyCommand.inputUpArrow, .command, "Previous Message")
    add("nextMessage", UIKeyCommand.inputDownArrow, .command, "Next Message")
    add("jumpToLastRead", "u", [.command, .shift], "Jump to Last-Read Message")
    add("returnToOrigin", UIKeyCommand.inputUpArrow, [.command, .alternate], "Back to Previous Message")
    add("scrollToEnd", UIKeyCommand.inputDownArrow, [.command, .alternate], "Scroll to End")
    for index in 1...9 {
      add("thread.jump.\(index)", String(index), .command, "Go to Thread \(index)")
    }
    let dynamicCaptainEntries = customBindings.values
      .filter { $0.command.hasPrefix("captain.open.") && enabledCommands.contains($0.command) }
      .sorted { $0.command < $1.command }
    for entry in dynamicCaptainEntries {
      guard let mappedInput = Self.uiKeyInput(for: entry.key) else { continue }
      let title = entry.title.flatMap { $0.isEmpty ? nil : $0 } ?? "Open Captain"
      let command = UIKeyCommand(
        title: title,
        image: nil,
        action: Self.commandSelector,
        input: mappedInput,
        modifierFlags: Self.uiKeyModifiers(for: entry),
        propertyList: entry.command)
      command.discoverabilityTitle = title
      command.wantsPriorityOverSystemBehavior = true
      commands.append(command)
    }

    cachedCommands = commands
    return commands
  }

  private static func uiKeyInput(for key: String) -> String? {
    let normalized = key.lowercased()
    if normalized.isEmpty { return nil }
    switch normalized {
    case "arrowup": return UIKeyCommand.inputUpArrow
    case "arrowdown": return UIKeyCommand.inputDownArrow
    case "arrowleft": return UIKeyCommand.inputLeftArrow
    case "arrowright": return UIKeyCommand.inputRightArrow
    case "escape", "esc": return UIKeyCommand.inputEscape
    case "space", " ": return " "
    case "enter": return "\r"
    case "tab": return "\t"
    case "pageup": return UIKeyCommand.inputPageUp
    case "pagedown": return UIKeyCommand.inputPageDown
    case "home": return UIKeyCommand.inputHome
    case "end": return UIKeyCommand.inputEnd
    default: return normalized
    }
  }

  private static func uiKeyModifiers(for binding: T3CustomShortcutBinding) -> UIKeyModifierFlags {
    var flags: UIKeyModifierFlags = []
    if binding.meta || binding.mod { flags.insert(.command) }
    if binding.ctrl { flags.insert(.control) }
    if binding.alt { flags.insert(.alternate) }
    if binding.shift { flags.insert(.shift) }
    return flags
  }

  public func canPerform(sender: Any?) -> Bool {
    if captureActive { return false }
    guard listener != nil, let command = sender as? UIKeyCommand,
      let id = command.propertyList as? String, enabledCommands.contains(id)
    else { return false }
    if id == "previousImage" || id == "nextImage",
      activeFirstResponder() is UITextInput {
      return false
    }
    if id.hasPrefix("captain.open."),
      command.modifierFlags.intersection([.command, .control, .alternate]).isEmpty,
      activeFirstResponder() is UITextInput {
      return false
    }
    if id == "previousMessage" || id == "nextMessage",
      activeTextInputHasNonEmptyText() {
      return false
    }
    if id == "exitFullscreenComposer"
      && (enabledCommands.contains("paletteDismiss")
        || HybridT3UIKit.hasPresentedSheets
        || keyWindow()?.rootViewController?.presentedViewController != nil)
    {
      return false
    }
    if id == "commandPalette" || id == "paletteNext" || id == "palettePrevious"
      || id == "paletteSubmit" || id == "paletteDismiss" || id == "toggleFullscreenComposer"
      || id == "exitFullscreenComposer" || id == "toggleTandemListen" || id == "jumpToLastRead"
      || id == "returnToOrigin" || id == "scrollToEnd" || id == "toggleCaptainThreads"
      || id.hasPrefix("captain.open."),
      let input = activeFirstResponder() as? UITextInput,
      input.markedTextRange != nil {
      return false
    }
    return true
  }

  public func handle(_ command: UIKeyCommand) {
    if captureActive { return }
    guard let id = command.propertyList as? String, enabledCommands.contains(id) else { return }
    listener?.callAndForget(id)
  }

  private func jumpModifierChanged(_ held: Bool) {
    if captureActive { return }
    if held, !enabledCommands.contains("thread.jump.1") { return }
    if held == jumpModifierReported { return }
    jumpModifierReported = held
    listener?.callAndForget(held ? "threadJumpHold" : "threadJumpRelease")
  }

  private func keyWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
  }

  private func activeFirstResponder() -> UIResponder? {
    keyWindow()?.t3FirstResponder
  }

  private func activeTextInputHasNonEmptyText() -> Bool {
    guard let input = activeFirstResponder() as? UITextInput else { return false }
    if input.markedTextRange != nil || input.hasText { return true }
    if let range = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument),
       let text = input.text(in: range),
       !text.isEmpty {
      return true
    }
    return false
  }
}

private extension UIView {
  var t3FirstResponder: UIResponder? {
    if isFirstResponder { return self }
    for subview in subviews {
      if let responder = subview.t3FirstResponder { return responder }
    }
    return nil
  }
}

/// Reports ⌘ held on its own, and captures a single shortcut chord while keybinding capture is active.
final class T3JumpModifierMonitor {
  private static let monitors = NSHashTable<T3JumpModifierMonitor>.weakObjects()
  private static let digitKeys: Set<UIKeyboardHIDUsage> = [
    .keyboard1, .keyboard2, .keyboard3, .keyboard4, .keyboard5, .keyboard6, .keyboard7,
    .keyboard8, .keyboard9,
  ]
  private static let installSendEventHook: Void = {
    guard
      let original = class_getInstanceMethod(
        UIApplication.self, #selector(UIApplication.sendEvent(_:))),
      let hook = class_getInstanceMethod(
        UIApplication.self, #selector(UIApplication.t3JumpModifierSendEvent(_:)))
    else { return }
    method_exchangeImplementations(original, hook)
  }()

  private let onChange: (Bool) -> Void
  private var onCapture: ((String) -> Void)?
  private var held = false
  private var observer: NSObjectProtocol?

  init(onChange: @escaping (Bool) -> Void) {
    self.onChange = onChange
    _ = T3JumpModifierMonitor.installSendEventHook
    T3JumpModifierMonitor.monitors.add(self)
    // A release while another app is in front never arrives.
    observer = NotificationCenter.default.addObserver(
      forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
    ) { [weak self] _ in
      self?.set(false)
    }
  }

  deinit {
    if let observer { NotificationCenter.default.removeObserver(observer) }
  }

  func setCaptureHandler(_ handler: ((String) -> Void)?) {
    onCapture = handler
    if handler != nil { set(false) }
  }

  fileprivate static func observe(_ event: UIPressesEvent) -> Bool {
    var captured = false
    for monitor in monitors.allObjects {
      if monitor.observeCapture(event) {
        captured = true
      }
      monitor.observe(event)
    }
    return captured
  }

  private func observeCapture(_ event: UIPressesEvent) -> Bool {
    guard let onCapture else { return false }
    for press in event.allPresses {
      guard press.phase == .began, let key = press.key else { continue }
      if let shortcut = Self.canonicalShortcut(for: key) {
        onCapture(shortcut)
        return true
      }
    }
    return false
  }

  private static func canonicalShortcut(for key: UIKey) -> String? {
    switch key.keyCode {
    case .keyboardLeftGUI, .keyboardRightGUI,
         .keyboardLeftControl, .keyboardRightControl,
         .keyboardLeftShift, .keyboardRightShift,
         .keyboardLeftAlt, .keyboardRightAlt,
         .keyboardCapsLock:
      return nil
    default:
      break
    }
    let token: String
    switch key.keyCode {
    case .keyboardEscape: token = "esc"
    case .keyboardReturnOrEnter, .keypadEnter: token = "enter"
    case .keyboardTab: token = "tab"
    case .keyboardSpacebar: token = "space"
    case .keyboardDeleteOrBackspace: token = "backspace"
    case .keyboardDeleteForward: token = "delete"
    case .keyboardUpArrow: token = "arrowup"
    case .keyboardDownArrow: token = "arrowdown"
    case .keyboardLeftArrow: token = "arrowleft"
    case .keyboardRightArrow: token = "arrowright"
    case .keyboardHome: token = "home"
    case .keyboardEnd: token = "end"
    case .keyboardPageUp: token = "pageup"
    case .keyboardPageDown: token = "pagedown"
    case .keyboardF1: token = "f1"
    case .keyboardF2: token = "f2"
    case .keyboardF3: token = "f3"
    case .keyboardF4: token = "f4"
    case .keyboardF5: token = "f5"
    case .keyboardF6: token = "f6"
    case .keyboardF7: token = "f7"
    case .keyboardF8: token = "f8"
    case .keyboardF9: token = "f9"
    case .keyboardF10: token = "f10"
    case .keyboardF11: token = "f11"
    case .keyboardF12: token = "f12"
    default:
      let chars = key.charactersIgnoringModifiers.lowercased()
      guard chars.count == 1 else { return nil }
      token = chars == " " ? "space" : chars
    }
    var parts: [String] = []
    let flags = key.modifierFlags
    if flags.contains(.command) { parts.append("mod") }
    if flags.contains(.control) { parts.append("ctrl") }
    if flags.contains(.alternate) { parts.append("alt") }
    if flags.contains(.shift) { parts.append("shift") }
    parts.append(token)
    return parts.joined(separator: "+")
  }

  private func observe(_ event: UIPressesEvent) {
    for press in event.allPresses {
      guard let key = press.key else { continue }
      let isCommand = key.keyCode == .keyboardLeftGUI || key.keyCode == .keyboardRightGUI
      switch press.phase {
      case .began:
        if isCommand {
          set(key.modifierFlags.subtracting([.command, .alphaShift, .numericPad]).isEmpty)
        } else if !T3JumpModifierMonitor.digitKeys.contains(key.keyCode) {
          // Any key but a digit makes this another shortcut; a digit keeps the hints up.
          set(false)
        }
      case .ended, .cancelled:
        if isCommand { set(false) }
      default:
        break
      }
    }
  }

  private func set(_ next: Bool) {
    guard held != next else { return }
    held = next
    onChange(next)
  }
}

extension UIApplication {
  /// Swapped with `sendEvent(_:)`, so this call runs the original.
  @objc fileprivate func t3JumpModifierSendEvent(_ event: UIEvent) {
    if let presses = event as? UIPressesEvent, T3JumpModifierMonitor.observe(presses) {
      return
    }
    t3JumpModifierSendEvent(event)
  }
}
