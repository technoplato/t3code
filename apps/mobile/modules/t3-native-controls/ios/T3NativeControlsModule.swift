import AVFoundation
import ExpoModulesCore
import Photos
import Security
import UIKit
import UniformTypeIdentifiers
import WidgetKit

@ExpoModule("T3NativeControls")
public final class T3NativeControlsModule: Module {
  private let presentationSources = T3PresentationSources()
  private let fileDownloadManager = T3FileDownloadManager()
  private var videoPresentation: T3NativeVideoPresentation?
  private var filePresentation: T3NativeFilePresentation?
  private var imageViewer: T3NativeImageViewer?
  /// The last file preview that closed. Written on main, read synchronously from JS.
  private let filePreviewActivity = NSLock()
  private var finishedFilePreview: String?
  /// One-shot launch-environment pairing URLs passed via CoreDevice (`devicectl -e`).
  private let bootstrapPairingLock = NSLock()
  private var bootstrapPairingConsumed = false
  /// Static because React Native hands every reloaded JS instance the original launch options.
  @MainActor private static var consumedLaunchURL: String?

  public func definition() -> ModuleDefinition {
    Events(
      "videoPlaybackChange",
      "appIntentNavigate",
      "filePreviewPageChange",
      "filePreviewDownloadProgress",
      "requestDragUri"
    )
    OnCreate {
      Task { [weak self] in
        await T3DragURLRequestRegistry.shared.setDispatcher { [weak self] requestId, resolverId, target in
          DispatchQueue.main.async {
            self?.sendEvent(
              "requestDragUri",
              [
                "requestId": requestId,
                "resolverId": resolverId,
                "target": target,
              ]
            )
          }
        }
      }
    }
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
      Prop("tabLabels") { (view: T3SidebarTabBarView, value: [String: String]) in view.tabLabels = value }
      Prop("selectedColor") { (view: T3SidebarTabBarView, value: UIColor) in view.selectedColor = value }
      Prop("showsCompose") { (view: T3SidebarTabBarView, value: Bool) in view.showsCompose = value }
      Prop("composeLabel") { (view: T3SidebarTabBarView, value: String) in view.composeLabel = value }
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

    View(T3LevelBarsView.self) {
      ViewName("LevelBars")
      Prop("initialBars") { (view: T3LevelBarsView, bars: T3LevelBars) in view.setInitialBars(bars) }
      Prop("barCount") { (view: T3LevelBarsView, value: Int?) in view.barCount = value }
      Prop("barWidth") { (view: T3LevelBarsView, value: CGFloat) in view.barWidth = value }
      Prop("barColor") { (view: T3LevelBarsView, value: UIColor) in view.barColor = value }
      AsyncFunction("setBars") { (view: T3LevelBarsView, bars: T3LevelBars) in view.setBars(bars) }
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

    View(T3PdfThumbnailView.self) {
      ViewName("PdfThumbnail")
      Events("onPdfStatus")
      Prop("uri") { (view: T3PdfThumbnailView, value: String?) in view.uri = value }
      Prop("cacheKey") { (view: T3PdfThumbnailView, value: String?) in view.cacheKey = value }
      Prop("fileName") { (view: T3PdfThumbnailView, value: String?) in view.fileName = value }
    }

    View(T3DraggableMediaView.self) {
      ViewName("DraggableMedia")
      Prop("uri") { (view: T3DraggableMediaView, value: String?) in view.uri = value }
      Prop("resolverId") { (view: T3DraggableMediaView, value: String?) in view.resolverId = value }
      Prop("dragTarget") { (view: T3DraggableMediaView, value: String?) in view.dragTarget = value }
      Prop("fileName") { (view: T3DraggableMediaView, value: String?) in view.fileName = value }
      Prop("mimeType") { (view: T3DraggableMediaView, value: String?) in view.mimeType = value }
      Prop("dragEnabled") { (view: T3DraggableMediaView, value: Bool) in view.dragEnabled = value }
      Prop("cornerRadius") { (view: T3DraggableMediaView, value: Double) in
        view.cornerRadius = CGFloat(value)
      }
    }

    View(T3MarkdownLinkDragView.self) {
      ViewName("MarkdownLinkDrag")
      Prop("resolverId") { (view: T3MarkdownLinkDragView, value: String?) in view.resolverId = value }
      Prop("links") { (view: T3MarkdownLinkDragView, value: [String: [String: String]]?) in
        view.links = value ?? [:]
      }
      Prop("dragEnabled") { (view: T3MarkdownLinkDragView, value: Bool) in view.dragEnabled = value }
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

    View(T3TitleMenuTapAreaInstaller.self) {
      ViewName("TitleMenuTapArea")
    }

    View(T3ImageGalleryView.self) {
      ViewName("ImageGallery")
      Events("onPageChange", "onTapPage")
      Prop("urls") { (view: T3ImageGalleryView, value: [String]) in
        view.presentationSources = self.presentationSources
        view.urls = value
      }
      Prop("names") { (view: T3ImageGalleryView, value: [String]) in
        view.presentationSources = self.presentationSources
        view.names = value
      }
      Prop("sourceIdentifiers") { (view: T3ImageGalleryView, value: [String]) in
        view.presentationSources = self.presentationSources
        view.sourceIdentifiers = value
      }
      Prop("selectedIndex") { (view: T3ImageGalleryView, value: Int) in
        view.presentationSources = self.presentationSources
        view.selectedIndex = value
      }
    }

    AsyncFunction("generateDpopKey") { T3DpopKeys.generate() }

    AsyncFunction("dpopKeyMatches") { (privateKey: Data, publicKey: Data) in
      try T3DpopKeys.matches(privateKey: privateKey, publicKey: publicKey)
    }

    AsyncFunction("signDpop") { (privateKey: Data, signingInput: Data) in
      try T3DpopKeys.sign(privateKey: privateKey, signingInput: signingInput)
    }

    AsyncFunction("compressText") { (text: String) in
      try (Data(text.utf8) as NSData).compressed(using: .lzfse) as Data
    }

    AsyncFunction("decompressText") { (data: Data) in
      String(bytes: try (data as NSData).decompressed(using: .lzfse) as Data, encoding: .utf8)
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

    AsyncFunction("presentFile") { (url: URL, title: String, sourceIdentifier: String, identifier: String, webLink: Bool, cacheKey: String?, promise: Promise) in
      let file = try self.makeFilePresentation(
        sourceIdentifier: sourceIdentifier, identifier: identifier, promise: promise)
      self.presentFile(file, url: url, title: title, webLink: webLink, cacheKey: cacheKey)
    }.runOnQueue(.main)

    AsyncFunction("downloadFile") { (url: URL, title: String, identifier: String, webLink: Bool, cacheKey: String?, promise: Promise) in
      self.fileDownloadManager.download(
        url: url,
        title: title,
        identifier: identifier,
        webLink: webLink,
        cacheKey: cacheKey,
        onProgress: { [weak self] phase, bytesWritten, totalBytes in
          DispatchQueue.main.async {
            self?.sendEvent(
              "filePreviewDownloadProgress",
              [
                "identifier": identifier,
                "phase": phase,
                "bytesWritten": Double(bytesWritten),
                "totalBytes": Double(totalBytes),
              ]
            )
          }
        },
        completion: { result in
          switch result {
          case .success(let prepared):
            let readAccessDir = prepared.isCached
              ? T3PdfDiskCache.shared.directoryURL.absoluteString
              : prepared.fileURL.deletingLastPathComponent().absoluteString
            var payload: [String: Any] = [
              "localUri": prepared.fileURL.absoluteString,
              "cacheDirUri": readAccessDir,
              "cached": prepared.isCached,
            ]
            if let resolvedKey = prepared.cacheKey {
              payload["cacheKey"] = resolvedKey
            }
            promise.resolve(payload)
          case .failure(let error):
            promise.reject(error)
          }
        }
      )
    }

    AsyncFunction("releaseDownloadedFile") { (localUri: String, cacheKey: String?) in
      T3NativeFilePresentation.releaseDownloadedFile(localUri: localUri, cacheKey: cacheKey)
    }

    AsyncFunction("cancelFileDownload") { (identifier: String) in
      self.fileDownloadManager.cancel(identifier: identifier)
    }

    Function("isPdfCached") { (cacheKey: String) -> Bool in
      T3PdfDiskCache.shared.hasReusableCachedFile(forKey: cacheKey)
    }

    // A nil URL is still resolving in JS and arrives later through updateFile.
    AsyncFunction("presentFiles") { (urls: [URL?], titles: [String], selectedIndex: Int, sourceIdentifiers: [String], identifier: String, promise: Promise) in
      try self.presentFiles(
        FileGalleryPresentationRequest(
          urls: urls,
          titles: titles,
          selectedIndex: selectedIndex,
          sourceIdentifiers: sourceIdentifiers,
          identifier: identifier
        ),
        promise: promise
      )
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
          let decoded = try? JSONSerialization.jsonObject(with: data) as? [String] {
          urls.append(contentsOf: decoded)
        }
        if let single = env["T3CODE_BOOTSTRAP_PAIRING_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines),
          !single.isEmpty {
          urls.append(single)
        }
        return urls
      }
    }

    Function("consumePendingAppIntentHrefs") { () -> [String] in
      T3AppIntentNavigationStore.shared.startListening(owner: self) { [weak self] href in
        DispatchQueue.main.async {
          self?.sendEvent("appIntentNavigate", ["href": href])
        }
      }
    }

    Function("stopAppIntentNavigation") { () in
      T3AppIntentNavigationStore.shared.stopListening(owner: self)
    }

    // A nil URL marks the item as one that could not be resolved.
    AsyncFunction("updateFile") { (identifier: String, index: Int, url: URL?) in
      if self.imageViewer?.identifier == identifier { self.imageViewer?.update(index: index, url: url) }
    }.runOnQueue(.main)

    AsyncFunction("completeDragUriRequest") { (requestId: String, uri: String?, errorMessage: String?) in
      await T3DragURLRequestRegistry.shared.completeRequest(
        requestId: requestId,
        uri: uri,
        errorMessage: errorMessage
      )
    }

    OnDestroy {
      Task {
        await T3DragURLRequestRegistry.shared.setDispatcher(nil)
      }
      T3AppIntentNavigationStore.shared.stopListening(owner: self)
      self.fileDownloadManager.cancelAll()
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
    AsyncFunction("saveToMediaLibrary") { (url: URL, mimeType: String, name: String, promise: Promise) in
      Self.saveToMediaLibrary(url: url, mimeType: mimeType, name: name, promise: promise)
    }

    AsyncFunction("hasInstalledWidget") { (kind: String, promise: Promise) in
      WidgetCenter.shared.getCurrentConfigurations { result in
        switch result {
        case .success(let infos):
          promise.resolve(infos.contains { $0.kind == kind || $0.kind.hasSuffix(".\(kind)") })
        case .failure:
          promise.resolve(true)
        }
      }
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

  // Compares URLs because the dev launcher can load the app again with a new link.
  @JS
  @MainActor
  func consumeLaunchURL(url: String) async -> Bool {
    guard Self.consumedLaunchURL != url else { return false }
    Self.consumedLaunchURL = url
    return true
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
    // Synchronously preempt any prior file presentation (downloading or closing) so rapid
    // PDF A -> PDF B switches never throw URLError(.cannotLoadFromNetwork).
    if let existing = filePresentation {
      filePresentation = nil
      existing.finishImmediately()
    }
    guard videoPresentation == nil, imageViewer == nil
    else { throw URLError(.cannotLoadFromNetwork) }
    let file = T3NativeFilePresentation(
      identifier: identifier,
      sources: presentationSources,
      sourceIdentifier: sourceIdentifier,
      onProgress: { [weak self] phase, bytesWritten, totalBytes in
        DispatchQueue.main.async {
          self?.sendEvent(
            "filePreviewDownloadProgress",
            [
              "identifier": identifier,
              "phase": phase,
              "bytesWritten": Double(bytesWritten),
              "totalBytes": Double(totalBytes),
            ]
          )
        }
      },
      onFinish: { [weak self] in self?.setFinishedFilePreview(identifier) },
      completion: { [weak self] error in
        if self?.filePresentation?.identifier == identifier {
          self?.filePresentation = nil
        }
        if let error { promise.reject(error) } else { promise.resolve(nil) }
      }
    )
    filePresentation = file
    return file
  }

  private func setFinishedFilePreview(_ identifier: String) {
    filePreviewActivity.withLock { finishedFilePreview = identifier }
  }

  private struct FileGalleryPresentationRequest {
    let urls: [URL?]
    let titles: [String]
    let selectedIndex: Int
    let sourceIdentifiers: [String]
    let identifier: String
  }

  private func presentFiles(_ request: FileGalleryPresentationRequest, promise: Promise) throws {
    let urls = request.urls
    let titles = request.titles
    let selectedIndex = request.selectedIndex
    let sourceIdentifiers = request.sourceIdentifiers
    let identifier = request.identifier
    guard !urls.isEmpty, urls.count == titles.count, urls.count == sourceIdentifiers.count,
      urls.indices.contains(selectedIndex)
    else {
      throw URLError(.badURL)
    }
    // A viewer still animating closed must not block the next one, as Quick Look's error alert did.
    imageViewer?.finishImmediately()
    guard filePresentation == nil, videoPresentation == nil,
      let presenter = appContext?.utilities?.currentViewController()
    else {
      throw URLError(.cannotLoadFromNetwork)
    }
    let viewer = T3NativeImageViewer(
      identifier: identifier,
      sources: presentationSources,
      sourceIdentifiers: sourceIdentifiers,
      onPageChange: { [weak self] index in
        self?.sendEvent("filePreviewPageChange", ["identifier": identifier, "index": index])
      },
      onFinish: { [weak self] in self?.setFinishedFilePreview(identifier) },
      completion: { [weak self] finalIndex, error in
        if self?.imageViewer?.identifier == identifier { self?.imageViewer = nil }
        if let error { promise.reject(error) } else { promise.resolve(finalIndex) }
      }
    )
    imageViewer = viewer
    viewer.present(urls: urls, titles: titles, selectedIndex: selectedIndex, from: presenter)
  }

  private func presentFile(
    _ file: T3NativeFilePresentation,
    url: URL,
    title: String,
    webLink: Bool,
    cacheKey: String?
  ) {
    file.present(
      url: url,
      title: title,
      webLink: webLink,
      cacheKey: cacheKey,
      presenterProvider: { [weak self] in self?.appContext?.utilities?.currentViewController() }
    )
  }

  private func dismissFilePresentation(identifier: String) {
    if filePresentation?.identifier == identifier { filePresentation?.dismiss() }
    if imageViewer?.identifier == identifier { imageViewer?.dismiss() }
  }

  private static func saveToMediaLibrary(url: URL, mimeType: String, name: String, promise: Promise) {
    let isVideo = mimeType.hasPrefix("video/")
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
        PHAssetCreationRequest.forAsset().addResource(
          with: isVideo ? .video : .photo, fileURL: url, options: options)
      }, completionHandler: { saved, error in
        if saved {
          promise.resolve(nil)
        } else {
          promise.reject(error ?? NSError(
            domain: "T3NativePhotos",
            code: 2,
            userInfo: [NSLocalizedDescriptionKey: isVideo ? "Photos could not save this video." : "Photos could not save this image."]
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
      if !menuJson.isEmpty {
        rebuildMenu()
      }
    }
  }

  var subtitleText = "" {
    didSet {
      guard subtitleText != oldValue else { return }
      subtitleLabel.text = subtitleText
      syncSubtitleAndLines()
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

    titleLabel.adjustsFontForContentSizeCategory = true
    titleLabel.textColor = .label
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.adjustsFontSizeToFitWidth = true
    titleLabel.minimumScaleFactor = 0.82
    titleLabel.allowsDefaultTighteningForTruncation = true
    titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    titleLabel.setContentHuggingPriority(.defaultHigh, for: .horizontal)

    let chevronConfig = UIImage.SymbolConfiguration(pointSize: 11, weight: .bold)
    chevronView.image = UIImage(systemName: "chevron.down", withConfiguration: chevronConfig)
    chevronView.tintColor = .secondaryLabel
    chevronView.contentMode = .scaleAspectFit
    chevronView.setContentCompressionResistancePriority(.required, for: .horizontal)
    chevronView.setContentHuggingPriority(.required, for: .horizontal)

    subtitleLabel.adjustsFontForContentSizeCategory = true
    subtitleLabel.textColor = .secondaryLabel
    subtitleLabel.lineBreakMode = .byTruncatingTail
    subtitleLabel.numberOfLines = 1
    subtitleLabel.isHidden = true
    subtitleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    subtitleLabel.setContentHuggingPriority(.defaultHigh, for: .horizontal)

    registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) {
      (view: T3HeaderTitleMenuView, _) in
      view.syncSubtitleAndLines()
    }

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
      vstack.topAnchor.constraint(greaterThanOrEqualTo: button.topAnchor),
      vstack.bottomAnchor.constraint(lessThanOrEqualTo: button.bottomAnchor),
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
    syncSubtitleAndLines()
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

  private func syncSubtitleAndLines() {
    let isAccessibility = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
    let hideSubtitle = subtitleText.isEmpty || isAccessibility
    subtitleLabel.isHidden = hideSubtitle
    if isAccessibility {
      // At accessibility Dynamic Type, keep a crisp 1-line headline (<= 21pt) inside the 44pt bar;
      // tapping the title always displays the full untruncated title in UIMenu.title.
      titleLabel.numberOfLines = 1
      titleLabel.font = UIFontMetrics(forTextStyle: .headline).scaledFont(
        for: .systemFont(ofSize: 17, weight: .semibold),
        maximumPointSize: 21
      )
    } else if hideSubtitle {
      // 2 wrapped lines at <= 17pt (~20.3pt x 2 = 40.6pt) fit cleanly inside 44pt without clipping.
      titleLabel.numberOfLines = 2
      titleLabel.font = UIFontMetrics(forTextStyle: .headline).scaledFont(
        for: .systemFont(ofSize: 16, weight: .semibold),
        maximumPointSize: 17
      )
    } else {
      // 1-line title (<= 19pt, ~22.7pt) + 1-line subtitle (<= 13pt, ~15.5pt) = ~38.2pt <= 44pt.
      titleLabel.numberOfLines = 1
      titleLabel.font = UIFontMetrics(forTextStyle: .headline).scaledFont(
        for: .systemFont(ofSize: 17, weight: .semibold),
        maximumPointSize: 19
      )
      subtitleLabel.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(
        for: .systemFont(ofSize: 12, weight: .regular),
        maximumPointSize: 13
      )
    }
    button.setNeedsLayout()
  }

  private func updateAccessibility() {
    button.accessibilityLabel = subtitleText.isEmpty ? titleText : "\(titleText), \(subtitleText)"
  }

  private func rebuildMenu() {
    guard !menuJson.isEmpty,
      let data = menuJson.data(using: .utf8),
      let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let parsedMenu = buildMenuElement(from: root) as? UIMenu
    else {
      button.menu = nil
      chevronView.isHidden = true
      return
    }
    let menu =
      parsedMenu.title.isEmpty && !titleText.isEmpty
      ? UIMenu(
          title: titleText,
          image: parsedMenu.image,
          options: parsedMenu.options,
          children: parsedMenu.children
        )
      : parsedMenu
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
