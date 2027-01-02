import { SpeechSynthesizer, type SystemVoice } from "app-t3uikit";

export type { SystemVoice };

let native: SpeechSynthesizer | null = null;

/** The device's speech engine: one for the app, since Android takes a moment to start it. */
export function systemSpeechSynthesizer(): SpeechSynthesizer {
  return (native ??= new SpeechSynthesizer());
}
