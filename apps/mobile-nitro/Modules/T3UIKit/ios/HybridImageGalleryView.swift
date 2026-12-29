internal import CoreGraphics
internal import Foundation
internal import ImageIO
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridImageGalleryView: HybridImageGalleryViewSpec {
  typealias AllowedChildrenType = Never

  let view = ImageGalleryHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var urls: [String] = []
  var initialIndex: Double = 0

  private var appliedURLs: [String] = []
  private var appliedInitialIndex = -1

  func afterUpdate() throws {
    let targetIndex = max(0, Int(initialIndex))
    if urls != appliedURLs || targetIndex != appliedInitialIndex {
      let indexChanged = targetIndex != appliedInitialIndex
      appliedURLs = urls
      appliedInitialIndex = targetIndex
      view.configure(urls: urls, initialIndex: targetIndex, jumpToIndex: indexChanged)
    }
  }

  func setOnPageChange(listener: (any Callback<(Double), Void>)?) throws {
    view.onPageChange = listener
  }
}

final class ImageGalleryHostView: UIView, UIScrollViewDelegate, UIDragInteractionDelegate {
  private let pager = PagerScrollView()
  private var urls: [String] = []
  private var mountedPages: [Int: ZoomableImagePage] = [:]
  private var currentPage = 0
  private var hasLaidOut = false
  private var laidOutSize = CGSize.zero
  private var isLayingOut = false
  private var isProgrammaticScroll = false
  private weak var linkedPopGesture: UIGestureRecognizer?
  private weak var attachedDragHostView: UIView?
  private var dragInteraction: UIDragInteraction?

  var onPageChange: (any Callback<(Double), Void>)?

  private static let fetchWindowRadius = 2
  private static let decodeWindowRadius = 1
  private static let leadingEdgeYieldWidth: CGFloat = 24

  override init(frame: CGRect) {
    super.init(frame: frame)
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
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    MainActor.assumeIsolated {
      detachDragInteraction()
      teardownAllPages()
    }
  }

