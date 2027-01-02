import ExpoModulesCore
import UIKit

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

public final class T3KeyboardCommandsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3KeyboardCommands")

    View(T3KeyboardCommandsView.self) {
      Prop("enabledCommands") { (view: T3KeyboardCommandsView, commands: [String]) in
        view.setEnabledCommands(commands)
      }
      Prop("customBindingsJson") { (view: T3KeyboardCommandsView, json: String) in
        view.setCustomBindingsJson(json)
      }
      Prop("captureNextKey") { (view: T3KeyboardCommandsView, active: Bool) in
        view.setCaptureNextKey(active)
      }
      Events("onCommand", "onCapturedShortcut")
    }
  }
}

public final class T3KeyboardCommandsView: ExpoView {
  let onCommand = EventDispatcher()
  let onCapturedShortcut = EventDispatcher()
  private var enabledCommands = Set<String>()
  private var customBindings: [String: T3CustomShortcutBinding] = [:]
  private var captureNextKey = false
  private let shortcutInputView = UIView(frame: .zero)
  private var jumpModifierMonitor: T3JumpModifierMonitor?
  private var jumpModifierReported = false

  public override var canBecomeFirstResponder: Bool { true }

  // This responder handles hardware shortcuts, so reclaiming it must not show a software keyboard.
  public override var inputView: UIView? { shortcutInputView }

