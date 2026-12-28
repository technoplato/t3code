// oxlint-disable effecttsgo/node-builtin-import -- Reads local installed-devices manifest and inspects host OS identity beside stateDir.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type {
  ClientActivityIdentity,
  ClientActivityReportInput,
  ClientKind,
} from "@t3tools/contracts/background";
import type { AuthSessionId, RpcClientId } from "@t3tools/contracts/baseSchemas";
import {
  InstalledDevicesManifest,
  type InstalledDeviceRecord,
  type RemoteOpenDevice,
  type RemoteOpenDevicePlatform,
  RemoteOpenError,
  type RemoteOpenThreadEvent,
  type RemoteOpenThreadInput,
  type RemoteOpenThreadResult,
} from "@t3tools/contracts/remoteOpen";
import type { DirectPushDeviceSummary } from "@t3tools/contracts/directPush";
import { threadLinkHref } from "@t3tools/shared/threadLinks";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { resolveLeaseTtlMs } from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DirectPushService from "../push/DirectPushService.ts";

export const INSTALLED_DEVICES_FILE_NAME = "installed-devices.json";

const DEFAULT_APPLE_BUNDLE_ID = "xyz.pisspoursoftware.harness.t3";
const DEFAULT_MAC_BUNDLE_ID = "com.technoplato.t3code";
const DEFAULT_MAC_PRODUCT_NAME = "T3 Code (Custom)";
const SIMULATOR_NAME_PATTERN = /\bsimulator\b/i;

const decodeInstalledDevicesManifest = Schema.decodeUnknownOption(InstalledDevicesManifest);

export interface TrackedConnectedClient {
  readonly sessionId: AuthSessionId;
  readonly rpcClientId: RpcClientId;
  readonly clientId: string;
  readonly clientKind: ClientKind;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly appState: ClientActivityReportInput["appState"];
  readonly identity?: ClientActivityIdentity | undefined;
  readonly updatedAtMs: number;
  readonly expiresAtMs: number;
}

interface FleetFallbackTemplate {
  readonly id: string;
  readonly label: string;
  readonly platform: RemoteOpenDevicePlatform;
  readonly role: InstalledDeviceRecord["role"];
  readonly bundleId: string;
  readonly productName?: string;
  readonly sshHosts?: ReadonlyArray<string>;
  readonly udid?: string;
  readonly aliases: ReadonlyArray<string>;
}

const FLEET_FALLBACK_TEMPLATES: ReadonlyArray<FleetFallbackTemplate> = [
  {
    id: "m5",
    label: "M5 Mac mini",
    platform: "macos",
    role: "macos-local",
    bundleId: DEFAULT_MAC_BUNDLE_ID,
    productName: DEFAULT_MAC_PRODUCT_NAME,
    aliases: ["m5", "mac mini", "this m5", "m5 mac mini", "mac"],
  },
  {
    id: "oldmini",
    label: "Old Mac mini",
    platform: "macos",
    role: "macos-remote",
    bundleId: DEFAULT_MAC_BUNDLE_ID,
    productName: DEFAULT_MAC_PRODUCT_NAME,
    sshHosts: ["oldmini", "mini-ocr"],
    aliases: ["oldmini", "old mac mini", "mac mini", "mini", "mini-ocr", "mac"],
  },
  {
    id: "laptop",
    label: "MacBook Pro",
    platform: "macos",
    role: "macos-remote",
    bundleId: DEFAULT_MAC_BUNDLE_ID,
    productName: DEFAULT_MAC_PRODUCT_NAME,
    sshHosts: ["laptop-self", "laptop"],
    aliases: ["macbook", "macbook pro", "laptop", "personal macbook", "mac"],
  },
  {
    id: "work-macbook",
    label: "Work MacBook",
    platform: "macos",
    role: "macos-remote",
    bundleId: DEFAULT_MAC_BUNDLE_ID,
    productName: DEFAULT_MAC_PRODUCT_NAME,
    sshHosts: ["work", "work-tunnel"],
    aliases: ["work", "work macbook", "work laptop", "macbook"],
  },
  {
    id: "iphone",
    label: "iPhone",
    platform: "ios",
    role: "ios",
    bundleId: DEFAULT_APPLE_BUNDLE_ID,
    udid: "00008150-001915CC0178401C",
    aliases: ["iphone", "phone", "ios"],
  },
  {
    id: "ipad",
    label: "iPad",
    platform: "ipados",
    role: "ipad",
    bundleId: DEFAULT_APPLE_BUNDLE_ID,
    udid: "00008103-001944E83E60801E",
    aliases: ["ipad", "tablet", "ipados"],
  },
  {
    id: "vision-pro",
    label: "Apple Vision Pro",
    platform: "visionos",
    role: "visionos",
    bundleId: DEFAULT_APPLE_BUNDLE_ID,
    udid: "00008142-0009684021F1401C",
    aliases: ["vision pro", "apple vision pro", "avp", "visionos"],
  },
];

