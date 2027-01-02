import type { DictationGateResult, DictationGateSignal } from "./dictation-gate.mjs";

export interface MacAppProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly startedAtRaw: string;
  readonly startedAtMs: number | null;
  readonly command: string;
}

export interface RestartNeedDecision {
  readonly needed: boolean;
  readonly reason:
    | "not-running"
    | "pending-swap"
    | "pending-swap-not-running"
    | "updated-bundle"
    | "stale-process"
    | "already-current"
    | "unknown-bundle-mtime";
  readonly pids: ReadonlyArray<number>;
}

export interface AutoResumeReadiness {
  readonly enabled: boolean;
  readonly parseOk: boolean;
  readonly settingsPath: string | null;
  readonly disabledProjectIds: ReadonlyArray<string>;
  readonly reason: string;
}

export interface RestartReceipt {
  readonly status: "skipped" | "swapped" | "restarted" | "deferred-busy" | "failed";
  readonly reason: string;
  readonly dictationGate?: DictationGateResult;
  readonly installedAppPath: string;
  readonly stagedAppPath?: string | null;
  readonly swapped?: boolean;
  readonly swapError?: string;
  readonly oldPids: ReadonlyArray<number>;
  readonly newPid: number | null;
  readonly autoResume: AutoResumeReadiness;
  readonly preWorkingCount?: number | null;
  readonly postWorkingCount?: number | null;
  readonly postSummary?: string | null;
  readonly controlSocketReady?: boolean;
  readonly completedAt: string;
}

export interface RecoverPendingM5SwapResult {
  readonly status:
    | "not-pending"
    | "deferred-helper-alive"
    | "deferred-busy"
    | "missing-staged-artifact"
    | "scheduled-detached"
    | "skipped"
    | "swapped"
    | "restarted"
    | "failed";
  readonly reason?: string;
  readonly signal?: DictationGateSignal | null;
  readonly phase?: string | null;
  readonly helperPid?: number | null;
  readonly logPath?: string;
  readonly stagedAppPath?: string | null;
}

export function sanitizeMacLaunchEnv(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
): Record<string, string>;

export function parseMacAppProcesses(
  psOutput: string,
  installedAppPath: string,
  productName: string,
): Array<MacAppProcess>;

export function parseParentPidTable(psOutput: string): Map<number, number>;

export function isAncestorOfPid(
  targetPids: ReadonlyArray<number>,
  currentPid: number,
  ppidTable: ReadonlyMap<number, number>,
): boolean;

export function evaluateRestartNeed(input: {
  readonly runningProcesses: ReadonlyArray<MacAppProcess>;
  readonly bundleMtimeMs: number | null;
  readonly force?: boolean;
  readonly hasPendingSwap?: boolean;
}): RestartNeedDecision;

export function readAutoResumeReadiness(stateDir: string): AutoResumeReadiness;

export class MacProcessScanError extends Error {
  constructor(message: string, options?: ErrorOptions);
}

export class MacBundleContinuityError extends Error {
  constructor(message: string, options?: ErrorOptions);
}

export interface AsarPackageMetadata {
  readonly name: string | null;
  readonly version: string | null;
  readonly t3codeCommitHash: string | null;
}

export interface CodesignInfo {
  readonly identifier: string | null;
  readonly teamId: string | null;
  readonly authorities: ReadonlyArray<string>;
  readonly isAdhoc: boolean;
}

export interface MacBundleHelperIdentity extends CodesignInfo {
  readonly name: string;
}

export interface MacBundleIdentity extends CodesignInfo {
  readonly bundlePath: string;
  readonly bundleId: string | null;
  readonly bundleName: string | null;
  readonly displayName: string | null;
  readonly executableName: string | null;
  readonly usageDescriptionKeys: ReadonlyArray<string>;
  readonly asarPackageName: string | null;
  readonly asarCommitHash: string | null;
  readonly designatedRequirement: string | null;
  readonly helpers: ReadonlyArray<MacBundleHelperIdentity>;
}

