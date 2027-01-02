export interface AppleProfileSpec {
  readonly role: "app" | "sharing" | "widgets";
  readonly targetName: string;
  readonly bundleId: string;
  readonly ascBundleId: string;
  readonly namePrefix: string;
}

export interface AppleSigningConfig {
  readonly teamId: string;
  readonly bundleId: string;
  readonly macBundleId: string;
  readonly macProductName: string;
  readonly ascCertId: string;
  readonly ascKeyId: string;
  readonly profiles: ReadonlyArray<AppleProfileSpec>;
}

export interface FleetDevice {
  readonly id: "m5" | "oldmini" | "laptop" | "work-macbook" | "iphone" | "ipad" | "vision-pro";
  readonly label: string;
  readonly role: "macos-local" | "macos-remote" | "ios" | "ipad" | "visionos";
  readonly platform: "macos" | "ios" | "visionos";
  readonly bundleId: string;
  readonly artifactSlot: string;
  readonly productName?: string;
  readonly sshHosts?: ReadonlyArray<string>;
  readonly udid?: string;
  readonly ascDeviceId?: string;
}

export interface FleetPaths {
  readonly customHome: string;
  readonly stateDir: string;
  readonly installedDevicesPath: string;
  readonly fleetDir: string;
  readonly statePath: string;
  readonly latestDir: string;
  readonly locksDir: string;
  readonly buildNumberPath: string;
  readonly watchLogDir: string;
  readonly watchLogPath: string;
  readonly watchJournalPath: string;
  readonly launchAgentLabel: string;
  readonly launchAgentPath: string;
  readonly profileDirs: ReadonlyArray<string>;
}

export interface DevicectlDeviceInfo {
  readonly identifier: string;
  readonly udid: string;
  readonly name: string;
  readonly platform: string;
  readonly deviceType: string;
  readonly reality: string;
  readonly pairingState: string;
  readonly tunnelState: string;
  readonly bootState: string;
  readonly developerModeStatus: string;
  readonly transportType: string;
  readonly lastConnectionDate: string | null;
  readonly reachable: boolean;
}

export interface DevicectlAppInfo {
  readonly bundleIdentifier: string;
  readonly name: string;
  readonly version: string;
  readonly bundleVersion: string;
  readonly url: string | null;
}

export interface ProfileCoverageResult {
  readonly ok: boolean;
  readonly reason: string;
  readonly missingUdids?: ReadonlyArray<string>;
  readonly uuid?: string;
  readonly name?: string;
  readonly expiresAtIso?: string;
}

export interface FleetSyncPlan {
  readonly desiredBuildId: string | null;
  readonly pendingIds: ReadonlyArray<string>;
  readonly upToDateIds: ReadonlyArray<string>;
  readonly needsWork: boolean;
}

export const APPLE_SIGNING_CONFIG: AppleSigningConfig;

export function createFleetDevices(
  env?: Readonly<Record<string, string | undefined>>,
): Array<FleetDevice>;

export function resolveFleetPaths(homeDir?: string): FleetPaths;

export function selectFleetTargets(
  devices: ReadonlyArray<FleetDevice>,
  onlyArg?: string,
): Array<FleetDevice>;

export function parseDevicectlDevicesJson(raw: string | unknown): Map<string, DevicectlDeviceInfo>;

export function parseDevicectlAppsJson(
  raw: string | unknown,
  bundleId: string,
): DevicectlAppInfo | null;

export function parseProvisioningProfilePlistXml(xml: string): Record<string, unknown> | null;

export function isProfileCoveringDevices(
  profile: Record<string, unknown> | null | undefined,
  options: {
    readonly teamId: string;
    readonly appId: string;
    readonly requiredUdids: ReadonlyArray<string>;
    readonly nowMs?: number;
    readonly minValidityDays?: number;
  },
): ProfileCoverageResult;

export function patchPbxprojSigningProfiles(
  pbxprojText: string,
  profileNameByBundleId: Readonly<Record<string, string>>,
  options: { readonly teamId: string },
): { readonly text: string; readonly updatedBlocks: number };

export function reconcileEntitlementsAppGroups(
  entitlementsXml: string,
  allowedGroups?: ReadonlyArray<string>,
): {
  readonly text: string;
  readonly changed: boolean;
  readonly removed: ReadonlyArray<string>;
};

export function stampPlistBundleVersion(
  plistXml: string,
  buildNumber: string | number,
): { readonly text: string; readonly changed: boolean };

export function isPendingFleetStatus(status: string | null | undefined): boolean;

export function withoutBusyFields(
  record: Readonly<Record<string, unknown>> | null | undefined,
): Record<string, unknown>;

export function withoutPendingFields(
  record: Readonly<Record<string, unknown>> | null | undefined,
): Record<string, unknown>;

export function isSameBusyDeferral(
  previous: Readonly<Record<string, unknown>> | null | undefined,
  next: Readonly<Record<string, unknown>> | null | undefined,
): boolean;

export function resolveDeployExit(
  rows: ReadonlyArray<{ readonly id: string; readonly status: string }>,
  options?: { readonly allowPending?: boolean },
): { readonly exitCode: 0 | 1 | 2; readonly hint: string | null };

export function evaluateFleetSyncPlan(
  state: {
    readonly desiredBuildId?: string | null;
    readonly artifacts?: Readonly<
      Record<
        string,
        {
          readonly path?: string;
          readonly buildId?: string;
        }
      >
    >;
    readonly devices?: Readonly<
      Record<
        string,
        {
          readonly status?: string;
          readonly installedBuildId?: string | null;
          readonly pendingBuildId?: string | null;
          readonly stagedAppPath?: string | null;
          readonly restartHelperPid?: number | null;
        }
      >
    >;
  } | null,
  targetIds: ReadonlyArray<string>,
): FleetSyncPlan;

export function buildFleetWatchLaunchAgentPlist(options: {
  readonly label?: string;
  readonly nodePath: string;
  readonly scriptPath: string;
  readonly repoRoot: string;
  readonly logPath: string;
  readonly startIntervalSeconds?: number;
  readonly homeDir?: string;
}): string;

export interface InstalledDeviceManifestEntry {
  readonly id: string;
  readonly label: string;
  readonly platform: "macos" | "ios" | "ipados" | "visionos";
  readonly role: FleetDevice["role"];
  readonly bundleId?: string;
  readonly productName?: string;
  readonly udid?: string;
  readonly sshHosts?: ReadonlyArray<string>;
  readonly hostnames?: ReadonlyArray<string>;
  readonly installed: true;
  readonly installedBuildId: string | null;
  readonly installedAt: string | null;
  readonly aliases: ReadonlyArray<string>;
}

export interface InstalledDevicesManifest {
  readonly version: 1;
  readonly updatedAt: string;
  readonly devices: ReadonlyArray<InstalledDeviceManifestEntry>;
}

export function buildInstalledDevicesManifest(
  devices: ReadonlyArray<FleetDevice>,
  state: {
    readonly devices?: Readonly<
      Record<
        string,
        {
          readonly status?: string;
          readonly installedBuildId?: string | null;
          readonly hostname?: string | null;
          readonly target?: string | null;
          readonly updatedAt?: string | null;
          readonly detail?: string | null;
        }
      >
    >;
  } | null,
  options?: {
    readonly localHostName?: string;
    readonly nowIso?: string;
  },
): InstalledDevicesManifest;

export function formatFleetSummaryTable(
  rows: ReadonlyArray<{
    readonly id?: string;
    readonly label?: string;
    readonly target?: string;
    readonly status?: string;
    readonly build?: string | number | null;
    readonly detail?: string;
  }>,
): string;
