import ExpoModulesCore
import ImageIO
import UIKit

/// Native inline horizontal paging image gallery for `apps/mobile` Files view.
/// Enforces:
/// 1. Zoom-vs-swipe lock: panning while zoomed (`zoomScale > 1.01`) pans the image and never pages.
/// 2. iOS back-swipe edge yield: swiping right at index 0 or inside the leading `<24pt` edge yields
///    to `UINavigationController.interactivePopGestureRecognizer`.
/// 3. Virtualized sliding window: mounts/fetches only `±2`, decodes via ImageIO only `±1`, and
///    evicts bitmaps outside `±1` to prevent OOM/RPC storms on 100+ image folders.
/// 4. Native presentation-source registration, drag-out (`UIDragInteraction`), and VoiceOver paging.
final class T3ImageGalleryView: ExpoView, UIScrollViewDelegate, UIDragInteractionDelegate {
  let onPageChange = EventDispatcher()
  let onTapPage = EventDispatcher()

  weak var presentationSources: T3PresentationSources?

  var urls: [String] = [] {
    didSet {
      guard urls != oldValue else { return }
      scheduleConfigure()
    }
  }

  var names: [String] = [] {
    didSet {
      guard names != oldValue else { return }
      scheduleConfigure()
    }
  }

  var sourceIdentifiers: [String] = [] {
    didSet {
      guard sourceIdentifiers != oldValue else { return }
      scheduleConfigure()
    }
  }

  var selectedIndex = 0 {
    didSet {
      guard selectedIndex != oldValue else { return }
      scheduleConfigure()
    }
  }

  private let pager = T3InlinePagerScrollView()
  private var mountedPages: [Int: T3InlineZoomableImagePage] = [:]
  private var registeredIdentifiers: [Int: String] = [:]
  private var currentPage = 0
  private var appliedCount = 0
  private var appliedActiveURL = ""
  private var pendingConfigure = false
  private var hasLaidOut = false
  private var laidOutSize = CGSize.zero
  private var isLayingOut = false
  private var isProgrammaticScroll = false
  private weak var linkedPopGesture: UIGestureRecognizer?
  private weak var attachedDragHost: UIView?
  private var galleryDragInteraction: UIDragInteraction?
  private static let pageGap: CGFloat = 16
  private static let fetchWindowRadius = 2
  private static let decodeWindowRadius = 1
  private static let leadingEdgeYieldWidth: CGFloat = 24

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .clear
    clipsToBounds = true

    pager.isPagingEnabled = true
    pager.showsHorizontalScrollIndicator = false
    pager.showsVerticalScrollIndicator = false
    pager.contentInsetAdjustmentBehavior = .never
    pager.alwaysBounceVertical = false
    pager.alwaysBounceHorizontal = false
    pager.bounces = true
    pager.delegate = self
    pager.shouldAllowHorizontalPan = { [weak self] pan in
      self?.shouldPagerBeginPan(pan) ?? true
    }
    addSubview(pager)

