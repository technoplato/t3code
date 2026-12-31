import * as NodeOS from "node:os";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import {
  type ModelRoutingActionInput,
  type ModelRoutingActionResult,
  type ModelRoutingCooldownEntry,
  ModelRoutingError,
  type ModelRoutingPoolMember,
  type ModelRoutingResolvedFamily,
  type ModelRoutingStatus,
} from "@t3tools/contracts/modelRouting";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
  type ResolvedProviderInstanceEnvironment,
} from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import type {
  ServerProvider,
  ServerProviderModel,
  ServerProviderRoutingModelCooldown,
  ServerProviderRoutingState,
} from "@t3tools/contracts/server";
import {
  ClaudeSettings,
  resolveProjectProviderInstanceEnabled,
  SecretProviderKind,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  activeCooldownFor,
  antigravityCooldownMatchesModel,
  cooldownLookupKey,
  cooldownsWithHolds,
  evaluateRoutingQuota,
  isInstanceExcludedFromRouting,
  isUsageLimitCooldownSuperseded,
  matchesExcludedRoutingPattern,
  type PooledLoginAvailability,
  pooledLoginAvailability,
  POOLED_ROUTING_DRIVERS,
  resolveInstanceRoutingTier,
  resolveSotaModelFamilies,
  resolveTargetModelSlug,
  type RoutedInstanceChoice,
  type RuntimeCooldown,
  selectRoutedInstance,
  upgradeModelSelectionToSota,
} from "@t3tools/shared/modelRouting";
import {
  isForgottenRefusal,
  nextRefusal,
  refusalAfterServing,
  refusalHeldUntilMs,
  refusalWithReading,
  type RoutingRefusal,
} from "@t3tools/shared/routingRefusal";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import { hasMacOsKeychainItem } from "../secrets/macosKeychainDriver.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeClaudeEnvironment, mergeClaudeProcessEnvironment } from "./Drivers/ClaudeHome.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const DEFAULT_MODEL_UNSUPPORTED_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const DEFAULT_USAGE_LIMIT_FALLBACK_COOLDOWN_MS = 30 * 60 * 1000;
const CREDIT_PROBE_OK_TTL_MS = 30 * 60 * 1000;
const CREDIT_PROBE_UNAVAILABLE_COOLDOWN_MS = 5 * 60 * 1000;
const CREDIT_PROBE_EXEC_TIMEOUT = Duration.seconds(25);
const CREDIT_PROBE_DISPATCH_WAIT_TIMEOUT = Duration.seconds(10);
const CREDIT_PROBE_CONCURRENCY = 5;
const ROUTING_STATE_FILENAME = "model-routing-state.json";
const KEYCHAIN_PROVIDER_ID = SecretProviderId.make("macos-keychain");
const KEYCHAIN_PROVIDER_KIND = SecretProviderKind.make("macos_keychain");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");

const CREDIT_EXHAUSTED_PROBE_PATTERN =
  /credit balance|add funds|clau\.de\/add-funds|insufficient.*credit|billing_error|out of credit|spend limit|usage limit|rate.?limit/i;

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);

const PersistedCooldownSchema = Schema.Struct({
  untilMs: Schema.Number,
  reason: Schema.Literals(["usage_limit", "credit_exhausted", "model_unsupported"]),
  recordedAtMs: Schema.optional(Schema.Number),
});

const PersistedCreditProbeSchema = Schema.Struct({
  status: Schema.Literals(["ok", "exhausted", "unavailable"]),
  checkedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  detail: Schema.optional(Schema.String),
});

const PersistedRefusalSchema = Schema.Struct({
  atMs: Schema.Number,
  count: Schema.Number,
  blockedUntilMs: Schema.optional(Schema.Number),
  remainingPercent: Schema.optional(Schema.Number),
  windowResetsAtMs: Schema.optional(Schema.Number),
  served: Schema.optional(Schema.Boolean),
});

const PersistedRoutingStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  cooldowns: Schema.Record(Schema.String, PersistedCooldownSchema),
  refusals: Schema.optional(Schema.Record(Schema.String, PersistedRefusalSchema)),
  creditProbes: Schema.Record(Schema.String, PersistedCreditProbeSchema),
});

const PersistedRoutingStateJson = Schema.fromJsonString(PersistedRoutingStateSchema);
const decodePersistedRoutingState = Schema.decodeUnknownOption(PersistedRoutingStateJson);
const encodePersistedRoutingState = Schema.encodeEffect(PersistedRoutingStateJson);

export type CreditLaneProbeOutcome =
  | { readonly status: "ok" }
  | {
      readonly status: "exhausted";
      readonly resetAt?: string | null | undefined;
      readonly detail?: string | undefined;
    }
  | { readonly status: "unavailable"; readonly detail?: string | undefined };

export interface CreditLaneProbeInput {
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
  readonly instanceConfig: ProviderInstanceConfig;
}

interface CreditProbeRecord {
  readonly status: "ok" | "exhausted" | "unavailable";
  readonly checkedAtMs: number;
  readonly expiresAtMs: number;
  readonly detail?: string | undefined;
}

function selectClaudeCreditProbeModel(provider: ServerProvider): string {
  const haiku = provider.models.find((model) => /^claude-haiku/i.test(model.slug));
  return haiku?.slug ?? "haiku";
}

/**
 * Classifies `claude -p --output-format json` stdout/stderr for a credit-lane preflight check.
 * Handles both single-object and array JSON outputs from Claude Code CLI.
 */
export function parseClaudeCreditProbeOutput(input: {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}): CreditLaneProbeOutcome {
  let resultItem:
    | {
        readonly is_error?: unknown;
        readonly api_error_status?: unknown;
        readonly result?: unknown;
        readonly errors?: unknown;
      }
    | undefined;

  const trimmedStdout = input.stdout.trim();
  if (trimmedStdout.length > 0) {
    try {
      const parsed: unknown = JSON.parse(trimmedStdout);
      if (Array.isArray(parsed)) {
        resultItem = parsed.find(
          (entry): entry is Record<string, unknown> =>
            typeof entry === "object" &&
            entry !== null &&
            (entry as { readonly type?: unknown }).type === "result",
        );
      } else if (typeof parsed === "object" && parsed !== null) {
        resultItem = parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through to raw text classification below.
    }
  }

  const resultText = typeof resultItem?.result === "string" ? resultItem.result : "";
  const errorEntries = Array.isArray(resultItem?.errors)
    ? resultItem.errors.filter((entry): entry is string => typeof entry === "string")
    : [];
  const combinedText = [resultText, ...errorEntries, input.stderr, trimmedStdout]
    .filter((part) => part.trim().length > 0)
    .join("\n");
  const detail = (resultText || errorEntries[0] || input.stderr.trim() || trimmedStdout)
    .trim()
    .slice(0, 240);

  if (input.code === 0 && resultItem?.is_error !== true) {
    return { status: "ok" };
  }

  const apiErrorStatus =
    typeof resultItem?.api_error_status === "number" ? resultItem.api_error_status : null;
  if (
    apiErrorStatus === 402 ||
    apiErrorStatus === 429 ||
    CREDIT_EXHAUSTED_PROBE_PATTERN.test(combinedText)
  ) {
    return {
      status: "exhausted",
      ...(detail ? { detail } : {}),
    };
  }

  return {
    status: "unavailable",
    ...(detail ? { detail } : {}),
  };
}

const LocalCreditLaneSchema = Schema.Struct({
  account: Schema.String,
  keychainAccount: Schema.optional(Schema.String),
  workspace: Schema.String,
});

const LocalAccountsFileSchema = Schema.Struct({
  dispatch: Schema.optional(
    Schema.Struct({
      "api-credits": Schema.optional(
        Schema.Struct({
          configDir: Schema.optional(Schema.String),
          keychainService: Schema.optional(Schema.String),
          lanes: Schema.optional(Schema.Array(LocalCreditLaneSchema)),
        }),
      ),
    }),
  ),
});

const decodeLocalAccountsFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(LocalAccountsFileSchema),
);

function realLoginHome(): string {
  try {
    const dir = NodeOS.userInfo().homedir;
    if (dir && dir.trim().length > 0) return dir;
  } catch {
    // Fallback below if userInfo is unavailable.
  }
  return NodeOS.homedir();
}

function sanitizeInstanceSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 40) : "lane";
}

