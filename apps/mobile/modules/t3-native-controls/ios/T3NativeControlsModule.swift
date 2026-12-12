import AVFoundation
import ExpoModulesCore
import Photos
import Security
import UIKit
import UniformTypeIdentifiers

@ExpoModule("T3NativeControls")
public final class T3NativeControlsModule: Module {
  private let presentationSources = T3PresentationSources()
  private var videoPresentation: T3NativeVideoPresentation?
  private var filePresentation: T3NativeFilePresentation?
  private var imageViewer: T3NativeImageViewer?
  /// The last file preview that closed. Written on main, read synchronously from JS.
  private let filePreviewActivity = NSLock()
  private var finishedFilePreview: String?
  /// One-shot launch-environment pairing URLs passed via CoreDevice (`devicectl -e`).
  private let bootstrapPairingLock = NSLock()
  private var bootstrapPairingConsumed = false

  public func definition() -> ModuleDefinition {
    Events("videoPlaybackChange")
    Constants {
      let sceneManifest =
        Bundle.main.object(forInfoDictionaryKey: "UIApplicationSceneManifest") as? [String: Any]
      let supportsMultipleScenes =
        (sceneManifest?["UIApplicationSupportsMultipleScenes"] as? Bool) ?? false
      let isRunningOnVision = T3VisionRuntime.isRunningOnVision
      if #available(iOS 26.0, *) {
        return [
          "supportsWorkspaceColumns": NSClassFromString("RNSSplitHostComponentView") != nil,
          "supportsMultipleScenes": supportsMultipleScenes,
          "isRunningOnVision": isRunningOnVision,
        ]
      }
      return [
        "supportsWorkspaceColumns": false,
        "supportsMultipleScenes": supportsMultipleScenes,
        "isRunningOnVision": isRunningOnVision,
      ]
    }
    View(T3SegmentedControlView.self) {
      ViewName("SegmentedControl")
      Events("onSelectionChange")
      Prop("labels") { (view: T3SegmentedControlView, value: [String]) in view.labels = value }
      Prop("selectedIndex") { (view: T3SegmentedControlView, value: Int) in view.selectedIndex = value }
      Prop("trackColor") { (view: T3SegmentedControlView, value: UIColor) in view.trackColor = value }
      Prop("selectedColor") { (view: T3SegmentedControlView, value: UIColor) in view.selectedColor = value }
      Prop("textColor") { (view: T3SegmentedControlView, value: UIColor) in view.textColor = value }
      Prop("mutedColor") { (view: T3SegmentedControlView, value: UIColor) in view.mutedColor = value }
      Prop("appearance") { (view: T3SegmentedControlView, value: String) in view.appearance = value }
    }

    View(T3SidebarTabBarView.self) {
      ViewName("SidebarTabBar")
      Events("onSelectionChange", "onCompose")
      Prop("tabs") { (view: T3SidebarTabBarView, value: [String]) in view.tabs = value }
      Prop("selectedTab") { (view: T3SidebarTabBarView, value: String) in view.selectedTab = value }
      Prop("selectedColor") { (view: T3SidebarTabBarView, value: UIColor) in view.selectedColor = value }
      Prop("showsCompose") { (view: T3SidebarTabBarView, value: Bool) in view.showsCompose = value }
      Prop("compact") { (view: T3SidebarTabBarView, value: Bool) in view.compact = value }
      Prop("appearance") { (view: T3SidebarTabBarView, value: String) in view.appearance = value }
    }

    View(T3LayoutMetricsView.self) {
      ViewName("LayoutMetrics")
      Events("onMetricsChange")
    }

    View(T3ScrollEdgeBleedView.self) {
      ViewName("ScrollEdgeBleed")
    }

    View(T3HoverEffectView.self) {
      ViewName("HoverEffect")
      Prop("enabled") { (view: T3HoverEffectView, value: Bool) in view.hoverEnabled = value }
      Prop("shape") { (view: T3HoverEffectView, value: String) in view.shapeKind = value }
      Prop("cornerRadius") { (view: T3HoverEffectView, value: Double) in
        view.cornerRadius = CGFloat(value)
      }
      Prop("effect") { (view: T3HoverEffectView, value: String) in view.effectKind = value }
    }

    View(T3InteractivePopView.self) {
      ViewName("InteractivePop")
      Prop("enabled") { (view: T3InteractivePopView, value: Bool) in view.popEnabled = value }
    }

    View(T3PdfThumbnailView.self) {
      ViewName("PdfThumbnail")
      Events("onPdfStatus")
      Prop("uri") { (view: T3PdfThumbnailView, value: String?) in view.uri = value }
    }

