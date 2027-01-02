internal import AVFoundation
internal import CoreMedia
internal import Foundation
internal import NitroModules
internal import UniformTypeIdentifiers

final class HybridAudioPlayer: HybridAudioPlayerSpec {
  private var player: AVPlayer?
  private var timeObserver: Any?
  private var statusObservation: NSKeyValueObservation?
  private var rateObservation: NSKeyValueObservation?
  private var endObserver: NSObjectProtocol?
  private var listener: (any Callback<(AudioPlayerStatus), Void>)?
  private var onSystemControl: (any Callback<(Bool), Void>)?
  private var didJustFinish = false
  private var errorMessage = ""
  private var wantsPlay = false
  private var rate: Float = 1
  private var isStreaming = false
  private var download: URLSessionDownloadTask?
  private var downloadedFile: URL?
  private var loads = 0
  private var background: (title: String, artist: String)?
  private var shownProgress: (playing: Bool, duration: Double)?
  private var interruptions: PlaybackInterruptions?

  deinit {
    cleanup()
  }

  func load(url: String) throws {
    DispatchQueue.main.async { [weak self] in
      self?.loadOnMain(url)
    }
  }

  func play() throws {
    DispatchQueue.main.async { [weak self] in
      self?.playOnMain()
    }
  }

  func pause() throws {
    DispatchQueue.main.async { [weak self] in
      self?.pauseOnMain()
    }
  }

