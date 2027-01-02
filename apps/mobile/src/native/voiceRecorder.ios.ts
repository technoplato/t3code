import { requireOptionalNativeModule } from "expo";
import { AudioModule, type RecorderState, type RecordingStatus } from "expo-audio";

interface DurableVoiceRecordingInput {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
}

interface DurableIosVoiceModule {
  prepareDurableRecording?: () => Promise<string>;
  startDurableRecording?: () => void;
  stopDurableRecording?: () => Promise<string | null>;
  getDurableRecordingStatus?: () => {
    readonly canRecord: boolean;
    readonly isRecording: boolean;
    readonly isPausedBySystem?: boolean;
    readonly durationMillis: number;
    readonly fileSize?: number;
    readonly metering?: number;
    readonly mediaServicesDidReset?: boolean;
    readonly url?: string | null;
  };
  getDurableAvailableInputs?: () => ReadonlyArray<DurableVoiceRecordingInput>;
  setDurableInput?: (uid: string) => Promise<void>;
  releaseDurableRecording?: () => void;
  addListener?: (
    eventName: "recordingStatusUpdate",
    listener: (status: RecordingStatus) => void,
  ) => { remove(): void };
}

const native = requireOptionalNativeModule<DurableIosVoiceModule>("T3VoiceTranscription");

function createDurableIosVoiceRecorder() {
  if (
    !native?.prepareDurableRecording ||
    !native.startDurableRecording ||
    !native.stopDurableRecording ||
    !native.getDurableRecordingStatus
  ) {
    return null;
  }
  const mod = native;
  let currentUri: string | null = null;
  return {
    get uri() {
      return currentUri;
    },
    async prepareToRecordAsync() {
      currentUri = await mod.prepareDurableRecording!();
    },
    record() {
      mod.startDurableRecording!();
    },
    async stop() {
      const stoppedUri = await mod.stopDurableRecording!();
      if (stoppedUri) currentUri = stoppedUri;
    },
    getStatus(): RecorderState & { readonly isPausedBySystem?: boolean } {
      const status = mod.getDurableRecordingStatus!();
      return {
        canRecord: status.canRecord,
        isRecording: status.isRecording,
        isPausedBySystem: status.isPausedBySystem,
        durationMillis: status.durationMillis,
        fileSize: status.fileSize ?? 0,
        mediaServicesDidReset: status.mediaServicesDidReset ?? false,
        metering: status.metering,
        url: status.url ?? currentUri,
      };
    },
    addListener(eventName: "recordingStatusUpdate", listener: (status: RecordingStatus) => void) {
      return mod.addListener?.(eventName, listener) ?? { remove() {} };
    },
    getAvailableInputs(): ReadonlyArray<DurableVoiceRecordingInput> {
      return mod.getDurableAvailableInputs?.() ?? [];
    },
    setInput(uid: string) {
      return mod.setDurableInput?.(uid);
    },
    release() {
      mod.releaseDurableRecording?.();
    },
  };
}

export function createVoiceRecorder(
  options: ConstructorParameters<typeof AudioModule.AudioRecorder>[0],
  _destination?: "local" | "environment",
) {
  return createDurableIosVoiceRecorder() ?? new AudioModule.AudioRecorder(options);
}