    let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap(_:)))
    doubleTap.numberOfTapsRequired = 2
    pager.addGestureRecognizer(doubleTap)

    let singleTap = UITapGestureRecognizer(target: self, action: #selector(handleSingleTap))
    singleTap.require(toFail: doubleTap)
    pager.addGestureRecognizer(singleTap)
  }

  deinit {
    MainActor.assumeIsolated {
      detachGalleryDragInteraction()
      teardownAllPages()
    }
  }

  override func willMove(toSuperview newSuperview: UIView?) {
    if newSuperview == nil || newSuperview !== superview {
      detachGalleryDragInteraction()
    }
    super.willMove(toSuperview: newSuperview)
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    syncGalleryDragInteraction()
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    if newWindow == nil {
      detachGalleryDragInteraction()
    }
    super.willMove(toWindow: newWindow)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncGalleryDragInteraction()
    if window != nil {
      linkInteractivePopGesture()
      DispatchQueue.main.async { [weak self] in
        self?.syncGalleryDragInteraction()
      }
    } else {
      linkedPopGesture = nil
    }
  }

  private func detachGalleryDragInteraction() {
    if let interaction = galleryDragInteraction, let host = attachedDragHost {
      host.removeInteraction(interaction)
    }
    galleryDragInteraction = nil
    attachedDragHost = nil
  }

  private func syncGalleryDragInteraction() {
    guard window != nil else {
      detachGalleryDragInteraction()
      return
    }
    let host = T3DragInteractionHostResolver.resolveHost(startingFrom: self)
    if attachedDragHost !== host {
      detachGalleryDragInteraction()
      let interaction = UIDragInteraction(delegate: self)
      interaction.isEnabled = true
      host.addInteraction(interaction)
      attachedDragHost = host
      galleryDragInteraction = interaction
    } else {
      galleryDragInteraction?.isEnabled = true
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    syncGalleryDragInteraction()
    if window != nil && linkedPopGesture == nil {
      linkInteractivePopGesture()
    }
    let width = bounds.width
    let height = bounds.height
    guard width > 0, height > 0 else { return }

    let sizeChanged = bounds.size != laidOutSize
    laidOutSize = bounds.size

    isLayingOut = true
    defer { isLayingOut = false }

    let pageWidth = width + Self.pageGap
    pager.frame = CGRect(x: -Self.pageGap / 2, y: 0, width: pageWidth, height: height)
    pager.contentSize = CGSize(width: pageWidth * CGFloat(max(1, urls.count)), height: height)
    layoutMountedPages()

    if !hasLaidOut || sizeChanged {
      hasLaidOut = true
      let targetOffset = CGPoint(x: CGFloat(currentPage) * pageWidth, y: 0)
      if abs(pager.contentOffset.x - targetOffset.x) > 0.5 {
        pager.setContentOffset(targetOffset, animated: false)
      }
    }
  }

  private func scheduleConfigure() {
    guard !pendingConfigure else { return }
    pendingConfigure = true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.pendingConfigure = false
      self.applyConfiguration()
    }
  }

  private func applyConfiguration() {
    let count = urls.count
    guard count > 0 else {
      teardownAllPages()
      currentPage = 0
      appliedCount = 0
      appliedActiveURL = ""
      pager.contentSize = bounds.size
      return
    }

    let clamped = max(0, min(count - 1, selectedIndex))
    let countChanged = count != appliedCount
    let nextActiveURL = urls[clamped]
    let sameActiveImage = !appliedActiveURL.isEmpty && nextActiveURL == appliedActiveURL
    let pageChanged = clamped != currentPage
    if pageChanged {
      mountedPages[currentPage]?.resetZoom(animated: false)
      currentPage = clamped
    }
    appliedCount = count
    appliedActiveURL = nextActiveURL

    let width = bounds.width
    let height = bounds.height
    if width > 0, height > 0 {
      let pageWidth = width + Self.pageGap
      isLayingOut = true
      pager.contentSize = CGSize(width: pageWidth * CGFloat(count), height: height)
      isLayingOut = false

      if pageChanged || countChanged {
        let targetOffset = CGPoint(x: CGFloat(currentPage) * pageWidth, y: 0)
        if abs(pager.contentOffset.x - targetOffset.x) > 0.5 {
          // Snap silently on async folder hydration (1 -> N) or re-indexing the active image.
          let animate =
            hasLaidOut &&
            !countChanged &&
            !sameActiveImage &&
            !UIAccessibility.isReduceMotionEnabled
          if animate {
            isProgrammaticScroll = true
            pager.setContentOffset(targetOffset, animated: true)
          } else {
            isLayingOut = true
            pager.setContentOffset(targetOffset, animated: false)
            isLayingOut = false
          }
        }
      }
    }

    reconcileSlidingWindow()
    updatePagerZoomLock()
  }

  private func reconcileSlidingWindow() {
    guard !urls.isEmpty else {
      teardownAllPages()
      return
    }

    let minFetch = max(0, currentPage - Self.fetchWindowRadius)
    let maxFetch = min(urls.count - 1, currentPage + Self.fetchWindowRadius)
    let fetchRange = minFetch...maxFetch

    // 1. Unmount and cancel pages outside ±2.
    for index in Array(mountedPages.keys) where !fetchRange.contains(index) {
      if let page = mountedPages.removeValue(forKey: index) {
        unregisterPresentationSource(for: index, page: page)
        page.cancelLoad()
        page.evictDecodedImage()
        page.removeFromSuperview()
      }
    }

    // 2. Mount or update pages inside ±2, decoding only ±1 and evicting decoded bitmaps at ±2.
    for index in fetchRange {
      let page: T3InlineZoomableImagePage
      if let existing = mountedPages[index] {
        page = existing
      } else {
        page = T3InlineZoomableImagePage()
        page.onZoomStateChanged = { [weak self] in
          self?.updatePagerZoomLock()
        }
        mountedPages[index] = page
        pager.addSubview(page)
      }

      let name = index < names.count ? names[index] : ""
      page.imageView.accessibilityLabel = name.isEmpty ? nil : name
      page.imageView.isAccessibilityElement = index == currentPage
      syncPresentationSource(for: index, page: page)

      let urlString = urls[index]
      let shouldDecode = abs(index - currentPage) <= Self.decodeWindowRadius
      page.configure(urlString: urlString, shouldDecode: shouldDecode)
    }

    layoutMountedPages()
  }

  private func layoutMountedPages() {
    let width = bounds.width
    let height = bounds.height
    guard width > 0, height > 0 else { return }
    let pageWidth = width + Self.pageGap
    for (index, page) in mountedPages {
      let targetFrame = CGRect(
        x: CGFloat(index) * pageWidth + Self.pageGap / 2,
        y: 0,
        width: width,
        height: height
      )
      if page.frame != targetFrame {
        page.frame = targetFrame
      }
    }
  }

  private func syncPresentationSource(for index: Int, page: T3InlineZoomableImagePage) {
    let nextId = index < sourceIdentifiers.count ? sourceIdentifiers[index] : ""
    let previousId = registeredIdentifiers[index]
    if previousId == nextId { return }
    if let previousId, !previousId.isEmpty {
      presentationSources?.remove(page.sourceWrapper, identifier: previousId)
    }
    if !nextId.isEmpty {
      presentationSources?.register(page.sourceWrapper, identifier: nextId)
      registeredIdentifiers[index] = nextId
    } else {
      registeredIdentifiers.removeValue(forKey: index)
    }
  }

  private func unregisterPresentationSource(for index: Int, page: T3InlineZoomableImagePage) {
    if let identifier = registeredIdentifiers.removeValue(forKey: index), !identifier.isEmpty {
      presentationSources?.remove(page.sourceWrapper, identifier: identifier)
    }
  }

  private func teardownAllPages() {
    for (index, page) in mountedPages {
      unregisterPresentationSource(for: index, page: page)
      page.cancelLoad()
      page.evictDecodedImage()
      page.removeFromSuperview()
    }
    mountedPages.removeAll()
    registeredIdentifiers.removeAll()
  }

  private func updatePagerZoomLock() {
    let zoomed = mountedPages[currentPage]?.isZoomed ?? false
    pager.isScrollEnabled = !zoomed && urls.count > 1
  }

  private func linkInteractivePopGesture() {
    guard let navController = findNavigationController(),
          let popGesture = navController.interactivePopGestureRecognizer,
          linkedPopGesture !== popGesture
    else {
      return
    }
    pager.panGestureRecognizer.require(toFail: popGesture)
    linkedPopGesture = popGesture
  }

  private func findNavigationController() -> UINavigationController? {
    var responder: UIResponder? = self
    while let current = responder {
      if let viewController = current as? UIViewController,
         let navController = viewController.navigationController {
        return navController
      }
      responder = current.next
    }
    return nil
  }

  private func shouldPagerBeginPan(_ pan: UIPanGestureRecognizer) -> Bool {
    if window != nil && linkedPopGesture == nil {
      linkInteractivePopGesture()
    }
    guard urls.count > 1 else { return false }
    if mountedPages[currentPage]?.isZoomed == true { return false }

    let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
    let location = pan.location(in: self)
    let translation = pan.translation(in: self)
    let startX = location.x - translation.x
    let leadingStart = isRTL ? bounds.width - startX : startX
    let velocity = pan.velocity(in: self)
    let horizontalDelta = abs(velocity.x) > 0.1 ? velocity.x : translation.x
    let swipingTowardBack = isRTL ? horizontalDelta < 0 : horizontalDelta > 0

    if swipingTowardBack {
      if currentPage == 0 { return false }
      if leadingStart < Self.leadingEdgeYieldWidth { return false }
    }
    return true
  }

  // MARK: UIScrollViewDelegate

  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
    guard scrollView === pager else { return }
    isProgrammaticScroll = false
    commitVisiblePage(notifyJS: true)
  }

  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    guard scrollView === pager, !decelerate else { return }
    commitVisiblePage(notifyJS: true)
  }

  func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
    guard scrollView === pager else { return }
    let notify = !isProgrammaticScroll
    isProgrammaticScroll = false
    commitVisiblePage(notifyJS: notify)
  }

  private func commitVisiblePage(notifyJS: Bool) {
    guard !isLayingOut, !urls.isEmpty, pager.bounds.width > 0 else { return }
    let next = max(0, min(urls.count - 1, Int((pager.contentOffset.x / pager.bounds.width).rounded())))
    guard next != currentPage else { return }
    mountedPages[currentPage]?.resetZoom(animated: false)
    currentPage = next
    appliedActiveURL = urls[next]
    reconcileSlidingWindow()
    updatePagerZoomLock()
    if notifyJS {
      onPageChange(["index": next])
    }
  }

  // MARK: Gestures

  @objc private func handleDoubleTap(_ recognizer: UITapGestureRecognizer) {
    guard let page = mountedPages[currentPage] else { return }
    page.toggleZoom(at: recognizer.location(in: page))
    updatePagerZoomLock()
  }

  @objc private func handleSingleTap() {
    guard urls.indices.contains(currentPage) else { return }
    onTapPage(["index": currentPage])
  }

  // MARK: UIDragInteractionDelegate

  func dragInteraction(
    _ interaction: UIDragInteraction,
    itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    guard let page = mountedPages[currentPage],
          !page.isZoomed,
          !page.imageView.bounds.isEmpty,
          page.imageView.bounds.insetBy(dx: -8, dy: -8).contains(session.location(in: page.imageView)),
          urls.indices.contains(currentPage)
    else {
      return []
    }
    let raw = urls[currentPage]
    guard !raw.isEmpty, let url = parseT3DragURL(raw) else { return [] }
    let fileName = currentPage < names.count ? names[currentPage] : nil
    return [T3MediaDragItemProvider.makeDragItem(url: url, fileName: fileName, mimeType: nil)]
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    previewForLifting item: UIDragItem,
    session: any UIDragSession
  ) -> UITargetedDragPreview? {
    guard let page = mountedPages[currentPage],
          page.imageView.window != nil,
          !page.imageView.bounds.isEmpty
    else {
      return nil
    }
    let parameters = UIDragPreviewParameters()
    parameters.backgroundColor = .clear
    return UITargetedDragPreview(view: page.imageView, parameters: parameters)
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    sessionAllowsMoveOperation session: any UIDragSession
  ) -> Bool {
    false
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    sessionIsRestrictedToDraggingApplication session: any UIDragSession
  ) -> Bool {
    false
  }

  // MARK: Accessibility

  override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
    guard urls.count > 1, pager.bounds.width > 0 else { return false }
    let target: Int
    switch direction {
    case .left:
      target = currentPage + 1
    case .right:
      target = currentPage - 1
    default:
      return false
    }
    guard urls.indices.contains(target) else { return false }
    mountedPages[currentPage]?.resetZoom(animated: false)
    currentPage = target
    appliedActiveURL = urls[target]
    isProgrammaticScroll = true
    pager.setContentOffset(
      CGPoint(x: CGFloat(target) * pager.bounds.width, y: 0),
      animated: !UIAccessibility.isReduceMotionEnabled
    )
    reconcileSlidingWindow()
    updatePagerZoomLock()
    onPageChange(["index": target])
    UIAccessibility.post(
      notification: .pageScrolled,
      argument: "\(target + 1) of \(urls.count)"
    )
    return true
  }
}

