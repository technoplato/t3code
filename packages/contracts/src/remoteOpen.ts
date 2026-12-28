import * as Schema from "effect/Schema";

import { EnvironmentId, IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const RemoteOpenDevicePlatform = Schema.Literals([
  "macos",
  "ios",
  "ipados",
  "visionos",
  "android",
  "linux",
  "windows",
  "web",
]);
export type RemoteOpenDevicePlatform = typeof RemoteOpenDevicePlatform.Type;

export const RemoteOpenDeviceRole = Schema.Literals([
  "macos-local",
  "macos-remote",
  "ios",
  "ipad",
  "visionos",
  "client",
]);
export type RemoteOpenDeviceRole = typeof RemoteOpenDeviceRole.Type;

export const RemoteOpenTransport = Schema.Literals([
  "websocket",
  "local-open",
  "ssh",
  "devicectl",
  "direct-push",
]);
export type RemoteOpenTransport = typeof RemoteOpenTransport.Type;

export const RemoteOpenDeviceStatus = Schema.Literals([
  "connected",
  "reachable",
  "push-ready",
  "installed",
]);
export type RemoteOpenDeviceStatus = typeof RemoteOpenDeviceStatus.Type;

export const RemoteOpenDevice = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  platform: RemoteOpenDevicePlatform,
  connected: Schema.Boolean,
  installed: Schema.Boolean,
  status: RemoteOpenDeviceStatus,
  installedBuildId: Schema.NullOr(Schema.String),
  installedAt: Schema.NullOr(IsoDateTime),
  connectedClientIds: Schema.Array(Schema.String),
  aliases: Schema.Array(Schema.String),
});
export type RemoteOpenDevice = typeof RemoteOpenDevice.Type;

export const InstalledDeviceRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  platform: RemoteOpenDevicePlatform,
  role: RemoteOpenDeviceRole,
  bundleId: Schema.optionalKey(Schema.String),
  productName: Schema.optionalKey(Schema.String),
  udid: Schema.optionalKey(Schema.String),
  sshHosts: Schema.optionalKey(Schema.Array(Schema.String)),
  hostnames: Schema.optionalKey(Schema.Array(Schema.String)),
  installed: Schema.Boolean,
  installedBuildId: Schema.NullOr(Schema.String),
  installedAt: Schema.NullOr(IsoDateTime),
  aliases: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type InstalledDeviceRecord = typeof InstalledDeviceRecord.Type;

export const InstalledDevicesManifest = Schema.Struct({
  version: Schema.Literal(1),
  updatedAt: IsoDateTime,
  devices: Schema.Array(InstalledDeviceRecord),
});
export type InstalledDevicesManifest = typeof InstalledDevicesManifest.Type;

export const RemoteOpenListDevicesInput = Schema.Struct({});
export type RemoteOpenListDevicesInput = typeof RemoteOpenListDevicesInput.Type;

export const RemoteOpenListDevicesResult = Schema.Struct({
  devices: Schema.Array(RemoteOpenDevice),
});
export type RemoteOpenListDevicesResult = typeof RemoteOpenListDevicesResult.Type;

export const RemoteOpenThreadInput = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  threadId: ThreadId,
  environmentId: Schema.optional(EnvironmentId),
});
export type RemoteOpenThreadInput = typeof RemoteOpenThreadInput.Type;

export const RemoteOpenThreadResult = Schema.Struct({
  ok: Schema.Boolean,
  deviceId: TrimmedNonEmptyString,
  deviceLabel: TrimmedNonEmptyString,
  transport: RemoteOpenTransport,
  detail: Schema.String,
});
export type RemoteOpenThreadResult = typeof RemoteOpenThreadResult.Type;

export const RemoteOpenThreadEvent = Schema.Struct({
  id: TrimmedNonEmptyString,
  targetDeviceId: TrimmedNonEmptyString,
  targetClientIds: Schema.Array(Schema.String),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  threadUri: TrimmedNonEmptyString,
  requestedAt: IsoDateTime,
});
export type RemoteOpenThreadEvent = typeof RemoteOpenThreadEvent.Type;

export class RemoteOpenError extends Schema.TaggedError<RemoteOpenError>()("RemoteOpenError", {
  deviceId: Schema.String,
  deviceLabel: Schema.optionalKey(Schema.String),
  reason: Schema.Literals(["device-not-found", "unreachable", "launch-failed"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    const target = this.deviceLabel ?? this.deviceId;
    switch (this.reason) {
      case "device-not-found":
        return `Paired device "${target}" was not found.`;
      case "unreachable":
        return `Could not reach "${target}" to open this thread.`;
      case "launch-failed":
        return `Failed to open this thread on "${target}".`;
    }
  }
}