    View(T3HeaderTitleMenuView.self) {
      ViewName("HeaderTitleMenu")
      Events("onMenuItemPress")
      Prop("title") { (view: T3HeaderTitleMenuView, value: String) in view.titleText = value }
      Prop("subtitle") { (view: T3HeaderTitleMenuView, value: String?) in
        view.subtitleText = value ?? ""
      }
      Prop("menuJson") { (view: T3HeaderTitleMenuView, value: String) in view.menuJson = value }
      Prop("alignment") { (view: T3HeaderTitleMenuView, value: String?) in
        view.alignmentMode = value ?? "leading"
      }
      Prop("titleColor") { (view: T3HeaderTitleMenuView, value: UIColor?) in
        view.titleColor = value
      }
      Prop("subtitleColor") { (view: T3HeaderTitleMenuView, value: UIColor?) in
        view.subtitleColor = value
      }
    }

    AsyncFunction("generateDpopKey") { T3DpopKeys.generate() }

    AsyncFunction("dpopKeyMatches") { (privateKey: Data, publicKey: Data) in
      try T3DpopKeys.matches(privateKey: privateKey, publicKey: publicKey)
    }

    AsyncFunction("signDpop") { (privateKey: Data, signingInput: Data) in
      try T3DpopKeys.sign(privateKey: privateKey, signingInput: signingInput)
    }

    AsyncFunction("presentVideo") { (url: URL, title: String, sourceIdentifier: String, identifier: String, promise: Promise) in
      try self.presentVideo(
        url: url,
        title: title,
        sourceIdentifier: sourceIdentifier,
        identifier: identifier,
        promise: promise
      )
    }.runOnQueue(.main)

    AsyncFunction("presentFile") { (url: URL, title: String, sourceIdentifier: String, identifier: String, promise: Promise) in
      try self.presentFile(url: url, title: title, sourceIdentifier: sourceIdentifier,
                           identifier: identifier, promise: promise)
    }.runOnQueue(.main)

    // A nil URL is still resolving in JS and arrives later through updateFile.
    AsyncFunction("presentFiles") { (urls: [URL?], titles: [String], selectedIndex: Int, sourceIdentifiers: [String], identifier: String, promise: Promise) in
      guard !urls.isEmpty, urls.count == titles.count, urls.count == sourceIdentifiers.count,
        urls.indices.contains(selectedIndex)
      else {
        throw URLError(.badURL)
      }
      // A viewer still animating closed must not block the next one, as Quick Look's error alert did.
      self.imageViewer?.finishImmediately()
      guard self.filePresentation == nil, self.videoPresentation == nil,
        let presenter = self.appContext?.utilities?.currentViewController()
      else { throw URLError(.cannotLoadFromNetwork) }
      let viewer = T3NativeImageViewer(
        identifier: identifier, sources: self.presentationSources, sourceIdentifiers: sourceIdentifiers,
        onFinish: { [weak self] in self?.setFinishedFilePreview(identifier) },
        completion: { [weak self] error in
          if self?.imageViewer?.identifier == identifier { self?.imageViewer = nil }
          if let error { promise.reject(error) } else { promise.resolve(nil) }
        }
      )
      self.imageViewer = viewer
      viewer.present(urls: urls, titles: titles, selectedIndex: selectedIndex, from: presenter)
    }.runOnQueue(.main)

    // A tap can reach JS before the old viewer's close does; this tells it whether that viewer is gone.
    // A presentation main has not started yet reads as still open.
    Function("isFilePreviewFinished") { (identifier: String) -> Bool in
      self.filePreviewActivity.withLock { self.finishedFilePreview == identifier }
    }

    // Consumes launch-environment pairing URLs set by a trusted paired host (`devicectl -e`).
    // External deep links and third-party apps cannot set ProcessInfo.environment on iOS/visionOS.
    Function("consumeBootstrapPairingUrls") { () -> [String] in
      self.bootstrapPairingLock.withLock {
        guard !self.bootstrapPairingConsumed else { return [] }
        self.bootstrapPairingConsumed = true
        let env = ProcessInfo.processInfo.environment
        var urls: [String] = []
        if let rawList = env["T3CODE_BOOTSTRAP_PAIRING_URLS"]?.trimmingCharacters(in: .whitespacesAndNewlines),
          !rawList.isEmpty,
          let data = rawList.data(using: .utf8),
          let decoded = try? JSONSerialization.jsonObject(with: data) as? [String]
        {
          urls.append(contentsOf: decoded)
        }
        if let single = env["T3CODE_BOOTSTRAP_PAIRING_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines),
          !single.isEmpty
        {
          urls.append(single)
        }
        return urls
      }
    }

    // A nil URL marks the item as one that could not be resolved.
    AsyncFunction("updateFile") { (identifier: String, index: Int, url: URL?) in
      if self.imageViewer?.identifier == identifier { self.imageViewer?.update(index: index, url: url) }
    }.runOnQueue(.main)

    OnDestroy {
      let presentation = self.videoPresentation
      let file = self.filePresentation
      let images = self.imageViewer
      DispatchQueue.main.async {
        presentation?.dismiss()
        file?.dismiss()
        images?.dismiss()
      }
    }

    View(T3PresentationSourceView.self) {
      ViewName("PresentationSource")
      Prop("identifier") { (view: T3PresentationSourceView, identifier: String) in
        view.sources = self.presentationSources
        view.identifier = identifier
      }
    }

    View(T3FrostedCutoutView.self) {
      ViewName("FrostedCutout")
      Prop("cutoutTop") { (view: T3FrostedCutoutView, value: Double) in view.cutoutTop = CGFloat(value) }
      Prop("cutoutWidth") { (view: T3FrostedCutoutView, value: Double) in view.cutoutWidth = CGFloat(value) }
      Prop("cutoutHeight") { (view: T3FrostedCutoutView, value: Double) in view.cutoutHeight = CGFloat(value) }
      Prop("cutoutRadius") { (view: T3FrostedCutoutView, value: Double) in view.cutoutRadius = CGFloat(value) }
      Prop("appearance") { (view: T3FrostedCutoutView, value: String) in view.appearance = value }
    }

    View(T3ContextSheetSizeView.self) {
      ViewName("ContextSheetSize")
      Prop("contentHeight") { (view: T3ContextSheetSizeView, height: Double) in
        view.contentHeight = CGFloat(height)
      }
    }

    AsyncFunction("shareFileFromSource") { (url: URL, title: String, identifier: String, promise: Promise) in
      try self.shareFile(url: url, title: title, sourceIdentifier: identifier, promise: promise)
    }.runOnQueue(.main)

    // Photos names the asset itself, so iOS ignores the Android display name.
    AsyncFunction("saveImageToLibrary") { (url: URL, mimeType: String, name: String, promise: Promise) in
      Self.saveImageToLibrary(url: url, mimeType: mimeType, name: name, promise: promise)
    }
  }

