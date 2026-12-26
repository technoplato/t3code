import AVFoundation
import ExpoModulesCore
import Photos
import UIKit

/// Live camera preview backed by the shared session so tile <-> full-screen swaps have zero flash.
final class T3CameraPreviewView: ExpoView {
  // swiftlint:disable:next static_over_final_class
  override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }

  private var preview: AVCaptureVideoPreviewLayer {
    // swiftlint:disable:next force_cast
    layer as! AVCaptureVideoPreviewLayer
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .black
    preview.videoGravity = .resizeAspectFill
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      T3CameraSession.shared.attach(preview)
    } else {
      T3CameraSession.shared.detach(preview)
    }
  }
}

/// Native PhotoKit thumbnail tile: nothing crosses to JS or disk while scrolling.
final class T3PhotoThumbnailView: ExpoView {
  private let imageView = UIImageView()
  private var request: PHImageRequestID?
  private var loaded: (id: String, pixels: CGFloat)?

  var photoId = "" {
    didSet {
      if photoId != oldValue {
        reload()
      }
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    imageView.clipsToBounds = true
    imageView.contentMode = .scaleAspectFill
    addSubview(imageView)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    imageView.frame = bounds
    load()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      load()
    } else {
      reload()
    }
  }

  private func reload() {
    if let request {
      T3PhotoLibrary.shared.cancelThumbnail(request)
    }
    request = nil
    loaded = nil
    imageView.image = nil
    load()
  }

  private func load() {
    guard let window, !photoId.isEmpty, bounds.width > 0 else { return }
    let scale = window.windowScene?.screen.scale ?? traitCollection.displayScale
    let pixels = (max(bounds.width, bounds.height) * max(1, scale)).rounded(.up)
    guard loaded?.id != photoId || loaded?.pixels != pixels else { return }
    if let request {
      T3PhotoLibrary.shared.cancelThumbnail(request)
    }
    let id = photoId
    loaded = (id, pixels)
    request = T3PhotoLibrary.shared.thumbnail(id, pixels: pixels) { [weak self] image in
      guard let self, self.photoId == id, self.window != nil else { return }
      self.imageView.image = image
    }
  }
}

/// Configures the enclosing modal sheet controller for medium/large detents and a visible grabber.
final class T3SheetDetentsView: ExpoView {
  var isExpanded = false {
    didSet {
      guard isExpanded, !oldValue, let sheet else { return }
      sheet.animateChanges { sheet.selectedDetentIdentifier = .large }
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window != nil, let sheet else { return }
    sheet.detents = [.medium(), .large()]
    sheet.prefersGrabberVisible = true
    sheet.prefersScrollingExpandsWhenScrolledToEdge = true
    if isExpanded {
      sheet.selectedDetentIdentifier = .large
    }
  }

  private var sheet: UISheetPresentationController? {
    sequence(first: self as UIResponder, next: \.next)
      .first { $0 is UIViewController }
      .flatMap { ($0 as? UIViewController)?.sheetPresentationController }
  }
}
