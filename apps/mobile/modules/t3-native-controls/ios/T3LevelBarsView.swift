import ExpoModulesCore
import UIKit

/// How each sample's bar looks, newest last.
struct T3LevelBars: Record {
  @Field var opacities: [Double] = []
  @Field var scales: [Double] = []
}

/// The bars of a sound meter, spread evenly over the view. Levels arrive many times a second,
/// outside React, and Core Animation eases the bars to them. The steps in between never reach
/// React's view tree.
final class T3LevelBarsView: ExpoView {
  private static let duration: CFTimeInterval = 0.1
  /// Exactly `Easing.out(Easing.quad)`, which Android's bars use.
  private static let curve = CAMediaTimingFunction(controlPoints: 1 / 3, 2 / 3, 2 / 3, 1)

  /// Nil fits a bar into every five points.
  var barCount: Int? { didSet { setNeedsLayout() } }
  var barWidth: CGFloat = 0 { didSet { setNeedsLayout() } }
  var barColor: UIColor = .label {
    didSet { for bar in bars { bar.backgroundColor = barColor.cgColor } }
  }

  private var bars: [CALayer] = []
  /// One value per sample, newest last. The bars show the last ones.
  private var opacities: [Float] = []
  private var scales: [CGFloat] = []

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
  }

  /// The first bars come with the view: a call cannot reach it before it is mounted.
  func setInitialBars(_ bars: T3LevelBars) {
    if opacities.isEmpty { setBars(bars) }
  }

  func setBars(_ bars: T3LevelBars) {
    let samples = min(bars.opacities.count, bars.scales.count)
    let laidOut = samples == opacities.count
    opacities = bars.opacities.prefix(samples).map { Float($0) }
    scales = bars.scales.prefix(samples).map { CGFloat($0) }
    if laidOut {
      draw(eased: !UIAccessibility.isReduceMotionEnabled)
    } else {
      setNeedsLayout()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let count = min(barCount ?? max(1, Int(bounds.width / 5)), opacities.count)
    while bars.count > count { bars.removeLast().removeFromSuperlayer() }
    while bars.count < count {
      let bar = CALayer()
      bar.backgroundColor = barColor.cgColor
      layer.addSublayer(bar)
      bars.append(bar)
    }
    let step = count > 1 ? (bounds.width - barWidth) / CGFloat(count - 1) : 0
    let pixels = traitCollection.displayScale
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for (index, bar) in bars.enumerated() {
      // Both edges land on a pixel, as React lays out its own views.
      let left = (CGFloat(index) * step * pixels).rounded() / pixels
      let right = ((CGFloat(index) * step + barWidth) * pixels).rounded() / pixels
      bar.bounds = CGRect(x: 0, y: 0, width: right - left, height: bounds.height)
      bar.position = CGPoint(x: (left + right) / 2, y: bounds.midY)
      bar.cornerRadius = (right - left) / 2
      bar.removeAllAnimations()
    }
    CATransaction.commit()
    draw(eased: false)
  }

  private func draw(eased: Bool) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let first = opacities.count - bars.count
    for (index, bar) in bars.enumerated() {
      let opacity = opacities[first + index]
      let scale = scales[first + index]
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
