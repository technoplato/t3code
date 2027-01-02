internal import CoreGraphics
internal import Foundation
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridSpringMorphView: HybridSpringMorphViewSpec {
  typealias AllowedChildrenType = any View

  let view = SpringMorphHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var animateMorph: Bool = true {
    didSet { view.animateMorph = animateMorph }
  }

  var morphCornerRadius: Double = 0 {
    didSet { view.morphCornerRadius = CGFloat(max(0, morphCornerRadius)) }
  }

  var pressed: Bool = false {
    didSet { view.setPressed(pressed) }
  }

  var hoverEnabled: Bool = false {
    didSet { view.hoverEnabled = hoverEnabled }
  }

  var hoverShape: String = "capsule" {
    didSet { view.hoverShape = hoverShape }
  }

  var hoverEffect: String = "automatic" {
    didSet { view.hoverEffect = hoverEffect }
  }

  var hoverCornerRadius: Double = 12 {
    didSet { view.hoverCornerRadius = CGFloat(max(0, hoverCornerRadius)) }
  }

  var accessibilityHidden: Bool = false {
    didSet { view.accessibilityElementsHidden = accessibilityHidden }
  }

  func setFrame(frame: Frame) throws {
    view.applyNitroFrame(frame)
  }
}

/// Native UIKit spring-morphing container + visionOS/iPadOS `UIHoverStyle` host.
/// Animates Nitro `setFrame` bounds/center and corner-radius changes using
/// `UIView.animate(springDuration:bounce:)` and scales smoothly to 0.94 on pinch/press
/// while honoring Reduce Motion.
final class SpringMorphHostView: UIView {
  var animateMorph: Bool = true
  var morphCornerRadius: CGFloat = 0 {
    didSet {
      guard morphCornerRadius != oldValue else { return }
      layer.cornerRadius = morphCornerRadius
      layer.cornerCurve = .continuous
    }
  }
  var hoverEnabled: Bool = false { didSet { syncHoverStyle() } }
  var hoverShape: String = "capsule" { didSet { syncHoverStyle() } }
  var hoverEffect: String = "automatic" { didSet { syncHoverStyle() } }
  var hoverCornerRadius: CGFloat = 12 { didSet { syncHoverStyle() } }

  private var isPressedState = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    layer.cornerCurve = .continuous
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: SpringMorphHostView, _: UITraitCollection) in
      view.syncHoverStyle()
    }
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncHoverStyle()
  }

  /// Called from `HybridSpringMorphView.setFrame(frame:)` so spring animations drive
  /// transform-safe `bounds.size` and `center` directly instead of `UIView.frame`.
  func applyNitroFrame(_ frame: Frame) {
    let size = CGSize(width: frame.width, height: frame.height)
    let targetCenter = CGPoint(x: frame.x + frame.width / 2, y: frame.y + frame.height / 2)
    let oldSize = bounds.size
    let oldCenter = center
    let targetRadius = morphCornerRadius > 0 ? morphCornerRadius : size.height / 2

    let shouldAnimate =
      animateMorph
      && window != nil
      && !UIAccessibility.isReduceMotionEnabled
      && oldSize.width > 0
      && oldSize.height > 0
      && size.width > 0
      && size.height > 0
      && (abs(oldSize.width - size.width) > 0.5
        || abs(oldSize.height - size.height) > 0.5
        || abs(oldCenter.x - targetCenter.x) > 0.5)

    guard shouldAnimate else {
      if bounds.size != size { bounds.size = size }
      if center != targetCenter { center = targetCenter }
      if morphCornerRadius > 0 {
        layer.cornerRadius = morphCornerRadius
        layer.cornerCurve = .continuous
      }
      return
    }

    UIView.animate(
      springDuration: 0.34,
      bounce: 0.12,
      initialSpringVelocity: 0,
      delay: 0,
      options: [.allowUserInteraction, .beginFromCurrentState]
    ) {
      self.bounds.size = size
      self.center = targetCenter
      self.layer.cornerRadius = targetRadius
      self.layer.cornerCurve = .continuous
      self.layoutIfNeeded()
    }
  }

  func setPressed(_ next: Bool) {
    guard isPressedState != next else { return }
    isPressedState = next
    let targetTransform: CGAffineTransform =
      next ? CGAffineTransform(scaleX: 0.94, y: 0.94) : .identity
    if UIAccessibility.isReduceMotionEnabled || window == nil {
      transform = targetTransform
      return
    }
    UIView.animate(
      springDuration: 0.22,
      bounce: 0.15,
      initialSpringVelocity: 0,
      delay: 0,
      options: [.allowUserInteraction, .beginFromCurrentState]
    ) {
      self.transform = targetTransform
    }
  }

  private func syncHoverStyle() {
    guard hoverEnabled, window != nil else {
      hoverStyle = nil
      return
    }
    let shape: UIShape? = switch hoverShape {
    case "capsule": .capsule
    case "circle": .circle
    case "automatic": nil
    default: .rect(cornerRadius: max(0, hoverCornerRadius), cornerCurve: .continuous)
    }
    let isVision: Bool
    if #available(iOS 26.1, *) {
      isVision = ProcessInfo.processInfo.isiOSAppOnVision
    } else {
      isVision = false
    }
    switch hoverEffect {
    case "lift":
      hoverStyle = UIHoverStyle(effect: .lift, shape: shape)
    case "highlight":
      hoverStyle = UIHoverStyle(effect: .highlight, shape: shape)
    default:
      hoverStyle = UIHoverStyle(effect: isVision ? .highlight : .automatic, shape: shape)
    }
  }
}
