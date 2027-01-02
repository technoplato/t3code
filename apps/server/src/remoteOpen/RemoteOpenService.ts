// oxlint-disable effecttsgo/node-builtin-import -- Reads local installed-devices manifest and inspects host OS identity beside stateDir.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  ACTIVE_DICTATION_SCHEMA_VERSION,
  ActiveDictationSnapshot,
  type ActiveDictationDeviceEntry,
  type ClientActivityIdentity,
  type ClientActivityReportInput,
  type ClientActivityVoiceInput,
  type ClientKind,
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
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { resolveLeaseTtlMs } from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DirectPushService from "../push/DirectPushService.ts";
import * as SpeechService from "../speech/SpeechService.ts";

export const INSTALLED_DEVICES_FILE_NAME = "installed-devices.json";
export const ACTIVE_DICTATION_FILE_NAME = "active-dictation.json";
export const DICTATION_LEASE_TTL_MS = 45_000;
const SPEECH_STREAM_RENEW_MS = 20_000;
const DICTATION_FILE_MODE = 0o600;

const DEFAULT_APPLE_BUNDLE_ID = "xyz.pisspoursoftware.harness.t3";
const DEFAULT_MAC_BUNDLE_ID = "com.technoplato.t3code";
const DEFAULT_MAC_PRODUCT_NAME = "T3 Code (Custom)";
const SIMULATOR_NAME_PATTERN = /\bsimulator\b/i;

const decodeInstalledDevicesManifest = Schema.decodeUnknownOption(InstalledDevicesManifest);
const encodeActiveDictationSnapshot = Schema.encodeSync(
  Schema.fromJsonString(ActiveDictationSnapshot),
);

