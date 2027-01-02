internal import AVFoundation
internal import Foundation
internal import NitroModules

final class HybridSpeechSynthesizer: HybridSpeechSynthesizerSpec {
  private let delegate = SpeechDelegate()
  private var synthesizer: AVSpeechSynthesizer?
  private var interruptions: PlaybackInterruptions?
  private var onInterrupted: (any Callback<(), Void>)?
  private var isSpeaking = false

  deinit {
    _ = synthesizer?.stopSpeaking(at: .immediate)
    PlaybackAudioSession.setPlaying(false, owner: ObjectIdentifier(self))
  }

  func getVoices() throws -> any Promise<[SystemVoice]> {
    return .async {
      AVSpeechSynthesisVoice.speechVoices().map { voice in
        let language =
          Locale.current.localizedString(forIdentifier: voice.language) ?? voice.language
        return SystemVoice(
          identifier: voice.identifier,
          name: "\(voice.name) · \(language)",
          language: voice.language)
      }
    }
  }

  func speak(utterance: Double, text: String, voice: String, language: String, rate: Double) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      let speech = NumberedUtterance(string: text)
      speech.number = utterance
      speech.rate = min(
        AVSpeechUtteranceDefaultSpeechRate * Float(rate), AVSpeechUtteranceMaximumSpeechRate)
      speech.voice =
        (voice.isEmpty ? nil : AVSpeechSynthesisVoice(identifier: voice))
        ?? (language.isEmpty ? nil : AVSpeechSynthesisVoice(language: language))
      self.activate()
      self.engine().speak(speech)
    }
  }

  func pause() throws {
    DispatchQueue.main.async { [weak self] in self?.silence { $0.pauseSpeaking(at: .immediate) } }
  }

  func resume() throws {
    DispatchQueue.main.async { [weak self] in
      guard let self, let synthesizer = self.synthesizer else { return }
      self.activate()
      synthesizer.continueSpeaking()
    }
  }

  func stop() throws {
    DispatchQueue.main.async { [weak self] in self?.silence { $0.stopSpeaking(at: .immediate) } }
  }

  func setOnProgress(listener: (any Callback<(SpeechProgress), Void>)?) throws {
    DispatchQueue.main.async { [weak self] in self?.delegate.listener = listener }
  }

  func setOnInterrupted(listener: (any Callback<(), Void>)?) throws {
    DispatchQueue.main.async { [weak self] in self?.onInterrupted = listener }
  }

  private func engine() -> AVSpeechSynthesizer {
    if let synthesizer { return synthesizer }
    let created = AVSpeechSynthesizer()
    created.usesApplicationAudioSession = true
    created.delegate = delegate
    synthesizer = created
    interruptions = PlaybackInterruptions { [weak self] in
      guard let self, self.isSpeaking else { return }
      self.silence { $0.pauseSpeaking(at: .immediate) }
      self.onInterrupted?.callAndForget()
    }
    return created
  }

  private func activate() {
    isSpeaking = true
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
    try? AVAudioSession.sharedInstance().setActive(true)
    PlaybackAudioSession.setPlaying(true, owner: ObjectIdentifier(self))
  }

  private func silence(_ action: (AVSpeechSynthesizer) -> Bool) {
    isSpeaking = false
    if let synthesizer { _ = action(synthesizer) }
    PlaybackAudioSession.setPlaying(false, owner: ObjectIdentifier(self))
  }
}

private final class NumberedUtterance: AVSpeechUtterance {
  var number = 0.0
}

private final class SpeechDelegate: NSObject, AVSpeechSynthesizerDelegate {
  var listener: (any Callback<(SpeechProgress), Void>)?

  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString characterRange: NSRange,
    utterance: AVSpeechUtterance
  ) {
    report(utterance, charIndex: Double(characterRange.location), ended: false)
  }

  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
  ) {
    report(utterance, charIndex: -1, ended: true)
  }

  private func report(_ utterance: AVSpeechUtterance, charIndex: Double, ended: Bool) {
    guard let number = (utterance as? NumberedUtterance)?.number else { return }
    listener?.callAndForget(
      SpeechProgress(utterance: number, charIndex: charIndex, ended: ended, error: ""))
  }
}
