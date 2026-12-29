internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridContextMenuView: HybridContextMenuViewSpec {
  typealias AllowedChildrenType = any View

  let view = ContextMenuHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var items: [MenuItem] = [] {
    didSet { view.items = items }
  }

  var menuTitle: String = "" {
    didSet { view.menuTitle = menuTitle }
  }

  var dragUrl: String = "" {
    didSet { view.dragUrl = dragUrl }
  }

  var dragResolverId: String = "" {
    didSet { view.dragResolverId = dragResolverId }
  }

  var dragTarget: String = "" {
    didSet { view.dragTarget = dragTarget }
  }

  var dragFileName: String = "" {
    didSet { view.dragFileName = dragFileName }
  }

  var dragMimeType: String = "" {
    didSet { view.dragMimeType = dragMimeType }
  }

  var dragCornerRadius: Double = 16 {
    didSet { view.dragCornerRadius = CGFloat(dragCornerRadius) }
  }

  func setItemProvider(provider: (any Callback<(), [MenuItem]>)?) throws {
    view.itemProvider = provider
  }

  func setOnSelect(listener: (any Callback<(String), Void>)?) throws {
    view.onSelect = listener
  }
}

/// Long press opens a context menu that lifts this view itself, like @react-native-menu/menu's
/// `shouldOpenOnLongPress`. Co-locates `UIDragInteraction` on the exact same `UIView` so direct
/// Split View drags and drag-out-of-context-menu work seamlessly without click-to-open.
final class ContextMenuHostView: UIView, UIContextMenuInteractionDelegate, UIDragInteractionDelegate {
  var items: [MenuItem] = [] {
    didSet { if items.isEmpty { interaction?.dismissMenu() } }
  }
  var menuTitle = ""
  var dragUrl = "" { didSet { if dragUrl != oldValue { syncDragEnabled() } } }
  var dragResolverId = "" { didSet { if dragResolverId != oldValue { syncDragEnabled() } } }
  var dragTarget = "" { didSet { if dragTarget != oldValue { syncDragEnabled() } } }
  var dragFileName = ""
  var dragMimeType = ""
  var dragCornerRadius: CGFloat = 16
  var itemProvider: (any Callback<(), [MenuItem]>)?
  var onSelect: (any Callback<(String), Void>)?
  private var interaction: UIContextMenuInteraction?
  private var dragInteraction: UIDragInteraction?
  private var activePrestageTasks: [Task<URL, Error>] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    let interaction = UIContextMenuInteraction(delegate: self)
    addInteraction(interaction)
    self.interaction = interaction

    let drag = UIDragInteraction(delegate: self)
    drag.isEnabled = false
    addInteraction(drag)
    self.dragInteraction = drag
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncDragEnabled()
  }

  private func hasDragSource() -> Bool {
    parseT3MediaDragURL(dragUrl) != nil || (!dragResolverId.isEmpty && !dragTarget.isEmpty)
  }

  private func syncDragEnabled() {
    dragInteraction?.isEnabled = window != nil && hasDragSource()
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    let items = (try? itemProvider?.callSync(())) ?? self.items
    guard !items.isEmpty else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      guard let self else { return nil }
      return UIMenu(
        title: self.menuTitle,
        children: menuElements(items) { [weak self] id in self?.onSelect?.callAndForget(id) })
    }
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configuration: UIContextMenuConfiguration,
    highlightPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? {
    targetedPreview()
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configuration: UIContextMenuConfiguration,
    dismissalPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? {
    targetedPreview()
  }

  private func targetedPreview() -> UITargetedPreview? {
    guard window != nil else { return nil }
    let parameters = UIPreviewParameters()
    let radius = dragCornerRadius > 0 ? dragCornerRadius : 16
    parameters.visiblePath = UIBezierPath(roundedRect: bounds, cornerRadius: radius)
    return UITargetedPreview(view: self, parameters: parameters)
  }

  // MARK: UIDragInteractionDelegate

  func dragInteraction(
    _ interaction: UIDragInteraction,
    itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    guard let built = T3MediaDragItemProvider.makeLazyDragItem(
      immediateURL: parseT3MediaDragURL(dragUrl),
      resolverId: dragResolverId.isEmpty ? nil : dragResolverId,
      dragTarget: dragTarget.isEmpty ? nil : dragTarget,
      fileName: dragFileName.isEmpty ? nil : dragFileName,
      mimeType: dragMimeType.isEmpty ? nil : dragMimeType
    ) else {
      return []
    }
    activePrestageTasks.append(built.prestageTask)
    return [built.item]
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    previewForLifting item: UIDragItem,
    session: any UIDragSession
  ) -> UITargetedDragPreview? {
    guard window != nil, !bounds.isEmpty else { return nil }
    let parameters = UIDragPreviewParameters()
    parameters.backgroundColor = .clear
    let radius = dragCornerRadius > 0 ? dragCornerRadius : 16
    parameters.visiblePath = UIBezierPath(roundedRect: bounds, cornerRadius: radius)
    return UITargetedDragPreview(view: self, parameters: parameters)
  }

  func dragInteraction(
    _ interaction: UIDragInteraction,
    session: any UIDragSession,
    didEndWith operation: UIDropOperation
  ) {
    if operation == .cancel || operation == .forbidden {
      for task in activePrestageTasks {
        task.cancel()
      }
    }
    activePrestageTasks.removeAll()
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

/// UIKit menu elements for `items`: an item that others name as `parent` becomes a submenu.
func menuElements(
  _ items: [MenuItem], parent: String = "", select: @escaping (String) -> Void
) -> [UIMenuElement] {
  let parents = Set(items.map(\.parent))
  return items.filter { $0.parent == parent && $0.id != parent }.map { item in
    let image = item.systemImage.isEmpty ? nil : UIImage(systemName: item.systemImage)
    let subtitle = item.subtitle.isEmpty ? nil : item.subtitle
    if !item.id.isEmpty, parents.contains(item.id) {
      return UIMenu(
        title: item.title, subtitle: subtitle, image: image,
        children: menuElements(items, parent: item.id, select: select))
    }
    var attributes: UIMenuElement.Attributes = []
    if item.destructive { attributes.insert(.destructive) }
    if item.disabled { attributes.insert(.disabled) }
    if item.keepsMenuOpen == true { attributes.insert(.keepsMenuPresented) }
    return UIAction(
      title: item.title, subtitle: subtitle, image: image, attributes: attributes,
      state: item.on ? .on : .off
    ) { action in
      // A menu kept open shows the toggle at once; the next open reads it from the items.
      if item.keepsMenuOpen == true { action.state = action.state == .on ? .off : .on }
      select(item.id)
    }
  }
}