  // UIKit presenters are main-actor isolated rather than run on the JS thread
  // the macro would otherwise pick.
  @JS
  @MainActor
  func dismissVideo(identifier: String) async {
    dismissVideoPresentation(identifier: identifier)
  }

  // expo-video activates the session for inline playback but never deactivates
  // it. Any other category or mode means another feature (recording) owns it.
  @JS
  @MainActor
  func releaseVideoAudioSession() async {
    // The fullscreen presentation releases the session in its own teardown.
    guard videoPresentation == nil else { return }
    let session = AVAudioSession.sharedInstance()
    guard session.category == .playback, session.mode == .moviePlayback else { return }
    try? session.setActive(false, options: [.notifyOthersOnDeactivation])
  }

  @JS
  @MainActor
  func dismissFile(identifier: String) async {
    dismissFilePresentation(identifier: identifier)
  }

  // Rotates the interface without Simulator menu UI scripting, which CI
  // runners cannot perform (osascript is denied Accessibility access there).
  @JS
  @MainActor
  func applyShowcaseOrientation(orientation: String) async {
    guard !T3VisionRuntime.isRunningOnVision else { return }
    let mask: UIInterfaceOrientationMask = orientation == "landscape" ? .landscapeRight : .portrait
    for case let windowScene as UIWindowScene in UIApplication.shared.connectedScenes {
      windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { error in
        NSLog("T3NativeControls applyShowcaseOrientation(\(orientation)) failed: \(error)")
      }
      for window in windowScene.windows {
        window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
      }
    }
  }

  // Geometry requests can fail before foreground activation; callers retry until bounds match.
  // Use the window scene's coordinate space rather than UIScreen (which is synthetic on visionOS).
  @JS
  @MainActor
  func getInterfaceOrientation() async -> String {
    guard
      let windowScene = UIApplication.shared.connectedScenes
        .compactMap({ $0 as? UIWindowScene })
        .first
    else {
      return "unknown"
    }
    let bounds = windowScene.coordinateSpace.bounds
    return bounds.width > bounds.height ? "landscape" : "portrait"
  }

  @JS
  @MainActor
  func isProtectedDataAvailable() async -> Bool {
    UIApplication.shared.isProtectedDataAvailable
  }

  @JS
  @MainActor
  func openWindow(url: String?) async throws {
    guard UIApplication.shared.supportsMultipleScenes else {
      throw NSError(
        domain: "T3NativeControls",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Multiple windows are not supported on this device."]
      )
    }
    let activity = NSUserActivity(activityType: "xyz.t3code.openWindow")
    if let url, !url.isEmpty {
      activity.userInfo = ["url": url]
      activity.targetContentIdentifier = url
    }
    let options = UIScene.ActivationRequestOptions()
    options.requestingScene = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .first(where: { $0.activationState == .foregroundActive })
    UIApplication.shared.requestSceneSessionActivation(
      nil,
      userActivity: activity,
      options: options
    ) { error in
      NSLog("T3NativeControls openWindow failed: \(error.localizedDescription)")
    }
  }