const DEVICE_ORDER = new Map(
  ["iphone", "ipad", "laptop", "m5", "oldmini", "vision-pro", "work-macbook"].map((id, idx) => [
    id,
    idx,
  ]),
);

function normalizeHostToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\.local\.?$/i, "")
    .replace(/\.ts\.net$/i, "");
}

function normalizeLookupToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function isSimulatorClient(client: TrackedConnectedClient): boolean {
  const name = client.identity?.deviceName ?? "";
  const model = client.identity?.deviceModel ?? "";
  return SIMULATOR_NAME_PATTERN.test(name) || SIMULATOR_NAME_PATTERN.test(model);
}

function extractMobilePushDeviceId(clientId: string): string | null {
  if (!clientId.startsWith("mobile-")) return null;
  const raw = clientId.slice("mobile-".length).trim();
  return raw.length > 0 ? raw : null;
}

function extractDeployedHostnameFromDetail(detail: unknown): string | null {
  if (typeof detail !== "string") return null;
  const match = detail.match(/deployed to\s+([^\s&]+)/i);
  return match?.[1]?.trim() ?? null;
}

/**
 * Loads installed devices reported by `install-fleet.mjs` in `<stateDir>/installed-devices.json`,
 * falling back to `<stateDir>/../fleet/state.json` when the manifest has not been written yet.
 */
export function loadInstalledDevicesFromDisk(
  stateDir: string,
  localHostName: string,
): ReadonlyArray<InstalledDeviceRecord> {
  const manifestPath = NodePath.join(stateDir, INSTALLED_DEVICES_FILE_NAME);
  if (NodeFS.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8")) as unknown;
      const decoded = decodeInstalledDevicesManifest(parsed);
      if (Option.isSome(decoded)) {
        return decoded.value.devices.filter((device) => device.installed);
      }
    } catch {
      // Fall through to fleet/state.json fallback.
    }
  }

  const fleetStatePath = NodePath.join(NodePath.dirname(stateDir), "fleet", "state.json");
  if (!NodeFS.existsSync(fleetStatePath)) return [];
  try {
    const raw = JSON.parse(NodeFS.readFileSync(fleetStatePath, "utf8")) as {
      readonly devices?: Record<
        string,
        {
          readonly status?: unknown;
          readonly installedBuildId?: unknown;
          readonly target?: unknown;
          readonly updatedAt?: unknown;
          readonly detail?: unknown;
        }
      >;
    };
    const stateDevices = raw.devices ?? {};
    const result: InstalledDeviceRecord[] = [];
    for (const template of FLEET_FALLBACK_TEMPLATES) {
      const record = stateDevices[template.id];
      if (!record) continue;
      const installedBuildId =
        typeof record.installedBuildId === "string" && record.installedBuildId.trim().length > 0
          ? record.installedBuildId.trim()
          : null;
      const isInstalled =
        record.status === "installed" ||
        record.status === "pending-swap" ||
        installedBuildId !== null;
      if (!isInstalled) continue;
      const deployedHost = extractDeployedHostnameFromDetail(record.detail);
      const targetHost =
        typeof record.target === "string" && record.target.trim().length > 0
          ? record.target.trim()
          : null;
      const hostnames = [
        ...(template.role === "macos-local" ? [localHostName] : []),
        ...(deployedHost ? [deployedHost] : []),
        ...(targetHost ? [targetHost] : []),
        ...(template.sshHosts ?? []),
      ].filter((value, idx, arr) => value.length > 0 && arr.indexOf(value) === idx);
      const installedAt =
        typeof record.updatedAt === "string" && !Number.isNaN(Date.parse(record.updatedAt))
          ? record.updatedAt
          : null;
      result.push({
        id: template.id,
        label: template.label,
        platform: template.platform,
        role: template.role,
        bundleId: template.bundleId,
        ...(template.productName ? { productName: template.productName } : {}),
        ...(template.udid ? { udid: template.udid } : {}),
        ...(template.sshHosts ? { sshHosts: [...template.sshHosts] } : {}),
        ...(hostnames.length > 0 ? { hostnames } : {}),
        installed: true,
        installedBuildId,
        installedAt,
        aliases: [...template.aliases],
      });
    }
    return result;
  } catch {
    return [];
  }
}

