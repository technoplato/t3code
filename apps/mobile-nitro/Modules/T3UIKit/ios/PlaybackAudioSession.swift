internal import AVFoundation
internal import Foundation

/// AVPlayer activates the shared session but never deactivates it, and an app
/// it interrupted (Music, a podcast) resumes only after we deactivate.
enum PlaybackAudioSession {
  private static var playing = Set<ObjectIdentifier>()
  private static var pendingRelease: DispatchWorkItem?

  static func setPlaying(_ isPlaying: Bool, owner: ObjectIdentifier) {
    DispatchQueue.main.async {
      if isPlaying {
        playing.insert(owner)
        pendingRelease?.cancel()
        pendingRelease = nil
        return
      }
      guard playing.remove(owner) != nil, playing.isEmpty else { return }
      // Deactivating while AVPlayer's audio I/O winds down fails; the delay also
      // keeps the session through seeks and back-to-back clips.
      let release = DispatchWorkItem {
        pendingRelease = nil
        guard playing.isEmpty else { return }
        let session = AVAudioSession.sharedInstance()
        // Voice input owns a recording session and releases it itself.
        guard session.category != .playAndRecord, session.category != .record else { return }
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
      }
      pendingRelease = release
      DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: release)
    }
  }
}

/// Runs `onPause` when iOS takes the sound away: a call, Siri, or headphones that disconnected.
final class PlaybackInterruptions {
  private var observers: [NSObjectProtocol] = []

  init(onPause: @escaping () -> Void) {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(
        forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
      ) { notification in
        let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        if type == AVAudioSession.InterruptionType.began.rawValue { onPause() }
      },
      center.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
      ) { notification in
        let reason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        if reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { onPause() }
      },
    ]
  }

  deinit {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
  }
}