  @JS
  @MainActor
  func clearSceneSplashScreens() async {
    let getter = NSSelectorFromString("loadingView")
    let setter = NSSelectorFromString("setLoadingView:")
    for case let windowScene as UIWindowScene in UIApplication.shared.connectedScenes {
      for window in windowScene.windows {
        guard let rootView = window.rootViewController?.view,
          rootView.responds(to: getter),
          rootView.responds(to: setter)
        else { continue }
        if let loadingView = rootView.perform(getter)?.takeUnretainedValue() as? UIView {
          loadingView.isHidden = true
          loadingView.removeFromSuperview()
          _ = rootView.perform(setter, with: nil)
        }
      }
    }
  }

  private func launchArgument(_ flag: String) -> String? {
    let arguments = ProcessInfo.processInfo.arguments
    guard
      let flagIndex = arguments.firstIndex(of: flag),
      arguments.indices.contains(flagIndex + 1)
    else {
      return nil
    }
    return arguments[flagIndex + 1]
  }

  @JS
  func getShowcasePairingUrl() -> String? {
    launchArgument("--showcasePairingUrl")
  }

  @JS
  func getShowcaseScene() -> String? {
    let scenePath = NSHomeDirectory() + "/Library/Caches/T3ShowcaseScene"
    if let storedScene = try? String(contentsOfFile: scenePath, encoding: .utf8)
      .trimmingCharacters(in: .whitespacesAndNewlines), !storedScene.isEmpty {
      return storedScene
    }
    return launchArgument("--showcaseScene")
  }

  // The palette is fixed for the whole capture, so it only ever arrives as a
  // launch argument — unlike the scene, which the runner rewrites in place.
  @JS
  func getShowcaseTheme() -> String? {
    launchArgument("--showcaseTheme")
  }

  @JS
  func getShowcaseOrientation() -> String? {
    launchArgument("--showcaseOrientation")
  }

  @JS
  func prepareShowcaseCapture() {
    for itemClass in [kSecClassGenericPassword, kSecClassInternetPassword] {
      SecItemDelete([kSecClass as String: itemClass] as CFDictionary)
    }
  }

  @JS(.concurrent)
  func markShowcaseReady(scene: String) async {
    let readyPath = NSHomeDirectory() + "/Library/Caches/T3ShowcaseReadyScene"
    try? scene.write(toFile: readyPath, atomically: true, encoding: .utf8)
  }

  private func presentVideo(url: URL, title: String, sourceIdentifier: String, identifier: String, promise: Promise) throws {
    let isPlayableURL = url.isFileURL
      ? FileManager.default.isReadableFile(atPath: url.path)
      : (["https", "http"].contains(url.scheme?.lowercased() ?? "") && url.host != nil)
    guard videoPresentation == nil, filePresentation == nil, imageViewer == nil,
      let presenter = appContext?.utilities?.currentViewController(),
      isPlayableURL
    else {
      throw NSError(
        domain: "T3NativeVideo",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "The video preview is no longer available."]
      )
    }
    let presentation = T3NativeVideoPresentation(
      identifier: identifier, url: url, title: title,
      onPlaybackChange: { [weak self] isPlaying in
        self?.sendEvent("videoPlaybackChange", ["identifier": identifier, "isPlaying": isPlaying])
      },
      completion: { [weak self] error in
        self?.videoPresentation = nil
        if let error { promise.reject(error) } else { promise.resolve(nil) }
      }
    )
    videoPresentation = presentation
    presentation.present(from: presenter, sources: presentationSources, sourceIdentifier: sourceIdentifier)
  }

  private func dismissVideoPresentation(identifier: String) {
    if videoPresentation?.identifier == identifier { videoPresentation?.dismiss() }
  }

  private func makeFilePresentation(sourceIdentifier: String, identifier: String,
                                    promise: Promise) throws -> T3NativeFilePresentation {
    guard filePresentation == nil, videoPresentation == nil, imageViewer == nil,
      appContext?.utilities?.currentViewController() != nil
    else { throw URLError(.cannotLoadFromNetwork) }
    let file = T3NativeFilePresentation(
      identifier: identifier, sources: presentationSources, sourceIdentifier: sourceIdentifier,
      onFinish: { [weak self] in self?.setFinishedFilePreview(identifier) },
      completion: { [weak self] error in
        self?.filePresentation = nil
        if let error { promise.reject(error) } else { promise.resolve(nil) }
      }
    )
    filePresentation = file
    return file
  }

  private func setFinishedFilePreview(_ identifier: String) {
    filePreviewActivity.withLock { finishedFilePreview = identifier }
  }

  private func presentFile(url: URL, title: String, sourceIdentifier: String,
                           identifier: String, promise: Promise) throws {
    let file = try makeFilePresentation(sourceIdentifier: sourceIdentifier, identifier: identifier, promise: promise)
    guard let presenter = appContext?.utilities?.currentViewController() else { file.dismiss(); return }
    file.present(url: url, title: title, from: presenter)
  }

  private func dismissFilePresentation(identifier: String) {
    if filePresentation?.identifier == identifier { filePresentation?.dismiss() }
    if imageViewer?.identifier == identifier { imageViewer?.dismiss() }
  }

  private static func saveImageToLibrary(url: URL, mimeType: String, name: String, promise: Promise) {
    PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
      guard status == .authorized || status == .limited else {
        promise.reject(NSError(
          domain: "T3NativePhotos",
          code: 1,
          userInfo: [NSLocalizedDescriptionKey: "Allow T3 Code to add photos in Settings."]
        ))
        return
      }
      PHPhotoLibrary.shared().performChanges({
        let options = PHAssetResourceCreationOptions()
        options.uniformTypeIdentifier = UTType(mimeType: mimeType)?.identifier
        options.originalFilename = name
        PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: url, options: options)
      }, completionHandler: { saved, error in
        if saved {
          promise.resolve(nil)
        } else {
          promise.reject(error ?? NSError(
            domain: "T3NativePhotos",
            code: 2,
            userInfo: [NSLocalizedDescriptionKey: "Photos could not save this image."]
          ))
        }
      })
    }
  }

  private func shareFile(url: URL, title: String, sourceIdentifier: String, promise: Promise) throws {
    guard let presenter = appContext?.utilities?.currentViewController() else {
      throw NSError(
        domain: "T3NativePresentation",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "The presenting screen is no longer open."]
      )
    }
    try presentFileShare(
      url: url,
      title: title,
      source: presentationSources.view(for: sourceIdentifier),
      presenter: presenter,
      promise: promise
    )
  }
}