  public override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if captureNextKey { return false }
    guard action == #selector(handleKeyCommand(_:)),
      let command = sender as? UIKeyCommand,
      let id = command.propertyList as? String,
      enabledCommands.contains(id)
    else {
      return super.canPerformAction(action, withSender: sender)
    }
    if id == "previousImage" || id == "nextImage",
       window?.t3FirstResponder is UITextInput {
      return false
    }
    if id.hasPrefix("captain.open."),
       command.modifierFlags.intersection([.command, .control, .alternate]).isEmpty,
       window?.t3FirstResponder is UITextInput {
      return false
    }
    if id == "previousMessage" || id == "nextMessage",
       t3ActiveTextInputHasNonEmptyText(window?.t3FirstResponder) {
      return false
    }
    if id == "exitFullscreenComposer"
        && (enabledCommands.contains("paletteDismiss")
            || window?.rootViewController?.presentedViewController != nil) {
      return false
    }
    if id == "commandPalette"
        || id == "paletteNext"
        || id == "palettePrevious"
        || id == "paletteSubmit"
        || id == "paletteDismiss"
        || id == "toggleFullscreenComposer"
        || id == "exitFullscreenComposer"
        || id == "toggleTandemListen"
        || id == "jumpToLastRead"
        || id == "returnToOrigin"
        || id == "scrollToEnd"
        || id == "toggleCaptainThreads"
        || id.hasPrefix("captain.open."),
       let input = window?.t3FirstResponder as? UITextInput,
       input.markedTextRange != nil {
      return false
    }
    return true
  }

  public override var keyCommands: [UIKeyCommand]? {
    if captureNextKey { return nil }
    let supportsDesktopShortcuts =
      traitCollection.userInterfaceIdiom == .pad || T3VisionRuntime.isRunningOnVision
    var commands = [
      enabledCommand("newTask", input: "n", modifiers: .command, title: "New Thread"),
      enabledCommand("focusSearch", input: "f", modifiers: .command, title: "Find in Current View"),
      supportsDesktopShortcuts
        ? enabledCommand("commandPalette", input: "k", modifiers: .command, title: "Open Command Palette")
        : enabledCommand("focusSearch", input: "k", modifiers: .command, title: "Focus Search"),
      enabledCommand("paletteNext", input: UIKeyCommand.inputDownArrow, modifiers: [], title: "Next Palette Result"),
      enabledCommand("palettePrevious", input: UIKeyCommand.inputUpArrow, modifiers: [], title: "Previous Palette Result"),
      enabledCommand("paletteSubmit", input: "\r", modifiers: [], title: "Select Palette Option"),
      enabledCommand("paletteDismiss", input: UIKeyCommand.inputEscape, modifiers: [], title: "Close Command Palette"),
      enabledCommand("back", input: "[", modifiers: .command, title: "Go Back"),
      enabledCommand("files", input: "f", modifiers: [.command, .shift], title: "Open Files"),
      enabledCommand("terminal", input: "t", modifiers: [.command, .shift], title: "Open Terminal"),
      enabledCommand("review", input: "r", modifiers: [.command, .shift], title: "Review Changes"),
      enabledCommand(
        "copyThreadReference",
        input: "c",
        modifiers: [.command, .shift],
        title: "Copy Thread or PR Link"
      ),
      enabledCommand("toggleSidebar", input: "\\", modifiers: .command, title: "Toggle Sidebar"),
      enabledCommand(
        "toggleFullscreenComposer",
        input: "x",
        modifiers: [.command, .alternate],
        title: "Toggle Full-Screen Composer"
      ),
      enabledCommand(
        "toggleCaptainThreads",
        input: "f",
        modifiers: [.command, .alternate],
        title: "Toggle Live Threads on Captain Card"
      ),
      enabledCommand(
        "toggleTandemListen",
        input: "l",
        modifiers: [.command, .alternate],
        title: "Toggle Tandem Listen"
      ),
      enabledCommands.contains("paletteDismiss")
        ? nil
        : enabledCommand(
            "exitFullscreenComposer",
            input: UIKeyCommand.inputEscape,
            modifiers: [],
            title: "Exit Full-Screen Composer"
          ),
      enabledCommand("cycleHost", input: "h", modifiers: [.command, .shift], title: "Switch Environment"),
      enabledCommand("previousMessage", input: UIKeyCommand.inputUpArrow, modifiers: .command, title: "Previous Message"),
      enabledCommand("nextMessage", input: UIKeyCommand.inputDownArrow, modifiers: .command, title: "Next Message"),
      enabledCommand("jumpToLastRead", input: "u", modifiers: [.command, .shift], title: "Jump to Last-Read Message"),
      enabledCommand("returnToOrigin", input: UIKeyCommand.inputUpArrow, modifiers: [.command, .alternate], title: "Back to Previous Message"),
      enabledCommand("scrollToEnd", input: UIKeyCommand.inputDownArrow, modifiers: [.command, .alternate], title: "Scroll to End"),
      enabledCommand("previousImage", input: UIKeyCommand.inputLeftArrow, modifiers: [], title: "Previous Image"),
      enabledCommand("nextImage", input: UIKeyCommand.inputRightArrow, modifiers: [], title: "Next Image"),
    ].compactMap { $0 }
    if UIApplication.shared.supportsMultipleScenes,
      let newWindowCommand = enabledCommand(
        "newWindow",
        input: "n",
        modifiers: [.command, .shift],
        title: "New Window"
      ) {
      commands.append(newWindowCommand)
    }
    if supportsDesktopShortcuts {
      commands += (1...9).compactMap { index in
        enabledCommand(
          "thread.jump.\(index)",
          input: String(index),
          modifiers: .command,
          title: "Open Thread \(index)"
        )
      }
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
        action: #selector(handleKeyCommand(_:)),
        input: mappedInput,
        modifierFlags: Self.uiKeyModifiers(for: entry),
        propertyList: entry.command
      )
      command.discoverabilityTitle = title
      command.wantsPriorityOverSystemBehavior = true
      commands.append(command)
    }
    return commands
  }

  func setEnabledCommands(_ commands: [String]) {
    enabledCommands = Set(commands)
    refreshResponderCommands()
  }

  func setCustomBindingsJson(_ json: String) {
    guard let data = json.data(using: .utf8),
      let decoded = try? JSONDecoder().decode([T3CustomShortcutBinding].self, from: data)
    else {
      customBindings = [:]
      refreshResponderCommands()
      return
    }
    var next: [String: T3CustomShortcutBinding] = [:]
    for entry in decoded {
      next[entry.command] = entry
    }
    customBindings = next
    refreshResponderCommands()
  }

  func setCaptureNextKey(_ active: Bool) {
    captureNextKey = active
    syncCaptureHandler()
    refreshResponderCommands()
  }

  private func syncCaptureHandler() {
    let shouldCapture = captureNextKey && window != nil
    jumpModifierMonitor?.setCaptureHandler(
      shouldCapture
        ? { [weak self] shortcut in
            self?.onCapturedShortcut(["shortcut": shortcut])
          }
        : nil
    )
  }

  private func refreshResponderCommands() {
    if isFirstResponder {
      resignFirstResponder()
    }
    reclaimFirstResponderIfAvailable()
  }

  private func enabledCommand(
    _ identifier: String,
    input defaultInput: String,
    modifiers defaultModifiers: UIKeyModifierFlags,
    title: String
  ) -> UIKeyCommand? {
    guard enabledCommands.contains(identifier) else { return nil }
    let resolvedInput: String
    let resolvedModifiers: UIKeyModifierFlags
    if let custom = customBindings[identifier] {
      guard let mappedInput = Self.uiKeyInput(for: custom.key) else { return nil }
      resolvedInput = mappedInput
      resolvedModifiers = Self.uiKeyModifiers(for: custom)
    } else {
      resolvedInput = defaultInput
      resolvedModifiers = defaultModifiers
    }
    let command = UIKeyCommand(
      title: title,
      image: nil,
      action: #selector(handleKeyCommand(_:)),
      input: resolvedInput,
      modifierFlags: resolvedModifiers,
      propertyList: identifier
    )
    command.discoverabilityTitle = title
    command.wantsPriorityOverSystemBehavior = true
    return command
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

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    jumpModifierMonitor = T3JumpModifierMonitor { [weak self] held in
      guard UIDevice.current.userInterfaceIdiom == .pad else { return }
      self?.jumpModifierChanged(held)
    }
    inputAssistantItem.leadingBarButtonGroups = []
    inputAssistantItem.trailingBarButtonGroups = []
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(reclaimFirstResponderIfAvailable),
      name: UITextView.textDidEndEditingNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(reclaimFirstResponderIfAvailable),
      name: UITextField.textDidEndEditingNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(reclaimFirstResponderIfAvailable),
      name: UIApplication.didBecomeActiveNotification,
      object: nil
    )
  }

  deinit {
    jumpModifierMonitor?.setCaptureHandler(nil)
    NotificationCenter.default.removeObserver(self)
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      jumpModifierMonitor?.setCaptureHandler(nil)
      return
    }
    syncCaptureHandler()
    reclaimFirstResponderIfAvailable()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    reclaimFirstResponderIfAvailable()
  }

  public override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    if captureNextKey {
      for press in presses {
        if let key = press.key, let shortcut = T3JumpModifierMonitor.canonicalShortcut(for: key) {
          onCapturedShortcut(["shortcut": shortcut])
          return
        }
      }
    }
    super.pressesBegan(presses, with: event)
  }

  @objc private func handleKeyCommand(_ sender: UIKeyCommand) {
    guard let id = sender.propertyList as? String, enabledCommands.contains(id) else { return }
    emit(id)
  }

  private func t3ActiveTextInputHasNonEmptyText(_ responder: UIResponder?) -> Bool {
    guard let input = responder as? UITextInput else { return false }
    if input.markedTextRange != nil || input.hasText { return true }
    if let range = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument),
       let text = input.text(in: range),
       !text.isEmpty {
      return true
    }
    return false
  }

  private func jumpModifierChanged(_ held: Bool) {
    if captureNextKey { return }
    if held, !enabledCommands.contains("thread.jump.1") { return }
    if held == jumpModifierReported { return }
    jumpModifierReported = held
    emit(held ? "threadJumpHold" : "threadJumpRelease")
  }

  private func emit(_ command: String) {
    onCommand(["command": command])
  }

  @objc private func reclaimFirstResponderIfAvailable() {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.window?.t3FirstResponder == nil else { return }
      self.becomeFirstResponder()
    }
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

  static func canonicalShortcut(for key: UIKey) -> String? {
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
