internal import Foundation
internal import NitroModules
internal import NitroUIRenderer
internal import PDFKit
internal import UIKit

final class HybridPdfView: HybridPdfViewSpec {
  typealias AllowedChildrenType = Never

  let view = PdfHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var url: String = ""
  var title: String = "" {
    didSet { view.documentTitle = title }
  }
  var password: String = ""
  var initialPage: Double = 1

  private var loadedURL = ""
  private var appliedPassword = ""

  func afterUpdate() throws {
    view.documentTitle = title
    if url != loadedURL {
      loadedURL = url
      appliedPassword = password
      view.load(urlString: url, password: password, initialPage: Int(initialPage))
    } else if password != appliedPassword {
      appliedPassword = password
      view.unlock(password: password, initialPage: Int(initialPage))
    }
  }

  func setOnLoadEnd(listener: (any Callback<(Double), Void>)?) throws {
    view.onLoadEnd = listener
  }

  func setOnPasswordRequired(listener: (any Callback<(Bool), Void>)?) throws {
    view.onPasswordRequired = listener
  }

  func setOnError(listener: (any Callback<(String), Void>)?) throws {
    view.onError = listener
  }

  func setOnLinkPress(listener: (any Callback<(String), Void>)?) throws {
    view.onLinkPress = listener
  }
}

final class PdfHostView: UIView, PDFViewDelegate, UIDragInteractionDelegate {
  private let pdfView = PDFView()
  private let dragHandle = UIVisualEffectView(effect: UIBlurEffect(style: .systemThinMaterial))
  private let dragHandleIcon = UIImageView()
  private var downloadTask: URLSessionDataTask?
  private var lockedDocument: PDFDocument?
  private var currentSourceURL: URL?
  private var loadGeneration: UInt64 = 0

  var documentTitle = ""
  var onLoadEnd: (any Callback<(Double), Void>)?
  var onPasswordRequired: (any Callback<(Bool), Void>)?
  var onError: (any Callback<(String), Void>)?
  var onLinkPress: (any Callback<(String), Void>)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    pdfView.autoScales = true
    pdfView.displayMode = .singlePageContinuous
    pdfView.displayDirection = .vertical
    pdfView.backgroundColor = .clear
    pdfView.delegate = self
    addSubview(pdfView)

    // Dedicated floating drag pill so dragging out to Split View never fights PDFKit scroll or text selection.
    dragHandle.clipsToBounds = true
    dragHandle.layer.cornerRadius = 18
    dragHandle.layer.cornerCurve = .continuous
    dragHandle.layer.borderWidth = 0.5
    dragHandle.layer.borderColor = UIColor.separator.withAlphaComponent(0.35).cgColor
    dragHandle.isHidden = true
    dragHandle.isAccessibilityElement = true
    dragHandle.accessibilityTraits = .button
    dragHandle.accessibilityLabel = "Drag PDF"

    let symbolConfig = UIImage.SymbolConfiguration(pointSize: 15, weight: .medium)
    dragHandleIcon.image = UIImage(systemName: "doc.on.doc", withConfiguration: symbolConfig)
    dragHandleIcon.tintColor = .label
    dragHandleIcon.contentMode = .center
    dragHandle.contentView.addSubview(dragHandleIcon)