private var t3InteractivePopProxyKey: UInt8 = 0

/// Preserves UIKit's edge and iOS 26 content interactive swipe-back gestures on screens that
/// replace the system back button (`hidesBackButton = true`) with a custom leading back button
/// carrying a long-press UIMenu (e.g. thread history picker).
@MainActor
private final class T3InteractivePopDelegateProxy: NSObject, UIGestureRecognizerDelegate {
  weak var navigationController: UINavigationController?
  weak var originalDelegate: (any UIGestureRecognizerDelegate)?
  var isContentPop = false
  let allowedControllers = NSHashTable<UIViewController>.weakObjects()

  private func deepestTopViewController(of nav: UINavigationController) -> UIViewController? {
    var current: UIViewController? = nav.topViewController
    while let nestedNav = current as? UINavigationController,
          let top = nestedNav.topViewController {
      current = top
    }
    return current
  }

  private func isAllowedTop(in nav: UINavigationController) -> Bool {
    guard nav.viewControllers.count >= 2, nav.transitionCoordinator == nil else {
      return false
    }
    let deepestTop = deepestTopViewController(of: nav)
    let directTop = nav.topViewController
    return (deepestTop != nil && allowedControllers.contains(deepestTop!)) ||
      (directTop != nil && allowedControllers.contains(directTop!))
  }

  private func isTouchInInteractiveControlOrActiveTextInput(_ view: UIView?) -> Bool {
    var current = view
    while let candidate = current {
      if candidate is UISlider || candidate is UISwitch {
        return true
      }
      if isContentPop && candidate.isFirstResponder &&
        (candidate is UITextView || candidate is UITextField) {
        return true
      }
      current = candidate.superview
    }
    return false
  }

  private func canAncestorScrollHorizontally(
    at point: CGPoint,
    in container: UIView,
    isRTL: Bool
  ) -> Bool {
    var current = container.hitTest(point, with: nil)
    while let view = current, view !== container {
      if let scrollView = view as? UIScrollView,
         scrollView.isScrollEnabled,
         scrollView.contentSize.width > scrollView.bounds.width + 1 {
        let minOffsetX = -scrollView.adjustedContentInset.left
        let maxOffsetX =
          scrollView.contentSize.width - scrollView.bounds.width + scrollView.adjustedContentInset.right
        if isRTL {
          if scrollView.contentOffset.x < maxOffsetX - 1 {
            return true
          }
        } else {
          if scrollView.contentOffset.x > minOffsetX + 1 {
            return true
          }
        }
      }
      current = view.superview
    }
    return false
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard let nav = navigationController, isAllowedTop(in: nav) else {
      return originalDelegate?.gestureRecognizer?(gestureRecognizer, shouldReceive: touch) ?? true
    }
    if isTouchInInteractiveControlOrActiveTextInput(touch.view) {
      return false
    }
    return true
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard let nav = navigationController, isAllowedTop(in: nav) else {
      return originalDelegate?.gestureRecognizerShouldBegin?(gestureRecognizer) ?? true
    }

    if isContentPop, let pan = gestureRecognizer as? UIPanGestureRecognizer, let navView = nav.view {
      let isRTL = navView.effectiveUserInterfaceLayoutDirection == .rightToLeft
      let velocity = pan.velocity(in: navView)
      let translation = pan.translation(in: navView)
      let directionalVelocity = isRTL ? -velocity.x : velocity.x
      let directionalTranslation = isRTL ? -translation.x : translation.x
      let movingToTrailing =
        directionalVelocity > 0 || (directionalVelocity == 0 && directionalTranslation > 0)
      let horizontalDominant =
        abs(velocity.x) > abs(velocity.y) * 1.1 ||
        (velocity.x == 0 && abs(translation.x) > abs(translation.y) * 1.1)
      guard movingToTrailing && horizontalDominant else {
        return false
      }
      if canAncestorScrollHorizontally(at: pan.location(in: navView), in: navView, isRTL: isRTL) {
        return false
      }
    }

    // Returning true directly allows UIKit's interactive pop transition to begin even when the
    // screen hides the system back button (`hidesBackButton = true`) in favor of a custom back menu.
    return true
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    if !isContentPop, let nav = navigationController, isAllowedTop(in: nav) {
      if otherGestureRecognizer.view is UIScrollView {
        return true
      }
    }
    return originalDelegate?.gestureRecognizer?(
      gestureRecognizer,
      shouldBeRequiredToFailBy: otherGestureRecognizer
    ) ?? false
  }

