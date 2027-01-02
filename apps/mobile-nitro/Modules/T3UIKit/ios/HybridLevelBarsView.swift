internal import CoreGraphics
internal import Foundation
internal import NitroModules
internal import NitroUIRenderer
internal import QuartzCore
internal import UIKit

final class HybridLevelBarsView: HybridLevelBarsViewSpec {
  typealias AllowedChildrenType = Never

  let view = LevelBarsHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var barCount: Double = 0 {
    didSet {
      let resolved = max(0, Int(barCount.rounded()))
      if view.barCount != resolved { view.barCount = resolved }
    }
  }

  var barWidth: Double = 2.5 {
    didSet {
      let resolved = CGFloat(max(1, barWidth))
      if view.barWidth != resolved { view.barWidth = resolved }
    }
  }

  var barColor: String = "" {
    didSet {
      guard barColor != oldValue else { return }
      view.barColor = cssColor(barColor) ?? .label
    }
  }

  var barAlpha: Double = 1 {
    didSet {
      let resolved = Float(max(0, min(1, barAlpha)))
      if view.barAlpha != resolved { view.barAlpha = resolved }
    }
  }

  func setLevels(levels: [Double]) throws {
    if Thread.isMainThread {
      MainActor.assumeIsolated { view.setLevels(levels) }
    } else {
      DispatchQueue.main.async { [weak view] in
        view?.setLevels(levels)
      }
    }
  }
}

/// Core Animation CALayer sound meter matching apps/mobile's T3LevelBarsView.
/// Levels arrive at ~12.5 Hz directly from JS metering subscriptions and Core Animation eases
/// each bar outside React's view tree.
final class LevelBarsHostView: UIView {
  private static let duration: CFTimeInterval = 0.1
  private static let minBarHeight: CGFloat = 2
  /// Exactly `Easing.out(Easing.quad)`, matching apps/mobile's T3LevelBarsView.
  private static let curve = CAMediaTimingFunction(controlPoints: 1 / 3, 2 / 3, 2 / 3, 1)

  var barCount: Int = 0 { didSet { setNeedsLayout() } }
  var barWidth: CGFloat = 2.5 { didSet { setNeedsLayout() } }
  var barColor: UIColor = .label {
    didSet {
      for bar in bars { bar.backgroundColor = barColor.cgColor }
    }
  }
  var barAlpha: Float = 1 {
    didSet { draw(eased: false) }
  }

  private var bars: [CALayer] = []
  private var levels: [CGFloat] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    isOpaque = false
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func setLevels(_ next: [Double]) {
    let clamped = next.map { CGFloat(max(0, min(1, $0.isFinite ? $0 : 0))) }
    let sameLength = clamped.count == levels.count && !bars.isEmpty
    levels = clamped
    if sameLength {
      draw(eased: !UIAccessibility.isReduceMotionEnabled)
    } else {
      setNeedsLayout()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.width > 0, bounds.height > 0 else { return }
    let desired = barCount > 0 ? barCount : max(1, Int(bounds.width / 5))
    let count = levels.isEmpty ? desired : min(desired, levels.count)
    while bars.count > count { bars.removeLast().removeFromSuperlayer() }
    while bars.count < count {
      let bar = CALayer()
      bar.backgroundColor = barColor.cgColor
      layer.addSublayer(bar)
      bars.append(bar)
    }
    let step = count > 1 ? (bounds.width - barWidth) / CGFloat(count - 1) : 0
    let pixels = max(1, traitCollection.displayScale)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for (index, bar) in bars.enumerated() {
      let left = (CGFloat(index) * step * pixels).rounded() / pixels
      let right = ((CGFloat(index) * step + barWidth) * pixels).rounded() / pixels
      let width = max(1 / pixels, right - left)
      bar.bounds = CGRect(x: 0, y: 0, width: width, height: bounds.height)
      bar.position = CGPoint(x: (left + right) / 2, y: bounds.midY)
      bar.cornerRadius = width / 2
      bar.removeAllAnimations()
    }
    CATransaction.commit()
    draw(eased: false)
  }

  private func draw(eased: Bool) {
    guard !bars.isEmpty, bounds.height > 0 else { return }
    let height = bounds.height
    let minHeight = min(Self.minBarHeight, height)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let first = max(0, levels.count - bars.count)
    for (index, bar) in bars.enumerated() {
      let sampleIndex = first + index
      let level = sampleIndex < levels.count ? levels[sampleIndex] : 0
      let opacity = Float(0.22 + level * 0.78) * barAlpha
      let scale = (minHeight + level * (height - minHeight)) / height
      let shown = eased ? bar.presentation() : nil
      if bar.opacity != opacity {
        if let shown { ease("opacity", of: bar, from: shown.opacity) }
        bar.opacity = opacity
      }
      if bar.transform.m22 != scale {
        if let shown { ease("transform.scale.y", of: bar, from: shown.transform.m22) }
        bar.transform = CATransform3DMakeScale(1, scale, 1)
      }
    }
    CATransaction.commit()
  }

  private func ease(_ keyPath: String, of bar: CALayer, from value: Any) {
    let animation = CABasicAnimation(keyPath: keyPath)
    animation.fromValue = value
    animation.duration = Self.duration
    animation.timingFunction = Self.curve
    bar.add(animation, forKey: keyPath)
  }
}
