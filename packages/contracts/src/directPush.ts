import * as Schema from "effect/Schema";

import { EnvironmentId, IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const DirectPushPlatform = Schema.Literals(["ios", "ipados", "visionos", "macos"]);
export type DirectPushPlatform = typeof DirectPushPlatform.Type;

export const DirectPushApsEnvironment = Schema.Literals(["sandbox", "production"]);
export type DirectPushApsEnvironment = typeof DirectPushApsEnvironment.Type;

export const DirectPushRegisterDeviceRequest = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  platform: DirectPushPlatform,
  bundleId: TrimmedNonEmptyString,
  apsEnvironment: DirectPushApsEnvironment,
  pushToken: TrimmedNonEmptyString,
  notificationsEnabled: Schema.Boolean,
  liveActivitiesEnabled: Schema.optional(Schema.Boolean),
  liveActivityPushToStartToken: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  preferencesVersion: Schema.optional(Schema.Number),
  notifyOnCompletion: Schema.optional(Schema.Boolean),
  notifyOnApproval: Schema.optional(Schema.Boolean),
  notifyOnInput: Schema.optional(Schema.Boolean),
  notifyOnFailure: Schema.optional(Schema.Boolean),
});
export type DirectPushRegisterDeviceRequest = typeof DirectPushRegisterDeviceRequest.Type;

export const DirectPushRegisterLiveActivityRequest = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  activityId: Schema.optional(TrimmedNonEmptyString),
  activityPushToken: Schema.NullOr(TrimmedNonEmptyString),
  bundleId: Schema.optional(TrimmedNonEmptyString),
  apsEnvironment: Schema.optional(DirectPushApsEnvironment),
  label: Schema.optional(TrimmedNonEmptyString),
  platform: Schema.optional(DirectPushPlatform),
});
export type DirectPushRegisterLiveActivityRequest =
  typeof DirectPushRegisterLiveActivityRequest.Type;

export const DirectPushRegisterLiveActivityResponse = Schema.Struct({
  ok: Schema.Literal(true),
  apnsConfigured: Schema.Boolean,
});
export type DirectPushRegisterLiveActivityResponse =
  typeof DirectPushRegisterLiveActivityResponse.Type;

export const DirectPushRegisterDeviceResponse = Schema.Struct({
  ok: Schema.Literal(true),
  apnsConfigured: Schema.Boolean,
  deviceCount: Schema.Number,
});
export type DirectPushRegisterDeviceResponse = typeof DirectPushRegisterDeviceResponse.Type;

export const DirectPushUnregisterDeviceRequest = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
});
export type DirectPushUnregisterDeviceRequest = typeof DirectPushUnregisterDeviceRequest.Type;

export const DirectPushUnregisterDeviceResponse = Schema.Struct({
  ok: Schema.Literal(true),
});
export type DirectPushUnregisterDeviceResponse = typeof DirectPushUnregisterDeviceResponse.Type;

export const DirectPushDeviceSummary = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  platform: DirectPushPlatform,
  bundleId: TrimmedNonEmptyString,
  apsEnvironment: DirectPushApsEnvironment,
  notificationsEnabled: Schema.Boolean,
  liveActivitiesEnabled: Schema.optional(Schema.Boolean),
  hasLiveActivityToken: Schema.optional(Schema.Boolean),
  updatedAt: IsoDateTime,
  lastSuccessAt: Schema.NullOr(IsoDateTime),
  lastError: Schema.NullOr(Schema.String),
});
export type DirectPushDeviceSummary = typeof DirectPushDeviceSummary.Type;

export const DirectPushStatusResponse = Schema.Struct({
  apnsConfigured: Schema.Boolean,
  environmentId: EnvironmentId,
  teamId: Schema.NullOr(Schema.String),
  keyId: Schema.NullOr(Schema.String),
  activeAlertCount: Schema.Number,
  devices: Schema.Array(DirectPushDeviceSummary),
});
export type DirectPushStatusResponse = typeof DirectPushStatusResponse.Type;

export const DirectPushTestRequest = Schema.Struct({
  kind: Schema.Literals(["alert", "clear", "live-activity"]),
  threadId: Schema.optional(ThreadId),
  title: Schema.optional(TrimmedNonEmptyString),
  body: Schema.optional(TrimmedNonEmptyString),
  badge: Schema.optional(Schema.Number),
});
export type DirectPushTestRequest = typeof DirectPushTestRequest.Type;

export const DirectPushDeliveryOutcome = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  platform: DirectPushPlatform,
  apsEnvironment: DirectPushApsEnvironment,
  ok: Schema.Boolean,
  status: Schema.Number,
  reason: Schema.NullOr(Schema.String),
  apnsId: Schema.NullOr(Schema.String),
});
export type DirectPushDeliveryOutcome = typeof DirectPushDeliveryOutcome.Type;

export const DirectPushTestResponse = Schema.Struct({
  apnsConfigured: Schema.Boolean,
  deliveries: Schema.Array(DirectPushDeliveryOutcome),
});
export type DirectPushTestResponse = typeof DirectPushTestResponse.Type;
