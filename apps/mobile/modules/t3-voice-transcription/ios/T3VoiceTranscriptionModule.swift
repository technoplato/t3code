import AVFoundation
import AudioToolbox
import ExpoModulesCore
import Foundation
import UIKit

public class T3VoiceTranscriptionModule: Module {
  private let stateLock = NSLock()
  private let sessionQueue = DispatchQueue(label: "t3code.mobile.voice.durable", qos: .userInitiated)
  private var recorder: AVAudioRecorder?
  private var isLogicallyRecording = false
  private var isPausedBySystem = false
  private var mediaServicesReset = false
  private var lastKnownDurationMillis: Double = 0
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
      self.handleUnexpectedTermination(reason: "moduleDestroy", attemptTranscribe: false)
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
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
        self?.handleDidEnterBackground()
      },
      center.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: nil) { [weak self] _ in
        self?.handleUnexpectedTermination(reason: "willTerminate", attemptTranscribe: true)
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

    let normalizedTarget = audioUrl.standardizedFileURL.path
    let nowMs = Int64(Date().timeIntervalSince1970 * 1_000)
    var matchedLocale: String?

    for file in files where file.pathExtension.lowercased() == "json" {
      guard let raw = try? Data(contentsOf: file),
            var json = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any],
            let audioRef = json["audioRef"] as? String
      else { continue }

      let normalizedRef = audioRef.hasPrefix("file://")
        ? (URL(string: audioRef)?.standardizedFileURL.path ?? audioRef)
        : URL(fileURLWithPath: audioRef).standardizedFileURL.path
      guard normalizedRef == normalizedTarget else { continue }

      json["state"] = state
      json["updatedAtMs"] = nowMs
      if let partialText, !partialText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        json["partialText"] = partialText.trimmingCharacters(in: .whitespacesAndNewlines)
      }
      if matchedLocale == nil {
        matchedLocale = json["locale"] as? String
      }
      if let encoded = try? JSONSerialization.data(withJSONObject: json) {
        try? encoded.write(to: file, options: .atomic)
      }
    }
    return matchedLocale
  }

  /// Repairs a CAF Linear PCM `data` chunk whose size was left at 0 or ended on an odd byte after SIGKILL.
  private static func repairCafHeaderIfNeeded(at url: URL) {
    guard url.isFileURL,
          url.pathExtension.lowercased() == "caf",
          let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
          let fileSizeNumber = attributes[.size] as? NSNumber
    else { return }
    let fileSize = fileSizeNumber.uint64Value
    guard fileSize >= 24, let handle = try? FileHandle(forUpdating: url) else { return }
    defer { try? handle.close() }
    guard let fileHeader = try? handle.read(upToCount: 8),
          fileHeader.count == 8,
          fileHeader[0] == 0x63, fileHeader[1] == 0x61, fileHeader[2] == 0x66, fileHeader[3] == 0x66
    else { return }

    var offset: UInt64 = 8
    for _ in 0..<32 {
      guard offset + 12 <= fileSize else { break }
      guard (try? handle.seek(toOffset: offset)) != nil,
            let chunkHeader = try? handle.read(upToCount: 12),
            chunkHeader.count == 12
      else { break }
      let isDataChunk =
        chunkHeader[0] == 0x64 && chunkHeader[1] == 0x61 &&
        chunkHeader[2] == 0x74 && chunkHeader[3] == 0x61
      var rawSize: Int64 = 0
      withUnsafeMutableBytes(of: &rawSize) { dest in
        dest.copyBytes(from: chunkHeader[4..<12])
      }
      let chunkSize = Int64(bigEndian: rawSize)
      if isDataChunk {
        let pcmStart = offset + 16
        guard fileSize > pcmStart else { break }
        let pcmBytes = fileSize - pcmStart
        if pcmBytes % 2 != 0 {
          try? handle.truncate(atOffset: fileSize - 1)
        }
        if chunkSize == 0 {
          var sentinel = Int64(-1).bigEndian
          let sentinelData = withUnsafeBytes(of: &sentinel) { Data($0) }
          try? handle.seek(toOffset: offset + 4)
          try? handle.write(contentsOf: sentinelData)
        }
        break
      }
      guard chunkSize >= 0 else { break }
      let nextOffset = offset + 12 + UInt64(chunkSize)
      guard nextOffset > offset, nextOffset <= fileSize else { break }
      offset = nextOffset
    }
  }

  private func prepareDurableRecording() throws -> String {
    ensureObserversInstalled()
    let previous = withStateLock { () -> AVAudioRecorder? in
      let old = self.recorder
      self.recorder = nil
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.mediaServicesReset = false
      self.lastKnownDurationMillis = 0
      return old
    }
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
    guard nextRecorder.prepareToRecord() else {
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
    try withStateLock {
      guard let recorder else {
        throw NSError(
          domain: "T3VoiceTranscription",
          code: 2,
          userInfo: [NSLocalizedDescriptionKey: "No recording is prepared."]
        )
      }
      guard recorder.record() else {
        throw NSError(
          domain: "T3VoiceTranscription",
          code: 3,
          userInfo: [NSLocalizedDescriptionKey: "Could not start recording."]
        )
      }
      self.isLogicallyRecording = true
      self.isPausedBySystem = false
      self.mediaServicesReset = false
      self.lastKnownDurationMillis = 0
    }
  }

  private func stopDurableRecording() -> String? {
    let active: (recorder: AVAudioRecorder, url: URL)? = withStateLock {
      guard let current = self.recorder else { return nil }
      let url = self.currentRecordingUrl ?? current.url
      self.recorder = nil
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.lastKnownDurationMillis = 0
      return (current, url)
    }
    guard let active else {
      return withStateLock { self.currentRecordingUrl?.absoluteString }
    }
    active.recorder.stop()
    Self.repairCafHeaderIfNeeded(at: active.url)
    return active.url.absoluteString
  }

  private func releaseDurableRecording() {
    let current = withStateLock { () -> AVAudioRecorder? in
      let active = self.recorder
      self.recorder = nil
      self.isLogicallyRecording = false
      self.isPausedBySystem = false
      self.lastKnownDurationMillis = 0
      return active
    }
    current?.stop()
  }

  private func durableRecordingStatus() -> [String: Any] {
    withStateLock {
      let activeUrl = recorder?.url ?? currentRecordingUrl
      let fileSize: Int64 = {
        guard let path = activeUrl?.path,
              let attrs = try? FileManager.default.attributesOfItem(atPath: path),
              let number = attrs[.size] as? NSNumber
        else { return 0 }
        return number.int64Value
      }()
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
        guard isLogicallyRecording, let recorder else { return }
        if recorder.isRecording { recorder.pause() }
        isPausedBySystem = true
      }
    case .ended:
      sessionQueue.async { [weak self] in
        guard let self else { return }
        let target: AVAudioRecorder? = self.withStateLock {
          guard self.isLogicallyRecording, let recorder = self.recorder, !recorder.isRecording else {
            return nil
          }
          return recorder
        }
        guard let target else { return }
        if (try? AVAudioSession.sharedInstance().setActive(true)) != nil, target.record() {
          self.withStateLock { self.isPausedBySystem = false }
        }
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
        let target: AVAudioRecorder? = self.withStateLock {
          guard self.isLogicallyRecording, let recorder = self.recorder, !recorder.isRecording else {
            return nil
          }
          self.isPausedBySystem = true
          return recorder
        }
        guard let target else { return }
        if (try? AVAudioSession.sharedInstance().setActive(true)) != nil, target.record() {
          self.withStateLock { self.isPausedBySystem = false }
        }
      }
    default:
      break
    }
  }

  private func handleDidEnterBackground() {
    let activeUrl: URL? = withStateLock {
      guard isLogicallyRecording, let recorder else { return nil }
      return recorder.url
    }
    guard let activeUrl else { return }
    // Keep live and system-paused (e.g., phone-call) recordings intact; checkpoint manifest timestamp.
    sessionQueue.async {
      Self.updatePendingManifest(forAudioUrl: activeUrl, state: "recording")
    }
  }

  private func handleMediaServicesReset() {
    let url = handleUnexpectedTermination(reason: "mediaServicesWereReset", attemptTranscribe: true)
    withStateLock { mediaServicesReset = true }
    if let url {
      sendEvent("recordingStatusUpdate", [
        "isFinished": true,
        "hasError": true,
        "error": "Audio services were reset.",
        "mediaServicesDidReset": true,
        "url": url.absoluteString,
      ])
    }
  }

  @discardableResult
  private func handleUnexpectedTermination(reason _: String, attemptTranscribe: Bool) -> URL? {
    let active: (recorder: AVAudioRecorder, url: URL)? = withStateLock {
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

    active.recorder.stop()
    Self.repairCafHeaderIfNeeded(at: active.url)
    let matchedLocale = Self.updatePendingManifest(
      forAudioUrl: active.url,
      state: "pending_transcribe"
    )

    if attemptTranscribe, #available(iOS 26, *), AppleSpeechEngine.isAvailable {
      let preferredLocale = (matchedLocale?.isEmpty == false && matchedLocale != "auto")
        ? matchedLocale!
        : (Locale.preferredLanguages.first ?? "en-US")
      let audioUrl = active.url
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

    return active.url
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
