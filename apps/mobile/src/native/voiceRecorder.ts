import { AudioModule, type RecorderState, type RecordingStatus } from "expo-audio";
import type { NativeVoiceRecorder } from "../features/voice-input/lazyVoiceRecorder";

export type VoiceRecorderState = RecorderState & { readonly isPausedBySystem?: boolean };

export function createVoiceRecorder(
  options: ConstructorParameters<typeof AudioModule.AudioRecorder>[0],
  _destination?: "local" | "environment",
): NativeVoiceRecorder<RecordingStatus, VoiceRecorderState> {
  return new AudioModule.AudioRecorder(options);
}