private final class T3InlinePagerScrollView: UIScrollView {
  var shouldAllowHorizontalPan: ((UIPanGestureRecognizer) -> Bool)?

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    if gestureRecognizer === panGestureRecognizer,
       let pan = gestureRecognizer as? UIPanGestureRecognizer,
       let shouldAllowHorizontalPan,
       !shouldAllowHorizontalPan(pan) {
      return false
    }
    return super.gestureRecognizerShouldBegin(gestureRecognizer)
  }
}

private let inlineMaxPixelSize = 4096
private let inlineAnimationMaxPixelSize = 1024
private let inlineAnimationByteBudget = 64 * 1024 * 1024

private final class T3InlineZoomableImagePage: UIScrollView, UIScrollViewDelegate {
  let sourceWrapper = UIView()
  let imageView = UIImageView()
  var onZoomStateChanged: (() -> Void)?

  private let spinner = UIActivityIndicatorView(style: .medium)
  private let errorLabel = UILabel()
  private var downloadTask: URLSessionDataTask?
  private var decodeTask: Task<Void, Never>?
  private var currentURLString = ""
  private var rawData: Data?
  private var shouldDecode = false
  private var laidOutSize = CGSize.zero

  override init(frame: CGRect) {
    super.init(frame: frame)
    delegate = self
    minimumZoomScale = 1.0
    maximumZoomScale = 5.0
    showsHorizontalScrollIndicator = false
    showsVerticalScrollIndicator = false
    alwaysBounceHorizontal = false
    alwaysBounceVertical = false
    bouncesZoom = true
    contentInsetAdjustmentBehavior = .never

    sourceWrapper.backgroundColor = .clear
    addSubview(sourceWrapper)

    imageView.contentMode = .scaleAspectFit
    imageView.clipsToBounds = true
    imageView.isUserInteractionEnabled = true
    imageView.accessibilityTraits = .image
    imageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    sourceWrapper.addSubview(imageView)

    spinner.hidesWhenStopped = true
    addSubview(spinner)

    errorLabel.text = "Image unavailable"
    errorLabel.font = .preferredFont(forTextStyle: .subheadline)
    errorLabel.textColor = .secondaryLabel
    errorLabel.textAlignment = .center
    errorLabel.numberOfLines = 0
    errorLabel.isHidden = true
    addSubview(errorLabel)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    downloadTask?.cancel()
    decodeTask?.cancel()
  }

