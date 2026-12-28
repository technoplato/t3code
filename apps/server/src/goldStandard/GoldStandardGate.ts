import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/**
 * Compiled build-time gate for Gold Standard mode.
 * Stays false until Gold Standard passes independent review and a reviewed rollout.
 */
export const GOLD_STANDARD_BUILD_ENABLED = false;

const BUILD_GATE_BRAND = Symbol("GoldStandardBuildGate.brand");

export class GoldStandardBuildGate extends Context.Service<
  GoldStandardBuildGate,
  { readonly enabled: boolean; readonly [BUILD_GATE_BRAND]: true }
>()("t3/goldStandard/GoldStandardGate/GoldStandardBuildGate") {
  /** Test-only layer to exercise the "on" branch alongside settings.goldStandardEnabled. */
  static readonly layerTest = (enabled: boolean) =>
    Layer.succeed(GoldStandardBuildGate, { enabled, [BUILD_GATE_BRAND]: true });
}

/** Reads the compiled build gate (overridable only via GoldStandardBuildGate.layerTest). */
export const isGoldStandardBuildEnabled: Effect.Effect<boolean> = Effect.map(
  Effect.serviceOption(GoldStandardBuildGate),
  (gate) =>
    Option.isSome(gate) && gate.value[BUILD_GATE_BRAND] === true
      ? gate.value.enabled
      : GOLD_STANDARD_BUILD_ENABLED,
);

/** Module-private two-key check so callers outside this file cannot pass a buildEnabled override. */
function isGoldStandardEnabledForSettings(
  settings: Pick<ServerSettings, "goldStandardEnabled"> | null | undefined,
  buildEnabled: boolean,
): boolean {
  return buildEnabled === true && settings?.goldStandardEnabled === true;
}

/** Module-private stored-mode rule shared by every store decoder and store writer. */
function maskGoldStandardMode<T extends string>(mode: T, buildEnabled: boolean): T {
  return buildEnabled !== true && mode === "gold-standard" ? ("default" as T) : mode;
}

function maskStoredThreadValue<T extends { readonly interactionMode: ProviderInteractionMode }>(
  thread: T,
  buildEnabled: boolean,
): T {
  if (buildEnabled === true || thread.interactionMode !== "gold-standard") return thread;
  return { ...thread, interactionMode: "default" as const };
}

function maskStoredAttemptValue<
  T extends {
    readonly startedModes?:
      | { readonly interactionMode: ProviderInteractionMode }
      | null
      | undefined;
  },
>(attempt: T, buildEnabled: boolean): T {
  if (buildEnabled === true || attempt.startedModes?.interactionMode !== "gold-standard") {
    return attempt;
  }
  return {
    ...attempt,
    startedModes: {
      ...attempt.startedModes,
      interactionMode: "default" as const,
    },
  };
}

function maskStoredEventValue(
  event: OrchestrationV2DomainEvent,
  buildEnabled: boolean,
): OrchestrationV2DomainEvent {
  if (buildEnabled === true) return event;
  const payload = event.payload as {
    readonly interactionMode?: unknown;
    readonly startedModes?: { readonly interactionMode?: unknown } | null | undefined;
  };
  if (payload.interactionMode === "gold-standard") {
    return {
      ...event,
      payload: {
        ...event.payload,
        interactionMode: "default" as const,
      },
    } as OrchestrationV2DomainEvent;
  }
  if (payload.startedModes?.interactionMode === "gold-standard") {
    return {
      ...event,
      payload: {
        ...event.payload,
        startedModes: {
          ...payload.startedModes,
          interactionMode: "default" as const,
        },
      },
    } as OrchestrationV2DomainEvent;
  }
  return event;
}

