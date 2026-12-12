import ExpoModulesCore
import UIKit

enum T3VisionRuntime {
  static var isRunningOnVision: Bool {
    if #available(iOS 26.1, *) {
      return ProcessInfo.processInfo.isiOSAppOnVision
    }
    return false
  }
}

/// Non-interactive marker child that applies a system `UIHoverStyle` directly to its parent view
/// (such as a React Native `Pressable`), enabling out-of-process visionOS eye-gaze and iPad pointer
/// highlighting without altering Flexbox layout or reading gaze position (HIG E1/E2/E4/E5/E7).
///
/// React Native Fabric's `RCTViewComponentView.invalidateLayer` unconditionally resets
/// `self.hoverStyle` whenever `cursor != pointer` (on mount, layout, style, and trait updates).
/// Observing `target.hoverStyle` via KVO plus post-layout re-sync ensures the system hover effect
/// survives every Fabric update without private APIs or React Native patches.
final class T3HoverEffectView: ExpoView {
  var hoverEnabled = true { didSet { if hoverEnabled != oldValue { syncHoverStyle() } } }
  var shapeKind = "rect" { didSet { if shapeKind != oldValue { syncHoverStyle() } } }
  var cornerRadius: CGFloat = 12 { didSet { if cornerRadius != oldValue { syncHoverStyle() } } }
  var effectKind = "automatic" { didSet { if effectKind != oldValue { syncHoverStyle() } } }

  private weak var styledTarget: UIView?
  private var hoverObservation: NSKeyValueObservation?
  private var desiredHoverStyle: UIHoverStyle?
  private var isApplyingHoverStyle = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isHidden = true
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: T3HoverEffectView, _: UITraitCollection) in
      view.reapplyHoverStyleIfNeeded()
    }
  }

  deinit {
    MainActor.assumeIsolated { clearHoverStyle() }
  }

  override func willMove(toSuperview newSuperview: UIView?) {
    if newSuperview == nil || newSuperview !== styledTarget {
      clearHoverStyle()
    }
    super.willMove(toSuperview: newSuperview)
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    syncHoverStyle()
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    if newWindow == nil {
      clearHoverStyle()
    }
    super.willMove(toWindow: newWindow)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncHoverStyle()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    reapplyHoverStyleIfNeeded()
  }

  private func clearHoverStyle() {
    hoverObservation?.invalidate()
    hoverObservation = nil
    desiredHoverStyle = nil
    if let target = styledTarget {
      isApplyingHoverStyle = true
      target.hoverStyle = nil
      isApplyingHoverStyle = false
    }
    styledTarget = nil
  }

  private func makeHoverStyle() -> UIHoverStyle {
    let shape: UIShape? = switch shapeKind {
    case "capsule": .capsule
    case "circle": .circle
    case "automatic": nil
    default: .rect(cornerRadius: max(0, cornerRadius), cornerCurve: .continuous)
    }
    switch effectKind {
    case "highlight":
      return UIHoverStyle(effect: .highlight, shape: shape)
    case "lift":
      return UIHoverStyle(effect: .lift, shape: shape)
    default:
      // Plain UIViews (RCTViewComponentView) aren't UIControl subclasses; on visionOS use
      // explicit `.highlight` so eye-gaze specular highlights always render clearly.
      if T3VisionRuntime.isRunningOnVision {
        return UIHoverStyle(effect: .highlight, shape: shape)
      }
      return UIHoverStyle(effect: .automatic, shape: shape)
    }
  }

  private func applyDesiredHoverStyle(to target: UIView) {
    guard let style = desiredHoverStyle else { return }
    guard target.hoverStyle != style else { return }
    isApplyingHoverStyle = true
    target.hoverStyle = style
    isApplyingHoverStyle = false
  }

  private func reapplyHoverStyleIfNeeded() {
    guard !isApplyingHoverStyle, hoverEnabled, window != nil, let target = styledTarget else {
      return
    }
    applyDesiredHoverStyle(to: target)
  }

  private func syncHoverStyle() {
    guard hoverEnabled, window != nil, let target = superview else {
      clearHoverStyle()
      return
    }
    // Never apply custom hover styles onto native UIControl subclasses (HIG E7).
    guard !(target is UIControl) else {
      clearHoverStyle()
      return
    }
    if styledTarget !== target {
      clearHoverStyle()
      styledTarget = target
      hoverObservation = target.observe(\.hoverStyle, options: [.new]) { [weak self] view, _ in
        if Thread.isMainThread {
          MainActor.assumeIsolated {
            self?.restoreObservedHoverStyle(on: view)
          }
        } else {
          DispatchQueue.main.async { [weak self, weak view] in
            guard let view else { return }
            self?.restoreObservedHoverStyle(on: view)
          }
        }
      }
    }
    desiredHoverStyle = makeHoverStyle()
    applyDesiredHoverStyle(to: target)
    // Also re-verify after the current Fabric finalizeUpdates mounting transaction completes.
    DispatchQueue.main.async { [weak self] in
      self?.reapplyHoverStyleIfNeeded()
    }
  }

  private func restoreObservedHoverStyle(on view: UIView) {
    guard !isApplyingHoverStyle, hoverEnabled, window != nil, styledTarget === view else {
      return
    }
    applyDesiredHoverStyle(to: view)
  }
}