  var isZoomed: Bool {
    zoomScale > minimumZoomScale + 0.01
  }

  func resetZoom(animated: Bool) {
    guard isZoomed else { return }
    setZoomScale(minimumZoomScale, animated: animated)
    onZoomStateChanged?()
  }

  func toggleZoom(at point: CGPoint) {
    if isZoomed {
      resetZoom(animated: true)
      return
    }
    guard imageView.image != nil else { return }
    let location = convert(point, to: sourceWrapper)
    let targetScale: CGFloat = min(maximumZoomScale, 2.5)
    let width = bounds.width / targetScale
    let height = bounds.height / targetScale
    zoom(
      to: CGRect(
        x: location.x - width * 0.5,
        y: location.y - height * 0.5,
        width: width,
        height: height
      ),
      animated: true
    )
  }

  func cancelLoad() {
    downloadTask?.cancel()
    downloadTask = nil
    decodeTask?.cancel()
    decodeTask = nil
    spinner.stopAnimating()
  }

  func evictDecodedImage() {
    decodeTask?.cancel()
    decodeTask = nil
    imageView.image = nil
    laidOutSize = .zero
    resetZoom(animated: false)
  }

  func configure(urlString: String, shouldDecode: Bool) {
    self.shouldDecode = shouldDecode
    if currentURLString != urlString {
      cancelLoad()
      currentURLString = urlString
      rawData = nil
      imageView.image = nil
      errorLabel.isHidden = true
      laidOutSize = .zero
      resetZoom(animated: false)
      setNeedsLayout()

      guard !urlString.isEmpty, let url = URL(string: urlString) else {
        if shouldDecode {
          spinner.startAnimating()
        } else {
          spinner.stopAnimating()
        }
        return
      }
      startFetch(url: url, urlString: urlString)
      return
    }

    if !shouldDecode {
      spinner.stopAnimating()
      if imageView.image != nil || decodeTask != nil {
        evictDecodedImage()
      }
      return
    }

    if imageView.image == nil, decodeTask == nil {
      if let rawData {
        startDecode(data: rawData, urlString: urlString)
      } else if urlString.isEmpty {
        spinner.startAnimating()
      } else if downloadTask != nil {
        spinner.startAnimating()
      } else if let url = URL(string: urlString) {
        startFetch(url: url, urlString: urlString)
      }
    }
  }