  override func responds(to aSelector: Selector!) -> Bool {
    if super.responds(to: aSelector) {
      return true
    }
    return originalDelegate?.responds(to: aSelector) ?? false
  }

  override func forwardingTarget(for aSelector: Selector!) -> Any? {
    if let originalDelegate, originalDelegate.responds(to: aSelector) {
      return originalDelegate
    }
    return super.forwardingTarget(for: aSelector)
  }
}

final class T3InteractivePopView: ExpoView {
  var popEnabled = false {
    didSet {
      if oldValue != popEnabled {
        sync()
      }
    }
  }

  private weak var registeredOwner: UIViewController?
  private var registeredProxies: [T3InteractivePopDelegateProxy] = []

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isHidden = true
    isUserInteractionEnabled = false
  }

  deinit {
    MainActor.assumeIsolated { detach() }
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    if superview == nil {
      detach()
    } else {
      sync()
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      detach()
    } else {
      sync()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    syncIfNeeded()
  }

  private func nearestViewController() -> UIViewController? {
    var responder: UIResponder? = next
    while let current = responder {
      if let vc = current as? UIViewController {
        return vc
      }
      responder = current.next
    }
    return nil
  }

  private func navigationControllers(for owner: UIViewController) -> [UINavigationController] {
    var result: [UINavigationController] = []
    func appendUnique(_ nav: UINavigationController?) {
      guard let nav, !result.contains(where: { $0 === nav }) else { return }
      result.append(nav)
    }
    var currentNav = owner.navigationController
    while let nav = currentNav {
      appendUnique(nav)
      currentNav = nav.navigationController
    }
    if let split = owner.splitViewController {
      appendUnique(split.viewController(for: .compact) as? UINavigationController)
      appendUnique(split.viewController(for: .primary) as? UINavigationController)
      appendUnique(split.viewController(for: .secondary) as? UINavigationController)
      for child in split.children {
        appendUnique(child as? UINavigationController)
      }
    }
    return result
  }

  private func attachProxy(
    to gesture: UIGestureRecognizer,
    navigationController: UINavigationController,
    owner: UIViewController,
    isContentPop: Bool
  ) {
    gesture.isEnabled = true
    let proxy: T3InteractivePopDelegateProxy
    if let existing = objc_getAssociatedObject(gesture, &t3InteractivePopProxyKey) as? T3InteractivePopDelegateProxy {
      proxy = existing
      if gesture.delegate !== proxy {
        if let currentDelegate = gesture.delegate, currentDelegate !== proxy {
          proxy.originalDelegate = currentDelegate
        }
        gesture.delegate = proxy
      }
    } else {
      proxy = T3InteractivePopDelegateProxy()
      proxy.navigationController = navigationController
      proxy.originalDelegate = gesture.delegate
      objc_setAssociatedObject(gesture, &t3InteractivePopProxyKey, proxy, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
      gesture.delegate = proxy
    }
    proxy.isContentPop = isContentPop
    proxy.navigationController = navigationController
    proxy.allowedControllers.add(owner)
    if !registeredProxies.contains(where: { $0 === proxy }) {
      registeredProxies.append(proxy)
    }
  }

  private func syncIfNeeded() {
    guard popEnabled, window != nil, let owner = nearestViewController() else {
      if registeredOwner != nil {
        detach()
      }
      return
    }
    let navs = navigationControllers(for: owner)
    let expectedCount = navs.reduce(0) { count, nav in
      var total = count
      if nav.interactivePopGestureRecognizer != nil { total += 1 }
      if #available(iOS 26.0, *), nav.interactiveContentPopGestureRecognizer != nil { total += 1 }
      return total
    }
    if registeredOwner === owner && registeredProxies.count == expectedCount {
      let allAttached = navs.allSatisfy { nav in
        let edgeOk = nav.interactivePopGestureRecognizer.map {
          $0.delegate is T3InteractivePopDelegateProxy && $0.isEnabled
        } ?? true
        let contentOk: Bool
        if #available(iOS 26.0, *) {
          contentOk = nav.interactiveContentPopGestureRecognizer.map {
            $0.delegate is T3InteractivePopDelegateProxy && $0.isEnabled
          } ?? true
        } else {
          contentOk = true
        }
        return edgeOk && contentOk
      }
      if allAttached { return }
    }
    sync()
  }

  private func sync() {
    detach()
    guard popEnabled, window != nil, let owner = nearestViewController() else { return }
    registeredOwner = owner
    for nav in navigationControllers(for: owner) {
      if let edgePop = nav.interactivePopGestureRecognizer {
        attachProxy(to: edgePop, navigationController: nav, owner: owner, isContentPop: false)
      }
      if #available(iOS 26.0, *) {
        if let contentPop = nav.interactiveContentPopGestureRecognizer {
          attachProxy(to: contentPop, navigationController: nav, owner: owner, isContentPop: true)
        }
      }
    }
  }

  private func detach() {
    if let owner = registeredOwner {
      for proxy in registeredProxies {
        proxy.allowedControllers.remove(owner)
      }
    }
    registeredOwner = nil
    registeredProxies.removeAll()
  }
}

