import AVFoundation
import AudioToolbox
import ExpoModulesCore
import Foundation
import UIKit

public class T3VoiceTranscriptionModule: Module {
  private let stateLock = NSLock()
  private let sessionQueue = DispatchQueue(label: "t3code.mobile.voice.durable", qos: .userInitiated)
  private let recorderDelegate = VoiceRecorderDelegate()
  private var recorder: AVAudioRecorder?
  private var isLogicallyRecording = false
  private var isPausedBySystem = false
  private var mediaServicesReset = false
  private var lastKnownDurationMillis: Double = 0
  private var resumeGeneration: UInt64 = 0
  private var currentRecordingUrl: URL?
  private var observerTokens: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("T3VoiceTranscription")
    Events("recordingStatusUpdate")

    Function("isAppleSpeechAvailable") {
      if #available(iOS 26, *) { return AppleSpeechEngine.isAvailable }
      return false
    }

    AsyncFunction("prepareAppleSpeech") { (locale: String) async throws -> String? in
      guard #available(iOS 26, *) else { throw CocoaError(.featureUnsupported) }
      do {
        return try await AppleSpeechEngine.prepare(locale)
      } catch AppleSpeechEngine.Failure.unsupportedLocale {
        return nil
      }
    }

    AsyncFunction("transcribeWithAppleSpeech") { (uri: URL, locale: String) async throws -> String in
      guard #available(iOS 26, *) else { throw CocoaError(.featureUnsupported) }
      Self.repairCafHeaderIfNeeded(at: uri)
      return try await AppleSpeechEngine.transcribe(locale, file: uri)
    }