  override func willMove(toSuperview newSuperview: UIView?) {
    if newSuperview == nil || newSuperview !== superview {
      detachDragInteraction()
    }
    super.willMove(toSuperview: newSuperview)
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    if newWindow == nil {
      detachDragInteraction()
    }
    super.willMove(toWindow: newWindow)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      linkInteractivePopGesture()
      syncDragInteractionHost()
      DispatchQueue.main.async { [weak self] in
        self?.syncDragInteractionHost()
      }
    } else {
      linkedPopGesture = nil
    }
  }

  private func detachDragInteraction() {
    if let interaction = dragInteraction, let host = attachedDragHostView {
      host.removeInteraction(interaction)
    }
    dragInteraction = nil
    attachedDragHostView = nil
  }

  private func syncDragInteractionHost() {
    guard window != nil else {
      detachDragInteraction()
      return
    }
    let host = T3DragInteractionHostResolver.resolveHost(startingFrom: self)
    guard attachedDragHostView !== host else { return }
    detachDragInteraction()
    let interaction = UIDragInteraction(delegate: self)
    interaction.isEnabled = true
    host.addInteraction(interaction)
    dragInteraction = interaction
    attachedDragHostView = host
  }

  func configure(urls nextURLs: [String], initialIndex: Int, jumpToIndex: Bool) {
    let previousCount = urls.count
    let previousActiveURL = urls.indices.contains(currentPage) ? urls[currentPage] : ""
    urls = nextURLs
    guard !urls.isEmpty else {
      teardownAllPages()
      currentPage = 0
      pager.contentSize = bounds.size
      updatePagerZoomLock()
      return
    }

    let clamped = max(0, min(urls.count - 1, initialIndex))
    let countChanged = previousCount != urls.count
    let sameActiveImage = !previousActiveURL.isEmpty && urls[clamped] == previousActiveURL
    let shouldJump = countChanged || (jumpToIndex && clamped != currentPage)
    if shouldJump {
      mountedPages[currentPage]?.resetZoom()
      currentPage = clamped
    } else if currentPage >= urls.count {
      mountedPages[currentPage]?.resetZoom()
      currentPage = urls.count - 1
    }

    let width = bounds.width
    let height = bounds.height
    if width > 0, height > 0 {
      isLayingOut = true
      pager.contentSize = CGSize(width: width * CGFloat(urls.count), height: height)
      isLayingOut = false

      if shouldJump {
        let targetOffset = CGPoint(x: CGFloat(currentPage) * width, y: 0)
        if abs(pager.contentOffset.x - targetOffset.x) > 0.5 {
          // Snap silently on async folder hydration (1 -> N) or re-indexing the active image.
          let animate =
            hasLaidOut &&
            previousCount > 0 &&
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

  override func layoutSubviews() {
    super.layoutSubviews()
    if window != nil {
      if linkedPopGesture == nil {
        linkInteractivePopGesture()
      }
      syncDragInteractionHost()
    }
    let width = bounds.width
    let height = bounds.height
    guard width > 0, height > 0 else { return }

    let sizeChanged = bounds.size != laidOutSize
    laidOutSize = bounds.size

    isLayingOut = true
    defer { isLayingOut = false }

    pager.frame = bounds
    pager.contentSize = CGSize(width: width * CGFloat(max(1, urls.count)), height: height)
    layoutMountedPages()

    if !hasLaidOut || sizeChanged {
      hasLaidOut = true
      let targetOffset = CGPoint(x: CGFloat(currentPage) * width, y: 0)
      if abs(pager.contentOffset.x - targetOffset.x) > 0.5 {
        pager.setContentOffset(targetOffset, animated: false)
      }
    }
  }

  private func reconcileSlidingWindow() {
    guard !urls.isEmpty else {
      teardownAllPages()
      return
    }

    let minFetch = max(0, currentPage - Self.fetchWindowRadius)
    let maxFetch = min(urls.count - 1, currentPage + Self.fetchWindowRadius)
    let fetchRange = minFetch...maxFetch

    // Unmount and cancel pages outside ±2 so large folders stay bounded in RAM and network.
    for index in Array(mountedPages.keys) where !fetchRange.contains(index) {
      if let page = mountedPages.removeValue(forKey: index) {
        page.cancelLoad()
        page.evictDecodedImage()
        page.removeFromSuperview()
      }
    }

    // Mount pages inside ±2; decode bitmaps ONLY inside ±1 and evict decoded bitmaps at ±2.
    for index in fetchRange {
      let page: ZoomableImagePage
      if let existing = mountedPages[index] {
        page = existing
      } else {
        page = ZoomableImagePage()
        page.onZoomStateChanged = { [weak self] in
          self?.updatePagerZoomLock()
        }
        mountedPages[index] = page
        pager.addSubview(page)
      }
      let shouldDecode = abs(index - currentPage) <= Self.decodeWindowRadius
      page.configure(urlString: urls[index], shouldDecode: shouldDecode)
    }

    layoutMountedPages()
  }

  private func layoutMountedPages() {
    let width = bounds.width
    let height = bounds.height
    guard width > 0, height > 0 else { return }
    for (index, page) in mountedPages {
      let frame = CGRect(x: CGFloat(index) * width, y: 0, width: width, height: height)
      if page.frame != frame {
        page.frame = frame
      }
    }
  }

  private func teardownAllPages() {
    for page in mountedPages.values {
      page.cancelLoad()
      page.evictDecodedImage()
      page.removeFromSuperview()
    }
    mountedPages.removeAll()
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

  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
    guard scrollView === pager else { return }
    isProgrammaticScroll = false
    reportCurrentPage(notifyJS: true)
  }

  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    guard scrollView === pager, !decelerate else { return }
    reportCurrentPage(notifyJS: true)
  }

  func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
    guard scrollView === pager else { return }
    let notify = !isProgrammaticScroll
    isProgrammaticScroll = false
    reportCurrentPage(notifyJS: notify)
  }

  private func reportCurrentPage(notifyJS: Bool) {
    let width = bounds.width
    guard !isLayingOut, width > 0, !urls.isEmpty else { return }
    let next = max(0, min(urls.count - 1, Int(round(pager.contentOffset.x / width))))
    if next != currentPage {
      mountedPages[currentPage]?.resetZoom()
      currentPage = next
      reconcileSlidingWindow()
      updatePagerZoomLock()
      if notifyJS {
        onPageChange?.callAndForget(Double(next))
      }
    }
  }

  override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
    let width = bounds.width
    guard urls.count > 1, width > 0 else { return false }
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
    mountedPages[currentPage]?.resetZoom()
    currentPage = target
    isProgrammaticScroll = true
    pager.setContentOffset(
      CGPoint(x: CGFloat(target) * width, y: 0),
      animated: !UIAccessibility.isReduceMotionEnabled
    )
    reconcileSlidingWindow()
    updatePagerZoomLock()
    onPageChange?.callAndForget(Double(target))
    UIAccessibility.post(notification: .pageScrolled, argument: "\(target + 1) of \(urls.count)")
    return true
  }

  // MARK: UIDragInteractionDelegate

  func dragInteraction(
    _ interaction: UIDragInteraction,
    itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    guard !pager.isDragging,
          !pager.isDecelerating,
          urls.indices.contains(currentPage),
          let page = mountedPages[currentPage],
          !page.isZoomed,
          page.hasDecodedImage,
          let url = parseT3MediaDragURL(urls[currentPage])
    else {
      return []
    }
    let point = session.location(in: page.dragPreviewView)
    guard page.dragPreviewView.bounds.contains(point) else {
      return []
    }
    return [
      T3MediaDragItemProvider.makeDragItem(
        url: url,
        fileName: nil,
        mimeType: nil
      ),
    ]
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    previewForLifting item: UIDragItem,
    session: any UIDragSession
  ) -> UITargetedDragPreview? {
    guard let page = mountedPages[currentPage],
          page.dragPreviewView.window != nil,
          !page.dragPreviewView.bounds.isEmpty
    else {
      return nil
    }
    let parameters = UIDragPreviewParameters()
    parameters.backgroundColor = .clear
    return UITargetedDragPreview(view: page.dragPreviewView, parameters: parameters)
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
}

private final class PagerScrollView: UIScrollView {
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

private let galleryMaxPixelSize = 4096
private let galleryAnimationMaxPixelSize = 1024
private let galleryAnimationByteBudget = 64 * 1024 * 1024

private final class ZoomableImagePage: UIScrollView, UIScrollViewDelegate {
  var onZoomStateChanged: (() -> Void)?

  private let imageView = UIImageView()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private var task: URLSessionDataTask?
  private var decodeTask: Task<Void, Never>?
  private var currentURLString = ""
  private var rawData: Data?
  private var shouldDecode = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    delegate = self
    minimumZoomScale = 1.0
    maximumZoomScale = 5.0
    showsHorizontalScrollIndicator = false
    showsVerticalScrollIndicator = false
    bouncesZoom = true
    contentInsetAdjustmentBehavior = .never

    imageView.contentMode = .scaleAspectFit
    imageView.clipsToBounds = true
    addSubview(imageView)

    spinner.hidesWhenStopped = true
    addSubview(spinner)

    let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap(_:)))
    doubleTap.numberOfTapsRequired = 2
    addGestureRecognizer(doubleTap)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    task?.cancel()
    decodeTask?.cancel()
  }

  var isZoomed: Bool {
    zoomScale > minimumZoomScale + 0.01
  }

  var hasDecodedImage: Bool {
    imageView.image != nil
  }

  var dragPreviewView: UIImageView {
    imageView
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if !isZoomed {
      // Zoom the fitted picture, not the viewport: its blank margins would join the scroll range
      // and let the picture be panned off screen.
      let fitted = fittedImageSize()
      imageView.frame = CGRect(origin: .zero, size: fitted)
      contentSize = fitted
      centerImage()
    }
    spinner.center = CGPoint(x: bounds.midX, y: bounds.midY)
  }

  private func fittedImageSize() -> CGSize {
    guard let size = imageView.image?.size, size.width > 0, size.height > 0 else { return bounds.size }
    let fit = min(bounds.width / size.width, bounds.height / size.height)
    return CGSize(width: size.width * fit, height: size.height * fit)
  }

  private func centerImage() {
    let offsetX = max((bounds.width - contentSize.width) * 0.5, 0)
    let offsetY = max((bounds.height - contentSize.height) * 0.5, 0)
    imageView.center = CGPoint(
      x: contentSize.width * 0.5 + offsetX,
      y: contentSize.height * 0.5 + offsetY
    )
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? {
    imageView
  }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    centerImage()
    onZoomStateChanged?()
  }

  func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
    onZoomStateChanged?()
  }

  func resetZoom() {
    if zoomScale > 1.0 {
      setZoomScale(1.0, animated: false)
      onZoomStateChanged?()
    }
  }

  func cancelLoad() {
    task?.cancel()
    task = nil
    decodeTask?.cancel()
    decodeTask = nil
    spinner.stopAnimating()
  }

  func evictDecodedImage() {
    decodeTask?.cancel()
    decodeTask = nil
    imageView.image = nil
    resetZoom()
  }

  func configure(urlString: String, shouldDecode: Bool) {
    self.shouldDecode = shouldDecode
    if currentURLString != urlString {
      cancelLoad()
      currentURLString = urlString
      rawData = nil
      imageView.image = nil
      resetZoom()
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
      } else if task != nil {
        spinner.startAnimating()
      } else if let url = URL(string: urlString) {
        startFetch(url: url, urlString: urlString)
      }
    }
  }

  private func startFetch(url: URL, urlString: String) {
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
          }
        }
      }
      return
    }

    var request = URLRequest(url: url)
    request.cachePolicy = .returnCacheDataElseLoad
    let dataTask = URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
      let statusOk = (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? true
      let payload = statusOk ? data : nil
      DispatchQueue.main.async {
        guard let self, self.currentURLString == urlString else { return }
        self.task = nil
        guard let payload else {
          self.spinner.stopAnimating()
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
    task = dataTask
    dataTask.resume()
  }

  private func startDecode(data: Data, urlString: String) {
    decodeTask?.cancel()
    spinner.startAnimating()
    decodeTask = Task { [weak self] in
      let image = await Task.detached(priority: .userInitiated) {
        Self.decodeImage(from: data, urlString: urlString)
      }.value
      await MainActor.run {
        guard let self, self.currentURLString == urlString, self.shouldDecode, !Task.isCancelled else {
          return
        }
        self.decodeTask = nil
        self.spinner.stopAnimating()
        if let image {
          self.imageView.image = image
          self.setNeedsLayout()
        }
      }
    }
  }

  /// Downscales via ImageIO thumbnailing to cap decoded bitmap memory, falling back to CoreSVG for SVG.
  nonisolated private static func decodeImage(from data: Data, urlString: String) -> UIImage? {
    if let source = CGImageSourceCreateWithData(data as CFData, nil),
       CGImageSourceGetCount(source) > 0 {
      let count = CGImageSourceGetCount(source)
      let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceThumbnailMaxPixelSize: galleryMaxPixelSize,
      ]
      if count > 1 {
        var animOptions = options
        animOptions[kCGImageSourceThumbnailMaxPixelSize] = galleryAnimationMaxPixelSize
        animOptions[kCGImageSourceShouldCacheImmediately] = nil
        if let first = CGImageSourceCreateThumbnailAtIndex(source, 0, animOptions as CFDictionary),
           first.bytesPerRow * first.height * count <= galleryAnimationByteBudget {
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
      if let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) {
        return UIImage(cgImage: cgImage)
      }
    }
    let isSvg =
      urlString.lowercased().hasPrefix("data:image/svg+xml") ||
      urlString.lowercased().contains(".svg") ||
      (String(data: data.prefix(256), encoding: .utf8)?.contains("<svg") == true)
    if isSvg, let png = try? SvgRasterizer.png(data, pixelSize: 1600) {
      return UIImage(data: png)
    }
    return UIImage(data: data)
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

  @objc private func handleDoubleTap(_ recognizer: UITapGestureRecognizer) {
    if isZoomed {
      setZoomScale(1.0, animated: true)
      onZoomStateChanged?()
      return
    }
    let point = recognizer.location(in: imageView)
    let targetScale: CGFloat = 2.5
    let width = bounds.width / targetScale
    let height = bounds.height / targetScale
    let rect = CGRect(x: point.x - width * 0.5, y: point.y - height * 0.5, width: width, height: height)
    zoom(to: rect, animated: true)
  }
}