/// Renders an editor/navigator header title + subtitle + chevron backed by a native UIMenu
/// inside `navigationItem.titleView` instead of `navigationItem.titleMenuProvider`.
///
/// On iOS 27, `UINavigationItem.titleMenuProvider` switches the navigation bar into a document
/// title layout that expands to fit long titles and collapses EVERY trailing bar button item
/// (including high-priority items like History) into a single ellipsis overflow menu. A custom
/// `titleView` compresses cleanly to the space remaining between leading and trailing buttons
/// while keeping the native UIMenu interaction intact.
final class T3HeaderTitleMenuView: ExpoView {
  let onMenuItemPress = EventDispatcher()

  var titleText = "" {
    didSet {
      guard titleText != oldValue else { return }
      titleLabel.text = titleText
      updateAccessibility()
    }
  }

  var subtitleText = "" {
    didSet {
      guard subtitleText != oldValue else { return }
      subtitleLabel.text = subtitleText
      subtitleLabel.isHidden = subtitleText.isEmpty
      updateAccessibility()
    }
  }

  var menuJson = "" {
    didSet {
      guard menuJson != oldValue else { return }
      rebuildMenu()
    }
  }

  var alignmentMode = "leading" {
    didSet {
      guard alignmentMode != oldValue else { return }
      updateAlignment()
    }
  }

  var titleColor: UIColor? {
    didSet {
      titleLabel.textColor = titleColor ?? .label
    }
  }

  var subtitleColor: UIColor? {
    didSet {
      let color = subtitleColor ?? .secondaryLabel
      subtitleLabel.textColor = color
      chevronView.tintColor = color
    }
  }

  private let button = UIButton(type: .system)
  private let titleLabel = UILabel()
  private let chevronView = UIImageView()
  private let subtitleLabel = UILabel()
  private let topRow = UIStackView()
  private let vstack = UIStackView()
  private var leadingConstraints: [NSLayoutConstraint] = []
  private var centerConstraints: [NSLayoutConstraint] = []
  private var superviewBoundsObservation: NSKeyValueObservation?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .clear

    button.backgroundColor = .clear
    button.showsMenuAsPrimaryAction = true
    button.isPointerInteractionEnabled = true
    button.accessibilityTraits = [.button, .header]
    addSubview(button)

    titleLabel.font = .systemFont(ofSize: 17, weight: .semibold)
    titleLabel.textColor = .label
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.numberOfLines = 1
    titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    titleLabel.setContentHuggingPriority(.defaultHigh, for: .horizontal)

    let chevronConfig = UIImage.SymbolConfiguration(pointSize: 11, weight: .bold)
    chevronView.image = UIImage(systemName: "chevron.down", withConfiguration: chevronConfig)
    chevronView.tintColor = .secondaryLabel
    chevronView.contentMode = .scaleAspectFit
    chevronView.setContentCompressionResistancePriority(.required, for: .horizontal)
    chevronView.setContentHuggingPriority(.required, for: .horizontal)

    subtitleLabel.font = .systemFont(ofSize: 12, weight: .regular)
    subtitleLabel.textColor = .secondaryLabel
    subtitleLabel.lineBreakMode = .byTruncatingTail
    subtitleLabel.numberOfLines = 1
    subtitleLabel.isHidden = true
    subtitleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    subtitleLabel.setContentHuggingPriority(.defaultHigh, for: .horizontal)

    topRow.axis = .horizontal
    topRow.alignment = .center
    topRow.spacing = 4
    topRow.isUserInteractionEnabled = false
    topRow.addArrangedSubview(titleLabel)
    topRow.addArrangedSubview(chevronView)

    vstack.axis = .vertical
    vstack.alignment = .leading
    vstack.spacing = 0
    vstack.isUserInteractionEnabled = false
    vstack.translatesAutoresizingMaskIntoConstraints = false
    vstack.addArrangedSubview(topRow)
    vstack.addArrangedSubview(subtitleLabel)
    button.addSubview(vstack)

