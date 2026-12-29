import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId, ProviderRoutingTier } from "./providerInstance.ts";

export const ModelRoutingStrategy = Schema.Literals(["earliest_reset_first", "most_remaining"]);
export type ModelRoutingStrategy = typeof ModelRoutingStrategy.Type;

export const DEFAULT_ENABLED_MODEL_FAMILIES = [
  "gemini-neon",
  "gemini-carbon",
  "gemini-hydrogen",
  "claude-opus",
  "claude-fable",
  "claude-haiku",
] as const;

export const DEFAULT_EXCLUDED_ROUTING_PATTERNS = ["claude-ie", "claude_ie", "ie"] as const;

export const ModelRoutingApiCreditsCooldownMinutes = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 1440 }),
);

export const ModelRoutingSettings = Schema.Struct({
  /** Bundle multiple logins of a provider into one model picker and route turns automatically. */
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Account ordering inside a subscription pool: soonest expiring allotment first by default. */
  strategy: ModelRoutingStrategy.pipe(
    Schema.withDecodingDefault(Effect.succeed("earliest_reset_first" as const)),
  ),
  /** Prefer complementary paid Claude API credit lanes before spending subscription quotas. */
  preferApiCreditsFirst: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Automatically fail over to the next eligible account in the pool on quota or credit exhaustion. */
  autoFailoverOnLimit: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Show only the latest state-of-the-art model for each enabled family in the unified picker. */
  curatedModelsOnly: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** On server boot and catalog refresh, advance enabled families and defaults to the newest SOTA release. */
  autoIncrementSotaOnBoot: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Enabled SOTA model families shown in the curated unified picker. */
  enabledModelFamilies: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([...DEFAULT_ENABLED_MODEL_FAMILIES])),
  ),
  /** Case-insensitive tokens/ids permanently excluded from automatic routing pools (e.g. Claude IE). */
  excludedInstancePatterns: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([...DEFAULT_EXCLUDED_ROUTING_PATTERNS])),
  ),
  /** Cooldown duration (minutes) after an API credit lane reports out-of-credit / billing exhaustion. */
  apiCreditsCooldownMinutes: ModelRoutingApiCreditsCooldownMinutes.pipe(
    Schema.withDecodingDefault(Effect.succeed(60)),
  ),
  /** One-time marker so local API credit lanes discovered on boot are not re-added after manual removal. */
  localCreditLanesBootstrapped: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
});
export type ModelRoutingSettings = typeof ModelRoutingSettings.Type;

export const DEFAULT_MODEL_ROUTING_SETTINGS: ModelRoutingSettings = Schema.decodeSync(
  ModelRoutingSettings,
)({});

export const ModelRoutingSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  strategy: Schema.optionalKey(ModelRoutingStrategy),
  preferApiCreditsFirst: Schema.optionalKey(Schema.Boolean),
  autoFailoverOnLimit: Schema.optionalKey(Schema.Boolean),
  curatedModelsOnly: Schema.optionalKey(Schema.Boolean),
  autoIncrementSotaOnBoot: Schema.optionalKey(Schema.Boolean),
  enabledModelFamilies: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  excludedInstancePatterns: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  apiCreditsCooldownMinutes: Schema.optionalKey(ModelRoutingApiCreditsCooldownMinutes),
  localCreditLanesBootstrapped: Schema.optionalKey(Schema.Boolean),
});
export type ModelRoutingSettingsPatch = typeof ModelRoutingSettingsPatch.Type;

export const ModelRoutingCooldownEntry = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: Schema.NullOr(TrimmedNonEmptyString),
  reason: Schema.Literals(["usage_limit", "credit_exhausted", "model_unsupported"]),
  until: Schema.String,
  recordedAt: Schema.optionalKey(Schema.String),
});
export type ModelRoutingCooldownEntry = typeof ModelRoutingCooldownEntry.Type;

export const ModelRoutingResolvedFamily = Schema.Struct({
  familyId: TrimmedNonEmptyString,
  driver: ProviderDriverKind,
  label: TrimmedNonEmptyString,
  modelSlug: Schema.NullOr(TrimmedNonEmptyString),
  modelName: Schema.NullOr(TrimmedNonEmptyString),
  enabled: Schema.Boolean,
  availableInstanceCount: Schema.Int,
  totalInstanceCount: Schema.Int,
  creditLaneCount: Schema.Int,
});
export type ModelRoutingResolvedFamily = typeof ModelRoutingResolvedFamily.Type;

export const ModelRoutingPoolMember = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  displayName: TrimmedNonEmptyString,
  tier: ProviderRoutingTier,
  excluded: Schema.Boolean,
  ready: Schema.Boolean,
  remainingPercent: Schema.NullOr(Schema.Number),
  weeklyResetsAt: Schema.NullOr(Schema.String),
  cooldownUntil: Schema.NullOr(Schema.String),
  cooldownReason: Schema.NullOr(
    Schema.Literals(["usage_limit", "credit_exhausted", "model_unsupported"]),
  ),
});
export type ModelRoutingPoolMember = typeof ModelRoutingPoolMember.Type;

export const ModelRoutingStatus = Schema.Struct({
  checkedAt: Schema.String,
  families: Schema.Array(ModelRoutingResolvedFamily),
  members: Schema.Array(ModelRoutingPoolMember),
  cooldowns: Schema.Array(ModelRoutingCooldownEntry),
});
export type ModelRoutingStatus = typeof ModelRoutingStatus.Type;

export const ModelRoutingActionInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("clearCooldown"),
    instanceId: Schema.optionalKey(ProviderInstanceId),
  }),
  Schema.Struct({
    action: Schema.Literal("scanLocalCreditLanes"),
  }),
  Schema.Struct({
    action: Schema.Literal("reconcileSota"),
  }),
]);
export type ModelRoutingActionInput = typeof ModelRoutingActionInput.Type;

export const ModelRoutingActionResult = Schema.Struct({
  status: ModelRoutingStatus,
  addedCreditLaneIds: Schema.Array(ProviderInstanceId),
  upgradedSelections: Schema.Int,
});
export type ModelRoutingActionResult = typeof ModelRoutingActionResult.Type;

export class ModelRoutingError extends Schema.TaggedError<ModelRoutingError>()(
  "ModelRoutingError",
  {
    operation: Schema.Literals(["status", "clear-cooldown", "scan-credit-lanes", "reconcile-sota"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Model routing ${this.operation} failed.`;
  }
}
