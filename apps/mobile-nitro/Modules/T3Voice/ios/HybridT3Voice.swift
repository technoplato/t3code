internal import AudioToolbox
internal import AVFoundation
internal import Foundation
internal import NitroModules
internal import UIKit
#if canImport(CallKit)
internal import CallKit
#endif

final class HybridT3Voice: HybridT3VoiceSpec, @unchecked Sendable {
  private let stateLock = NSLock()
  private let sessionQueue = DispatchQueue(label: "t3code.mobile.nitro.voice.session", qos: .userInitiated)
  private let recorderDelegate = VoiceRecorderDelegate()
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
    recorderDelegate.onEnded = { [weak self] ended in
      guard let self, self.withStateLock({ self.recorder === ended }) else { return }
      self.finalizeRecording(transcribe: false)
    }
  }

  deinit {
    for token in observerTokens {
      NotificationCenter.default.removeObserver(token)
    }
    #if canImport(CallKit)
    callObserver?.onAllCallsEnded = nil
    callObserver = nil
    #endif
    let active = withStateLock { () -> (recorder: AVAudioRecorder?, wasConfigured: Bool) in
      let wasConfigured = self.sessionConfigured
      self.sessionConfigured = false
      let current = self.takeRecorderLocked()
      return (current, wasConfigured)
    }
    if let current = active.recorder {
      current.delegate = nil
      current.stop()
    }
    if active.wasConfigured || active.recorder != nil {
      let session = AVAudioSession.sharedInstance()
      applyRecordingPolicy(session: session, active: false)
      try? session.setPreferredInput(nil)
      if session.category == .playAndRecord || session.category == .record {
        try? session.setCategory(.ambient, mode: .default, options: [])
      }
      if session.category != .playback {
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
      }
    }
  }

  private func withStateLock<T>(_ body: () throws -> T) rethrows -> T {
    stateLock.lock()
    defer { stateLock.unlock() }
    return try body()
  }

  private func takeRecorderLocked() -> AVAudioRecorder? {
    resumeGeneration &+= 1
    let current = recorder
    recorder = nil
    isLogicallyRecording = false
    isPausedBySystem = false
    lastKnownDurationMillis = 0
    return current
  }

  private func runOnSessionQueue<T: Sendable>(
    _ body: @escaping @Sendable () throws -> T
  ) async throws -> T {
    try await withCheckedThrowingContinuation { continuation in
      sessionQueue.async {
        do {
          continuation.resume(returning: try body())
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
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
    observerTokens.append(
      center.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: nil) { [weak self] _ in
        self?.finalizeRecording(transcribe: true)
      }
    )
    observerTokens.append(
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
        self?.finalizeRecording(transcribe: false)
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
    if #available(iOS 17.0, *) {
      try? session.setPrefersInterruptionOnRouteDisconnect(!active)
    }
  }

  private func cancelScheduledResume() {
    withStateLock {
      resumeGeneration &+= 1
    }
  }

  private func activateRecordingSessionOnSessionQueue(allowBluetooth: Bool) throws {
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
    try applyRecordingCategory(session: session, options: &options)
    applyRecordingPolicy(session: session, active: true)
    do {
      try session.setActive(true)
    } catch {
      applyRecordingPolicy(session: session, active: false)
      try? session.setPreferredInput(nil)
      if session.category == .playAndRecord || session.category == .record {
        try? session.setCategory(.ambient, mode: .default, options: [])
      }
      throw error
    }
    withStateLock {
      self.sessionOptions = options
      self.sessionConfigured = true
    }
  }

  private func deactivateRecordingSessionOnSessionQueue(force: Bool) throws {
    let active = withStateLock { () -> (recorder: AVAudioRecorder?, wasConfigured: Bool) in
      let wasConfigured = self.sessionConfigured
      self.sessionConfigured = false
      let current = self.takeRecorderLocked()
      return (current, wasConfigured)
    }
    if let current = active.recorder {
      current.delegate = nil
      current.stop()
    }
    guard force || active.wasConfigured || active.recorder != nil else { return }
    let session = AVAudioSession.sharedInstance()
    applyRecordingPolicy(session: session, active: false)
    try? session.setPreferredInput(nil)
    // Leave .playAndRecord / .allowBluetoothHFP before deactivating so iOS tears down
    // the mic input unit and Bluetooth HFP SCO route immediately (orange dot + headphones),
    // and PlaybackAudioSession is never blocked by a stale .playAndRecord category.
    if session.category == .playAndRecord || session.category == .record {
      try? session.setCategory(.ambient, mode: .default, options: [])
    }
    if session.category != .playback {
      try session.setActive(false, options: .notifyOthersOnDeactivation)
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
    let generation: UInt64? = withStateLock {
      guard isLogicallyRecording, recorder != nil, isPausedBySystem || recorder?.isRecording == false else {
        return nil
      }
      resumeGeneration &+= 1
      return resumeGeneration
    }
    guard let generation else { return }
    attemptResumeOnSessionQueue(generation: generation, attemptIndex: 0)
  }

  private func finishResumeAfterActivationOnSessionQueue(
    generation: UInt64,
    target: AVAudioRecorder
  ) -> Bool {
    enum ResumeOutcome { case resumed, retry, cancelledRollback, cancelledNoRollback }
    let outcome: ResumeOutcome = withStateLock {
      guard resumeGeneration == generation, isLogicallyRecording, recorder === target else {
        return (!isLogicallyRecording && recorder == nil) ? .cancelledRollback : .cancelledNoRollback
      }
      guard target.record() else { return .retry }
      isPausedBySystem = false
      return .resumed
    }
    switch outcome {
    case .resumed, .cancelledNoRollback:
      return true
    case .cancelledRollback:
      try? deactivateRecordingSessionOnSessionQueue(force: true)
      return true
    case .retry:
      return false
    }
  }

  private func attemptResumeOnSessionQueue(generation: UInt64, attemptIndex: Int) {
    let target: (recorder: AVAudioRecorder, options: AVAudioSession.CategoryOptions)? = withStateLock {
      guard resumeGeneration == generation, isLogicallyRecording, let recorder else { return nil }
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
    if (try? session.setActive(true)) != nil,
       finishResumeAfterActivationOnSessionQueue(generation: generation, target: target.recorder) {
      return
    }

    let nextAttempt = attemptIndex + 1
    guard nextAttempt < resumeDelaysMs.count else { return }
    let delayMs = resumeDelaysMs[nextAttempt]
    sessionQueue.asyncAfter(deadline: .now() + .milliseconds(delayMs)) { [weak self] in
      self?.attemptResumeOnSessionQueue(generation: generation, attemptIndex: nextAttempt)
    }
  }

  private static func pendingDictationsDirectory() throws -> URL {
    let documents = try FileManager.default.url(
      for: .documentDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: true
    )
    var directory = documents.appendingPathComponent("pending-dictations", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var resourceValues = URLResourceValues()
    resourceValues.isExcludedFromBackup = true
    try? directory.setResourceValues(resourceValues)
    return directory
  }

  /// iOS moves the app's container on every reinstall, so a saved recording is found by its name in
  /// the current one, whatever folder it was saved under.
  private static func recordingURL(for path: String) throws -> URL {
    guard !path.contains("/") || path.contains("/pending-dictations/") else {
      return URL(fileURLWithPath: path)
    }
    return try pendingDictationsDirectory()
      .appendingPathComponent((path as NSString).lastPathComponent)
  }

  private static func pendingDictationsJournalURL() throws -> URL {
    try FileManager.default.url(
      for: .documentDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: true
    ).appendingPathComponent("pending-dictations.json")
  }

  /// Atomically marks matching journal records `pending_transcribe` and optionally saves a transcript.
  private static func updatePendingDictationJournal(
    audioPath: String,
    state: String,
    partialText: String? = nil
  ) -> String? {
    guard let journalURL = try? pendingDictationsJournalURL(),
          let raw = try? Data(contentsOf: journalURL),
          var root = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any],
          var records = root["records"] as? [[String: Any]]
    else {
      return nil
    }
    let nowMs = Int64(Date().timeIntervalSince1970 * 1_000)
    let trimmedPartial = partialText?.trimmingCharacters(in: .whitespacesAndNewlines)
    var matchedLocale: String?
    var mutated = false
    let fileName = (audioPath as NSString).lastPathComponent
    for index in records.indices {
      guard let audioRef = records[index]["audioRef"] as? String,
            (audioRef as NSString).lastPathComponent == fileName,
            records[index]["state"] as? String != "committed"
      else { continue }
      records[index]["state"] = state
      records[index]["updatedAtMs"] = nowMs
      if let trimmedPartial, !trimmedPartial.isEmpty {
        records[index]["partialText"] = trimmedPartial
      }
      if matchedLocale == nil {
        matchedLocale = records[index]["locale"] as? String
      }
      mutated = true
    }
    if mutated {
      root["records"] = records
      if let encoded = try? JSONSerialization.data(withJSONObject: root) {
        try? encoded.write(to: journalURL, options: .atomic)
      }
    }
    return matchedLocale
  }

  private static func cafChunkSize(_ header: Data) -> Int64 {
    Int64(bitPattern: header.dropFirst(4).prefix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) })
  }

  /// A killed recorder can leave a size that covers only part of the audio, so a closed chunk must
  /// end at the end of the file or at another chunk.
  private static func isCafDataChunkClosed(
    _ chunk: (offset: UInt64, size: Int64),
    in handle: FileHandle,
    fileSize: UInt64
  ) -> Bool {
    guard chunk.size > 0 else { return false }
    let end = chunk.offset + 12 + UInt64(chunk.size)
    if end >= fileSize { return end == fileSize }
    guard (try? handle.seek(toOffset: end)) != nil,
          let header = try? handle.read(upToCount: 12),
          header.count == 12,
          header.prefix(4).allSatisfy({ (0x20...0x7E).contains($0) })
    else { return false }
    let nextSize = cafChunkSize(header)
    return nextSize >= 0 && UInt64(nextSize) <= fileSize - end - 12
  }

  private static func readCafDataChunk(
    in handle: FileHandle,
    fileSize: UInt64
  ) -> (offset: UInt64, size: Int64)? {
    var offset: UInt64 = 8
    for _ in 0..<32 {
      guard offset + 12 <= fileSize,
            (try? handle.seek(toOffset: offset)) != nil,
            let header = try? handle.read(upToCount: 12),
            header.count == 12
      else { return nil }

      let chunkSize = cafChunkSize(header)
      if header.prefix(4).elementsEqual("data".utf8) {
        return (offset, chunkSize)
      }
      guard chunkSize >= 0 else { return nil }
      let nextOffset = offset + 12 + UInt64(chunkSize)
      guard nextOffset > offset, nextOffset <= fileSize else { return nil }
      offset = nextOffset
    }
    return nil
  }

  /// Repairs an unfinalized CAF Linear PCM `data` chunk after SIGKILL or unexpected termination.
  private static func repairCafHeaderIfNeeded(at url: URL) {
    guard url.pathExtension.lowercased() == "caf",
          let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
          let fileSizeNumber = attributes[.size] as? NSNumber
    else { return }
    let fileSize = fileSizeNumber.uint64Value
    guard fileSize >= 24, let handle = try? FileHandle(forUpdating: url) else { return }
    defer { try? handle.close() }
    guard let fileHeader = try? handle.read(upToCount: 8),
          fileHeader.count == 8,
          fileHeader.prefix(4).elementsEqual("caff".utf8),
          let dataChunk = readCafDataChunk(in: handle, fileSize: fileSize)
    else { return }

    let pcmStart = dataChunk.offset + 16 // 12-byte chunk header + 4-byte mEditCount
    guard fileSize > pcmStart else { return }
    guard !isCafDataChunkClosed(dataChunk, in: handle, fileSize: fileSize) else { return }

    let pcmBytes = fileSize - pcmStart
    if !pcmBytes.isMultiple(of: 2) {
      try? handle.truncate(atOffset: fileSize - 1)
    }
    if dataChunk.size != -1 {
      var sentinel = Int64(-1).bigEndian
      let sentinelData = withUnsafeBytes(of: &sentinel) { Data($0) }
      try? handle.seek(toOffset: dataChunk.offset + 4)
      try? handle.write(contentsOf: sentinelData)
    }
  }

  private static func resolvedTerminationLocale(from matchedLocale: String?) -> String {
    if let matchedLocale, !matchedLocale.isEmpty, matchedLocale != "auto" {
      return matchedLocale
    }
    return Locale.preferredLanguages.first ?? "en-US"
  }

  @available(iOS 26, *)
  private static func scheduleTerminationTranscription(audioUrl: URL, preferredLocale: String) {
    let audioPath = audioUrl.path
    let startBackgroundTranscription: @MainActor () -> Void = {
      let taskHolder = NitroBackgroundTaskHolder()
      let id = UIApplication.shared.beginBackgroundTask(
        withName: "t3code.voice.terminationTranscribe"
      ) {
        taskHolder.end()
      }
      guard id != .invalid else { return }
      taskHolder.set(id)
      Task.detached(priority: .userInitiated) {
        defer { taskHolder.end() }
        guard let resolvedLocale = try? await AppleSpeechEngine.prepare(preferredLocale),
              let transcript = try? await AppleSpeechEngine.transcribe(resolvedLocale, file: audioUrl)
        else { return }
        let trimmed = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        _ = Self.updatePendingDictationJournal(
          audioPath: audioPath,
          state: "pending_transcribe",
          partialText: trimmed
        )
      }
    }

    if Thread.isMainThread {
      MainActor.assumeIsolated(startBackgroundTranscription)
    } else {
      Task { @MainActor in
        startBackgroundTranscription()
      }
    }
  }

  /// Closes the file of a recording that cannot go on. Only an app that is terminating transcribes
  /// here; otherwise JavaScript sees the recording end and transcribes the file itself.
  private func finalizeRecording(transcribe: Bool) {
    let active: (recorder: AVAudioRecorder, url: URL)? = withStateLock {
      self.resumeGeneration &+= 1
      guard let current = self.recorder, self.isLogicallyRecording || current.isRecording else {
        return nil
      }
      self.recorder = nil
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.lastKnownDurationMillis = 0
      return (current, current.url)
    }
    guard let active else { return }

    active.recorder.delegate = nil
    active.recorder.stop()
    sessionQueue.async { [weak self] in
      guard let self else { return }
      let idle = self.withStateLock { !self.isLogicallyRecording && self.recorder == nil }
      guard idle else { return }
      try? self.deactivateRecordingSessionOnSessionQueue(force: false)
    }
    Self.repairCafHeaderIfNeeded(at: active.url)
    let matchedLocale = Self.updatePendingDictationJournal(
      audioPath: active.url.path,
      state: "pending_transcribe"
    )

    if transcribe, #available(iOS 26, *), AppleSpeechEngine.isAvailable {
      Self.scheduleTerminationTranscription(
        audioUrl: active.url,
        preferredLocale: Self.resolvedTerminationLocale(from: matchedLocale)
      )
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
      try await self.runOnSessionQueue {
        try self.activateRecordingSessionOnSessionQueue(allowBluetooth: allowBluetooth)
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
      try await self.runOnSessionQueue {
        let session = AVAudioSession.sharedInstance()
        if uid.isEmpty {
          try session.setPreferredInput(nil)
          return
        }
        guard let match = session.availableInputs?.first(where: { $0.uid == uid }) else { return }
        try session.setPreferredInput(match)
      }
    }
  }

  func setKeepAwake(enabled: Bool) throws {
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = enabled
    }
  }

  func prepareRecording() throws -> any Promise<String> {
    return .async {
      try await self.runOnSessionQueue {
        let previous = self.withStateLock { self.takeRecorderLocked() }
        if let previous {
          previous.delegate = nil
          previous.stop()
        }
        let configured = self.withStateLock { self.sessionConfigured }
        if !configured {
          try self.activateRecordingSessionOnSessionQueue(allowBluetooth: true)
        }
        let directory = try Self.pendingDictationsDirectory()
        let url = directory.appendingPathComponent("dictation-\(UUID().uuidString).caf")
        // Crash-decodable 16 kHz mono Int16 Linear PCM CAF survives SIGKILL/reinstall without a moov atom
        // and is read natively by both AVAudioFile (AppleSpeechEngine) and ExtAudioFile (decodeRecording).
        let recorder = try AVAudioRecorder(url: url, settings: [
          AVFormatIDKey: kAudioFormatLinearPCM,
          AVSampleRateKey: 16_000,
          AVNumberOfChannelsKey: 1,
          AVLinearPCMBitDepthKey: 16,
          AVLinearPCMIsBigEndianKey: false,
          AVLinearPCMIsFloatKey: false,
          AVLinearPCMIsNonInterleaved: false,
        ])
        recorder.isMeteringEnabled = true
        recorder.delegate = self.recorderDelegate
        guard recorder.prepareToRecord() else {
          recorder.delegate = nil
          recorder.stop()
          try? FileManager.default.removeItem(at: url)
          throw RuntimeError("Could not prepare the microphone")
        }
        self.withStateLock {
          self.recorder = recorder
          self.isLogicallyRecording = false
          self.isPausedBySystem = false
          self.lastKnownDurationMillis = 0
        }
        return url.path
      }
    }
  }

  func startRecording() throws {
    let failedRecorder: AVAudioRecorder? = try withStateLock {
      guard let recorder else { throw RuntimeError("No recording is prepared") }
      guard recorder.record() else {
        return takeRecorderLocked()
      }
      isLogicallyRecording = true
      isPausedBySystem = false
      lastKnownDurationMillis = 0
      return nil
    }
    if let failedRecorder {
      failedRecorder.delegate = nil
      failedRecorder.stop()
      throw RuntimeError("Could not start recording")
    }
  }

  func stopRecording() throws -> any Promise<Void> {
    let recorder = withStateLock { self.takeRecorderLocked() }
    return .async {
      try await self.runOnSessionQueue {
        if let recorder {
          recorder.delegate = nil
          recorder.stop()
        }
      }
    }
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
    return .async {
      try await self.runOnSessionQueue {
        try self.deactivateRecordingSessionOnSessionQueue(force: true)
      }
    }
  }

  func deleteRecording(path: String) throws {
    let url = try Self.recordingURL(for: path)
    guard FileManager.default.fileExists(atPath: url.path) else { return }
    try FileManager.default.removeItem(at: url)
  }

  func listRecordings() throws -> any Promise<[String]> {
    return .async {
      try FileManager.default.contentsOfDirectory(
        at: Self.pendingDictationsDirectory(),
        includingPropertiesForKeys: [.fileSizeKey]
      ).filter { try ($0.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) > 0 }
        .map(\.lastPathComponent)
    }
  }

  func readRecording(path: String) throws -> any Promise<ArrayBuffer> {
    return .async {
      let data = try Data(contentsOf: Self.recordingURL(for: path), options: .mappedIfSafe)
      return try ArrayBuffer.copy(data: data)
    }
  }

  func decodeRecording(path: String) throws -> any Promise<ArrayBuffer> {
    return .async {
      let url = try Self.recordingURL(for: path)
      Self.repairCafHeaderIfNeeded(at: url)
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
      let url = try Self.recordingURL(for: path)
      Self.repairCafHeaderIfNeeded(at: url)
      return try await AppleSpeechEngine.transcribe(locale, file: url)
    }
  }
}