function isUsableDirectPushDevice(device: DirectPushDeviceSummary): boolean {
  if (!device.notificationsEnabled) return false;
  if (device.lastError?.startsWith("410:")) return false;
  return true;
}

function inferClientPlatform(
  client: TrackedConnectedClient,
  pushById: ReadonlyMap<string, DirectPushDeviceSummary>,
): RemoteOpenDevicePlatform {
  const pushId = extractMobilePushDeviceId(client.clientId);
  const pushEntry = pushId ? pushById.get(pushId) : undefined;
  if (pushEntry) return pushEntry.platform;

  const os = (client.identity?.os ?? "").trim().toLowerCase();
  const formFactor = (client.identity?.formFactor ?? "").trim().toLowerCase();
  const name = (client.identity?.deviceName ?? "").trim().toLowerCase();
  if (os.includes("vision") || name.includes("vision")) return "visionos";
  if (os.includes("ipados") || formFactor === "tablet" || name.includes("ipad")) {
    return os.includes("android") ? "android" : "ipados";
  }
  if (os.includes("ios") || name.includes("iphone")) return "ios";
  if (os.includes("android")) return "android";
  if (os.includes("mac") || os.includes("darwin")) return "macos";
  if (os.includes("win")) return "windows";
  if (os.includes("linux")) return "linux";
  return client.clientKind === "web" ? "web" : "macos";
}

function matchesInstalledDevice(
  client: TrackedConnectedClient,
  installed: InstalledDeviceRecord,
  localHostName: string,
  pushById: ReadonlyMap<string, DirectPushDeviceSummary>,
): boolean {
  const clientPlatform = inferClientPlatform(client, pushById);

  if (installed.platform === "macos") {
    if (client.clientKind !== "desktop-renderer" && client.clientKind !== "web") return false;
    if (clientPlatform !== "macos" && clientPlatform !== "web") return false;

    const reportedName = client.identity?.deviceName?.trim();
    if (reportedName) {
      const normalizedReported = normalizeHostToken(reportedName);
      const hostCandidates = [
        ...(installed.hostnames ?? []),
        ...(installed.sshHosts ?? []),
        ...(installed.role === "macos-local" ? [localHostName] : []),
      ].map(normalizeHostToken);
      if (hostCandidates.includes(normalizedReported)) {
        return true;
      }
      if (normalizeLookupToken(reportedName) === normalizeLookupToken(installed.label)) {
        return true;
      }
    }

    if (installed.role === "macos-local" && client.identity?.connection === "local") {
      return true;
    }
    return false;
  }

  if (client.clientKind !== "mobile") return false;
  if (installed.platform === "ios" && clientPlatform === "ios") return true;
  if (installed.platform === "ipados" && clientPlatform === "ipados") return true;
  if (installed.platform === "visionos" && clientPlatform === "visionos") return true;
  return false;
}

function labelForAdHocClient(
  client: TrackedConnectedClient,
  platform: RemoteOpenDevicePlatform,
): string {
  const explicitName = client.identity?.deviceName?.trim();
  if (explicitName) return explicitName;
  const browser = client.identity?.browser?.trim();
  const os = client.identity?.os?.trim();
  if (client.clientKind === "web" && browser) {
    return os ? `${browser} on ${os}` : browser;
  }
  switch (platform) {
    case "ios":
      return "iPhone";
    case "ipados":
      return "iPad";
    case "visionos":
      return "Apple Vision Pro";
    case "android":
      return "Android device";
    case "macos":
      return "Mac";
    case "windows":
      return "Windows PC";
    case "linux":
      return "Linux";
    case "web":
      return "Web browser";
  }
}

