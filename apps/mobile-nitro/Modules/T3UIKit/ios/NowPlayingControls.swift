internal import Foundation
internal import MediaPlayer

/// The lock screen's title and controls, for the player that asked for them last.
enum NowPlayingControls {
  private static var owner: ObjectIdentifier?
  private static var targets: [(command: MPRemoteCommand, target: Any)] = []

  static func show(
    title: String, artist: String, owner: ObjectIdentifier,
    onControl: @escaping (_ playing: Bool?) -> Void
  ) {
    clear()
    self.owner = owner
    let center = MPRemoteCommandCenter.shared()
    let commands: [(MPRemoteCommand, Bool?)] = [
      (center.playCommand, true), (center.pauseCommand, false),
      (center.togglePlayPauseCommand, nil),
    ]
    targets = commands.map { command, playing in
      command.isEnabled = true
      return (
        command,
        command.addTarget { _ in
          DispatchQueue.main.async { onControl(playing) }
          return .success
        }
      )
    }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = [
      MPMediaItemPropertyTitle: title,
      MPMediaItemPropertyArtist: artist,
    ]
  }

  static func update(owner: ObjectIdentifier, elapsed: Double, duration: Double, rate: Double) {
    guard self.owner == owner else { return }
    let center = MPNowPlayingInfoCenter.default()
    var info = center.nowPlayingInfo ?? [:]
    info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
    info[MPNowPlayingInfoPropertyPlaybackRate] = rate
    info[MPMediaItemPropertyPlaybackDuration] = duration > 0 ? duration : nil
    center.nowPlayingInfo = info
  }

  static func hide(owner: ObjectIdentifier) {
    if self.owner == owner { clear() }
  }

  private static func clear() {
    guard owner != nil else { return }
    owner = nil
    for (command, target) in targets { command.removeTarget(target) }
    targets = []
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
  }
}
