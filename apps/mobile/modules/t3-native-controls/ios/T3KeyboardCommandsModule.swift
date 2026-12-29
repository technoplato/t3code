import ExpoModulesCore
import UIKit

public final class T3KeyboardCommandsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3KeyboardCommands")

    View(T3KeyboardCommandsView.self) {
      Prop("enabledCommands") { (view: T3KeyboardCommandsView, commands: [String]) in
        view.setEnabledCommands(commands)
      }
      Events("onCommand")
    }
  }
}

public final class T3KeyboardCommandsView: ExpoView {
  let onCommand = EventDispatcher()
  private var enabledCommands = Set<String>()
  private let shortcutInputView = UIView(frame: .zero)
  private var jumpModifierMonitor: T3JumpModifierMonitor?
  private var jumpModifierReported = false

  public override var canBecomeFirstResponder: Bool { true }

  // This responder handles hardware shortcuts, so reclaiming it must not show a software keyboard.
  public override var inputView: UIView? { shortcutInputView }

  public override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(previousImage) || action == #selector(nextImage),
       window?.t3FirstResponder is UITextInput {
      return false
    }
    if action == #selector(previousMessage)
        || action == #selector(nextMessage),
       t3ActiveTextInputHasNonEmptyText(window?.t3FirstResponder) {
      return false
    }
    if action == #selector(openCommandPalette)
        || action == #selector(paletteNext)
        || action == #selector(palettePrevious)
        || action == #selector(paletteDismiss)
        || action == #selector(jumpToLastRead)
        || action == #selector(returnToOrigin)
        || action == #selector(scrollToEnd),
       let input = window?.t3FirstResponder as? UITextInput,
       input.markedTextRange != nil {
      return false
    }
    return super.canPerformAction(action, withSender: sender)
  }

  public override var keyCommands: [UIKeyCommand]? {
    let supportsDesktopShortcuts =
      traitCollection.userInterfaceIdiom == .pad || T3VisionRuntime.isRunningOnVision
    var commands = [
      enabledCommand("newTask", input: "n", modifiers: .command, action: #selector(newTask), title: "New Thread"),
      enabledCommand("focusSearch", input: "f", modifiers: .command, action: #selector(focusSearch), title: "Find in Current View"),
      supportsDesktopShortcuts
        ? enabledCommand("commandPalette", input: "k", modifiers: .command, action: #selector(openCommandPalette), title: "Open Command Palette")
        : enabledCommand("focusSearch", input: "k", modifiers: .command, action: #selector(focusSearch), title: "Focus Search"),
      enabledCommand("paletteNext", input: UIKeyCommand.inputDownArrow, modifiers: [], action: #selector(paletteNext), title: "Next Palette Result"),
      enabledCommand("palettePrevious", input: UIKeyCommand.inputUpArrow, modifiers: [], action: #selector(palettePrevious), title: "Previous Palette Result"),
      enabledCommand("paletteDismiss", input: UIKeyCommand.inputEscape, modifiers: [], action: #selector(paletteDismiss), title: "Close Command Palette"),
      enabledCommand("back", input: "[", modifiers: .command, action: #selector(goBack), title: "Go Back"),
      enabledCommand("files", input: "f", modifiers: [.command, .shift], action: #selector(openFiles), title: "Open Files"),
      enabledCommand("terminal", input: "t", modifiers: [.command, .shift], action: #selector(openTerminal), title: "Open Terminal"),
      enabledCommand("review", input: "r", modifiers: [.command, .shift], action: #selector(openReview), title: "Review Changes"),
      enabledCommand(
        "copyThreadReference",
        input: "c",
        modifiers: [.command, .shift],
        action: #selector(copyThreadReference),
        title: "Copy Thread or PR Link"
      ),
      enabledCommand("toggleSidebar", input: "\\", modifiers: .command, action: #selector(handleToggleSidebar), title: "Toggle Sidebar"),
      enabledCommand("cycleHost", input: "h", modifiers: [.command, .shift], action: #selector(cycleHost), title: "Switch Environment"),
      enabledCommand("previousMessage", input: UIKeyCommand.inputUpArrow, modifiers: .command, action: #selector(previousMessage), title: "Previous Message"),
      enabledCommand("nextMessage", input: UIKeyCommand.inputDownArrow, modifiers: .command, action: #selector(nextMessage), title: "Next Message"),
      enabledCommand("jumpToLastRead", input: "u", modifiers: [.command, .shift], action: #selector(jumpToLastRead), title: "Jump to Last-Read Message"),
      enabledCommand("returnToOrigin", input: UIKeyCommand.inputUpArrow, modifiers: [.command, .alternate], action: #selector(returnToOrigin), title: "Back to Previous Message"),
      enabledCommand("scrollToEnd", input: UIKeyCommand.inputDownArrow, modifiers: [.command, .alternate], action: #selector(scrollToEnd), title: "Scroll to End"),
      enabledCommand("previousImage", input: UIKeyCommand.inputLeftArrow, modifiers: [], action: #selector(previousImage), title: "Previous Image"),
      enabledCommand("nextImage", input: UIKeyCommand.inputRightArrow, modifiers: [], action: #selector(nextImage), title: "Next Image"),
    ].compactMap { $0 }
    if UIApplication.shared.supportsMultipleScenes,
      let newWindowCommand = enabledCommand(
        "newWindow",
        input: "n",
        modifiers: [.command, .shift],
        action: #selector(openNewWindow),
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
          action: #selector(jumpToThread(_:)),
          title: "Open Thread \(index)"
        )
      }
    }
    return commands
  }

  func setEnabledCommands(_ commands: [String]) {
    enabledCommands = Set(commands)
    if isFirstResponder {
      resignFirstResponder()
    }
    reclaimFirstResponderIfAvailable()
  }

  private func enabledCommand(
    _ identifier: String,
    input: String,
    modifiers: UIKeyModifierFlags,
    action: Selector,
    title: String
  ) -> UIKeyCommand? {
    guard enabledCommands.contains(identifier) else { return nil }
    return command(input, modifiers: modifiers, action: action, title: title)
  }

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    if UIDevice.current.userInterfaceIdiom == .pad {
      jumpModifierMonitor = T3JumpModifierMonitor { [weak self] held in
        self?.jumpModifierChanged(held)
      }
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
    NotificationCenter.default.removeObserver(self)
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    reclaimFirstResponderIfAvailable()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    reclaimFirstResponderIfAvailable()
  }

  private func command(
    _ input: String,
    modifiers: UIKeyModifierFlags,
    action: Selector,
    title: String
  ) -> UIKeyCommand {
    let command = UIKeyCommand(input: input, modifierFlags: modifiers, action: action)
    command.discoverabilityTitle = title
    command.wantsPriorityOverSystemBehavior = true
    return command
  }

  @objc private func newTask() { emit("newTask") }
  @objc private func openNewWindow() { emit("newWindow") }
  @objc private func openCommandPalette() { emit("commandPalette") }
  @objc private func paletteNext() { emit("paletteNext") }
  @objc private func palettePrevious() { emit("palettePrevious") }
  @objc private func paletteDismiss() { emit("paletteDismiss") }
  @objc private func jumpToThread(_ sender: UIKeyCommand) {
    guard let input = sender.input else { return }
    emit("thread.jump.\(input)")
  }
  @objc private func focusSearch() { emit("focusSearch") }
  @objc private func goBack() { emit("back") }
  @objc private func openFiles() { emit("files") }
  @objc private func openTerminal() { emit("terminal") }
  @objc private func openReview() { emit("review") }
  @objc private func copyThreadReference() { emit("copyThreadReference") }
  @objc private func handleToggleSidebar() { emit("toggleSidebar") }
  @objc private func cycleHost() { emit("cycleHost") }
  @objc private func previousMessage() { emit("previousMessage") }
  @objc private func nextMessage() { emit("nextMessage") }
  @objc private func jumpToLastRead() { emit("jumpToLastRead") }
  @objc private func returnToOrigin() { emit("returnToOrigin") }
  @objc private func scrollToEnd() { emit("scrollToEnd") }
  @objc private func previousImage() { emit("previousImage") }
  @objc private func nextImage() { emit("nextImage") }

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

/// Reports ⌘ held on its own. It reads every key press in `UIApplication.sendEvent`, because a
/// focused text field takes presses before any responder of ours would see them.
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

  fileprivate static func observe(_ event: UIPressesEvent) {
    for monitor in monitors.allObjects { monitor.observe(event) }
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
    t3JumpModifierSendEvent(event)
    if let presses = event as? UIPressesEvent { T3JumpModifierMonitor.observe(presses) }
  }
}