function normalizeOptionsForModel(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  model: ServerProviderModel | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (!options || options.length === 0) return undefined;
  const descriptors = model?.capabilities?.optionDescriptors;
  if (!descriptors || descriptors.length === 0) return options;
  const filtered: Array<ProviderOptionSelection> = [];
  for (const selection of options) {
    const descriptor = descriptors.find((entry) => entry.id === selection.id);
    if (!descriptor) continue;
    if (descriptor.type === "boolean") {
      if (typeof selection.value === "boolean") filtered.push(selection);
      continue;
    }
    if (
      typeof selection.value === "string" &&
      descriptor.options.some((choice) => choice.id === selection.value)
    ) {
      filtered.push(selection);
    }
  }
  return filtered.length > 0 ? filtered : undefined;
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function formatEpochIso(epochMs: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(epochMs));
}

function parseCooldownEntry(key: string, entry: RuntimeCooldown): ModelRoutingCooldownEntry {
  const separator = key.indexOf("\0");
  const instanceId = ProviderInstanceId.make(separator === -1 ? key : key.slice(0, separator));
  const model = separator === -1 ? null : key.slice(separator + 1);
  return {
    instanceId,
    model,
    reason: entry.reason,
    until: formatEpochIso(entry.untilMs),
    ...(entry.recordedAtMs !== undefined ? { recordedAt: formatEpochIso(entry.recordedAtMs) } : {}),
  };
}

export interface ResolveModelSelectionInput {
  readonly modelSelection: ModelSelection;
  readonly projectId?: ProjectId | undefined;
  readonly preferStickyInstanceId?: ProviderInstanceId | null | undefined;
  readonly excludeInstanceIds?: ReadonlySet<ProviderInstanceId> | undefined;
  readonly driverKind?: ProviderDriverKind | string | undefined;
  readonly providersOverride?: ReadonlyArray<ServerProvider> | undefined;
  /** False when the caller passed only a model/driver and filled instanceId from a parent default. */
  readonly explicitInstanceRequested?: boolean | undefined;
  /** The server continues work by itself, so a login that just refused the model is left alone. */
  readonly unattended?: boolean | undefined;
  /** Bypass the settings.modelRouting.enabled guard (used only for explicit tests/probes). */
  readonly force?: boolean | undefined;
}

export interface ResolveModelSelectionResult {
  readonly modelSelection: ModelSelection;
  readonly routed: boolean;
  readonly choice: RoutedInstanceChoice | null;
}

export interface RecordLimitHitInput {
  readonly instanceId: ProviderInstanceId;
  readonly model?: string | null | undefined;
  readonly resetAt?: string | null | undefined;
  readonly reason: RuntimeCooldown["reason"];
  /** The limit covers only `model` (such as Claude's weekly Fable allowance); other models still run. */
  readonly modelScoped?: boolean | undefined;
}

export interface ProviderRoutingServiceShape {
  readonly resolveModelSelection: (
    input: ResolveModelSelectionInput,
  ) => Effect.Effect<ResolveModelSelectionResult>;

  /** When any login of the selection's pool can take its model. Null when it is not pooled. */
  readonly pooledLoginAvailability: (input: {
    readonly modelSelection: ModelSelection;
    readonly projectId: ProjectId;
  }) => Effect.Effect<PooledLoginAvailability | null>;

  readonly recordLimitHit: (input: RecordLimitHitInput) => Effect.Effect<void>;

  readonly clearUsageLimitCooldown: (input: {
    readonly instanceId: ProviderInstanceId;
    readonly model?: string | null | undefined;
  }) => Effect.Effect<void>;

  readonly clearCooldown: (instanceId?: ProviderInstanceId) => Effect.Effect<void>;

  readonly getStatus: Effect.Effect<ModelRoutingStatus, ModelRoutingError>;