  private func startFetch(url: URL, urlString: String) {
    errorLabel.isHidden = true
    if shouldDecode { spinner.startAnimating() }

    if url.isFileURL || url.scheme?.lowercased() == "data" {
      decodeTask = Task { [weak self] in
        let data = await Task.detached(priority: .userInitiated) {
          try? Data(contentsOf: url)
        }.value
        await MainActor.run {
          guard let self, self.currentURLString == urlString, !Task.isCancelled else { return }
          self.decodeTask = nil
          if let data {
            self.rawData = data
            if self.shouldDecode {
              self.startDecode(data: data, urlString: urlString)
            }
          } else {
            self.spinner.stopAnimating()
            self.errorLabel.isHidden = false
          }
        }
      }
      return
    }

    var request = URLRequest(url: url)
    request.cachePolicy = .returnCacheDataElseLoad
    let task = URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
      let statusOk = (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? true
      let payload = statusOk ? data : nil
      DispatchQueue.main.async {
        guard let self, self.currentURLString == urlString else { return }
        self.downloadTask = nil
        guard let payload else {
          self.spinner.stopAnimating()
          if self.shouldDecode { self.errorLabel.isHidden = false }
          return
        }
        self.rawData = payload
        if self.shouldDecode {
          self.startDecode(data: payload, urlString: urlString)
        } else {
          self.spinner.stopAnimating()
        }
      }
    }
    downloadTask = task
    task.resume()
  }

