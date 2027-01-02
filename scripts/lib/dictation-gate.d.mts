import type { FleetDevice } from "./fleet-config.mjs";

export const ACTIVE_DICTATION_FILE_NAME: string;
export const CLIENT_VIEW_FILE_NAME: string;
export const SERVER_RUNTIME_FILE_NAME: string;

export type DictationGateSignal =
  | "server-presence"
  | "server-speech-stream"
  | "client-view-tandem-speech"
  | "desktop-control-status"
  | "mac-apple-speech"
  | "mac-system-dictation";

export interface DictationGateResult {
  readonly busy: boolean;
  readonly bypassed: boolean;
  readonly signal: DictationGateSignal | null;
  readonly source: string | null;
  readonly phase: string | null;
  readonly clientId: string | null;
  readonly reason: string;
}

export class DictationBusyError extends Error {
  readonly gate: DictationGateResult;
  readonly signal: DictationGateSignal | null;
  readonly phase: string | null;
  constructor(gate: DictationGateResult, target?: string);
}

export type DictationGateDevice = Pick<FleetDevice, "id" | "label" | "role" | "platform"> & {
  readonly bundleId?: string;
  readonly productName?: string;
  readonly sshHosts?: ReadonlyArray<string>;
};

export function doesClientViewMatchDevice(
  clientView: Record<string, unknown> | null | undefined,
  device: DictationGateDevice,
  options?: {
    readonly nowMs?: number;
    readonly localHostName?: string;
    readonly installedDevices?: ReadonlyArray<Record<string, unknown>>;
  },
): boolean;

export function readLocalMacProcesses(options?: { readonly psBin?: string }): string;

export function parseMacDictationProcesses(
  psOutput: string,
  frontmostOutput: string,
  options?: {
    readonly bundleId?: string;
    readonly productName?: string;
  },
): {
  readonly busy: true;
  readonly signal: "mac-apple-speech" | "mac-system-dictation";
  readonly phase: "transcribing" | "dictating";
  readonly reason: string;
} | null;

export interface RemoteMacDictationProbeResult {
  readonly appleSpeech?: boolean | number;
  readonly dictationIm?: boolean | number;
  readonly t3Front?: boolean | number;
  readonly control?: {
    readonly ok?: boolean;
    readonly data?: {
      readonly dictationActive?: boolean;
      readonly dictation?: { readonly active?: boolean; readonly phase?: string };
    };
  };
}

export function checkDeviceDictationGate(options: {
  readonly device: DictationGateDevice;
  readonly stateDir?: string | null;
  readonly sshHost?: string | null;
  readonly forceWhileDictating?: boolean;
  readonly nowMs?: number;
  readonly tandemLiveDirs?: ReadonlyArray<string>;
  readonly tandemSpeechWindowMs?: number;
  readonly httpTimeoutMs?: number;
  readonly controlTimeoutMs?: number;
  readonly sshTimeoutMs?: number;
  readonly skipHostProcessProbes?: boolean;
  readonly deps?: {
    readonly fetchFn?: typeof fetch | null;
    readonly checkPidAlive?: (pid: number) => boolean;
    readonly queryControl?: (
      command: string,
      payload: Record<string, unknown>,
      options: {
        readonly stateDir?: string;
        readonly focusWindow?: boolean;
        readonly timeoutMs?: number;
      },
    ) => Promise<{
      readonly ok?: boolean;
      readonly data?: {
        readonly dictationActive?: boolean;
        readonly dictation?: { readonly active?: boolean; readonly phase?: string };
      };
    }>;
    readonly readLocalMacProcesses?: () => string;
    readonly readLocalFrontmostApp?: () => string;
    readonly probeRemoteMac?: (input: {
      readonly sshHost: string;
      readonly productName: string;
      readonly bundleId: string;
      readonly timeoutMs: number;
    }) => RemoteMacDictationProbeResult | null | Promise<RemoteMacDictationProbeResult | null>;
    readonly localHostName?: string;
  };
}): Promise<DictationGateResult>;