export interface StoredInteractionModeCodec {
  readonly maskMode: <T extends string>(mode: T) => T;
  readonly maskThread: <T extends { readonly interactionMode: ProviderInteractionMode }>(
    thread: T,
  ) => T;
  readonly maskAttempt: <
    T extends {
      readonly startedModes?:
        | { readonly interactionMode: ProviderInteractionMode }
        | null
        | undefined;
    },
  >(
    attempt: T,
  ) => T;
  readonly maskEvent: (event: OrchestrationV2DomainEvent) => OrchestrationV2DomainEvent;
  readonly maskScheduledTask: <T extends { readonly interactionMode: ProviderInteractionMode }>(
    task: T,
  ) => T;
}

/**
 * Single server-side codec for decoding and storing interaction modes.
 * While the compiled build gate is false, no stored mode is read or written as `gold-standard`.
 */
export const makeStoredInteractionModeCodec: Effect.Effect<StoredInteractionModeCodec> = Effect.map(
  isGoldStandardBuildEnabled,
  (buildEnabled): StoredInteractionModeCodec => ({
    maskMode: (mode) => maskGoldStandardMode(mode, buildEnabled),
    maskThread: (thread) => maskStoredThreadValue(thread, buildEnabled),
    maskAttempt: (attempt) => maskStoredAttemptValue(attempt, buildEnabled),
    maskEvent: (event) => maskStoredEventValue(event, buildEnabled),
    maskScheduledTask: (task) => maskStoredThreadValue(task, buildEnabled),
  }),
);

/** Masks a single stored interaction mode value against the compiled build gate. */
export const maskStoredInteractionMode = <T extends string>(mode: T): Effect.Effect<T> =>
  Effect.map(isGoldStandardBuildEnabled, (buildEnabled) =>
    maskGoldStandardMode(mode, buildEnabled),
  );

/** Masks a single stored scheduled task against the compiled build gate. */
export const maskStoredScheduledTask = <
  T extends { readonly interactionMode: ProviderInteractionMode },
>(
  task: T,
): Effect.Effect<T> =>
  Effect.map(isGoldStandardBuildEnabled, (buildEnabled) =>
    maskStoredThreadValue(task, buildEnabled),
  );

/**
 * Builds a settings clamper bound to the compiled build gate (no caller-supplied boolean).
 * While the build gate is false, clamps `goldStandardEnabled` to false unconditionally.
 */
export const makeGoldStandardSettingsClamper: Effect.Effect<
  <T extends Pick<ServerSettings, "goldStandardEnabled">>(settings: T) => T
> = Effect.map(
  isGoldStandardBuildEnabled,
  (buildEnabled) =>
    <T extends Pick<ServerSettings, "goldStandardEnabled">>(settings: T): T => ({
      ...settings,
      goldStandardEnabled: isGoldStandardEnabledForSettings(settings, buildEnabled),
    }),
);

/** Clamps a single settings value against the compiled build gate (no caller-supplied boolean). */
export const clampGoldStandardSettings = <T extends Pick<ServerSettings, "goldStandardEnabled">>(
  settings: T,
): Effect.Effect<T> =>
  Effect.map(isGoldStandardBuildEnabled, (buildEnabled) => ({
    ...settings,
    goldStandardEnabled: isGoldStandardEnabledForSettings(settings, buildEnabled),
  }));

/**
 * Single server-side two-key gate bound inside a service or layer constructor.
 * While the compiled build gate is false, returns false unconditionally and ignores settings.
 */
export const makeGoldStandardGate = <E>(
  settingsService: Option.Option<{
    readonly getSettings: Effect.Effect<Pick<ServerSettings, "goldStandardEnabled">, E>;
  }>,
): Effect.Effect<Effect.Effect<boolean>> =>
  Effect.map(isGoldStandardBuildEnabled, (buildEnabled) => {
    if (!buildEnabled) return Effect.succeed(false);
    if (Option.isNone(settingsService)) return Effect.succeed(false);
    return settingsService.value.getSettings.pipe(
      Effect.map((settings) => isGoldStandardEnabledForSettings(settings, buildEnabled)),
      Effect.orElseSucceed(() => false),
    );
  });