private func checkOSStatus(_ status: OSStatus) throws {
  guard status == noErr else {
    throw RuntimeError("Audio decode failed with OSStatus \(status)")
  }
}

/// Reports a recording that ended without `stop()`, for example on an encoder error or a full disk.
private final class VoiceRecorderDelegate: NSObject, AVAudioRecorderDelegate, @unchecked Sendable {
  private let lock = NSLock()
  private var endedHandler: ((AVAudioRecorder) -> Void)?

  var onEnded: ((AVAudioRecorder) -> Void)? {
    get { lock.withLock { endedHandler } }
    set { lock.withLock { endedHandler = newValue } }
  }

  func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully _: Bool) {
    onEnded?(recorder)
  }

  func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error _: Error?) {
    onEnded?(recorder)
  }
}

private final class NitroBackgroundTaskHolder: @unchecked Sendable {
  private let lock = NSLock()
  private var taskId: UIBackgroundTaskIdentifier = .invalid

  func set(_ id: UIBackgroundTaskIdentifier) {
    lock.lock()
    taskId = id
    lock.unlock()
  }

  func end() {
    lock.lock()
    let id = taskId
    taskId = .invalid
    lock.unlock()
    guard id != .invalid else { return }
    if Thread.isMainThread {
      MainActor.assumeIsolated {
        UIApplication.shared.endBackgroundTask(id)
      }
    } else {
      Task { @MainActor in
        UIApplication.shared.endBackgroundTask(id)
      }
    }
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