export interface ResolvedRemoteOpenTarget {
  readonly device: RemoteOpenDevice;
  readonly installedRecord: InstalledDeviceRecord | null;
  readonly liveClients: ReadonlyArray<TrackedConnectedClient>;
  readonly directPushDeviceId: string | null;
}

/**
 * Merges installed fleet devices, live connected WebSocket clients, and Direct APNs devices
 * into one deduplicated, simulator-free list of paired devices.
 */
export function resolveRemoteOpenTargets(input: {
  readonly installedDevices: ReadonlyArray<InstalledDeviceRecord>;
  readonly connectedClients: ReadonlyArray<TrackedConnectedClient>;
  readonly directPushDevices: ReadonlyArray<DirectPushDeviceSummary>;
  readonly localHostName: string;
}): ReadonlyArray<ResolvedRemoteOpenTarget> {
  const nonSimClients = input.connectedClients.filter((client) => !isSimulatorClient(client));
  const usablePushDevices = input.directPushDevices.filter(isUsableDirectPushDevice);
  const pushById = new Map(usablePushDevices.map((d) => [d.deviceId, d]));
  const matchedClientIds = new Set<string>();
  const resolved: ResolvedRemoteOpenTarget[] = [];

  for (const installed of input.installedDevices) {
    if (!installed.installed) continue;
    const liveClients = nonSimClients.filter((client) =>
      matchesInstalledDevice(client, installed, input.localHostName, pushById),
    );
    for (const client of liveClients) {
      matchedClientIds.add(client.clientId);
    }

    // Correlate Direct APNs device for iOS / iPadOS / visionOS fallback when locked or off Wi-Fi.
    let directPushDeviceId: string | null = null;
    if (
      installed.platform === "ios" ||
      installed.platform === "ipados" ||
      installed.platform === "visionos"
    ) {
      const matchedFromClient = liveClients
        .map((c) => extractMobilePushDeviceId(c.clientId))
        .find((id): id is string => id !== null && pushById.has(id));
      if (matchedFromClient) {
        directPushDeviceId = matchedFromClient;
      } else {
        const pushMatch = usablePushDevices
          .filter((d) => d.platform === installed.platform)
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        directPushDeviceId = pushMatch?.deviceId ?? null;
      }
    }

    const connectedClientIds = [...new Set(liveClients.map((c) => c.clientId))];
    const connected = connectedClientIds.length > 0;
    const hasOsLaunch =
      installed.role === "macos-local" ||
      (installed.role === "macos-remote" && (installed.sshHosts?.length ?? 0) > 0) ||
      Boolean(installed.udid && installed.bundleId);
    const status: RemoteOpenDevice["status"] = connected
      ? "connected"
      : hasOsLaunch
        ? "reachable"
        : directPushDeviceId !== null
          ? "push-ready"
          : "installed";

    const aliases = [
      ...new Set([
        installed.id,
        installed.label,
        ...(installed.aliases ?? []),
        ...(installed.hostnames ?? []),
      ]),
    ];

    resolved.push({
      device: {
        id: installed.id,
        label: installed.label,
        platform: installed.platform,
        connected,
        installed: true,
        status,
        installedBuildId: installed.installedBuildId,
        installedAt: installed.installedAt,
        connectedClientIds,
        aliases,
      },
      installedRecord: installed,
      liveClients,
      directPushDeviceId,
    });
  }

  // Include any live connected paired client not already covered by an installed fleet record.
  const unmatchedByClientId = new Map<string, TrackedConnectedClient>();
  for (const client of nonSimClients) {
    if (matchedClientIds.has(client.clientId)) continue;
    const existing = unmatchedByClientId.get(client.clientId);
    if (!existing || client.updatedAtMs > existing.updatedAtMs) {
      unmatchedByClientId.set(client.clientId, client);
    }
  }
  for (const client of unmatchedByClientId.values()) {
    const platform = inferClientPlatform(client, pushById);
    const label = labelForAdHocClient(client, platform);
    const pushId = extractMobilePushDeviceId(client.clientId);
    const directPushDeviceId = pushId && pushById.has(pushId) ? pushId : null;
    resolved.push({
      device: {
        id: `client:${client.clientId}`,
        label,
        platform,
        connected: true,
        installed: false,
        status: "connected",
        installedBuildId: null,
        installedAt: null,
        connectedClientIds: [client.clientId],
        aliases: [
          label,
          platform,
          ...(client.identity?.deviceName ? [client.identity.deviceName] : []),
          ...(client.identity?.browser ? [client.identity.browser] : []),
        ],
      },
      installedRecord: null,
      liveClients: [client],
      directPushDeviceId,
    });
  }

  resolved.sort((left, right) => {
    if (left.device.connected !== right.device.connected) {
      return left.device.connected ? -1 : 1;
    }
    const leftOrder = DEVICE_ORDER.get(left.device.id) ?? 100;
    const rightOrder = DEVICE_ORDER.get(right.device.id) ?? 100;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    return left.device.label.localeCompare(right.device.label);
  });

  return resolved;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function findMatchingTarget(
  targets: ReadonlyArray<ResolvedRemoteOpenTarget>,
  requestedDeviceId: string,
): ResolvedRemoteOpenTarget | undefined {
  const exact = targets.find((entry) => entry.device.id === requestedDeviceId);
  if (exact) return exact;
  const normalized = normalizeLookupToken(requestedDeviceId);
  return targets.find(
    (entry) =>
      normalizeLookupToken(entry.device.id) === normalized ||
      normalizeLookupToken(entry.device.label) === normalized ||
      entry.device.aliases.some((alias) => normalizeLookupToken(alias) === normalized),
  );
}

export class RemoteOpenService extends Context.Reference<{
  readonly reportClientActivity: (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
    input: ClientActivityReportInput,
  ) => Effect.Effect<void>;
  readonly removeRpcClient: (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
  ) => Effect.Effect<void>;
  readonly listDevices: Effect.Effect<ReadonlyArray<RemoteOpenDevice>>;
  readonly openThread: (
    input: RemoteOpenThreadInput,
  ) => Effect.Effect<RemoteOpenThreadResult, RemoteOpenError>;
  readonly streamEvents: Stream.Stream<RemoteOpenThreadEvent>;
}>("t3/remoteOpen/RemoteOpenService", {
  defaultValue: () => ({
    reportClientActivity: () => Effect.void,
    removeRpcClient: () => Effect.void,
    listDevices: Effect.succeed([]),
    openThread: (input) =>
      Effect.fail(
        new RemoteOpenError({
          deviceId: input.deviceId,
          reason: "device-not-found",
        }),
      ),
    streamEvents: Stream.empty,
  }),
}) {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const directPush = yield* DirectPushService.DirectPushService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;

  const clientsRef = yield* Ref.make(new Map<string, TrackedConnectedClient>());
  const eventsPubSub = yield* PubSub.unbounded<RemoteOpenThreadEvent>();

  const clientMapKey = (sessionId: AuthSessionId, rpcClientId: RpcClientId, clientId: string) =>
    JSON.stringify([sessionId, rpcClientId, clientId]);

  const reportClientActivity = Effect.fn("RemoteOpenService.reportClientActivity")(function* (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
    input: ClientActivityReportInput,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const ttlMs = resolveLeaseTtlMs(input.ttlMs);
    const key = clientMapKey(sessionId, rpcClientId, input.clientId);
    yield* Ref.update(clientsRef, (current) => {
      const next = new Map<string, TrackedConnectedClient>();
      for (const [entryKey, entry] of current) {
        if (entry.expiresAtMs > nowMs) {
          next.set(entryKey, entry);
        }
      }
      const existing = next.get(key);
      next.set(key, {
        sessionId,
        rpcClientId,
        clientId: input.clientId,
        clientKind: input.clientKind,
        visible: input.visible,
        focused: input.focused,
        appState: input.appState,
        // Preserve previously reported identity when a follow-up heartbeat omits it.
        identity: input.identity ?? existing?.identity,
        updatedAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
      });
      return next;
    });
  });

  const removeRpcClient = (sessionId: AuthSessionId, rpcClientId: RpcClientId) =>
    Ref.update(clientsRef, (current) => {
      const next = new Map(current);
      for (const [key, entry] of next) {
        if (entry.sessionId === sessionId && entry.rpcClientId === rpcClientId) {
          next.delete(key);
        }
      }
      return next;
    });

  const loadResolvedTargets = Effect.fn("RemoteOpenService.loadResolvedTargets")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const rawClients = yield* Ref.get(clientsRef);
    const connectedClients: TrackedConnectedClient[] = [];
    for (const entry of rawClients.values()) {
      if (entry.expiresAtMs > nowMs) {
        connectedClients.push(entry);
      }
    }
    const localHostName = NodeOS.hostname();
    const installedDevices = loadInstalledDevicesFromDisk(config.stateDir, localHostName);
    const directPushStatus = yield* directPush.getStatus.pipe(Effect.orElseSucceed(() => null));
    return resolveRemoteOpenTargets({
      installedDevices,
      connectedClients,
      directPushDevices: directPushStatus?.devices ?? [],
      localHostName,
    });
  });

  const listDevices = Effect.map(loadResolvedTargets(), (targets) =>
    targets.map((target) => target.device),
  );

  const launchOnInstalledMac = Effect.fn("RemoteOpenService.launchOnInstalledMac")(function* (
    record: InstalledDeviceRecord,
    threadUri: string,
  ) {
    if (record.role === "macos-local") {
      const result = yield* processRunner
        .run({
          command: "/usr/bin/open",
          args: [threadUri],
          timeout: "8 seconds",
          timeoutBehavior: "timedOutResult",
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (result !== null && result.code === 0) {
        return { transport: "local-open" as const, detail: `Opened on ${record.label}` };
      }
      return null;
    }

    if (record.role === "macos-remote" && record.sshHosts && record.sshHosts.length > 0) {
      for (const sshHost of record.sshHosts) {
        const result = yield* processRunner
          .run({
            command: "ssh",
            args: [
              "-o",
              "BatchMode=yes",
              "-o",
              "ConnectTimeout=4",
              "-o",
              "StrictHostKeyChecking=accept-new",
              sshHost,
              `open ${shellQuote(threadUri)}`,
            ],
            timeout: "10 seconds",
            timeoutBehavior: "timedOutResult",
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (result !== null && result.code === 0) {
          return {
            transport: "ssh" as const,
            detail: `Opened on ${record.label} via SSH (${sshHost})`,
          };
        }
      }
    }

    return null;
  });

  const launchOnPhysicalAppleDevice = Effect.fn("RemoteOpenService.launchOnPhysicalAppleDevice")(
    function* (record: InstalledDeviceRecord, threadUri: string) {
      if (!record.udid || !record.bundleId) return null;
      const result = yield* processRunner
        .run({
          command: "xcrun",
          args: [
            "devicectl",
            "device",
            "process",
            "launch",
            "--device",
            record.udid,
            "--activate",
            "--payload-url",
            threadUri,
            record.bundleId,
          ],
          timeout: "12 seconds",
          timeoutBehavior: "timedOutResult",
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (result !== null && result.code === 0) {
        return {
          transport: "devicectl" as const,
          detail: `Opened on ${record.label} via devicectl`,
        };
      }
      return null;
    },
  );

  const openThread = Effect.fn("RemoteOpenService.openThread")(function* (
    input: RemoteOpenThreadInput,
  ): Effect.fn.Return<RemoteOpenThreadResult, RemoteOpenError> {
    const targets = yield* loadResolvedTargets();
    const target = findMatchingTarget(targets, input.deviceId);
    if (!target) {
      return yield* new RemoteOpenError({
        deviceId: input.deviceId,
        reason: "device-not-found",
      });
    }

    const environmentId = input.environmentId ?? (yield* serverEnvironment.getEnvironmentId);
    const threadUri = threadLinkHref({ environmentId, threadId: input.threadId });
    const now = yield* DateTime.now;

    // Step 1: Publish a live WebSocket open event whenever the device has an active client.
    let sentOverWebSocket = false;
    if (target.device.connectedClientIds.length > 0) {
      yield* PubSub.publish(eventsPubSub, {
        id: NodeCrypto.randomUUID(),
        targetDeviceId: target.device.id,
        targetClientIds: [...target.device.connectedClientIds],
        environmentId,
        threadId: input.threadId,
        threadUri,
        requestedAt: DateTime.formatIso(now),
      });
      sentOverWebSocket = true;
    }

    const isMobilePlatform =
      target.device.platform === "ios" ||
      target.device.platform === "ipados" ||
      target.device.platform === "visionos";
    const hasForegroundMobileClient = target.liveClients.some(
      (client) => client.visible && client.appState === "active",
    );
    const hasFocusedDesktopClient = target.liveClients.some(
      (client) => client.focused || client.visible,
    );

    if (sentOverWebSocket) {
      if (isMobilePlatform && hasForegroundMobileClient) {
        return {
          ok: true,
          deviceId: target.device.id,
          deviceLabel: target.device.label,
          transport: "websocket",
          detail: `Opened on ${target.device.label} via live connection`,
        };
      }
      if (!isMobilePlatform && (hasFocusedDesktopClient || target.installedRecord === null)) {
        return {
          ok: true,
          deviceId: target.device.id,
          deviceLabel: target.device.label,
          transport: "websocket",
          detail: `Opened on ${target.device.label} via live connection`,
        };
      }
    }

    // Step 2: OS-native launch / focus on installed paired devices (local open, SSH, or devicectl).
    if (target.installedRecord !== null) {
      const macOutcome = yield* launchOnInstalledMac(target.installedRecord, threadUri);
      if (macOutcome !== null) {
        return {
          ok: true,
          deviceId: target.device.id,
          deviceLabel: target.device.label,
          transport: macOutcome.transport,
          detail: macOutcome.detail,
        };
      }

      if (isMobilePlatform) {
        const appleOutcome = yield* launchOnPhysicalAppleDevice(target.installedRecord, threadUri);
        if (appleOutcome !== null) {
          return {
            ok: true,
            deviceId: target.device.id,
            deviceLabel: target.device.label,
            transport: appleOutcome.transport,
            detail: appleOutcome.detail,
          };
        }
      }
    }

    // Step 3: Targeted Direct APNs fallback for locked or off-Wi-Fi iOS / iPadOS / visionOS devices.
    if (isMobilePlatform && target.directPushDeviceId !== null) {
      const shell = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const projectSnapshot = yield* projects.snapshot.pipe(
        Effect.orElseSucceed(() => ({ projects: [] })),
      );
      const projectTitle =
        shell === null
          ? null
          : (projectSnapshot.projects.find((p) => p.id === shell.projectId)?.title ?? null);
      const threadTitle = shell?.title.trim() || "Open thread in T3 Code";
      const pushOutcome = yield* directPush.sendOpenThreadAlert({
        deviceId: target.directPushDeviceId,
        environmentId,
        threadId: input.threadId,
        title: `Open on ${target.device.label}`,
        subtitle: projectTitle,
        body: threadTitle,
      });
      if (pushOutcome?.ok) {
        return {
          ok: true,
          deviceId: target.device.id,
          deviceLabel: target.device.label,
          transport: "direct-push",
          detail: `Sent tap-to-open notification to ${target.device.label}`,
        };
      }
    }

    if (sentOverWebSocket) {
      return {
        ok: true,
        deviceId: target.device.id,
        deviceLabel: target.device.label,
        transport: "websocket",
        detail: `Sent open command to ${target.device.label}`,
      };
    }

    return yield* new RemoteOpenError({
      deviceId: target.device.id,
      deviceLabel: target.device.label,
      reason: "unreachable",
    });
  });

  const streamEvents = Stream.fromPubSub(eventsPubSub);

  return RemoteOpenService.of({
    reportClientActivity,
    removeRpcClient,
    listDevices,
    openThread,
    streamEvents,
  });
});

export const layer = Layer.effect(RemoteOpenService, make);
