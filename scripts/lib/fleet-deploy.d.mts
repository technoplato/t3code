import type { DictationGateResult } from "./dictation-gate.mjs";
import type { FleetPaths } from "./fleet-config.mjs";

export const DEFAULT_REMOTE_DEPLOY_TIMEOUT_MS: number;
export const DEFAULT_DEVICE_LOCK_MAX_AGE_MS: number;
export const DEFAULT_DEPLOY_LOCK_MAX_AGE_MS: number;

export interface DeviceLockRecord {
  readonly pid?: number;
  readonly pidStartedAt?: string;
  readonly token?: string;
  readonly holder?: string;
  readonly acquiredAt?: string;
  readonly expiresAt?: string;
}

export interface DeviceLockCheckOptions {
  readonly maxAgeMs?: number;
  readonly nowMs?: number;
  readonly checkPidAlive?: (pid: number) => boolean;
  readonly readProcessStartedAt?: (pid: number) => string | null;
}

export function isPidAlive(pid: number): boolean;

export function isDeviceLockActive(
  existing: DeviceLockRecord | null | undefined,
  options?: DeviceLockCheckOptions,
): {
  readonly active: boolean;
  readonly reason: string;
};

export type DeviceLockOutcome<T> =
  | { readonly locked: true; readonly value: T }
  | { readonly locked: false; readonly holder: string };

export function withDeviceLock<T>(
  locksDir: string,
  deviceId: string,
  holder: string,
  fn: () => T | Promise<T>,
  options?: DeviceLockCheckOptions,
): Promise<DeviceLockOutcome<T>>;

export interface SpawnedPipeChild {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  readonly stdout?: unknown;
  readonly stdin?: unknown;
  kill(signal?: string | number): boolean;
}

export interface DeployMacAppToRemoteHostOptions {
  readonly host: string;
  readonly sourceAppPath: string;
  readonly productName: string;
  readonly defaultHomeDirName?: string;
  readonly restart: boolean;
  readonly paths?: FleetPaths | null;
  readonly timeoutMs?: number;
  readonly killGraceMs?: number;
  readonly spawnProducer?: (input: {
    readonly sourceAppPath: string;
    readonly host: string;
    readonly productName: string;
  }) => SpawnedPipeChild;
  readonly spawnConsumer?: (input: {
    readonly host: string;
    readonly sshCommand: string;
    readonly sshArgs: ReadonlyArray<string>;
    readonly productName: string;
  }) => SpawnedPipeChild;
  /** Runs a script over SSH that reads no archive: the swap, or the cleanup of a put-off one. */
  readonly runRemoteScript?: (input: {
    readonly host: string;
    readonly phase: "swap" | "discard";
    readonly script: string;
    readonly timeoutMs: number;
  }) => Promise<void>;
  readonly syncAnalytics?: (input: { readonly host: string; readonly paths: FleetPaths }) => void;
  readonly checkDictationGate?: () => DictationGateResult | Promise<DictationGateResult>;
}

export function deployMacAppToRemoteHost(options: DeployMacAppToRemoteHostOptions): Promise<void>;