  readonly decorateProviders: (
    providers: ReadonlyArray<ServerProvider>,
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

  readonly streamChanges: Stream.Stream<void>;

  readonly scanLocalCreditLanes: Effect.Effect<
    ReadonlyArray<ProviderInstanceId>,
    ModelRoutingError
  >;

  readonly reconcileSotaSelections: Effect.Effect<number, ModelRoutingError>;

  readonly runAction: (
    input: ModelRoutingActionInput,
  ) => Effect.Effect<ModelRoutingActionResult, ModelRoutingError>;
}

export class ProviderRoutingService extends Context.Service<
  ProviderRoutingService,
  ProviderRoutingServiceShape
>()("t3/provider/ProviderRoutingService") {}

export interface ProviderRoutingServiceOptions {
  readonly localAccountsConfigPath?: string | undefined;
  readonly stateFilePath?: string | undefined;
  readonly disableBackgroundReconcile?: boolean | undefined;
  readonly disableCreditProbing?: boolean | undefined;
  readonly probeCreditLane?:
    | ((input: CreditLaneProbeInput) => Effect.Effect<CreditLaneProbeOutcome>)
    | undefined;
  readonly onCreditProbeSettled?:
    | ((instanceId: ProviderInstanceId, outcome: CreditLaneProbeOutcome) => Effect.Effect<void>)
    | undefined;
}

const make = Effect.fn("ProviderRoutingService.make")(function* (
  options?: ProviderRoutingServiceOptions,
) {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const instanceRegistryOption = yield* Effect.serviceOption(
    ProviderInstanceRegistry.ProviderInstanceRegistry,
  );
  const serverConfigOption = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const secretResolverOption = yield* Effect.serviceOption(SecretResolver.SecretResolver);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;

  const stateFilePath =
    options?.stateFilePath ??
    Option.match(serverConfigOption, {
      onNone: () => undefined,
      onSome: (config) => path.join(config.stateDir, ROUTING_STATE_FILENAME),
    });

  const initialNowMs = DateTime.toEpochMillis(yield* DateTime.now);
  const initialSettings = yield* serverSettings.getSettings.pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const isAntigravityInstanceId = (
    instanceId: string,
    settings:
      | { readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>> }
      | undefined,
  ) =>
    settings?.providerInstances[instanceId]?.driver === ANTIGRAVITY_DRIVER ||
    instanceId === String(ANTIGRAVITY_DRIVER);
  const initialCooldowns = new Map<string, RuntimeCooldown>();
  const initialRefusals = new Map<string, RoutingRefusal>();
  const initialCreditProbes = new Map<ProviderInstanceId, CreditProbeRecord>();
  let droppedLegacyAntigravityCooldown = false;

  if (stateFilePath !== undefined) {
    const rawState = yield* fs.readFileString(stateFilePath).pipe(Effect.orElseSucceed(() => ""));
    const decodedState =
      rawState.trim().length > 0 ? decodePersistedRoutingState(rawState) : Option.none();
    if (Option.isSome(decodedState)) {
      for (const [key, entry] of Object.entries(decodedState.value.cooldowns)) {
        if (entry.untilMs <= initialNowMs) continue;
        // Antigravity meters Gemini and 3P models in separate buckets, never whole-instance.
        if (
          !key.includes("\0") &&
          entry.reason === "usage_limit" &&
          isAntigravityInstanceId(key, initialSettings)
        ) {
          droppedLegacyAntigravityCooldown = true;
          continue;
        }
        initialCooldowns.set(key, entry);
      }
      for (const [key, refusal] of Object.entries(decodedState.value.refusals ?? {})) {
        if (!isForgottenRefusal(refusal, initialNowMs)) initialRefusals.set(key, refusal);
      }
      for (const [instanceId, entry] of Object.entries(decodedState.value.creditProbes)) {
        initialCreditProbes.set(ProviderInstanceId.make(instanceId), entry);
      }
    }
  }

  const cooldownsRef = yield* Ref.make<ReadonlyMap<string, RuntimeCooldown>>(initialCooldowns);
  const refusalsRef = yield* Ref.make<ReadonlyMap<string, RoutingRefusal>>(initialRefusals);
  const creditProbesRef =
    yield* Ref.make<ReadonlyMap<ProviderInstanceId, CreditProbeRecord>>(initialCreditProbes);
  const inFlightCreditProbesRef = yield* Ref.make<
    ReadonlyMap<ProviderInstanceId, Deferred.Deferred<CreditLaneProbeOutcome>>
  >(new Map());
  const routingChangesPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<void>(),
    PubSub.shutdown,
  );
  const notifyRoutingChanged = PubSub.publish(routingChangesPubSub, undefined).pipe(Effect.asVoid);
  const persistLock = yield* Semaphore.make(1);
  const warmedAntigravityIds = new Set<ProviderInstanceId>();
  const reconcileLock = yield* Semaphore.make(1);
  const localAccountsPath =
    options?.localAccountsConfigPath ??
    path.join(realLoginHome(), "Scribe", "tools", "llm-accounts.json");

  const persistState = persistLock.withPermits(1)(
    Effect.gen(function* () {
      if (stateFilePath === undefined) return;
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const cooldowns = yield* Ref.get(cooldownsRef);
      const creditProbes = yield* Ref.get(creditProbesRef);

      const serializedCooldowns: Record<string, RuntimeCooldown> = {};
      for (const [key, entry] of cooldowns.entries()) {
        if (entry.untilMs > nowMs) {
          serializedCooldowns[key] = entry;
        }
      }
      const serializedProbes: Record<string, CreditProbeRecord> = {};
      for (const [instanceId, entry] of creditProbes.entries()) {
        serializedProbes[String(instanceId)] = entry;
      }

      const payload = yield* encodePersistedRoutingState({
        version: 1,
        cooldowns: serializedCooldowns,
        refusals: Object.fromEntries(yield* Ref.get(refusalsRef)),
        creditProbes: serializedProbes,
      }).pipe(
        Effect.map((encoded) => `${encoded}\n`),
        Effect.orElseSucceed(() => undefined),
      );
      if (payload === undefined) return;
      yield* writeFileStringAtomically({ filePath: stateFilePath, contents: payload }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.catchCause((cause) =>
          Effect.logWarning("ProviderRoutingService failed to persist routing state", {
            stateFilePath,
            cause,
          }),
        ),
      );
    }),
  );

  if (droppedLegacyAntigravityCooldown) {
    yield* persistState;
  }

  const splitCooldownKey = (key: string) => {
    const separator = key.indexOf("\0");
    return separator === -1
      ? { instanceId: key, model: null }
      : { instanceId: key.slice(0, separator), model: key.slice(separator + 1) };
  };

  /** Logins that refused a model and have shown no real change since, by cooldown key. */
  const activeHolds = Effect.fn("ProviderRoutingService.activeHolds")(function* (
    nowMs: number,
    providers: ReadonlyArray<ServerProvider>,
  ) {
    const holds = new Map<string, RuntimeCooldown>();
    const refusals = yield* Ref.get(refusalsRef);
    if (refusals.size === 0) return holds;
    const next = new Map<string, RoutingRefusal>();
    let changed = false;
    for (const [key, stored] of refusals) {
      if (isForgottenRefusal(stored, nowMs)) {
        changed = true;
        continue;
      }
      const { instanceId, model } = splitCooldownKey(key);
      const provider = providers.find((candidate) => candidate.instanceId === instanceId);
      const refusal = refusalWithReading(stored, provider, model, nowMs);
      changed ||= refusal !== stored;
      next.set(key, refusal);
      const untilMs = refusalHeldUntilMs(refusal, provider, model, nowMs);
      if (untilMs !== null) holds.set(key, { untilMs, reason: "usage_limit", held: true });
    }
    // Another refusal recorded meanwhile keeps its own reading.
    if (changed && (yield* Ref.get(refusalsRef)) === refusals) {
      yield* Ref.set(refusalsRef, next);
      yield* persistState;
    }
    return holds;
  });

  const pruneCooldowns = Effect.fn("ProviderRoutingService.pruneCooldowns")(function* (
    nowMs: number,
    providers?: ReadonlyArray<ServerProvider>,
  ) {
    const providerById =
      providers === undefined
        ? undefined
        : new Map(providers.map((provider) => [String(provider.instanceId), provider] as const));
    const [resolved, changed] = yield* Ref.modify(cooldownsRef, (current) => {
      let mutated = false;
      const next = new Map<string, RuntimeCooldown>();
      for (const [key, entry] of current.entries()) {
        if (entry.untilMs <= nowMs) {
          mutated = true;
          continue;
        }
        if (providerById !== undefined && entry.reason === "usage_limit") {
          const separator = key.indexOf("\0");
          const instanceKey = separator === -1 ? key : key.slice(0, separator);
          const modelPart = separator === -1 ? null : key.slice(separator + 1);
          const provider = providerById.get(instanceKey);
          if (isUsageLimitCooldownSuperseded(provider, modelPart, entry, nowMs)) {
            mutated = true;
            continue;
          }
        }
        next.set(key, entry);
      }
      const updated = mutated ? next : current;
      return [[updated, mutated] as const, updated] as const;
    });
    if (changed) {
      yield* persistState;
      yield* notifyRoutingChanged;
    }
    return resolved;
  });

  const recordLimitHit: ProviderRoutingServiceShape["recordLimitHit"] = Effect.fn(
    "ProviderRoutingService.recordLimitHit",
  )(function* (input) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    const configuredDriver = settings?.providerInstances[input.instanceId]?.driver;
    const driver =
      configuredDriver ??
      (String(input.instanceId) === String(ANTIGRAVITY_DRIVER)
        ? ANTIGRAVITY_DRIVER
        : (yield* providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => []))).find(
            (provider) => provider.instanceId === input.instanceId,
          )?.driver);
    const tier =
      settings !== undefined
        ? resolveInstanceRoutingTier(
            input.instanceId,
            settings.providerInstances[input.instanceId],
            undefined,
            settings.modelRouting,
          )
        : "subscription";
    const effectiveReason =
      tier === "credits" && input.reason === "usage_limit" ? "credit_exhausted" : input.reason;
    const modelScoped =
      input.modelScoped === true ||
      (driver === ANTIGRAVITY_DRIVER && effectiveReason === "usage_limit");
    // Without the model's name, blocking the whole login would be wrong; its next failure names it.
    if (modelScoped && !input.model) return;
    const creditCooldownMs = (settings?.modelRouting.apiCreditsCooldownMinutes ?? 60) * 60 * 1000;
    const parsedReset = parseIsoMs(input.resetAt);
    const defaultDurationMs =
      effectiveReason === "model_unsupported"
        ? DEFAULT_MODEL_UNSUPPORTED_COOLDOWN_MS
        : effectiveReason === "credit_exhausted"
          ? creditCooldownMs
          : DEFAULT_USAGE_LIMIT_FALLBACK_COOLDOWN_MS;
    const untilMs =
      parsedReset !== null && parsedReset > nowMs ? parsedReset : nowMs + defaultDurationMs;
    const key =
      (effectiveReason === "model_unsupported" || modelScoped) && input.model
        ? cooldownLookupKey(input.instanceId, input.model)
        : cooldownLookupKey(input.instanceId);
    yield* Ref.update(cooldownsRef, (current) => {
      const next = new Map(current);
      next.set(key, { untilMs, reason: effectiveReason, recordedAtMs: nowMs });
      return next;
    });
    if (effectiveReason === "usage_limit") {
      const { model } = splitCooldownKey(key);
      const provider = (yield* providerRegistry.getProviders.pipe(
        Effect.orElseSucceed(() => []),
      )).find((candidate) => candidate.instanceId === input.instanceId);
      yield* Ref.update(refusalsRef, (current) =>
        new Map(current).set(
          key,
          nextRefusal({
            previous: current.get(key),
            provider,
            model,
            blockedUntilMs: parsedReset !== null && parsedReset > nowMs ? parsedReset : undefined,
            nowMs,
          }),
        ),
      );
    }
    if (tier === "credits" && effectiveReason === "credit_exhausted") {
      yield* Ref.update(creditProbesRef, (current) => {
        const next = new Map(current);
        next.set(input.instanceId, {
          status: "exhausted",
          checkedAtMs: nowMs,
          expiresAtMs: untilMs,
        });
        return next;
      });
    }
    yield* persistState;
    yield* notifyRoutingChanged;
  });

  const clearUsageLimitCooldown: ProviderRoutingServiceShape["clearUsageLimitCooldown"] = Effect.fn(
    "ProviderRoutingService.clearUsageLimitCooldown",
  )(function* (input) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    const providers = yield* providerRegistry.getProviders.pipe(
      Effect.orElseSucceed(() => [] as ReadonlyArray<ServerProvider>),
    );
    const provider = providers.find((candidate) => candidate.instanceId === input.instanceId);
    const driver =
      provider?.driver ??
      settings?.providerInstances[input.instanceId]?.driver ??
      (String(input.instanceId) === String(ANTIGRAVITY_DRIVER) ? ANTIGRAVITY_DRIVER : undefined);
    const coversTurn = (key: string) => {
      const { instanceId, model } = splitCooldownKey(key);
      return (
        instanceId === String(input.instanceId) &&
        (model === null ||
          !input.model ||
          model === input.model ||
          (driver === ANTIGRAVITY_DRIVER &&
            antigravityCooldownMatchesModel(model, input.model, provider?.usageLimits?.windows)))
      );
    };
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const cooldownsChanged = yield* Ref.modify(cooldownsRef, (current) => {
      const next = new Map(
        [...current].filter(([key, entry]) => entry.reason !== "usage_limit" || !coversTurn(key)),
      );
      return next.size === current.size ? [false, current] : [true, next];
    });
    const refusalsChanged = yield* Ref.modify(refusalsRef, (current) => {
      const next = new Map(current);
      for (const [key, refusal] of current) {
        if (!coversTurn(key)) continue;
        const served = refusalAfterServing(refusal, nowMs);
        if (served === undefined) next.delete(key);
        else if (!refusal.served) next.set(key, served);
      }
      const changed =
        next.size !== current.size || [...next].some(([key, entry]) => entry !== current.get(key));
      return changed ? [true, next] : [false, current];
    });
    if (cooldownsChanged || refusalsChanged) {
      yield* persistState;
      yield* notifyRoutingChanged;
    }
  });

  const clearCooldown: ProviderRoutingServiceShape["clearCooldown"] = Effect.fn(
    "ProviderRoutingService.clearCooldown",
  )(function* (instanceId) {
    yield* Ref.update(cooldownsRef, (current) => {
      if (!instanceId) return new Map();
      const next = new Map<string, RuntimeCooldown>();
      const prefix = `${instanceId}\0`;
      for (const [key, value] of current.entries()) {
        if (key !== String(instanceId) && !key.startsWith(prefix)) {
          next.set(key, value);
        }
      }
      return next;
    });
    yield* Ref.update(refusalsRef, (current) =>
      instanceId
        ? new Map([...current].filter(([key]) => splitCooldownKey(key).instanceId !== instanceId))
        : new Map(),
    );
    yield* Ref.update(creditProbesRef, (current) => {
      if (!instanceId) return new Map();
      if (!current.has(instanceId)) return current;
      const next = new Map(current);
      next.delete(instanceId);
      return next;
    });
    yield* persistState;
    yield* notifyRoutingChanged;
  });

  const defaultProbeCreditLane = Effect.fn("ProviderRoutingService.defaultProbeCreditLane")(
    function* (input: CreditLaneProbeInput): Effect.fn.Return<CreditLaneProbeOutcome> {
      if (input.provider.driver !== CLAUDE_DRIVER) {
        return { status: "ok" };
      }

      const variables = input.instanceConfig.environment ?? [];
      const secretReferences = variables.flatMap((variable) =>
        typeof variable.value === "string" ? [] : [variable.value],
      );
      let secretValues: ReadonlyArray<string | undefined> = [];
      if (secretReferences.length > 0) {
        if (Option.isNone(secretResolverOption)) {
          return { status: "unavailable", detail: "Secret resolver unavailable." };
        }
        secretValues = yield* secretResolverOption.value
          .read(secretReferences)
          .pipe(Effect.orElseSucceed(() => secretReferences.map(() => undefined)));
      }

      let secretIndex = 0;
      const resolvedEnvironment: Array<ResolvedProviderInstanceEnvironment[number]> = [];
      for (const variable of variables) {
        if (typeof variable.value === "string") {
          resolvedEnvironment.push({ ...variable, value: variable.value });
          continue;
        }
        const secret = secretValues[secretIndex++];
        if (secret === undefined || secret.trim().length === 0) {
          return {
            status: "unavailable",
            detail: `Unreadable secret for ${variable.name}.`,
          };
        }
        resolvedEnvironment.push({ ...variable, value: secret, sensitive: true });
      }

      const decodedConfig = decodeClaudeSettings(input.instanceConfig.config ?? {});
      const claudeConfig = Option.isSome(decodedConfig)
        ? decodedConfig.value
        : { binaryPath: "claude", homePath: "" };
      const homeDirectory = yield* HostProcess.HomeDirectory;
      const hostEnvironment = yield* HostProcess.Environment;
      const binaryPath = expandHomePath(claudeConfig.binaryPath, homeDirectory);
      const baseEnv = yield* mergeClaudeProcessEnvironment(
        { homePath: claudeConfig.homePath, enabled: true },
        resolvedEnvironment,
        hostEnvironment,
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      const claudeEnv = yield* makeClaudeEnvironment(
        { homePath: claudeConfig.homePath },
        baseEnv,
      ).pipe(Effect.provideService(Path.Path, path));
      const probeEnv: NodeJS.ProcessEnv = {
        ...claudeEnv,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
        DISABLE_TELEMETRY: "1",
      };
      const probeCwd = Option.match(serverConfigOption, {
        onNone: () => NodeOS.tmpdir(),
        onSome: (config) => config.stateDir,
      });
      const probeModel = selectClaudeCreditProbeModel(input.provider);

      const result = yield* spawnAndCollect(
        binaryPath,
        ChildProcess.make(
          binaryPath,
          [
            "-p",
            "OK",
            "--model",
            probeModel,
            "--no-session-persistence",
            "--tools",
            "",
            "--disable-slash-commands",
            "--strict-mcp-config",
            "--mcp-config",
            '{"mcpServers":{}}',
            "--setting-sources",
            "",
            "--output-format",
            "json",
          ],
          { cwd: probeCwd, env: probeEnv, stdin: "ignore" },
        ),
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.timeoutOption(CREDIT_PROBE_EXEC_TIMEOUT),
        Effect.map((outcome) =>
          Option.isSome(outcome)
            ? parseClaudeCreditProbeOutput(outcome.value)
            : ({
                status: "unavailable",
                detail: "Credit-lane preflight probe timed out.",
              } satisfies CreditLaneProbeOutcome),
        ),
        Effect.orElseSucceed((): CreditLaneProbeOutcome => ({
          status: "unavailable",
          detail: "Credit-lane preflight probe failed to start.",
        })),
      );

      return result;
    },
  );

  const probeCreditLaneImpl = options?.probeCreditLane ?? defaultProbeCreditLane;

  const probeCreditLane = Effect.fn("ProviderRoutingService.probeCreditLane")(function* (
    input: CreditLaneProbeInput,
  ): Effect.fn.Return<CreditLaneProbeOutcome> {
    if (options?.disableCreditProbing === true) {
      return { status: "ok" };
    }

    const newDeferred = yield* Deferred.make<CreditLaneProbeOutcome>();
    const [existingDeferred, shouldRun] = yield* Ref.modify(
      inFlightCreditProbesRef,
      (
        current,
      ): readonly [
        readonly [Deferred.Deferred<CreditLaneProbeOutcome>, boolean],
        ReadonlyMap<ProviderInstanceId, Deferred.Deferred<CreditLaneProbeOutcome>>,
      ] => {
        const existing = current.get(input.instanceId);
        if (existing !== undefined) {
          return [[existing, false], current];
        }
        const next = new Map(current);
        next.set(input.instanceId, newDeferred);
        return [[newDeferred, true], next];
      },
    );

    if (!shouldRun) {
      return yield* Deferred.await(existingDeferred);
    }

    const runProbe = Effect.gen(function* () {
      const outcome = yield* probeCreditLaneImpl(input).pipe(
        Effect.orElseSucceed((): CreditLaneProbeOutcome => ({
          status: "unavailable",
          detail: "Credit-lane preflight probe failed.",
        })),
      );
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      const creditCooldownMs = (settings?.modelRouting.apiCreditsCooldownMinutes ?? 60) * 60 * 1000;

      if (outcome.status === "ok") {
        yield* Ref.update(creditProbesRef, (current) => {
          const next = new Map(current);
          next.set(input.instanceId, {
            status: "ok",
            checkedAtMs: nowMs,
            expiresAtMs: nowMs + CREDIT_PROBE_OK_TTL_MS,
          });
          return next;
        });
        yield* Ref.update(cooldownsRef, (current) => {
          const key = cooldownLookupKey(input.instanceId);
          if (!current.has(key)) return current;
          const next = new Map(current);
          next.delete(key);
          return next;
        });
      } else {
        const parsedReset = outcome.status === "exhausted" ? parseIsoMs(outcome.resetAt) : null;
        const durationMs =
          outcome.status === "exhausted"
            ? creditCooldownMs
            : Math.min(creditCooldownMs, CREDIT_PROBE_UNAVAILABLE_COOLDOWN_MS);
        const untilMs =
          parsedReset !== null && parsedReset > nowMs ? parsedReset : nowMs + durationMs;
        yield* Ref.update(creditProbesRef, (current) => {
          const next = new Map(current);
          next.set(input.instanceId, {
            status: outcome.status,
            checkedAtMs: nowMs,
            expiresAtMs: untilMs,
            ...(outcome.detail ? { detail: outcome.detail } : {}),
          });
          return next;
        });
        yield* Ref.update(cooldownsRef, (current) => {
          const next = new Map(current);
          next.set(cooldownLookupKey(input.instanceId), {
            untilMs,
            reason: "credit_exhausted",
            recordedAtMs: nowMs,
          });
          return next;
        });
      }

      yield* persistState;
      yield* notifyRoutingChanged;
      if (options?.onCreditProbeSettled !== undefined) {
        yield* options.onCreditProbeSettled(input.instanceId, outcome).pipe(Effect.ignore);
      }
      return outcome;
    }).pipe(
      Effect.tap((outcome) => Deferred.succeed(newDeferred, outcome)),
      Effect.onInterrupt(() =>
        Deferred.succeed(newDeferred, {
          status: "unavailable",
          detail: "Credit-lane preflight probe interrupted.",
        }).pipe(Effect.ignore),
      ),
      Effect.ensuring(
        Ref.update(inFlightCreditProbesRef, (current) => {
          if (current.get(input.instanceId) !== newDeferred) return current;
          const next = new Map(current);
          next.delete(input.instanceId);
          return next;
        }),
      ),
    );

    return yield* runProbe;
  });

  const probeUnverifiedCreditLanes = Effect.fn("ProviderRoutingService.probeUnverifiedCreditLanes")(
    function* (targets: ReadonlyArray<CreditLaneProbeInput>) {
      if (targets.length === 0 || options?.disableCreditProbing === true) return;
      yield* Effect.forEach(targets, (target) => probeCreditLane(target).pipe(Effect.asVoid), {
        concurrency: CREDIT_PROBE_CONCURRENCY,
        discard: true,
      });
    },
  );

  const forkBackgroundCreditProbes = Effect.fn("ProviderRoutingService.forkBackgroundCreditProbes")(
    function* (targets: ReadonlyArray<CreditLaneProbeInput>) {
      if (targets.length === 0 || options?.disableCreditProbing === true) return;
      yield* Effect.forkIn(
        withoutParentSpan(
          probeUnverifiedCreditLanes(targets).pipe(Effect.ignoreCause({ log: true })),
        ),
        serviceScope,
      );
    },
  );

  const warmCreditLanes = Effect.fn("ProviderRoutingService.warmCreditLanes")(function* () {
    if (options?.disableCreditProbing === true) return;
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    if (!settings?.modelRouting.enabled || !settings.modelRouting.preferApiCreditsFirst) {
      return;
    }
    const providers = yield* providerRegistry.getProviders;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const cooldowns = yield* pruneCooldowns(nowMs, providers);
    const probes = yield* Ref.get(creditProbesRef);

    const targets: Array<CreditLaneProbeInput> = [];
    for (const provider of providers) {
      const instanceConfig = settings.providerInstances[provider.instanceId];
      if (!instanceConfig || !provider.enabled || !provider.installed) continue;
      if (provider.auth.status === "unauthenticated" || provider.availability === "unavailable") {
        continue;
      }
      const tier = resolveInstanceRoutingTier(
        provider.instanceId,
        instanceConfig,
        provider,
        settings.modelRouting,
      );
      if (tier !== "credits") continue;
      if (activeCooldownFor(cooldowns, provider.instanceId, "", nowMs) !== null) continue;
      const existingProbe = probes.get(provider.instanceId);
      if (existingProbe?.status === "ok" && existingProbe.expiresAtMs > nowMs) continue;
      targets.push({ instanceId: provider.instanceId, provider, instanceConfig });
    }

    yield* probeUnverifiedCreditLanes(targets);
  });

  const pooledAvailability: ProviderRoutingServiceShape["pooledLoginAvailability"] = Effect.fn(
    "ProviderRoutingService.pooledLoginAvailability",
  )(function* (input) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    if (settings === undefined) return null;
    const providers = yield* providerRegistry.getProviders;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    return pooledLoginAvailability({
      ...input,
      settings,
      providers,
      cooldowns: yield* pruneCooldowns(nowMs, providers),
      holds: yield* activeHolds(nowMs, providers),
      nowMs,
    });
  });

  const resolveModelSelection: ProviderRoutingServiceShape["resolveModelSelection"] = Effect.fn(
    "ProviderRoutingService.resolveModelSelection",
  )(function* (input) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    if (!settings || (!settings.modelRouting.enabled && input.force !== true)) {
      return { modelSelection: input.modelSelection, routed: false, choice: null };
    }

    const allProviders = input.providersOverride ?? (yield* providerRegistry.getProviders);
    const requestedProvider = allProviders.find(
      (candidate) => candidate.instanceId === input.modelSelection.instanceId,
    );
    const requestedConfig = settings.providerInstances[input.modelSelection.instanceId];

    // Never reroute an explicitly excluded instance (such as a custom local gateway or Claude IE)
    // when the caller intentionally targeted it by instanceId without a different driver override.
    const targetDriver = requestedProvider?.driver ?? requestedConfig?.driver;
    if (
      input.explicitInstanceRequested !== false &&
      (input.driverKind === undefined || input.driverKind === targetDriver) &&
      (requestedConfig !== undefined || requestedProvider !== undefined) &&
      isInstanceExcludedFromRouting(
        input.modelSelection.instanceId,
        requestedConfig,
        requestedProvider,
        settings.modelRouting,
      )
    ) {
      return { modelSelection: input.modelSelection, routed: false, choice: null };
    }

    const inferredTarget = resolveTargetModelSlug({
      model: input.modelSelection.model,
      driverKind: input.driverKind,
      providers: allProviders,
      providerInstances: settings.providerInstances,
      routingSettings: settings.modelRouting,
    });
    const resolvedDriver =
      input.driverKind ??
      inferredTarget.driver ??
      requestedProvider?.driver ??
      requestedConfig?.driver ??
      undefined;
    if (resolvedDriver !== undefined && !POOLED_ROUTING_DRIVERS.has(String(resolvedDriver))) {
      return { modelSelection: input.modelSelection, routed: false, choice: null };
    }

    const eligibleProviders =
      input.projectId === undefined
        ? allProviders
        : allProviders.filter((provider) =>
            resolveProjectProviderInstanceEnabled(settings, input.projectId!, provider.instanceId),
          );

    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const routingCooldowns = Effect.fnUntraced(function* (atMs: number) {
      const current = yield* pruneCooldowns(atMs, allProviders);
      return input.unattended === true
        ? cooldownsWithHolds(current, yield* activeHolds(atMs, allProviders))
        : current;
    });
    let cooldowns = yield* routingCooldowns(nowMs);
    let choice = selectRoutedInstance({
      model: input.modelSelection.model,
      driverKind: resolvedDriver,
      providers: eligibleProviders,
      providerInstances: settings.providerInstances,
      routingSettings: settings.modelRouting,
      nowMs,
      cooldowns,
      preferStickyInstanceId: input.preferStickyInstanceId,
      excludeInstanceIds: input.excludeInstanceIds,
    });

    if (
      choice !== null &&
      choice.tier === "credits" &&
      choice.reason !== "fallback" &&
      options?.disableCreditProbing !== true
    ) {
      const probes = yield* Ref.get(creditProbesRef);
      const chosenProbe = probes.get(choice.instanceId);
      const chosenFreshOk = chosenProbe?.status === "ok" && chosenProbe.expiresAtMs > nowMs;

      if (!chosenFreshOk) {
        const readyCreditCandidates = choice.candidates.filter(
          (candidate) => candidate.tier === "credits" && candidate.cooldown === null,
        );
        const hasReadySubscriptionFallback = choice.candidates.some(
          (candidate) =>
            candidate.tier === "subscription" &&
            candidate.cooldown === null &&
            candidate.quota.status !== "exhausted",
        );

        const verifiedOkIds = new Set<ProviderInstanceId>();
        const previouslyBadTargets: Array<CreditLaneProbeInput> = [];
        const unverifiedTargets: Array<CreditLaneProbeInput> = [];

        for (const candidate of readyCreditCandidates) {
          const instanceConfig = settings.providerInstances[candidate.provider.instanceId];
          if (!instanceConfig) continue;
          const record = probes.get(candidate.provider.instanceId);
          if (record?.status === "ok" && record.expiresAtMs > nowMs) {
            verifiedOkIds.add(candidate.provider.instanceId);
          } else if (record !== undefined && record.status !== "ok") {
            previouslyBadTargets.push({
              instanceId: candidate.provider.instanceId,
              provider: candidate.provider,
              instanceConfig,
            });
          } else {
            unverifiedTargets.push({
              instanceId: candidate.provider.instanceId,
              provider: candidate.provider,
              instanceConfig,
            });
          }
        }

        if (verifiedOkIds.size > 0) {
          // Another credit lane is already verified funded; re-check stale/previously-bad ones in the background.
          yield* forkBackgroundCreditProbes([...previouslyBadTargets, ...unverifiedTargets]);
        } else if (unverifiedTargets.length === 0 && hasReadySubscriptionFallback) {
          // Every ready credit lane was previously exhausted and just exited cooldown; re-probe silently
          // in the background so this chat routes straight to a ready subscription without failing or stalling.
          yield* forkBackgroundCreditProbes(previouslyBadTargets);
        } else {
          // Never-probed credit lanes (or no ready subscription fallback): probe before routing so the user's
          // turn never fails across exhausted credit lanes.
          const syncTargets =
            hasReadySubscriptionFallback && unverifiedTargets.length > 0
              ? unverifiedTargets
              : [...unverifiedTargets, ...previouslyBadTargets];
          if (hasReadySubscriptionFallback && previouslyBadTargets.length > 0) {
            yield* forkBackgroundCreditProbes(previouslyBadTargets);
          }
          const probeEffect = probeUnverifiedCreditLanes(syncTargets);
          if (hasReadySubscriptionFallback) {
            yield* probeEffect.pipe(Effect.timeoutOption(CREDIT_PROBE_DISPATCH_WAIT_TIMEOUT));
          } else {
            yield* probeEffect;
          }
        }

        const refreshedNowMs = DateTime.toEpochMillis(yield* DateTime.now);
        cooldowns = yield* routingCooldowns(refreshedNowMs);
        const refreshedProbes = yield* Ref.get(creditProbesRef);
        const hasAnyVerifiedCredit = readyCreditCandidates.some((candidate) => {
          const record = refreshedProbes.get(candidate.provider.instanceId);
          return record?.status === "ok" && record.expiresAtMs > refreshedNowMs;
        });
        const canExcludeUnverifiedCredits = hasAnyVerifiedCredit || hasReadySubscriptionFallback;
        const mergedExclusions = new Set<ProviderInstanceId>(input.excludeInstanceIds ?? []);
        for (const candidate of readyCreditCandidates) {
          const record = refreshedProbes.get(candidate.provider.instanceId);
          const isVerifiedOk = record?.status === "ok" && record.expiresAtMs > refreshedNowMs;
          if (!isVerifiedOk && canExcludeUnverifiedCredits) {
            mergedExclusions.add(candidate.provider.instanceId);
          }
        }

        choice = selectRoutedInstance({
          model: input.modelSelection.model,
          driverKind: resolvedDriver,
          providers: eligibleProviders,
          providerInstances: settings.providerInstances,
          routingSettings: settings.modelRouting,
          nowMs: refreshedNowMs,
          cooldowns,
          preferStickyInstanceId: input.preferStickyInstanceId,
          excludeInstanceIds: mergedExclusions,
        });
      }
    }

    if (!choice) {
      return { modelSelection: input.modelSelection, routed: false, choice: null };
    }

    const chosenProvider = eligibleProviders.find(
      (provider) => provider.instanceId === choice.instanceId,
    );
    const chosenModel = chosenProvider?.models.find((entry) => entry.slug === choice.model);
    const normalizedOptions = normalizeOptionsForModel(input.modelSelection.options, chosenModel);
    const nextSelection: ModelSelection = {
      instanceId: choice.instanceId,
      model: choice.model,
      ...(normalizedOptions ? { options: normalizedOptions } : {}),
    };
    const changed =
      nextSelection.instanceId !== input.modelSelection.instanceId ||
      nextSelection.model !== input.modelSelection.model;
    return {
      modelSelection: nextSelection,
      routed: changed,
      choice,
    };
  });

  const scanLocalCreditLanesInner = Effect.fn("ProviderRoutingService.scanLocalCreditLanesInner")(
    function* () {
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(
          (cause) => new ModelRoutingError({ operation: "scan-credit-lanes", cause }),
        ),
      );
      const exists = yield* fs.exists(localAccountsPath).pipe(Effect.orElseSucceed(() => false));
      if (!exists) {
        return [] as ReadonlyArray<ProviderInstanceId>;
      }
      const rawText = yield* fs
        .readFileString(localAccountsPath)
        .pipe(Effect.orElseSucceed(() => ""));
      const decoded = decodeLocalAccountsFile(rawText);
      if (Option.isNone(decoded)) {
        return [] as ReadonlyArray<ProviderInstanceId>;
      }
      const apiCredits = decoded.value.dispatch?.["api-credits"];
      const lanes = apiCredits?.lanes ?? [];
      const keychainService = apiCredits?.keychainService?.trim() || "claude-api-credits";
      const configDir = apiCredits?.configDir?.trim() || "~/.claude-credits";
      if (lanes.length === 0) {
        return [] as ReadonlyArray<ProviderInstanceId>;
      }

      const excludedPatterns = settings.modelRouting.excludedInstancePatterns;
      if (
        excludedPatterns.some(
          (pattern) =>
            matchesExcludedRoutingPattern(keychainService, pattern) ||
            matchesExcludedRoutingPattern(configDir, pattern),
        )
      ) {
        return [] as ReadonlyArray<ProviderInstanceId>;
      }

      const existingKeychainProviderEntry = Object.entries(settings.secretProviders).find(
        ([, entry]) => entry.kind === KEYCHAIN_PROVIDER_KIND,
      );
      const keychainProviderId = existingKeychainProviderEntry
        ? SecretProviderId.make(existingKeychainProviderEntry[0])
        : KEYCHAIN_PROVIDER_ID;

      const lanesToAdd: Array<{
        readonly instanceId: ProviderInstanceId;
        readonly instance: ProviderInstanceConfig;
      }> = [];

      for (const lane of lanes) {
        const rawAccount = lane.account.trim();
        const accountLabel = rawAccount.replace(/[-_]+credits$/i, "").trim() || rawAccount;
        const keychainAccount = (lane.keychainAccount ?? lane.account).trim();
        const workspace = lane.workspace.trim();
        if (!rawAccount || !keychainAccount || !workspace) continue;

        // Never import any excluded credential (such as Claude IE) into the pool.
        const isExcluded = excludedPatterns.some(
          (pattern) =>
            matchesExcludedRoutingPattern(rawAccount, pattern) ||
            matchesExcludedRoutingPattern(accountLabel, pattern) ||
            matchesExcludedRoutingPattern(keychainAccount, pattern),
        );
        if (isExcluded) continue;

        const instanceId = ProviderInstanceId.make(
          `claude_credits_${sanitizeInstanceSlug(accountLabel)}`,
        );
        if (Object.hasOwn(settings.providerInstances, instanceId)) {
          continue;
        }

        const hasSecret = yield* hasMacOsKeychainItem({
          service: keychainService,
          account: keychainAccount,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        if (!hasSecret) continue;

        lanesToAdd.push({
          instanceId,
          instance: {
            driver: CLAUDE_DRIVER,
            displayName: `Claude API Credits (${accountLabel})`,
            enabled: true,
            routingTier: "credits",
            config: { homePath: configDir },
            environment: [
              {
                name: "CLAUDE_CODE_OAUTH_TOKEN",
                value: {
                  provider: keychainProviderId,
                  reference: `keychain://${keychainService}/${keychainAccount}`,
                },
                sensitive: true,
              },
              {
                name: "ANTHROPIC_CUSTOM_HEADERS",
                value: `anthropic-workspace-id: ${workspace}`,
                sensitive: false,
              },
            ],
          },
        });
      }

      if (lanesToAdd.length === 0) {
        if (!settings.modelRouting.localCreditLanesBootstrapped) {
          yield* serverSettings
            .updateSettings({ modelRouting: { localCreditLanesBootstrapped: true } })
            .pipe(Effect.ignore);
        }
        return [] as ReadonlyArray<ProviderInstanceId>;
      }

      if (!existingKeychainProviderEntry) {
        yield* serverSettings
          .updateSettings({
            secretProviders: {
              [keychainProviderId]: {
                kind: KEYCHAIN_PROVIDER_KIND,
                label: "macOS Keychain",
                config: {},
              },
            },
          })
          .pipe(
            Effect.mapError(
              (cause) => new ModelRoutingError({ operation: "scan-credit-lanes", cause }),
            ),
          );
      }

      const added: Array<ProviderInstanceId> = [];
      for (const lane of lanesToAdd) {
        yield* serverSettings
          .updateProviderInstance({
            operation: "create",
            instanceId: lane.instanceId,
            instance: lane.instance,
          })
          .pipe(
            Effect.mapError(
              (cause) => new ModelRoutingError({ operation: "scan-credit-lanes", cause }),
            ),
          );
        added.push(lane.instanceId);
      }

      yield* serverSettings
        .updateSettings({ modelRouting: { localCreditLanesBootstrapped: true } })
        .pipe(Effect.ignore);

      return added;
    },
  );

  const scanLocalCreditLanes: ProviderRoutingServiceShape["scanLocalCreditLanes"] =
    reconcileLock.withPermits(1)(scanLocalCreditLanesInner());

  const reconcileSotaInner = Effect.fn("ProviderRoutingService.reconcileSotaInner")(function* () {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((cause) => new ModelRoutingError({ operation: "reconcile-sota", cause })),
    );
    if (!settings.modelRouting.enabled) return 0;

    // Grant usageAccess to enabled Antigravity instances that have never answered so EDF routing
    // receives real weekly/5h reset timestamps (never overrides an explicit "denied").
    const grantedAntigravityIds: Array<ProviderInstanceId> = [];
    for (const [rawInstanceId, config] of Object.entries(settings.providerInstances)) {
      if (
        config.driver === ANTIGRAVITY_DRIVER &&
        config.enabled !== false &&
        config.usageAccess === undefined
      ) {
        const instanceId = ProviderInstanceId.make(rawInstanceId);
        const updated = yield* serverSettings
          .updateProviderInstance({
            operation: "upsert",
            instanceId,
            instance: { ...config, usageAccess: "allowed" },
          })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        if (updated) {
          grantedAntigravityIds.push(instanceId);
        }
      }
    }
    for (const instanceId of grantedAntigravityIds) {
      yield* providerRegistry.refreshUsageLimits(instanceId).pipe(Effect.ignore);
    }

    // Warm any cold-start Antigravity account whose usage probe already confirmed sign-in
    // so its real model catalog populates without requiring a manual refresh or first turn.
    if (Option.isSome(instanceRegistryOption)) {
      const currentProviders = yield* providerRegistry.getProviders;
      const coldAntigravityIds = currentProviders
        .filter((provider) => {
          if (provider.driver !== ANTIGRAVITY_DRIVER) return false;
          if (!provider.enabled || !provider.installed) return false;
          if (provider.auth.status === "unauthenticated") return false;
          if (provider.availability === "unavailable") return false;
          if (provider.models.length > 0) return false;
          if (warmedAntigravityIds.has(provider.instanceId)) return false;
          if (
            isInstanceExcludedFromRouting(
              provider.instanceId,
              settings.providerInstances[provider.instanceId],
              provider,
              settings.modelRouting,
            )
          ) {
            return false;
          }
          return (
            provider.auth.status === "authenticated" ||
            Boolean(provider.auth.email?.trim()) ||
            (provider.usageLimits !== undefined &&
              provider.usageLimits.unavailable === undefined &&
              provider.usageLimits.windows.length > 0)
          );
        })
        .map((provider) => provider.instanceId);

      for (const instanceId of coldAntigravityIds) {
        warmedAntigravityIds.add(instanceId);
        const instance = yield* instanceRegistryOption.value
          .getInstance(instanceId)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (instance?.refreshModels) {
          yield* instance
            .refreshModels()
            .pipe(
              Effect.timeoutOption(Duration.seconds(30)),
              Effect.andThen(providerRegistry.refreshInstance(instanceId)),
              Effect.ignoreCause({ log: true }),
            );
        }
      }
    }

    if (!settings.modelRouting.autoIncrementSotaOnBoot) return 0;
    const providers = yield* providerRegistry.getProviders;
    if (providers.length === 0) return 0;

    let upgradedCount = 0;
    let nextDefault = settings.defaultModelSelection;
    let nextFallback = settings.fallbackModelSelection;
    let nextProjectOverrides:
      | Record<string, { readonly defaultModelSelection?: ModelSelection }>
      | undefined;

    if (settings.defaultModelSelection) {
      const upgraded = upgradeModelSelectionToSota({
        selection: settings.defaultModelSelection,
        providers,
        providerInstances: settings.providerInstances,
        routingSettings: settings.modelRouting,
      });
      if (upgraded) {
        nextDefault = upgraded;
        upgradedCount += 1;
      }
    }

    if (settings.fallbackModelSelection) {
      const upgraded = upgradeModelSelectionToSota({
        selection: settings.fallbackModelSelection,
        providers,
        providerInstances: settings.providerInstances,
        routingSettings: settings.modelRouting,
      });
      if (upgraded) {
        nextFallback = upgraded;
        upgradedCount += 1;
      }
    }

    for (const [projectId, override] of Object.entries(settings.projectSettingsOverrides)) {
      if (!override?.defaultModelSelection) continue;
      const upgraded = upgradeModelSelectionToSota({
        selection: override.defaultModelSelection,
        providers,
        providerInstances: settings.providerInstances,
        routingSettings: settings.modelRouting,
      });
      if (upgraded) {
        nextProjectOverrides ??= {};
        nextProjectOverrides[projectId] = { defaultModelSelection: upgraded };
        upgradedCount += 1;
      }
    }

    if (upgradedCount > 0) {
      const patch: ServerSettingsPatch = {
        ...(nextDefault !== settings.defaultModelSelection && nextDefault !== undefined
          ? { defaultModelSelection: nextDefault }
          : {}),
        ...(nextFallback !== settings.fallbackModelSelection && nextFallback !== undefined
          ? { fallbackModelSelection: nextFallback }
          : {}),
        ...(nextProjectOverrides !== undefined
          ? {
              projectSettingsOverrides: nextProjectOverrides as NonNullable<
                ServerSettingsPatch["projectSettingsOverrides"]
              >,
            }
          : {}),
      };
      yield* serverSettings
        .updateSettings(patch)
        .pipe(
          Effect.mapError((cause) => new ModelRoutingError({ operation: "reconcile-sota", cause })),
        );
    }

    return upgradedCount;
  });

  const reconcileSotaSelections: ProviderRoutingServiceShape["reconcileSotaSelections"] =
    reconcileLock.withPermits(1)(reconcileSotaInner());

  const getStatusInner = Effect.fn("ProviderRoutingService.getStatus")(function* () {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((cause) => new ModelRoutingError({ operation: "status", cause })),
    );
    const providers = yield* providerRegistry.getProviders;
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const cooldowns = yield* pruneCooldowns(nowMs, providers);
    const creditProbes = yield* Ref.get(creditProbesRef);

    const isCreditLaneBlocked = (instanceId: ProviderInstanceId) => {
      const probe = creditProbes.get(instanceId);
      return probe !== undefined && probe.status !== "ok";
    };

    const resolvedFamilies = resolveSotaModelFamilies({
      providers,
      providerInstances: settings.providerInstances,
      routingSettings: settings.modelRouting,
    });

    const families: Array<ModelRoutingResolvedFamily> = resolvedFamilies.map((entry) => {
      const modelSlug = entry.model?.slug ?? null;
      const availableInstanceCount =
        modelSlug === null
          ? 0
          : entry.matchingProviders.filter((provider) => {
              const tier = resolveInstanceRoutingTier(
                provider.instanceId,
                settings.providerInstances[provider.instanceId],
                provider,
                settings.modelRouting,
              );
              if (tier === "excluded") return false;
              if (
                activeCooldownFor(cooldowns, provider.instanceId, modelSlug, nowMs, provider) !==
                null
              ) {
                return false;
              }
              if (tier === "credits") return !isCreditLaneBlocked(provider.instanceId);
              return evaluateRoutingQuota(provider, modelSlug, nowMs).status !== "exhausted";
            }).length;

      return {
        familyId: entry.family.familyId,
        driver: entry.family.driver,
        label: entry.family.label,
        modelSlug,
        modelName: entry.model?.name ?? null,
        enabled: entry.enabled,
        availableInstanceCount,
        totalInstanceCount: entry.matchingProviders.length,
        creditLaneCount: entry.creditLaneCount,
      };
    });

    const members: Array<ModelRoutingPoolMember> = providers
      .filter((provider) => POOLED_ROUTING_DRIVERS.has(provider.driver))
      .map((provider) => {
        const instanceConfig = settings.providerInstances[provider.instanceId];
        const tier = resolveInstanceRoutingTier(
          provider.instanceId,
          instanceConfig,
          provider,
          settings.modelRouting,
        );
        const excluded = tier === "excluded";
        const cooldown = cooldowns.get(cooldownLookupKey(provider.instanceId)) ?? null;
        const activeCooldown =
          cooldown &&
          cooldown.untilMs > nowMs &&
          !(provider.driver === ANTIGRAVITY_DRIVER && cooldown.reason === "usage_limit")
            ? cooldown
            : null;
        const creditBlocked = tier === "credits" && isCreditLaneBlocked(provider.instanceId);
        const quota =
          tier === "credits"
            ? {
                status: creditBlocked ? ("exhausted" as const) : ("remaining" as const),
                remainingPercent: null,
                allotmentResetAtMs: null,
                weeklyResetAtMs: null,
              }
            : evaluateRoutingQuota(provider, null, nowMs);
        const ready =
          !excluded &&
          provider.enabled &&
          provider.installed &&
          provider.auth.status !== "unauthenticated" &&
          provider.availability !== "unavailable" &&
          activeCooldown === null &&
          quota.status !== "exhausted";

        return {
          instanceId: provider.instanceId,
          driver: provider.driver,
          displayName: provider.displayName ?? instanceConfig?.displayName ?? provider.instanceId,
          tier,
          excluded,
          ready,
          remainingPercent: quota.remainingPercent,
          weeklyResetsAt:
            quota.allotmentResetAtMs !== null ? formatEpochIso(quota.allotmentResetAtMs) : null,
          cooldownUntil: activeCooldown ? formatEpochIso(activeCooldown.untilMs) : null,
          cooldownReason:
            activeCooldown?.reason ?? (creditBlocked ? ("credit_exhausted" as const) : null),
        };
      })
      .toSorted((left, right) => {
        if (left.driver !== right.driver) return left.driver.localeCompare(right.driver);
        const tierOrder = { credits: 0, subscription: 1, excluded: 2 } as const;
        if (tierOrder[left.tier] !== tierOrder[right.tier]) {
          return tierOrder[left.tier] - tierOrder[right.tier];
        }
        const leftReset = parseIsoMs(left.weeklyResetsAt) ?? Number.POSITIVE_INFINITY;
        const rightReset = parseIsoMs(right.weeklyResetsAt) ?? Number.POSITIVE_INFINITY;
        if (leftReset !== rightReset) return leftReset - rightReset;
        return left.displayName.localeCompare(right.displayName);
      });

    const cooldownList: Array<ModelRoutingCooldownEntry> = [];
    for (const [key, entry] of cooldowns.entries()) {
      if (entry.untilMs > nowMs) {
        cooldownList.push(parseCooldownEntry(key, entry));
      }
    }

    return {
      checkedAt: DateTime.formatIso(now),
      families,
      members,
      cooldowns: cooldownList,
    };
  });
  const getStatus: ProviderRoutingServiceShape["getStatus"] = getStatusInner();

  const decorateProviders: ProviderRoutingServiceShape["decorateProviders"] = Effect.fn(
    "ProviderRoutingService.decorateProviders",
  )(function* (providers) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const cooldowns = yield* pruneCooldowns(nowMs, providers);
    const holds = yield* activeHolds(nowMs, providers);
    const creditProbes = yield* Ref.get(creditProbesRef);

    return providers.map((provider) => {
      const resumeHolds = [...holds].flatMap(([key, hold]) => {
        const { instanceId, model } = splitCooldownKey(key);
        return instanceId === String(provider.instanceId)
          ? [{ ...(model ? { model } : {}), until: formatEpochIso(hold.untilMs) }]
          : [];
      });
      const instanceConfig = settings?.providerInstances[provider.instanceId];
      const tier =
        settings !== undefined
          ? resolveInstanceRoutingTier(
              provider.instanceId,
              instanceConfig,
              provider,
              settings.modelRouting,
            )
          : (instanceConfig?.routingTier ?? "subscription");

      const wholeCooldown = cooldowns.get(cooldownLookupKey(provider.instanceId));
      const activeWholeCooldown =
        wholeCooldown !== undefined &&
        wholeCooldown.untilMs > nowMs &&
        !(provider.driver === ANTIGRAVITY_DRIVER && wholeCooldown.reason === "usage_limit")
          ? wholeCooldown
          : undefined;

      const modelPrefix = `${provider.instanceId}\0`;
      let modelCooldowns: Record<string, ServerProviderRoutingModelCooldown> | undefined;
      for (const [key, entry] of cooldowns.entries()) {
        if (entry.untilMs <= nowMs || !key.startsWith(modelPrefix)) continue;
        const model = key.slice(modelPrefix.length);
        if (!model) continue;
        modelCooldowns ??= {};
        modelCooldowns[model] = {
          until: formatEpochIso(entry.untilMs),
          reason: entry.reason,
          ...(entry.recordedAtMs !== undefined
            ? { recordedAt: formatEpochIso(entry.recordedAtMs) }
            : {}),
        };
      }

      const probe = tier === "credits" ? creditProbes.get(provider.instanceId) : undefined;
      const creditStatus =
        tier !== "credits"
          ? undefined
          : probe !== undefined
            ? probe.status
            : activeWholeCooldown?.reason === "credit_exhausted"
              ? ("exhausted" as const)
              : undefined;

      if (
        creditStatus === undefined &&
        activeWholeCooldown === undefined &&
        modelCooldowns === undefined &&
        resumeHolds.length === 0
      ) {
        if (provider.routingState === undefined) return provider;
        const { routingState: _removed, ...rest } = provider;
        return rest;
      }

      const routingState: ServerProviderRoutingState = {
        ...(creditStatus !== undefined ? { creditStatus } : {}),
        ...(activeWholeCooldown !== undefined
          ? {
              cooldownUntil: formatEpochIso(activeWholeCooldown.untilMs),
              cooldownReason: activeWholeCooldown.reason,
              ...(activeWholeCooldown.recordedAtMs !== undefined
                ? { cooldownRecordedAt: formatEpochIso(activeWholeCooldown.recordedAtMs) }
                : {}),
            }
          : {}),
        ...(modelCooldowns !== undefined ? { modelCooldowns } : {}),
        ...(resumeHolds.length > 0 ? { resumeHolds } : {}),
      };
      return { ...provider, routingState };
    });
  });

  const runAction: ProviderRoutingServiceShape["runAction"] = Effect.fn(
    "ProviderRoutingService.runAction",
  )(function* (input) {
    let addedCreditLaneIds: ReadonlyArray<ProviderInstanceId> = [];
    let upgradedSelections = 0;

    switch (input.action) {
      case "clearCooldown":
        yield* clearCooldown(input.instanceId);
        yield* Effect.forkIn(
          withoutParentSpan(warmCreditLanes().pipe(Effect.ignoreCause({ log: true }))),
          serviceScope,
        );
        break;
      case "scanLocalCreditLanes":
        addedCreditLaneIds = yield* scanLocalCreditLanes;
        if (addedCreditLaneIds.length > 0) {
          yield* providerRegistry.refresh(CLAUDE_DRIVER).pipe(Effect.ignore);
          yield* Effect.forkIn(
            withoutParentSpan(warmCreditLanes().pipe(Effect.ignoreCause({ log: true }))),
            serviceScope,
          );
        }
        break;
      case "reconcileSota":
        yield* providerRegistry.refreshModelCatalog.pipe(Effect.ignore);
        upgradedSelections = yield* reconcileSotaSelections;
        break;
    }

    const status = yield* getStatus;
    return {
      status,
      addedCreditLaneIds,
      upgradedSelections,
    };
  });

  if (options?.disableBackgroundReconcile !== true) {
    const bootReconcile = reconcileLock.withPermits(1)(
      Effect.gen(function* () {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.orElseSucceed(() => undefined),
        );
        if (!settings?.modelRouting.enabled) return;

        const hasCreditLane = Object.values(settings.providerInstances).some(
          (instance) => instance.routingTier === "credits",
        );
        if (
          settings.modelRouting.preferApiCreditsFirst &&
          !settings.modelRouting.localCreditLanesBootstrapped &&
          !hasCreditLane
        ) {
          yield* scanLocalCreditLanesInner().pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("ProviderRoutingService boot credit-lane scan failed", { cause }),
            ),
          );
        }

        yield* reconcileSotaInner().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("ProviderRoutingService boot SOTA reconcile failed", { cause }),
          ),
        );

        yield* warmCreditLanes().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("ProviderRoutingService boot credit-lane probe failed", { cause }),
          ),
        );
      }),
    );

    yield* forkParked(bootReconcile);
    // Re-run SOTA auto-increment and probe any newly appeared credit lanes once provider snapshots settle.
    yield* forkParked(
      providerRegistry.streamChanges.pipe(
        Stream.debounce(Duration.seconds(3)),
        Stream.runForEach(() =>
          Effect.gen(function* () {
            const latestProviders = yield* providerRegistry.getProviders;
            const latestNowMs = DateTime.toEpochMillis(yield* DateTime.now);
            yield* pruneCooldowns(latestNowMs, latestProviders);
          }).pipe(
            Effect.andThen(reconcileSotaSelections),
            Effect.andThen(warmCreditLanes()),
            Effect.ignoreCause({ log: true }),
          ),
        ),
      ),
    );
  }

  return {
    resolveModelSelection,
    pooledLoginAvailability: pooledAvailability,
    recordLimitHit,
    clearUsageLimitCooldown,
    clearCooldown,
    getStatus,
    decorateProviders,
    get streamChanges() {
      return Stream.fromPubSub(routingChangesPubSub);
    },
    scanLocalCreditLanes,
    reconcileSotaSelections,
    runAction,
  } satisfies ProviderRoutingServiceShape;
});

export const makeLayer = (options?: ProviderRoutingServiceOptions) =>
  Layer.effect(ProviderRoutingService, make(options));

export const layer = makeLayer();