    AsyncFunction("decodeRecording") { (uri: URL) throws -> Data in
      guard uri.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      Self.repairCafHeaderIfNeeded(at: uri)
      var opened: ExtAudioFileRef?
      try check(ExtAudioFileOpenURL(uri as CFURL, &opened))
      guard let file = opened else { throw CocoaError(.fileReadCorruptFile) }
      defer { ExtAudioFileDispose(file) }
      var format = AudioStreamBasicDescription(
        mSampleRate: 16_000, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2,
        mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
      let formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
      try check(ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, formatSize, &format))
      var pcm = Data()
      var chunk = [Int16](repeating: 0, count: 8192)
      try chunk.withUnsafeMutableBytes { bytes in
        while true {
          var frames = UInt32(bytes.count / 2)
          var buffers = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
            mNumberChannels: 1, mDataByteSize: UInt32(bytes.count), mData: bytes.baseAddress))
          try check(ExtAudioFileRead(file, &frames, &buffers))
          if frames == 0 { break }
          let count = Int(frames) * 2
          pcm.append(contentsOf: bytes.prefix(count))
        }
      }
      guard !pcm.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
      return pcm
    }

    AsyncFunction("prepareDurableRecording") { () throws -> String in
      try self.prepareDurableRecording()
    }

    Function("startDurableRecording") { () throws in
      try self.startDurableRecording()
    }

    AsyncFunction("stopDurableRecording") { () -> String? in
      self.stopDurableRecording()
    }

    Function("getDurableRecordingStatus") { () -> [String: Any] in
      self.durableRecordingStatus()
    }

    Function("getDurableAvailableInputs") { () -> [[String: String]] in
      self.availableInputs()
    }

    AsyncFunction("setDurableInput") { (uid: String) throws in
      try self.setPreferredInput(uid: uid)
    }

    Function("releaseDurableRecording") {
      self.releaseDurableRecording()
    }

    OnDestroy {
      self.finalizeRecording(transcribe: false, deactivateSession: true)
      self.releaseDurableRecording()
      self.removeObservers()
    }
  }

  private func withStateLock<T>(_ body: () throws -> T) rethrows -> T {
    stateLock.lock()
    defer { stateLock.unlock() }
    return try body()
  }

  private func ensureObserversInstalled() {
    let alreadyInstalled = withStateLock { !observerTokens.isEmpty }
    if alreadyInstalled { return }

    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    let tokens: [NSObjectProtocol] = [
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] notification in
        self?.handleInterruption(notification)
      },
      center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) { [weak self] notification in
        self?.handleRouteChange(notification)
      },
      center.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: nil) { [weak self] _ in
        self?.finalizeRecording(transcribe: true, deactivateSession: true)
      },
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
        self?.handleMediaServicesReset()
      },
    ]
    withStateLock {
      if observerTokens.isEmpty {
        observerTokens = tokens
      } else {
        for token in tokens {
          center.removeObserver(token)
        }
      }
    }
  }

  private func removeObservers() {
    let tokens = withStateLock { () -> [NSObjectProtocol] in
      let current = observerTokens
      observerTokens = []
      return current
    }
    for token in tokens {
      NotificationCenter.default.removeObserver(token)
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

  private static func updateManifestFile(
    _ file: URL,
    fileName: String,
    state: String,
    partialText: String?,
    nowMs: Int64
  ) -> String? {
    guard let raw = try? Data(contentsOf: file),
          var json = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any],
          let audioRef = json["audioRef"] as? String,
          (audioRef as NSString).lastPathComponent == fileName,
          json["state"] as? String != "committed"
    else { return nil }

    json["state"] = state
    json["updatedAtMs"] = nowMs
    if let trimmed = partialText?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
      json["partialText"] = trimmed
    }
    if let encoded = try? JSONSerialization.data(withJSONObject: json) {
      try? encoded.write(to: file, options: .atomic)
    }
    return json["locale"] as? String
  }

  /// Updates any per-record `<id>.json` manifest in `Documents/pending-dictations/` matching `audioUrl`.
  @discardableResult
  private static func updatePendingManifest(
    forAudioUrl audioUrl: URL,
    state: String,
    partialText: String? = nil
  ) -> String? {
    guard let directory = try? pendingDictationsDirectory(),
          let files = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: nil
          )
    else { return nil }

    let nowMs = Int64(Date().timeIntervalSince1970 * 1_000)
    var matchedLocale: String?
    for file in files where file.pathExtension.lowercased() == "json" {
      let locale = updateManifestFile(
        file,
        fileName: audioUrl.lastPathComponent,
        state: state,
        partialText: partialText,
        nowMs: nowMs
      )
      if matchedLocale == nil {
        matchedLocale = locale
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
    guard url.isFileURL,
          url.pathExtension.lowercased() == "caf"
    else { return }
    let fileSize = UInt64(max(0, Self.fileSize(for: url)))
    guard fileSize >= 24, let handle = try? FileHandle(forUpdating: url) else { return }
    defer { try? handle.close() }
    guard let fileHeader = try? handle.read(upToCount: 8),
          fileHeader.count == 8,
          fileHeader.prefix(4).elementsEqual("caff".utf8),
          let dataChunk = readCafDataChunk(in: handle, fileSize: fileSize)
    else { return }

    let pcmStart = dataChunk.offset + 16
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

  private static func fileSize(for url: URL?) -> Int64 {
    guard let path = url?.path,
          let attrs = try? FileManager.default.attributesOfItem(atPath: path),
          let number = attrs[.size] as? NSNumber
    else { return 0 }
    return number.int64Value
  }

  private func prepareDurableRecording() throws -> String {
    ensureObserversInstalled()
    let previous = withStateLock { () -> AVAudioRecorder? in
      let old = self.recorder
      self.recorder = nil
      self.resumeGeneration &+= 1
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.mediaServicesReset = false
      self.lastKnownDurationMillis = 0
      return old
    }
    previous?.delegate = nil
    previous?.stop()

    let directory = try Self.pendingDictationsDirectory()
    let url = directory.appendingPathComponent("dictation-\(UUID().uuidString).caf")
    let nextRecorder = try AVAudioRecorder(url: url, settings: [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVSampleRateKey: 16_000,
      AVNumberOfChannelsKey: 1,
      AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsFloatKey: false,
      AVLinearPCMIsNonInterleaved: false,
    ])
    nextRecorder.isMeteringEnabled = true
    recorderDelegate.onEnded = { [weak self] ended in self?.handleRecorderEnded(ended) }
    nextRecorder.delegate = recorderDelegate
    guard nextRecorder.prepareToRecord() else {
      nextRecorder.delegate = nil
      nextRecorder.stop()
      try? FileManager.default.removeItem(at: url)
      throw NSError(
        domain: "T3VoiceTranscription",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Could not prepare the microphone."]
      )
    }
    withStateLock {
      self.recorder = nextRecorder
      self.currentRecordingUrl = url
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.mediaServicesReset = false
      self.lastKnownDurationMillis = 0
    }
    return url.absoluteString
  }

  private func startDurableRecording() throws {
    let failedRecorder: AVAudioRecorder? = try withStateLock {
      guard let recorder else {
        throw NSError(
          domain: "T3VoiceTranscription",
          code: 2,
          userInfo: [NSLocalizedDescriptionKey: "No recording is prepared."]
        )
      }
      guard recorder.record() else {
        self.recorder = nil
        self.resumeGeneration &+= 1
        self.isLogicallyRecording = false
        self.isPausedBySystem = false
        self.lastKnownDurationMillis = 0
        return recorder
      }
      self.isLogicallyRecording = true
      self.isPausedBySystem = false
      self.mediaServicesReset = false
      self.lastKnownDurationMillis = 0
      return nil
    }
    if let failedRecorder {
      failedRecorder.delegate = nil
      failedRecorder.stop()
      Self.clearPreferredInput()
      throw NSError(
        domain: "T3VoiceTranscription",
        code: 3,
        userInfo: [NSLocalizedDescriptionKey: "Could not start recording."]
      )
    }
  }

  private func stopDurableRecording() -> String? {
    let active: (recorder: AVAudioRecorder, url: URL)? = withStateLock {
      self.resumeGeneration &+= 1
      guard let current = self.recorder else {
        self.isLogicallyRecording = false
        self.isPausedBySystem = false
        self.lastKnownDurationMillis = 0
        return nil
      }
      let url = self.currentRecordingUrl ?? current.url
      self.recorder = nil
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.lastKnownDurationMillis = 0
      return (current, url)
    }
    guard let active else {
      Self.clearPreferredInput()
      return withStateLock { self.currentRecordingUrl?.absoluteString }
    }
    active.recorder.delegate = nil
    active.recorder.stop()
    Self.clearPreferredInput()
    Self.repairCafHeaderIfNeeded(at: active.url)
    return active.url.absoluteString
  }

  private func releaseDurableRecording() {
    let current = withStateLock { () -> AVAudioRecorder? in
      self.resumeGeneration &+= 1
      let active = self.recorder
      self.recorder = nil
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.lastKnownDurationMillis = 0
      return active
    }
    current?.delegate = nil
    current?.stop()
    Self.clearPreferredInput()
  }

  private static func clearPreferredInput() {
    try? AVAudioSession.sharedInstance().setPreferredInput(nil)
  }

  private static func deactivateOwnedRecordingSession() {
    let session = AVAudioSession.sharedInstance()
    try? session.setPreferredInput(nil)
    if session.category == .playAndRecord || session.category == .record {
      try? session.setCategory(.ambient, mode: .default, options: [])
    }
    if session.category != .playback {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  private func durableRecordingStatus() -> [String: Any] {
    withStateLock {
      let fileSize = Self.fileSize(for: recorder?.url ?? currentRecordingUrl)
      guard let recorder else {
        return [
          "canRecord": false,
          "isRecording": false,
          "isPausedBySystem": false,
          "durationMillis": lastKnownDurationMillis,
          "fileSize": fileSize,
          "metering": -160.0,
          "mediaServicesDidReset": mediaServicesReset,
          "url": currentRecordingUrl?.absoluteString ?? NSNull(),
        ]
      }
      if recorder.isRecording {
        recorder.updateMeters()
        let duration = max(lastKnownDurationMillis, recorder.currentTime * 1_000)
        lastKnownDurationMillis = duration
        return [
          "canRecord": true,
          "isRecording": true,
          "isPausedBySystem": false,
          "durationMillis": duration,
          "fileSize": fileSize,
          "metering": Double(recorder.averagePower(forChannel: 0)),
          "mediaServicesDidReset": mediaServicesReset,
          "url": recorder.url.absoluteString,
        ]
      }
      return [
        "canRecord": true,
        "isRecording": false,
        "isPausedBySystem": isLogicallyRecording && isPausedBySystem,
        "durationMillis": lastKnownDurationMillis,
        "fileSize": fileSize,
        "metering": -160.0,
        "mediaServicesDidReset": mediaServicesReset,
        "url": recorder.url.absoluteString,
      ]
    }
  }

  private func availableInputs() -> [[String: String]] {
    guard let inputs = AVAudioSession.sharedInstance().availableInputs else { return [] }
    return inputs.map { port in
      [
        "uid": port.uid,
        "name": port.portName,
        "type": port.portType.rawValue,
      ]
    }
  }

  private func setPreferredInput(uid: String) throws {
    let session = AVAudioSession.sharedInstance()
    if uid.isEmpty {
      try session.setPreferredInput(nil)
      return
    }
    guard let match = session.availableInputs?.first(where: { $0.uid == uid }) else { return }
    try session.setPreferredInput(match)
  }

  private func handleInterruption(_ notification: Notification) {
    guard let userInfo = notification.userInfo,
          let rawType = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: rawType)
    else { return }

    switch type {
    case .began:
      withStateLock {
        resumeGeneration &+= 1
        guard isLogicallyRecording, let recorder else { return }
        if recorder.isRecording { recorder.pause() }
        isPausedBySystem = true
      }
    case .ended:
      sessionQueue.async { [weak self] in
        guard let self else { return }
        let target: (recorder: AVAudioRecorder, generation: UInt64)? = self.withStateLock {
          guard self.isLogicallyRecording, let recorder = self.recorder, !recorder.isRecording else {
            return nil
          }
          return (recorder, self.resumeGeneration)
        }
        guard let target else { return }
        self.resume(target.recorder, generation: target.generation)
      }
    @unknown default:
      break
    }
  }

  private func handleRouteChange(_ notification: Notification) {
    guard let userInfo = notification.userInfo,
          let rawReason = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
          let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason)
    else { return }

    switch reason {
    case .oldDeviceUnavailable, .newDeviceAvailable, .routeConfigurationChange, .override, .wakeFromSleep:
      sessionQueue.async { [weak self] in
        guard let self else { return }
        let target: (recorder: AVAudioRecorder, generation: UInt64)? = self.withStateLock {
          guard self.isLogicallyRecording, let recorder = self.recorder, !recorder.isRecording else {
            return nil
          }
          self.isPausedBySystem = true
          return (recorder, self.resumeGeneration)
        }
        guard let target else { return }
        self.resume(target.recorder, generation: target.generation)
      }
    default:
      break
    }
  }

  private func handleMediaServicesReset() {
    let url = finalizeRecording(transcribe: false, deactivateSession: true)
    withStateLock { mediaServicesReset = true }
    guard let url else { return }
    sendEvent("recordingStatusUpdate", [
      "isFinished": true,
      "hasError": true,
      "error": "Audio services were reset.",
      "mediaServicesDidReset": true,
      "url": url.absoluteString,
    ])
  }

  /// The recorder stopped on its own. What it wrote is complete up to there, so it is transcribed.
  private func handleRecorderEnded(_ ended: AVAudioRecorder) {
    guard withStateLock({ recorder === ended }),
          let url = finalizeRecording(transcribe: false, deactivateSession: true)
    else {
      return
    }
    sendEvent("recordingStatusUpdate", [
      "isFinished": true,
      "hasError": false,
      "error": NSNull(),
      "url": url.absoluteString,
    ])
  }

  /// Runs on `sessionQueue`. Activating the session takes long enough for the user to stop meanwhile,
  /// so re-check generation after activation and roll back if stop/cancel won the race.
  private func resume(_ target: AVAudioRecorder, generation: UInt64) {
    let stillActive = withStateLock {
      resumeGeneration == generation && recorder === target && isLogicallyRecording && !target.isRecording
    }
    guard stillActive else { return }
    guard (try? AVAudioSession.sharedInstance().setActive(true)) != nil else { return }
    let shouldRollback = withStateLock { () -> Bool in
      guard resumeGeneration == generation, recorder === target, isLogicallyRecording else {
        return !isLogicallyRecording && recorder == nil
      }
      if target.isRecording || target.record() {
        isPausedBySystem = false
      }
      return false
    }
    if shouldRollback {
      Self.deactivateOwnedRecordingSession()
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
    let startBackgroundTranscription: @MainActor () -> Void = {
      let taskHolder = BackgroundTaskHolder()
      let id = UIApplication.shared.beginBackgroundTask(
        withName: "t3code.mobile.voice.terminationTranscribe"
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
        Self.updatePendingManifest(
          forAudioUrl: audioUrl,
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

  @discardableResult
  private func finalizeRecording(transcribe: Bool, deactivateSession: Bool = false) -> URL? {
    let active: (recorder: AVAudioRecorder, url: URL)? = withStateLock {
      self.resumeGeneration &+= 1
      guard let current = self.recorder, self.isLogicallyRecording || current.isRecording else {
        return nil
      }
      let url = self.currentRecordingUrl ?? current.url
      self.recorder = nil
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.lastKnownDurationMillis = 0
      return (current, url)
    }
    guard let active else { return nil }

    active.recorder.delegate = nil
    active.recorder.stop()
    if deactivateSession {
      Self.deactivateOwnedRecordingSession()
    } else {
      Self.clearPreferredInput()
    }
    Self.repairCafHeaderIfNeeded(at: active.url)
    let matchedLocale = Self.updatePendingManifest(
      forAudioUrl: active.url,
      state: "pending_transcribe"
    )

    if transcribe, #available(iOS 26, *), AppleSpeechEngine.isAvailable {
      Self.scheduleTerminationTranscription(
        audioUrl: active.url,
        preferredLocale: Self.resolvedTerminationLocale(from: matchedLocale)
      )
    }

    return active.url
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

private final class BackgroundTaskHolder: @unchecked Sendable {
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

private func check(_ status: OSStatus) throws {
  guard status == noErr else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
}