  private func startDecode(data: Data, urlString: String) {
    decodeTask?.cancel()
    spinner.startAnimating()
    errorLabel.isHidden = true
    decodeTask = Task { [weak self] in
      let decoded = await Task.detached(priority: .userInitiated) {
        Self.decodeImage(data: data)
      }.value
      await MainActor.run {
        guard let self, self.currentURLString == urlString, self.shouldDecode, !Task.isCancelled else {
          return
        }
        self.decodeTask = nil
        self.spinner.stopAnimating()
        if let decoded {
          self.imageView.image = decoded
          self.errorLabel.isHidden = true
          self.laidOutSize = .zero
          self.setNeedsLayout()
        } else {
          self.errorLabel.isHidden = false
        }
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    spinner.center = CGPoint(x: bounds.midX, y: bounds.midY)
    let errorWidth = max(0, bounds.width - 48)
    errorLabel.frame = CGRect(x: 24, y: (bounds.height - 60) * 0.5, width: errorWidth, height: 60)

    if !isZoomed, bounds.size != laidOutSize || sourceWrapper.bounds.isEmpty {
      laidOutSize = bounds.size
      let insetBounds = bounds.insetBy(dx: 16, dy: 16)
      let available = CGSize(width: max(1, insetBounds.width), height: max(1, insetBounds.height))
      let fitted = fittedImageSize(in: available)
      sourceWrapper.transform = .identity
      sourceWrapper.frame = CGRect(origin: .zero, size: fitted)
      imageView.frame = sourceWrapper.bounds
      contentSize = fitted
      centerImage()
    }
  }

  private func fittedImageSize(in available: CGSize) -> CGSize {
    guard let size = imageView.image?.size, size.width > 0, size.height > 0 else {
      return available
    }
    let fit = min(available.width / size.width, available.height / size.height)
    return CGSize(width: size.width * fit, height: size.height * fit)
  }

  private func centerImage() {
    let offsetX = max((bounds.width - contentSize.width) * 0.5, 0)
    let offsetY = max((bounds.height - contentSize.height) * 0.5, 0)
    sourceWrapper.center = CGPoint(
      x: contentSize.width * 0.5 + offsetX,
      y: contentSize.height * 0.5 + offsetY
    )
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? {
    sourceWrapper
  }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    centerImage()
    onZoomStateChanged?()
  }

  func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
    onZoomStateChanged?()
  }

  /// Decodes off-main via ImageIO thumbnail downscaling so large 4K/RAW screenshots never OOM.
  nonisolated private static func decodeImage(data: Data) -> UIImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
      return UIImage(data: data)
    }
    let count = CGImageSourceGetCount(source)
    guard count > 0 else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: inlineMaxPixelSize,
    ]
    if count > 1 {
      var animOptions = options
      animOptions[kCGImageSourceThumbnailMaxPixelSize] = inlineAnimationMaxPixelSize
      animOptions[kCGImageSourceShouldCacheImmediately] = nil
      if let first = CGImageSourceCreateThumbnailAtIndex(source, 0, animOptions as CFDictionary),
         first.bytesPerRow * first.height * count <= inlineAnimationByteBudget {
        var frames: [(image: UIImage, delay: Double)] = [
          (UIImage(cgImage: first), frameDuration(source, 0)),
        ]
        for index in 1..<count {
          guard let frame = CGImageSourceCreateThumbnailAtIndex(source, index, animOptions as CFDictionary) else {
            continue
          }
          frames.append((UIImage(cgImage: frame), frameDuration(source, index)))
        }
        let total = frames.reduce(0) { $0 + $1.delay }
        let tick = max(0.02, total / 1_000)
        let timeline = frames.flatMap { frame in
          Array(repeating: frame.image, count: max(1, Int((frame.delay / tick).rounded())))
        }
        if frames.count > 1 {
          return UIImage.animatedImage(with: timeline, duration: Double(timeline.count) * tick)
        }
      }
    }
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map {
      UIImage(cgImage: $0)
    }
  }

  nonisolated private static func frameDuration(_ source: CGImageSource, _ index: Int) -> Double {
    let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
    let gif = properties?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
    let png = properties?[kCGImagePropertyPNGDictionary] as? [CFString: Any]
    let delay = gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double
      ?? gif?[kCGImagePropertyGIFDelayTime] as? Double
      ?? png?[kCGImagePropertyAPNGUnclampedDelayTime] as? Double
      ?? png?[kCGImagePropertyAPNGDelayTime] as? Double
      ?? 0.1
    return delay < 0.011 ? 0.1 : delay
  }
}
