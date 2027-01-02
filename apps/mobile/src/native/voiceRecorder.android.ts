import { AudioModule } from "expo-audio";
import { createLiveVoiceRecorder } from "./voiceTranscription.android";

export function createVoiceRecorder(
  options: ConstructorParameters<typeof AudioModule.AudioRecorder>[0],
  destination: "local" | "environment" = "local",
) {
  return createLiveVoiceRecorder(destination === "local") ?? new AudioModule.AudioRecorder(options);
}
