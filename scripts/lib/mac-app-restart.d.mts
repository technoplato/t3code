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
  readonly status: "skipped" | "restarted" | "failed";
  readonly reason: string;
  readonly installedAppPath: string;
  readonly oldPids: ReadonlyArray<number>;
  readonly newPid: number | null;
  readonly autoResume: AutoResumeReadiness;
  readonly preWorkingCount?: number | null;
  readonly postWorkingCount?: number | null;
  readonly postSummary?: string | null;
  readonly controlSocketReady?: boolean;
  readonly completedAt: string;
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
}): RestartNeedDecision;

export function readAutoResumeReadiness(stateDir: string): AutoResumeReadiness;

export function resolveInstalledBundleMtimeMs(installedAppPath: string): number | null;

export function listRunningMacAppProcesses(
  installedAppPath: string,
  productName: string,
): Array<MacAppProcess>;

export function isRunningInsideMacApp(
  runningProcesses: ReadonlyArray<MacAppProcess>,
  currentPid?: number,
): boolean;

export function restartInstalledMacApp(options: {
  readonly installedAppPath: string;
  readonly productName: string;
  readonly stateDir?: string;
  readonly force?: boolean;
  readonly delayMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly stallQuitWaitMs?: number;
  readonly launchTimeoutMs?: number;
  readonly readyTimeoutMs?: number;
  readonly resumeObserveTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly statusPath?: string | null;
  readonly log?: (message: string) => void;
  readonly deps?: {
    readonly listProcesses?: () => ReadonlyArray<MacAppProcess>;
    readonly resolveBundleMtime?: () => number | null;
    readonly readAutoResume?: () => AutoResumeReadiness;
    readonly isPidAlive?: (pid: number) => boolean;
    readonly sendSignal?: (pid: number, signal: string) => void;
    readonly launchApp?: () => void;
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
      };
    }>;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly now?: () => number;
  };
}): Promise<RestartReceipt>;

export function scheduleDetachedMacAppRestart(options: {
  readonly installedAppPath: string;
  readonly productName: string;
  readonly stateDir?: string;
  readonly force?: boolean;
  readonly delayMs?: number;
  readonly logPath?: string;
}): { readonly pid: number | null; readonly logPath: string };

export function buildRemoteMacInstallAndRestartScript(options: {
  readonly productName: string;
  readonly defaultHomeDirName?: string;
  readonly restart?: boolean;
}): string;