final class T3PresentationSources {
  private class Entry {
    weak var view: UIView?
    init(_ view: UIView) { self.view = view }
  }

  /// The same file embedded twice registers twice; removing one copy keeps the other.
  private var entries: [String: [Entry]] = [:]

  func register(_ view: UIView, identifier: String) {
    var list = (entries[identifier] ?? []).filter { $0.view != nil && $0.view !== view }
    list.append(Entry(view))
    entries[identifier] = list
  }

  func remove(_ view: UIView, identifier: String) {
    let list = (entries[identifier] ?? []).filter { $0.view != nil && $0.view !== view }
    entries[identifier] = list.isEmpty ? nil : list
  }

  func view(for identifier: String) -> UIView? {
    let views = (entries[identifier] ?? []).compactMap(\.view)
    // Prefer an on-screen copy, the latest first; use the child bounds, not the wrapper's stretched ones.
    let source = views.last(where: { view in
      guard let window = view.window else { return false }
      return window.bounds.intersects(view.convert(view.bounds, to: window))
    }) ?? views.last
    return source?.subviews.first
  }
}

final class T3PresentationSourceView: ExpoView {
  weak var sources: T3PresentationSources?
  var identifier = "" {
    didSet {
      sources?.remove(self, identifier: oldValue)
      if !identifier.isEmpty { sources?.register(self, identifier: identifier) }
    }
  }

  deinit {
    sources?.remove(self, identifier: identifier)
  }
}

final class T3ContextSheetSizeView: ExpoView {
  var contentHeight: CGFloat = 0 {
    didSet { updateSheet() }
  }
  private weak var configuredSheet: UISheetPresentationController?
  private var appliedHeight: CGFloat = 0

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // The modal's presentation controller is attached after the content view.
    DispatchQueue.main.async { [weak self] in self?.updateSheet() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    updateSheet()
  }

  private func updateSheet() {
    guard window != nil, contentHeight > 0 else { return }
    var responder: UIResponder? = self
    while let current = responder {
      if let controller = current as? UIViewController,
         controller.presentingViewController != nil,
         let sheet = controller.sheetPresentationController {
        guard configuredSheet !== sheet || abs(appliedHeight - contentHeight) > 1 else { return }
        configuredSheet = sheet
        appliedHeight = contentHeight
        let height = contentHeight
        let identifier = UISheetPresentationController.Detent.Identifier("t3-context-content")
        sheet.animateChanges {
          sheet.detents = [.custom(identifier: identifier) { context in
            min(height, context.maximumDetentValue * 0.92)
          }]
          sheet.selectedDetentIdentifier = identifier
          sheet.prefersGrabberVisible = true
          sheet.prefersScrollingExpandsWhenScrolledToEdge = false
        }
        return
      }
      responder = current.next
    }
  }
}

func presentFileShare(
  url: URL,
  title: String,
  source: UIView?,
  presenter: UIViewController,
  promise: Promise
) throws {
  guard url.isFileURL, FileManager.default.isReadableFile(atPath: url.path) else {
    throw NSError(
      domain: "T3NativePresentation",
      code: 1,
      userInfo: [NSLocalizedDescriptionKey: "The file is no longer available."]
    )
  }

  guard let origin = source ?? presenter.view else {
    throw NSError(
      domain: "T3NativePresentation",
      code: 2,
      userInfo: [NSLocalizedDescriptionKey: "The presenting screen is no longer open."]
    )
  }

  let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
  activity.title = title
  activity.overrideUserInterfaceStyle = source?.traitCollection.userInterfaceStyle
    ?? presenter.traitCollection.userInterfaceStyle
  activity.completionWithItemsHandler = { _, _, _, _ in promise.resolve(nil) }
  if presenter.traitCollection.userInterfaceIdiom == .pad {
    activity.popoverPresentationController?.sourceView = origin
    activity.popoverPresentationController?.sourceRect = source?.bounds
      ?? CGRect(x: origin.bounds.midX, y: origin.bounds.midY, width: 1, height: 1)
  } else {
    // Let UIKit adapt the remote share scene to the phone, not an anchored popover.
    activity.modalPresentationStyle = .automatic
  }
  presenter.present(activity, animated: true)
}
