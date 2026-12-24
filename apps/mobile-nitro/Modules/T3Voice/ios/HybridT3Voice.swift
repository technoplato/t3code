internal import AudioToolbox
internal import AVFoundation
internal import Foundation
internal import NitroModules
internal import UIKit
#if canImport(CallKit)
internal import CallKit
#endif

final class HybridT3Voice: HybridT3VoiceSpec {
  private let stateLock = NSLock()
  private let sessionQueue = DispatchQueue(label: "t3code.mobile.nitro.voice.session", qos: .userInitiated)
  private var recorder: AVAudioRecorder?
  private var sessionConfigured = false
  private var sessionOptions: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .mixWithOthers, .allowBluetoothHFP, .allowBluetoothA2DP, .allowAirPlay]
  private var isLogicallyRecording = false
  private var isPausedBySystem = false
  private var lastKnownDurationMillis: Double = 0
  private var resumeGeneration: UInt64 = 0
  private var observerTokens: [NSObjectProtocol] = []
  private let resumeDelaysMs = [0, 300, 800, 1_500, 3_000, 5_000, 8_000]
  #if canImport(CallKit)
  private var callObserver: NitroVoiceCallObserver?
  #endif

  init() {
    setupAudioObservers()
  }

  deinit {
    for token in observerTokens {
      NotificationCenter.default.removeObserver(token)
    }
    #if canImport(CallKit)
    callObserver?.onAllCallsEnded = nil
    callObserver = nil
    #endif
  }

  private func withStateLock<T>(_ body: () throws -> T) rethrows -> T {
    stateLock.lock()
    defer { stateLock.unlock() }
    return try body()
  }

  private func setupAudioObservers() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()

    observerTokens.append(
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] notification in
        self?.handleInterruption(notification)
      }
    )
    observerTokens.append(
      center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) { [weak self] notification in
        self?.handleRouteChange(notification)
      }
    )
    observerTokens.append(
      center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
        self?.scheduleResume(reason: "didBecomeActive")
      }
    )
    #if compiler(>=6.4)
    if #available(iOS 27.0, *) {
      observerTokens.append(
        center.addObserver(forName: AVAudioSession.didBecomeInactiveNotification, object: session, queue: nil) { [weak self] notification in
          let context = notification.userInfo?[AVAudioSession.deactivationContextKey] as? AVAudioSession.DeactivationContext
          guard context?.source.rawValue == 2 else { return }
          self?.pauseActiveRecorderForSystem()
        }
      )
      observerTokens.append(
        center.addObserver(forName: AVAudioSession.resumptionRecommendationNotification, object: session, queue: nil) { [weak self] notification in
          let context = notification.userInfo?[AVAudioSession.resumptionContextKey] as? AVAudioSession.ResumptionContext
          guard context?.recommendation.rawValue == 1 else { return }
          self?.scheduleResume(reason: "resumptionRecommendation")
        }
      )
    }
    #endif
    #if canImport(CallKit)
    let observer = NitroVoiceCallObserver(queue: sessionQueue)
    observer.onAllCallsEnded = { [weak self] in
      self?.scheduleResumeOnSessionQueue(reason: "callEnded")
    }
    callObserver = observer
    #endif
  }

  private func applyRecordingCategory(
    session: AVAudioSession,
    options: inout AVAudioSession.CategoryOptions
  ) throws {
    do {
      try session.setCategory(.playAndRecord, mode: .spokenAudio, options: options)
    } catch {
      if options.contains(.overrideMutedMicrophoneInterruption) {
        options.remove(.overrideMutedMicrophoneInterruption)
        try session.setCategory(.playAndRecord, mode: .spokenAudio, options: options)
      } else {
        throw error
      }
    }
  }

  private func applyRecordingPolicy(session: AVAudioSession, active: Bool) {
    try? session.setPrefersNoInterruptionsFromSystemAlerts(active)
    try? session.setAllowHapticsAndSystemSoundsDuringRecording(active)
    if active, #available(iOS 17.0, *) {
      try? session.setPrefersInterruptionOnRouteDisconnect(false)
    }
  }

  private func cancelScheduledResume() {
    sessionQueue.async { [weak self] in
      self?.resumeGeneration &+= 1
    }
  }

  private func pauseActiveRecorderForSystem() {
    cancelScheduledResume()
    withStateLock {
      guard isLogicallyRecording, let recorder else { return }
      if recorder.isRecording {
        recorder.pause()
      }
      isPausedBySystem = true
    }
  }

  private func handleInterruption(_ notification: Notification) {
    guard
      let userInfo = notification.userInfo,
      let rawType = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: rawType)
    else { return }

    switch type {
    case .began:
      pauseActiveRecorderForSystem()
    case .ended:
      scheduleResume(reason: "interruptionEnded")
    @unknown default:
      break
    }
  }

  private func handleRouteChange(_ notification: Notification) {
    guard
      let userInfo = notification.userInfo,
      let rawReason = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
      let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason)
    else { return }

    switch reason {
    case .oldDeviceUnavailable, .newDeviceAvailable, .routeConfigurationChange, .override, .wakeFromSleep:
      let needsResume = withStateLock { () -> Bool in
        guard isLogicallyRecording, let recorder else { return false }
        if !recorder.isRecording {
          isPausedBySystem = true
        }
        return isPausedBySystem
      }
      if needsResume {
        scheduleResume(reason: "routeChange")
      }
    default:
      break
    }
  }

  private func scheduleResume(reason: String) {
    sessionQueue.async { [weak self] in
      self?.scheduleResumeOnSessionQueue(reason: reason)
    }
  }

  private func scheduleResumeOnSessionQueue(reason: String) {
    let shouldTry = withStateLock { isLogicallyRecording && recorder != nil && (isPausedBySystem || recorder?.isRecording == false) }
    guard shouldTry else { return }
    resumeGeneration &+= 1
    let generation = resumeGeneration
    attemptResumeOnSessionQueue(generation: generation, attemptIndex: 0)
  }

  private func attemptResumeOnSessionQueue(generation: UInt64, attemptIndex: Int) {
    guard resumeGeneration == generation else { return }
    let target: (recorder: AVAudioRecorder, options: AVAudioSession.CategoryOptions)? = withStateLock {
      guard isLogicallyRecording, let recorder else { return nil }
      if recorder.isRecording {
        isPausedBySystem = false
        return nil
      }
      isPausedBySystem = true
      return (recorder, sessionOptions)
    }
    guard let target else { return }

    let session = AVAudioSession.sharedInstance()
    var options = target.options
    if session.category != .playAndRecord || session.categoryOptions != options {
      try? applyRecordingCategory(session: session, options: &options)
      withStateLock { sessionOptions = options }
    }
    applyRecordingPolicy(session: session, active: true)
    if (try? session.setActive(true)) != nil {
      let resumed = withStateLock { () -> Bool in
        guard isLogicallyRecording, recorder === target.recorder else { return true }
        guard target.recorder.record() else { return false }
        isPausedBySystem = false
        return true
      }
      if resumed { return }
    }

    let nextAttempt = attemptIndex + 1
    guard nextAttempt < resumeDelaysMs.count else { return }
    let delayMs = resumeDelaysMs[nextAttempt]
    sessionQueue.asyncAfter(deadline: .now() + .milliseconds(delayMs)) { [weak self] in
      self?.attemptResumeOnSessionQueue(generation: generation, attemptIndex: nextAttempt)
    }
  }

  func microphonePermission() throws -> String {
    switch AVAudioApplication.shared.recordPermission {
    case .granted: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }

  func requestMicrophonePermission() throws -> any Promise<Bool> {
    return .async { await AVAudioApplication.requestRecordPermission() }
  }

  func configureRecordingSession(allowBluetooth: Bool) throws -> any Promise<Void> {
    return .async {
      let session = AVAudioSession.sharedInstance()
      // Omitting .mixWithOthers adds ~800 ms to setActive(true) on iOS even when idle.
      var options: AVAudioSession.CategoryOptions = [
        .defaultToSpeaker,
        .mixWithOthers,
        .allowBluetoothA2DP,
        .allowAirPlay,
        .overrideMutedMicrophoneInterruption,
      ]
      if allowBluetooth {
        options.insert(.allowBluetoothHFP)
      }
      try self.applyRecordingCategory(session: session, options: &options)
      self.applyRecordingPolicy(session: session, active: true)
      try session.setActive(true)
      self.withStateLock {
        self.sessionOptions = options
        self.sessionConfigured = true
      }
    }
  }

  func availableInputs() throws -> [VoiceAudioInput] {
    guard let inputs = AVAudioSession.sharedInstance().availableInputs else { return [] }
    return inputs.map { port in
      VoiceAudioInput(uid: port.uid, name: port.portName, type: port.portType.rawValue)
    }
  }

  func setPreferredInput(uid: String) throws -> any Promise<Void> {
    return .async {
      let session = AVAudioSession.sharedInstance()
      if uid.isEmpty {
        try session.setPreferredInput(nil)
        return
      }
      guard let match = session.availableInputs?.first(where: { $0.uid == uid }) else { return }
      try session.setPreferredInput(match)
    }
  }

  func setKeepAwake(enabled: Bool) throws {
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = enabled
    }
  }

  func prepareRecording() throws -> any Promise<String> {
    return .async {
      let configured = self.withStateLock { self.sessionConfigured }
      if !configured {
        let session = AVAudioSession.sharedInstance()
        var options: AVAudioSession.CategoryOptions = [
          .defaultToSpeaker,
          .mixWithOthers,
          .allowBluetoothHFP,
          .allowBluetoothA2DP,
          .allowAirPlay,
          .overrideMutedMicrophoneInterruption,
        ]
        try self.applyRecordingCategory(session: session, options: &options)
        self.applyRecordingPolicy(session: session, active: true)
        try session.setActive(true)
        self.withStateLock {
          self.sessionOptions = options
          self.sessionConfigured = true
        }
      }
      let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("dictation-\(UUID().uuidString).m4a")
      // The format apps/mobile records, which Apple's transcriber reads directly.
      let recorder = try AVAudioRecorder(url: url, settings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC,
        AVSampleRateKey: 16_000,
        AVNumberOfChannelsKey: 1,
        AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
      ])
      recorder.isMeteringEnabled = true
      guard recorder.prepareToRecord() else { throw RuntimeError("Could not prepare the microphone") }
      self.withStateLock {
        self.recorder = recorder
        self.isLogicallyRecording = false
        self.isPausedBySystem = false
        self.lastKnownDurationMillis = 0
      }
      return url.path
    }
  }

  func startRecording() throws {
    try withStateLock {
      guard let recorder else { throw RuntimeError("No recording is prepared") }
      guard recorder.record() else { throw RuntimeError("Could not start recording") }
      isLogicallyRecording = true
      isPausedBySystem = false
      lastKnownDurationMillis = 0
    }
  }

  func stopRecording() throws -> any Promise<Void> {
    cancelScheduledResume()
    let recorder = withStateLock { () -> AVAudioRecorder? in
      let current = self.recorder
      self.recorder = nil
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.lastKnownDurationMillis = 0
      return current
    }
    return .async { recorder?.stop() }
  }

  func sampleRecording() throws -> VoiceRecordingSample? {
    withStateLock {
      guard let recorder else { return nil }
      if recorder.isRecording {
        recorder.updateMeters()
        let duration = max(lastKnownDurationMillis, recorder.currentTime * 1000)
        lastKnownDurationMillis = duration
        return VoiceRecordingSample(
          durationMillis: duration,
          metering: Double(recorder.averagePower(forChannel: 0)))
      }
      if isLogicallyRecording {
        return VoiceRecordingSample(
          durationMillis: lastKnownDurationMillis,
          metering: -160)
      }
      return nil
    }
  }

  func releaseRecording() throws -> any Promise<Void> {
    cancelScheduledResume()
    withStateLock {
      self.sessionConfigured = false
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.lastKnownDurationMillis = 0
    }
    return .async {
      let session = AVAudioSession.sharedInstance()
      self.applyRecordingPolicy(session: session, active: false)
      try? session.setPreferredInput(nil)
      try session.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  func deleteRecording(path: String) throws {
    try? FileManager.default.removeItem(atPath: path)
  }

  func readRecording(path: String) throws -> any Promise<ArrayBuffer> {
    return .async {
      let data = try Data(contentsOf: URL(fileURLWithPath: path), options: .mappedIfSafe)
      return try ArrayBuffer.copy(data: data)
    }
  }

  func decodeRecording(path: String) throws -> any Promise<ArrayBuffer> {
    return .async {
      let url = URL(fileURLWithPath: path)
      var opened: ExtAudioFileRef?
      try checkOSStatus(ExtAudioFileOpenURL(url as CFURL, &opened))
      guard let file = opened else { throw RuntimeError("Could not open recording file") }
      defer { ExtAudioFileDispose(file) }
      var format = AudioStreamBasicDescription(
        mSampleRate: 16_000, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2,
        mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
      let formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
      try checkOSStatus(
        ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, formatSize, &format))
      var pcm = Data()
      var chunk = [Int16](repeating: 0, count: 8192)
      try chunk.withUnsafeMutableBytes { bytes in
        while true {
          var frames = UInt32(bytes.count / 2)
          var buffers = AudioBufferList(
            mNumberBuffers: 1,
            mBuffers: AudioBuffer(
              mNumberChannels: 1, mDataByteSize: UInt32(bytes.count), mData: bytes.baseAddress))
          try checkOSStatus(ExtAudioFileRead(file, &frames, &buffers))
          if frames == 0 { break }
          let count = Int(frames) * 2
          pcm.append(contentsOf: bytes.prefix(count))
        }
      }
      guard !pcm.isEmpty else { throw RuntimeError("Recording is empty") }
      return try ArrayBuffer.copy(data: pcm)
    }
  }

  func isAppleSpeechAvailable() throws -> Bool {
    if #available(iOS 26, *) { return AppleSpeechEngine.isAvailable }
    return false
  }

  func hasOnDeviceSpeech() throws -> any Promise<Bool> {
    let available = try isAppleSpeechAvailable()
    return .async { available }
  }

  func preferredLocales() throws -> [String] {
    Locale.preferredLanguages
  }

  func prepareAppleSpeech(locale: String) throws -> any Promise<String?> {
    return .async {
      guard #available(iOS 26, *) else { throw RuntimeError("On-device transcription needs iOS 26") }
      do {
        return try await AppleSpeechEngine.prepare(locale)
      } catch AppleSpeechEngine.Failure.unsupportedLocale {
        return nil
      }
    }
  }

  func transcribeWithAppleSpeech(path: String, locale: String) throws -> any Promise<String> {
    return .async {
      guard #available(iOS 26, *) else { throw RuntimeError("On-device transcription needs iOS 26") }
      return try await AppleSpeechEngine.transcribe(locale, file: URL(fileURLWithPath: path))
    }
  }
}

private func checkOSStatus(_ status: OSStatus) throws {
  guard status == noErr else {
    throw RuntimeError("Audio decode failed with OSStatus \(status)")
  }
}

#if canImport(CallKit)
private final class NitroVoiceCallObserver: NSObject, CXCallObserverDelegate {
  private let observer = CXCallObserver()
  var onAllCallsEnded: (() -> Void)?

  init(queue: DispatchQueue) {
    super.init()
    observer.setDelegate(self, queue: queue)
  }

  func callObserver(_ callObserver: CXCallObserver, callChanged call: CXCall) {
    if call.hasEnded && !callObserver.calls.contains(where: { !$0.hasEnded }) {
      onAllCallsEnded?()
    }
  }
}
#endif