export interface TrackedConnectedClient {
  readonly sessionId: AuthSessionId;
  readonly rpcClientId: RpcClientId;
  readonly clientId: string;
  readonly clientKind: ClientKind;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly appState: ClientActivityReportInput["appState"];
  readonly identity?: ClientActivityIdentity | undefined;
  readonly voiceInput?: ClientActivityVoiceInput | undefined;
  readonly voiceInputLeaseExpiresAtMs?: number | undefined;
  /** The socket closed mid-dictation: kept for the dictation gate only, until the lease ends. */
  readonly disconnected?: true | undefined;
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
  const model = (client.identity?.deviceModel ?? "").trim().toLowerCase();
  if (
    os.includes("vision") ||
    name.includes("vision") ||
    model.includes("vision") ||
    model.includes("reality")
  ) {
    return "visionos";
  }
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

function mergeFleetDevicesWithTemplates(
  installedDevices: ReadonlyArray<InstalledDeviceRecord>,
  localHostName: string,
): ReadonlyArray<InstalledDeviceRecord> {
  const merged = [...installedDevices];
  const existingIds = new Set(installedDevices.map((device) => device.id));
  for (const template of FLEET_FALLBACK_TEMPLATES) {
    if (existingIds.has(template.id)) continue;
    const hostnames = [
      ...(template.role === "macos-local" ? [localHostName] : []),
      ...(template.sshHosts ?? []),
    ].filter((value, idx, arr) => value.length > 0 && arr.indexOf(value) === idx);
    merged.push({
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
      installedBuildId: null,
      installedAt: null,
      aliases: [...template.aliases],
    });
  }
  return merged;
}

function hasActiveVoiceLease(client: TrackedConnectedClient, nowMs: number): boolean {
  return (
    client.voiceInput?.active === true &&
    (client.voiceInputLeaseExpiresAtMs ?? client.expiresAtMs) > nowMs
  );
}

/** Several clients can dictate on one device: show the one recording, for as long as any does. */
function mergeDictationEntries(
  a: ActiveDictationDeviceEntry,
  b: ActiveDictationDeviceEntry,
): ActiveDictationDeviceEntry {
  const aRecords = a.phase === "recording";
  const bRecords = b.phase === "recording";
  const shown =
    aRecords === bRecords ? (b.leaseExpiresAtMs > a.leaseExpiresAtMs ? b : a) : aRecords ? a : b;
  return { ...shown, leaseExpiresAtMs: Math.max(a.leaseExpiresAtMs, b.leaseExpiresAtMs) };
}

/**
 * Computes the structured dictation presence snapshot keyed by canonical fleet device ID
 * (`m5`, `oldmini`, `laptop`, `work-macbook`, `iphone`, `ipad`, `vision-pro`) from live
 * client heartbeats and active server-side speech streams.
 */
function buildActiveDictationSnapshot(input: {
  readonly nowMs: number;
  readonly serverPid: number;
  readonly activeSpeechStreams: number;
  readonly activeSpeechSessionIds?: ReadonlySet<AuthSessionId>;
  readonly installedDevices: ReadonlyArray<InstalledDeviceRecord>;
  readonly connectedClients: ReadonlyArray<TrackedConnectedClient>;
  readonly directPushDevices: ReadonlyArray<DirectPushDeviceSummary>;
  readonly localHostName: string;
}): ActiveDictationSnapshot {
  const nonSimClients = input.connectedClients.filter((client) => !isSimulatorClient(client));
  const usablePushDevices = input.directPushDevices.filter(isUsableDirectPushDevice);
  const pushById = new Map(usablePushDevices.map((device) => [device.deviceId, device]));
  const fleetRecords = mergeFleetDevicesWithTemplates(input.installedDevices, input.localHostName);
  const devices: Record<string, ActiveDictationDeviceEntry> = {};

  const recordDeviceEntry = (deviceId: string, entry: ActiveDictationDeviceEntry) => {
    const existing = devices[deviceId];
    devices[deviceId] = existing ? mergeDictationEntries(existing, entry) : entry;
  };

  const dictatingSessionIds = new Set(
    nonSimClients
      .filter((client) => hasActiveVoiceLease(client, input.nowMs))
      .map((client) => client.sessionId),
  );

  for (const client of nonSimClients) {
    const hasClientVoice = hasActiveVoiceLease(client, input.nowMs);
    // The stream belongs to the tab that dictates, when one in this session says it does.
    const hasSpeechSession =
      input.activeSpeechSessionIds?.has(client.sessionId) === true &&
      !dictatingSessionIds.has(client.sessionId) &&
      client.expiresAtMs > input.nowMs;
    if (!hasClientVoice && !hasSpeechSession) continue;

    const matchedRecord = fleetRecords.find((record) =>
      matchesInstalledDevice(client, record, input.localHostName, pushById),
    );
    const deviceId = matchedRecord?.id ?? `client:${client.clientId}`;
    const phase = hasClientVoice ? (client.voiceInput?.phase ?? "recording") : "transcribing";
    const leaseExpiresAtMs = hasClientVoice
      ? (client.voiceInputLeaseExpiresAtMs ??
        Math.min(client.expiresAtMs, input.nowMs + DICTATION_LEASE_TTL_MS))
      : input.nowMs + DICTATION_LEASE_TTL_MS;
    const startedAtMs = client.voiceInput?.startedAtMs;
    const ownerKey = client.voiceInput?.ownerKey;

    recordDeviceEntry(deviceId, {
      active: true,
      phase,
      clientId: client.clientId,
      ...(startedAtMs === undefined ? {} : { startedAtMs }),
      ...(ownerKey === undefined ? {} : { ownerKey }),
      leaseExpiresAtMs,
    });
  }

  return {
    version: ACTIVE_DICTATION_SCHEMA_VERSION,
    updatedAtMs: input.nowMs,
    serverPid: input.serverPid,
    activeSpeechStreams: Math.max(0, Math.trunc(input.activeSpeechStreams)),
    devices,
  };
}

function writeActiveDictationFileAtomically(
  stateDir: string,
  snapshot: ActiveDictationSnapshot,
): void {
  const filePath = NodePath.join(stateDir, ACTIVE_DICTATION_FILE_NAME);
  const tmpPath = `${filePath}.tmp.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}`;
  try {
    NodeFS.mkdirSync(stateDir, { recursive: true });
    const serialized = `${encodeActiveDictationSnapshot(snapshot)}\n`;
    NodeFS.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: DICTATION_FILE_MODE });
    NodeFS.chmodSync(tmpPath, DICTATION_FILE_MODE);
    NodeFS.renameSync(tmpPath, filePath);
  } catch {
    try {
      NodeFS.rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort cleanup
    }
  }
}

function nextDictationLeaseExpiryMs(
  snapshot: ActiveDictationSnapshot,
  nowMs: number,
): number | null {
  let earliest: number | null = null;
  for (const entry of Object.values(snapshot.devices)) {
    if (!entry.active) continue;
    if (
      entry.leaseExpiresAtMs > nowMs &&
      (earliest === null || entry.leaseExpiresAtMs < earliest)
    ) {
      earliest = entry.leaseExpiresAtMs;
    }
  }
  return earliest;
}