  func seek(seconds: Double) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self, let player = self.player else { return }
      self.didJustFinish = false
      let target = CMTime(seconds: max(0, seconds), preferredTimescale: 600)
      player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
        DispatchQueue.main.async {
          self?.shownProgress = nil
          self?.emitStatus()
        }
      }
    }
  }

  func release() throws {
    DispatchQueue.main.async { [weak self] in
      self?.cleanup()
    }
  }

  func setRate(rate: Double) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self, rate > 0 else { return }
      self.rate = Float(rate)
      guard let player = self.player, !self.isStreaming else { return }
      player.defaultRate = self.rate
      if player.rate != 0 { player.rate = self.rate }
      self.shownProgress = nil
      self.emitStatus()
    }
  }

  func setBackgroundPlayback(title: String, artist: String) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.background = title.isEmpty ? nil : (title, artist)
      self.shownProgress = nil
      if self.background == nil { NowPlayingControls.hide(owner: ObjectIdentifier(self)) }
    }
  }

  func setOnSystemControl(listener: (any Callback<(Bool), Void>)?) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.onSystemControl = listener
      self.interruptions = listener == nil ? nil : PlaybackInterruptions { [weak self] in
        self?.controlledBySystem(playing: false)
      }
    }
  }

  func setOnStatus(listener: (any Callback<(AudioPlayerStatus), Void>)?) throws {
    DispatchQueue.main.async { [weak self] in
      self?.listener = listener
      self?.emitStatus()
    }
  }

  private func playOnMain() {
    wantsPlay = true
    didJustFinish = false
    guard let player else { return }
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
    try? AVAudioSession.sharedInstance().setActive(true)
    if let background {
      NowPlayingControls.show(
        title: background.title, artist: background.artist, owner: ObjectIdentifier(self)
      ) { [weak self] playing in
        guard let self else { return }
        self.controlledBySystem(playing: playing ?? !self.wantsPlay)
      }
      shownProgress = nil
    }
    player.play()
    emitStatus()
  }

  private func pauseOnMain() {
    wantsPlay = false
    player?.pause()
    emitStatus()
  }

  private func controlledBySystem(playing: Bool) {
    guard player != nil || download != nil, playing != wantsPlay else { return }
    if playing { playOnMain() } else { pauseOnMain() }
    onSystemControl?.callAndForget(playing)
  }

  private func loadOnMain(_ urlString: String) {
    cleanup()
    guard !urlString.isEmpty, let url = URL(string: urlString) else { return }
    if rate == 1 || url.isFileURL {
      open(url)
    } else {
      downloadThenOpen(url)
    }
  }

  private func downloadThenOpen(_ url: URL) {
    let load = loads
    let task = URLSession.shared.downloadTask(with: url) { [weak self] location, response, error in
      var file: URL?
      let status = (response as? HTTPURLResponse)?.statusCode ?? 200
      if let location, (200..<300).contains(status) {
        // AVPlayer reads a local file's format from its extension.
        let type = response?.mimeType.flatMap { UTType(mimeType: $0) }
        let target = FileManager.default.temporaryDirectory
          .appendingPathComponent(UUID().uuidString)
          .appendingPathExtension(type?.preferredFilenameExtension ?? "mp3")
        if (try? FileManager.default.moveItem(at: location, to: target)) != nil { file = target }
      }
      DispatchQueue.main.async {
        guard let self, self.loads == load else {
          if let file { try? FileManager.default.removeItem(at: file) }
          return
        }
        self.download = nil
        guard let file else {
          self.errorMessage = error?.localizedDescription ?? "This audio could not be played."
          self.emitStatus()
          return
        }
        self.downloadedFile = file
        self.open(file)
        if self.wantsPlay { self.playOnMain() }
      }
    }
    download = task
    task.resume()
    emitStatus()
  }

  private func open(_ url: URL) {
    let item = AVPlayerItem(url: url)
    let newPlayer = AVPlayer(playerItem: item)
    isStreaming = !url.isFileURL
    if !isStreaming { newPlayer.defaultRate = rate }
    player = newPlayer

    statusObservation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
      DispatchQueue.main.async {
        guard let self else { return }
        if item.status == .failed {
          self.errorMessage = item.error?.localizedDescription ?? "This audio could not be played."
        }
        self.emitStatus()
      }
    }

    let owner = ObjectIdentifier(self)
    // The lock screen can only resume audio whose session was kept while paused.
    let keepsSession = background != nil
    rateObservation = newPlayer.observe(\.timeControlStatus, options: [.new]) { [weak self] player, _ in
      let isPlaying = player.timeControlStatus == .playing
      if isPlaying || (!keepsSession && player.timeControlStatus == .paused) {
        PlaybackAudioSession.setPlaying(isPlaying, owner: owner)
      }
      DispatchQueue.main.async { self?.emitStatus() }
    }

    let interval = CMTime(seconds: 0.25, preferredTimescale: 600)
    timeObserver = newPlayer.addPeriodicTimeObserver(forInterval: interval, queue: .main) {
      [weak self] _ in
      self?.emitStatus()
    }

    endObserver = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemDidPlayToEndTime,
      object: item,
      queue: .main
    ) { [weak self] _ in
      guard let self else { return }
      self.didJustFinish = true
      self.wantsPlay = false
      self.player?.pause()
      self.emitStatus()
    }

    emitStatus()
  }

  private func emitStatus() {
    let item = player?.currentItem
    let isLoaded = item?.status == .readyToPlay
    let playing = player?.timeControlStatus == .playing
    let seconds = player?.currentTime().seconds ?? 0
    let current = seconds.isFinite && seconds >= 0 ? seconds : 0
    let length = item?.duration.seconds ?? 0
    let duration = length.isFinite && length > 0 ? length : 0
    if background != nil, player != nil,
      shownProgress?.playing != playing || shownProgress?.duration != duration
    {
      shownProgress = (playing, duration)
      NowPlayingControls.update(
        owner: ObjectIdentifier(self), elapsed: current, duration: duration,
        rate: playing ? Double(player?.rate ?? 1) : 0)
    }
    listener?.callAndForget(
      AudioPlayerStatus(
        isLoaded: isLoaded,
        playing: playing,
        currentTime: current,
        duration: duration,
        didJustFinish: didJustFinish,
        error: errorMessage
      ))
  }

  private func cleanup() {
    loads += 1
    download?.cancel()
    download = nil
    wantsPlay = false
    shownProgress = nil
    NowPlayingControls.hide(owner: ObjectIdentifier(self))
    if let timeObserver, let player {
      player.removeTimeObserver(timeObserver)
    }
    timeObserver = nil
    statusObservation?.invalidate()
    statusObservation = nil
    rateObservation?.invalidate()
    rateObservation = nil
    if let endObserver {
      NotificationCenter.default.removeObserver(endObserver)
      self.endObserver = nil
    }
    player?.pause()
    player = nil
    if let downloadedFile { try? FileManager.default.removeItem(at: downloadedFile) }
    downloadedFile = nil
    PlaybackAudioSession.setPlaying(false, owner: ObjectIdentifier(self))
    didJustFinish = false
    errorMessage = ""
  }
}