    let dragInteraction = UIDragInteraction(delegate: self)
    dragInteraction.isEnabled = true
    dragHandle.addInteraction(dragInteraction)
    addSubview(dragHandle)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    downloadTask?.cancel()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    pdfView.frame = bounds
    let handleSize: CGFloat = 36
    let topOffset = max(safeAreaInsets.top, 8) + 8
    let x = effectiveUserInterfaceLayoutDirection == .rightToLeft
      ? max(12, safeAreaInsets.left + 12)
      : bounds.width - max(12, safeAreaInsets.right + 12) - handleSize
    dragHandle.frame = CGRect(x: x, y: topOffset, width: handleSize, height: handleSize)
    dragHandleIcon.frame = dragHandle.contentView.bounds
  }

  func load(urlString: String, password: String, initialPage: Int) {
    downloadTask?.cancel()
    downloadTask = nil
    lockedDocument = nil
    currentSourceURL = nil
    pdfView.document = nil
    dragHandle.isHidden = true
    loadGeneration &+= 1
    let generation = loadGeneration

    guard !urlString.isEmpty, let url = parseT3MediaDragURL(urlString) ?? URL(string: urlString) else { return }
    currentSourceURL = url

    if url.isFileURL {
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        let data = try? Data(contentsOf: url)
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          guard let data else {
            self.onError?.callAndForget("Could not read PDF file.")
            return
          }
          self.openDocument(data: data, password: password, initialPage: initialPage)
        }
      }
      return
    }

    let task = URLSession.shared.dataTask(with: url) { [weak self] data, response, error in
      DispatchQueue.main.async {
        guard let self, self.loadGeneration == generation else { return }
        if let error = error as NSError?, error.code == NSURLErrorCancelled { return }
        if let http = response as? HTTPURLResponse, http.statusCode >= 400 {
          self.onError?.callAndForget("HTTP \(http.statusCode)")
          return
        }
        guard let data, error == nil else {
          self.onError?.callAndForget(error?.localizedDescription ?? "Could not download PDF.")
          return
        }
        self.openDocument(data: data, password: password, initialPage: initialPage)
      }
    }
    downloadTask = task
    task.resume()
  }

  func unlock(password: String, initialPage: Int) {
    guard let document = lockedDocument else { return }
    guard !password.isEmpty else {
      onPasswordRequired?.callAndForget(false)
      return
    }
    if document.unlock(withPassword: password) {
      lockedDocument = nil
      present(document: document, initialPage: initialPage)
    } else {
      onPasswordRequired?.callAndForget(true)
    }
  }

  private func openDocument(data: Data, password: String, initialPage: Int) {
    guard let document = PDFDocument(data: data) else {
      onError?.callAndForget("The PDF could not be opened. It may be damaged.")
      return
    }
    if document.isLocked {
      if !password.isEmpty && document.unlock(withPassword: password) {
        present(document: document, initialPage: initialPage)
      } else {
        lockedDocument = document
        onPasswordRequired?.callAndForget(!password.isEmpty)
      }
      return
    }
    present(document: document, initialPage: initialPage)
  }

  private func present(document: PDFDocument, initialPage: Int) {
    pdfView.document = document
    pdfView.autoScales = true
    dragHandle.isHidden = currentSourceURL == nil
    let count = document.pageCount
    if count > 0 {
      let targetIndex = max(0, min(count - 1, initialPage - 1))
      if let page = document.page(at: targetIndex) {
        pdfView.go(to: page)
      }
    }
    onLoadEnd?.callAndForget(Double(count))
  }

  func pdfViewWillClick(onLink sender: PDFView, with url: URL) {
    if let onLinkPress {
      onLinkPress.callAndForget(url.absoluteString)
      return
    }
    if let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) {
      UIApplication.shared.open(url)
    }
  }

  // MARK: UIDragInteractionDelegate

  func dragInteraction(
    _ interaction: UIDragInteraction,
    itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    guard pdfView.document != nil, let url = currentSourceURL else { return [] }
    let trimmedTitle = documentTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    let fileName = trimmedTitle.isEmpty ? "Document.pdf" : trimmedTitle
    return [
      T3MediaDragItemProvider.makeDragItem(
        url: url,
        fileName: fileName,
        mimeType: "application/pdf"
      ),
    ]
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    previewForLifting item: UIDragItem,
    session: any UIDragSession
  ) -> UITargetedDragPreview? {
    guard dragHandle.window != nil, !dragHandle.bounds.isEmpty else { return nil }
    let parameters = UIDragPreviewParameters()
    parameters.backgroundColor = .clear
    parameters.visiblePath = UIBezierPath(roundedRect: dragHandle.bounds, cornerRadius: 18)
    return UITargetedDragPreview(view: dragHandle, parameters: parameters)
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