function activeDictationContentFingerprint(snapshot: ActiveDictationSnapshot): string {
  const sortedEntries = Object.entries(snapshot.devices).toSorted(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([snapshot.serverPid, snapshot.activeSpeechStreams, sortedEntries]);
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
  readonly getDictationStatus: Effect.Effect<ActiveDictationSnapshot>;
  readonly trackSpeechStream: <A, E, R>(
    sessionId: AuthSessionId,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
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
    getDictationStatus: Effect.map(Clock.currentTimeMillis, (updatedAtMs) => ({
      version: ACTIVE_DICTATION_SCHEMA_VERSION,
      updatedAtMs,
      serverPid: process.pid,
      activeSpeechStreams: 0,
      devices: {},
    })),
    trackSpeechStream: (_sessionId, effect) => effect,
  }),
}) {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const directPush = yield* DirectPushService.DirectPushService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const speechOption = yield* Effect.serviceOption(SpeechService.SpeechService);

  const clientsRef = yield* Ref.make(new Map<string, TrackedConnectedClient>());
  const activeSpeechStreamsRef = yield* Ref.make(new Map<string, AuthSessionId>());
  const speechServiceCountRef = yield* Ref.make(0);
  const eventsPubSub = yield* PubSub.unbounded<RemoteOpenThreadEvent>();
  const dictationExpiryWake = yield* Queue.sliding<void>(1);
  const dictationExportSemaphore = yield* Semaphore.make(1);
  let dictationExportClosed = false;
  let lastExportedDictationFingerprint: string | null = null;
  let lastExportedSnapshot: ActiveDictationSnapshot | null = null;

  const clientMapKey = (sessionId: AuthSessionId, rpcClientId: RpcClientId, clientId: string) =>
    JSON.stringify([sessionId, rpcClientId, clientId]);

  const computeDictationSnapshot = Effect.fn("RemoteOpenService.computeDictationSnapshot")(
    function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const rawClients = yield* Ref.get(clientsRef);
      const connectedClients: TrackedConnectedClient[] = [];
      for (const entry of rawClients.values()) {
        if (entry.expiresAtMs > nowMs) {
          connectedClients.push(entry);
        }
      }
      const trackedStreams = yield* Ref.get(activeSpeechStreamsRef);
      const speechServiceCount = yield* Ref.get(speechServiceCountRef);
      const activeSpeechSessionIds = new Set(trackedStreams.values());
      const activeSpeechStreams = Math.max(trackedStreams.size, speechServiceCount);
      const localHostName = NodeOS.hostname();
      const installedDevices = loadInstalledDevicesFromDisk(config.stateDir, localHostName);
      const directPushStatus = yield* directPush.getStatus.pipe(Effect.orElseSucceed(() => null));
      return buildActiveDictationSnapshot({
        nowMs,
        serverPid: process.pid,
        activeSpeechStreams,
        activeSpeechSessionIds,
        installedDevices,
        connectedClients,
        directPushDevices: directPushStatus?.devices ?? [],
        localHostName,
      });
    },
  );

  // Snapshot and write are one step, so a slower older snapshot never lands on a newer file.
  const writeDictationExport = Effect.fn("RemoteOpenService.writeDictationExport")(function* (
    forceWrite: boolean,
  ) {
    const snapshot = yield* computeDictationSnapshot();
    const fingerprint = activeDictationContentFingerprint(snapshot);
    if (
      dictationExportClosed ||
      (!forceWrite && fingerprint === lastExportedDictationFingerprint)
    ) {
      return;
    }
    writeActiveDictationFileAtomically(config.stateDir, snapshot);
    lastExportedDictationFingerprint = fingerprint;
    lastExportedSnapshot = snapshot;
    Queue.offerUnsafe(dictationExpiryWake, undefined);
  });
  const syncDictationExport = (forceWrite = false) =>
    dictationExportSemaphore.withPermits(1)(writeDictationExport(forceWrite));

  if (Option.isSome(speechOption)) {
    const initialCount = yield* speechOption.value.activeTranscriptions.pipe(
      Effect.orElseSucceed(() => 0),
    );
    yield* Ref.set(speechServiceCountRef, initialCount);
    yield* speechOption.value.activeTranscriptionsChanges.pipe(
      Stream.runForEach((count) =>
        Ref.set(speechServiceCountRef, count).pipe(Effect.andThen(syncDictationExport())),
      ),
      Effect.ignoreCause,
      Effect.forkScoped,
    );
  }

  // Write a fresh clean snapshot at startup so stale files from a previous server PID never block installs.
  yield* syncDictationExport(true);

  // Prune expired dictation leases automatically even if a client stops heartbeating without closing its WS.
  // While a server speech stream runs, renew the file before the leases it holds can lapse.
  yield* Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const streaming = (lastExportedSnapshot?.activeSpeechStreams ?? 0) > 0;
    const leaseExpiryMs =
      lastExportedSnapshot === null
        ? null
        : nextDictationLeaseExpiryMs(lastExportedSnapshot, nowMs);
    const expiryMs = streaming
      ? Math.min(leaseExpiryMs ?? Number.POSITIVE_INFINITY, nowMs + SPEECH_STREAM_RENEW_MS)
      : leaseExpiryMs;
    if (expiryMs === null) {
      yield* Queue.take(dictationExpiryWake);
    } else {
      const waitMs = Math.max(10, expiryMs - nowMs + 50);
      const woke = yield* Queue.take(dictationExpiryWake).pipe(
        Effect.timeoutOption(Duration.millis(waitMs)),
      );
      if (Option.isNone(woke)) {
        yield* syncDictationExport(streaming);
      }
    }
  }).pipe(Effect.ignoreCause, Effect.forever, Effect.forkScoped);

  yield* Effect.addFinalizer(() =>
    Effect.flatMap(Clock.currentTimeMillis, (updatedAtMs) =>
      Effect.sync(() => {
        dictationExportClosed = true;
        writeActiveDictationFileAtomically(config.stateDir, {
          version: ACTIVE_DICTATION_SCHEMA_VERSION,
          updatedAtMs,
          serverPid: process.pid,
          activeSpeechStreams: 0,
          devices: {},
        });
      }).pipe(dictationExportSemaphore.withPermits(1)),
    ),
  );

  const reportClientActivity = Effect.fn("RemoteOpenService.reportClientActivity")(function* (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
    input: ClientActivityReportInput,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const ttlMs = resolveLeaseTtlMs(input.ttlMs);
    const key = clientMapKey(sessionId, rpcClientId, input.clientId);
    const nextVoiceInput = input.voiceInput?.active === true ? input.voiceInput : undefined;
    const nextVoiceLeaseExpiresAtMs =
      nextVoiceInput === undefined ? undefined : nowMs + Math.min(ttlMs, DICTATION_LEASE_TTL_MS);
    const voiceChanged = yield* Ref.modify(clientsRef, (current) => {
      const next = new Map<string, TrackedConnectedClient>();
      for (const [entryKey, entry] of current) {
        if (entry.expiresAtMs > nowMs) {
          next.set(entryKey, entry);
        }
      }
      const existing = next.get(key);
      let hadActiveVoice = existing !== undefined && hasActiveVoiceLease(existing, nowMs);
      // A reconnected client speaks for its closed socket. Browser tabs share a clientId, so an
      // idle one proves nothing about the tab that was dictating; a phone has only one client.
      if (nextVoiceInput !== undefined || input.clientKind === "mobile") {
        for (const [entryKey, entry] of next) {
          if (
            entry.disconnected === true &&
            entry.sessionId === sessionId &&
            entry.clientId === input.clientId
          ) {
            next.delete(entryKey);
            hadActiveVoice = true;
          }
        }
      }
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
        ...(nextVoiceInput === undefined
          ? {}
          : {
              voiceInput: nextVoiceInput,
              voiceInputLeaseExpiresAtMs: nextVoiceLeaseExpiresAtMs,
            }),
        updatedAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
      });
      return [hadActiveVoice || nextVoiceInput !== undefined, next] as const;
    });
    if (voiceChanged) {
      yield* syncDictationExport();
    }
  });

  const removeRpcClient = Effect.fn("RemoteOpenService.removeRpcClient")(function* (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* Ref.update(clientsRef, (current) => {
      const next = new Map(current);
      for (const [key, entry] of current) {
        if (entry.sessionId !== sessionId || entry.rpcClientId !== rpcClientId) continue;
        if (hasActiveVoiceLease(entry, nowMs)) {
          // A dropped socket does not end a recording; its lease does.
          next.set(key, {
            ...entry,
            disconnected: true,
            expiresAtMs: entry.voiceInputLeaseExpiresAtMs ?? entry.expiresAtMs,
          });
        } else {
          next.delete(key);
        }
      }
      return next;
    });
    yield* syncDictationExport();
  });

  const trackSpeechStream = <A, E, R>(
    sessionId: AuthSessionId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.gen(function* () {
        const streamId = NodeCrypto.randomUUID();
        yield* Ref.update(activeSpeechStreamsRef, (current) => {
          const next = new Map(current);
          next.set(streamId, sessionId);
          return next;
        });
        yield* syncDictationExport();
        return streamId;
      }),
      () => effect,
      (streamId) =>
        Ref.update(activeSpeechStreamsRef, (current) => {
          const next = new Map(current);
          next.delete(streamId);
          return next;
        }).pipe(Effect.andThen(syncDictationExport()), Effect.ignoreCause),
    );

  const loadResolvedTargets = Effect.fn("RemoteOpenService.loadResolvedTargets")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const rawClients = yield* Ref.get(clientsRef);
    const connectedClients: TrackedConnectedClient[] = [];
    for (const entry of rawClients.values()) {
      if (entry.expiresAtMs > nowMs && entry.disconnected !== true) {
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
    getDictationStatus: computeDictationSnapshot(),
    trackSpeechStream,
  });
});

export const layer = Layer.effect(RemoteOpenService, make);