    NSLayoutConstraint.activate([
      vstack.centerYAnchor.constraint(equalTo: button.centerYAnchor),
    ])
    leadingConstraints = [
      vstack.leadingAnchor.constraint(equalTo: button.leadingAnchor),
      vstack.trailingAnchor.constraint(lessThanOrEqualTo: button.trailingAnchor),
    ]
    centerConstraints = [
      vstack.centerXAnchor.constraint(equalTo: button.centerXAnchor),
      vstack.leadingAnchor.constraint(greaterThanOrEqualTo: button.leadingAnchor),
      vstack.trailingAnchor.constraint(lessThanOrEqualTo: button.trailingAnchor),
    ]
    NSLayoutConstraint.activate(leadingConstraints)
  }

  deinit {
    MainActor.assumeIsolated {
      superviewBoundsObservation?.invalidate()
      superviewBoundsObservation = nil
    }
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    superviewBoundsObservation?.invalidate()
    superviewBoundsObservation = nil
    if let host = superview {
      superviewBoundsObservation = host.observe(\.bounds, options: [.initial, .new]) { [weak self] _, _ in
        if Thread.isMainThread {
          MainActor.assumeIsolated { self?.syncButtonFrame() }
        } else {
          DispatchQueue.main.async { [weak self] in
            self?.syncButtonFrame()
          }
        }
      }
    }
    syncButtonFrame()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncButtonFrame()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    syncButtonFrame()
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    // Never capture touches outside the UIKit-allocated navigation bar title width.
    guard !isHidden, alpha > 0.01, button.frame.contains(point) else {
      return nil
    }
    return super.hitTest(point, with: event)
  }

  private func syncButtonFrame() {
    let hostWidth = superview?.bounds.width ?? 0
    let hostHeight = superview?.bounds.height ?? 0
    let targetWidth: CGFloat
    if hostWidth > 1 {
      targetWidth = bounds.width > 1 ? min(bounds.width, hostWidth) : hostWidth
    } else {
      targetWidth = bounds.width
    }
    let targetHeight: CGFloat
    if hostHeight > 1 {
      targetHeight = bounds.height > 1 ? min(bounds.height, hostHeight) : hostHeight
    } else {
      targetHeight = bounds.height
    }
    let nextFrame = CGRect(x: 0, y: 0, width: max(0, targetWidth), height: max(0, targetHeight))
    if button.frame != nextFrame {
      UIView.performWithoutAnimation {
        button.frame = nextFrame
        button.layoutIfNeeded()
      }
    }
  }

  private func updateAlignment() {
    let centered = alignmentMode == "center"
    vstack.alignment = centered ? .center : .leading
    NSLayoutConstraint.deactivate(centered ? leadingConstraints : centerConstraints)
    NSLayoutConstraint.activate(centered ? centerConstraints : leadingConstraints)
    button.setNeedsLayout()
  }

  private func updateAccessibility() {
    button.accessibilityLabel = subtitleText.isEmpty ? titleText : "\(titleText), \(subtitleText)"
  }

  private func rebuildMenu() {
    guard !menuJson.isEmpty,
      let data = menuJson.data(using: .utf8),
      let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let menu = buildMenuElement(from: root) as? UIMenu
    else {
      button.menu = nil
      chevronView.isHidden = true
      return
    }
    button.menu = menu
    chevronView.isHidden = menu.children.isEmpty
  }

  private func buildMenuElement(from dict: [String: Any]) -> UIMenuElement? {
    let type = dict["type"] as? String
    if type == "menu" {
      let title = (dict["title"] as? String) ?? ""
      let iconName = dict["icon"] as? String
      let image = iconName.flatMap { UIImage(systemName: $0) }
      let displayInline = (dict["displayInline"] as? Bool) ?? false
      let rawChildren = (dict["children"] as? [[String: Any]]) ?? []
      let children = rawChildren.compactMap { buildMenuElement(from: $0) }
      var options: UIMenu.Options = []
      if displayInline { options.insert(.displayInline) }
      return UIMenu(title: title, image: image, options: options, children: children)
    }
    guard type == "menuItem", let id = dict["id"] as? String else {
      return nil
    }
    let title = (dict["title"] as? String) ?? ""
    let iconName = dict["icon"] as? String
    let image = iconName.flatMap { UIImage(systemName: $0) }
    var attributes: UIMenuElement.Attributes = []
    if (dict["disabled"] as? Bool) == true { attributes.insert(.disabled) }
    if (dict["destructive"] as? Bool) == true { attributes.insert(.destructive) }
    if (dict["keepsMenuPresented"] as? Bool) == true { attributes.insert(.keepsMenuPresented) }
    let state: UIMenuElement.State = (dict["state"] as? String) == "on" ? .on : .off
    let action = UIAction(title: title, image: image, attributes: attributes, state: state) { [weak self] _ in
      self?.onMenuItemPress(["menuItemId": id])
    }
    if let subtitle = dict["subtitle"] as? String, !subtitle.isEmpty {
      action.subtitle = subtitle
    }
    return action
  }
}