export interface MacBundleContinuityResult {
  readonly checked: boolean;
  readonly reason: "no-installed-bundle" | "matched";
  readonly installed: MacBundleIdentity | null;
  readonly staged: MacBundleIdentity | null;
}

export function readAsarPackageJson(asarPath: string): AsarPackageMetadata | null;

export function parseCodesignInfo(output: string): CodesignInfo;

export function parseDesignatedRequirement(output: string): string | null;

export function readMacBundleIdentity(
  bundlePath: string,
  options?: Pick<ProcessScanOptions, "spawnSync">,
): MacBundleIdentity;

export function assertMacBundleContinuity(input: {
  readonly installedAppPath: string;
  readonly stagedAppPath: string;
  readonly deps?: {
    readonly existsSync?: (targetPath: string) => boolean;
    readonly readBundleIdentity?: (bundlePath: string) => MacBundleIdentity;
    readonly verifyRequirement?: (bundlePath: string, requirement: string) => void;
    readonly spawnSync?: ProcessScanOptions["spawnSync"];
  };
}): MacBundleContinuityResult;

export interface ProcessScanOptions {
  readonly spawnSync?: (
    command: string,
    args: ReadonlyArray<string>,
    options?: Record<string, unknown>,
  ) => {
    readonly error?: Error;
    readonly status: number | null;
    readonly stdout?: string | null;
    readonly stderr?: string | null;
  };
  readonly selfPid?: number | null;
  readonly psBin?: string;
}

export function resolveInstalledBundleMtimeMs(installedAppPath: string): number | null;

export function parseBundlePids(psOutput: string, installedAppPath: string): Array<number>;

export function listBundlePids(
  installedAppPath: string,
  options?: ProcessScanOptions,
): Array<number>;

export function assertNoBundlePids(
  installedAppPath: string,
  options?: ProcessScanOptions & {
    readonly listBundlePids?: (appPath: string) => ReadonlyArray<number>;
  },
): void;

export function listRunningMacAppProcesses(
  installedAppPath: string,
  productName: string,
  options?: ProcessScanOptions,
): Array<MacAppProcess>;

export function isRunningInsideMacApp(
  runningProcesses: ReadonlyArray<MacAppProcess>,
  currentPid?: number,
  options?: ProcessScanOptions,
): boolean;

export function cleanupBundlePath(
  targetPath: string,
  deps?: {
    readonly existsSync?: (targetPath: string) => boolean;
    readonly rmSync?: (targetPath: string, options?: Record<string, unknown>) => void;
    readonly spawnSync?: ProcessScanOptions["spawnSync"];
  },
): void;

export function swapStagedMacAppIntoApplications(options: {
  readonly stagedAppPath: string;
  readonly installedAppPath: string;
  readonly preserveSource?: boolean;
  readonly skipCodesignVerify?: boolean;
  readonly skipLaunchServices?: boolean;
  readonly log?: (message: string) => void;
  readonly deps?: {
    readonly copyBundle?: (src: string, dest: string) => void;
    readonly verifySignature?: (bundlePath: string) => void;
    readonly verifyContinuity?: (input: {
      readonly installedAppPath: string;
      readonly stagedAppPath: string;
    }) => void;
    readonly listBundlePids?: (appPath: string) => ReadonlyArray<number>;
  };
}): {
  readonly swapped: boolean;
  readonly stagedAppPath: string;
  readonly installedAppPath: string;
  readonly hadExisting: boolean;
};

export function recordM5InstalledInFleetState(
  fleetStatePath: string,
  options?: {
    readonly buildId?: string | null;
    readonly detail?: string;
    readonly now?: () => number;
  },
): boolean;

export function restartInstalledMacApp(options: {
  readonly installedAppPath: string;
  readonly stagedAppPath?: string | null;
  readonly fleetStatePath?: string | null;
  readonly buildId?: string | null;
  readonly productName: string;
  readonly stateDir?: string;
  readonly force?: boolean;
  readonly forceWhileDictating?: boolean;
  readonly delayMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly stallQuitWaitMs?: number;
  readonly bundleDrainTimeoutMs?: number;
  readonly launchTimeoutMs?: number;
  readonly readyTimeoutMs?: number;
  readonly resumeObserveTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly skipCodesignVerify?: boolean;
  readonly skipLaunchServices?: boolean;
  readonly statusPath?: string | null;
  readonly log?: (message: string) => void;
  readonly deps?: {
    readonly listProcesses?: () => ReadonlyArray<MacAppProcess>;
    readonly listBundlePids?: () => ReadonlyArray<number>;
    readonly resolveBundleMtime?: () => number | null;
    readonly readAutoResume?: () => AutoResumeReadiness;
    readonly isPidAlive?: (pid: number) => boolean;
    readonly sendSignal?: (pid: number, signal: string) => void;
    readonly launchApp?: () => void;
    readonly swapStagedApp?: (input: {
      readonly stagedAppPath: string;
      readonly installedAppPath: string;
    }) => void;
    readonly recordFleetState?: (input: {
      readonly buildId: string | null;
      readonly detail: string;
    }) => void;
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
      readonly summary?: string;
      readonly data?: {
        readonly counts?: { readonly working?: number };
        readonly activeThread?: { readonly threadId?: string; readonly title?: string } | null;
        readonly dictationActive?: boolean;
        readonly dictation?: { readonly active?: boolean; readonly phase?: string };
      };
    }>;
    readonly checkDictationGate?: () => DictationGateResult | Promise<DictationGateResult>;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly now?: () => number;
  };
}): Promise<RestartReceipt>;

export function recoverPendingM5Swap(options: {
  readonly fleetStatePath: string;
  readonly installedAppPath: string;
  readonly productName: string;
  readonly stateDir?: string;
  readonly forceWhileDictating?: boolean;
  readonly delayMs?: number;
  readonly skipCodesignVerify?: boolean;
  readonly skipLaunchServices?: boolean;
  readonly log?: (message: string) => void;
  readonly deps?: {
    readonly listProcesses?: () => ReadonlyArray<MacAppProcess>;
    readonly isRunningInsideMacApp?: (runningProcesses: ReadonlyArray<MacAppProcess>) => boolean;
    readonly isPidAlive?: (pid: number) => boolean;
    readonly sendSignal?: (pid: number, signal: string) => void;
    readonly launchApp?: () => void;
    readonly scheduleDetached?: typeof scheduleDetachedMacAppRestart;
    readonly checkDictationGate?: () => DictationGateResult | Promise<DictationGateResult>;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly now?: () => number;
  };
}): Promise<RecoverPendingM5SwapResult>;

export function scheduleDetachedMacAppRestart(options: {
  readonly installedAppPath: string;
  readonly stagedAppPath?: string | null;
  readonly fleetStatePath?: string | null;
  readonly buildId?: string | null;
  readonly productName: string;
  readonly stateDir?: string;
  readonly force?: boolean;
  readonly forceWhileDictating?: boolean;
  readonly delayMs?: number;
  readonly logPath?: string;
  readonly deps?: {
    readonly spawn?: (
      command: string,
      args: ReadonlyArray<string>,
      options: {
        readonly detached: boolean;
        readonly stdio: ReadonlyArray<"ignore" | number>;
        readonly env: Record<string, string | undefined>;
      },
    ) => { readonly pid?: number; unref: () => void };
  };
}): { readonly pid: number | null; readonly logPath: string };

export function buildRemoteMacInstallAndRestartScript(options: {
  readonly productName: string;
  readonly defaultHomeDirName?: string;
  readonly restart?: boolean;
  readonly phase?: "all" | "stage" | "swap" | "discard";
  readonly stageToken?: string | null;
}): string;
