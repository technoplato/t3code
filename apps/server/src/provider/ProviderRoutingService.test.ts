import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_MODEL_ROUTING_SETTINGS } from "@t3tools/contracts/modelRouting";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as ProviderRouting from "./ProviderRoutingService.ts";
import * as ProviderRegistryMock from "./testUtils/providerRegistryMock.ts";

const CLAUDE = ProviderDriverKind.make("claudeAgent");
const ANTIGRAVITY = ProviderDriverKind.make("antigravity");

const CLAUDE_MODELS: ServerProvider["models"] = [
  { slug: "claude-opus-5-6", name: "Claude Opus 5.6", isCustom: false, capabilities: null },
  { slug: "claude-fable-5-2", name: "Claude Fable 5.2", isCustom: false, capabilities: null },
  { slug: "claude-haiku-5-5", name: "Claude Haiku 5.5", isCustom: false, capabilities: null },
];

const ANTIGRAVITY_MODELS: ServerProvider["models"] = [
  { slug: "gemini-4-neon", name: "Gemini Neon", isCustom: false, capabilities: null },
  { slug: "gemini-4-carbon", name: "Gemini Carbon", isCustom: false, capabilities: null },
  { slug: "gemini-4-hydrogen", name: "Gemini Hydrogen", isCustom: false, capabilities: null },
  { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: null },
];

function makeAntigravityProvider(id: string, overrides?: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ANTIGRAVITY,
    displayName: id,
    enabled: true,
    installed: true,
    version: "1.6.0",
    status: "ready",
    auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
    checkedAt: "2026-12-27T21:54:00.000Z",
    models: ANTIGRAVITY_MODELS,
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeClaudeProvider(id: string, overrides?: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: CLAUDE,
    displayName: id,
    enabled: true,
    installed: true,
    version: "2.1.354",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-21T21:30:00.000Z",
    models: CLAUDE_MODELS,
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const serializeExpiredCreditState = (nowMs: number): string =>
  JSON.stringify({
    version: 1,
    cooldowns: {
      claude_credits_a: { untilMs: nowMs - 10_000, reason: "credit_exhausted" },
    },
    creditProbes: {
      claude_credits_a: {
        status: "exhausted",
        checkedAtMs: nowMs - 3_610_000,
        expiresAtMs: nowMs - 10_000,
      },
    },
  });

const makeTempStateFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-provider-routing-test-" });
  return path.join(dir, "model-routing-state.json");
});

function makeRoutingLayer(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly stateFilePath: string;
  readonly probeCreditLane: NonNullable<
    ProviderRouting.ProviderRoutingServiceOptions["probeCreditLane"]
  >;
  readonly onCreditProbeSettled?:
    | ProviderRouting.ProviderRoutingServiceOptions["onCreditProbeSettled"]
    | undefined;
  readonly apiCreditsCooldownMinutes?: number;
}) {
  const settingsLayer = ServerSettings.layerTest({
    providerInstances: input.providerInstances,
    modelRouting: {
      ...DEFAULT_MODEL_ROUTING_SETTINGS,
      localCreditLanesBootstrapped: true,
      ...(input.apiCreditsCooldownMinutes !== undefined
        ? { apiCreditsCooldownMinutes: input.apiCreditsCooldownMinutes }
        : {}),
    },
  });
  const registryLayer = ProviderRegistryMock.layer(input.providers);
  return ProviderRouting.makeLayer({
    stateFilePath: input.stateFilePath,
    disableBackgroundReconcile: true,
    probeCreditLane: input.probeCreditLane,
    onCreditProbeSettled: input.onCreditProbeSettled,
  }).pipe(Layer.provide(Layer.mergeAll(settingsLayer, registryLayer, NodeServices.layer)));
}

it.layer(NodeServices.layer)("ProviderRoutingService", (it) => {
  it("classifies real Claude CLI credit-probe JSON results accurately", () => {
    assert.deepStrictEqual(
      ProviderRouting.parseClaudeCreditProbeOutput({
        code: 1,
        stdout: JSON.stringify([
          { type: "system", subtype: "init", model: "claude-haiku-5-5" },
          {
            type: "result",
            subtype: "success",
            is_error: true,
            api_error_status: 400,
            result: "Credit balance is too low · Add funds: clau.de/add-funds",
          },
        ]),
        stderr: "",
      }),
      {
        status: "exhausted",
        detail: "Credit balance is too low · Add funds: clau.de/add-funds",
      },
    );

    assert.deepStrictEqual(
      ProviderRouting.parseClaudeCreditProbeOutput({
        code: 1,
        stdout: JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: true,
          result: "Not logged in · Please run /login",
        }),
        stderr: "",
      }),
      {
        status: "unavailable",
        detail: "Not logged in · Please run /login",
      },
    );

    assert.deepStrictEqual(
      ProviderRouting.parseClaudeCreditProbeOutput({
        code: 0,
        stdout: JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "OK",
        }),
        stderr: "",
      }),
      { status: "ok" },
    );
  });

  it.effect(
    "skips all exhausted credit lanes on the very first turn and lands directly on the soonest-reset subscription",
    () =>
      Effect.gen(function* () {
        const stateFilePath = yield* makeTempStateFile;
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
        const futureSoon = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 2 * 24 * 60 * 60 * 1000));
        const futureLater = DateTime.formatIso(
          DateTime.makeUnsafe(nowMs + 5 * 24 * 60 * 60 * 1000),
        );
        const providers = [
          makeClaudeProvider("claude_credits_apple-login"),
          makeClaudeProvider("claude_credits_halfjew22"),
          makeClaudeProvider("claude_credits_ld"),
          makeClaudeProvider("claude_halfjew22", {
            usageLimits: {
              checkedAt: nowIso,
              windows: [
                {
                  id: "seven_day",
                  kind: "weekly",
                  label: "Weekly",
                  usedPercent: 55,
                  resetsAt: futureSoon,
                },
              ],
            },
          }),
          makeClaudeProvider("claude_ld", {
            usageLimits: {
              checkedAt: nowIso,
              windows: [
                {
                  id: "seven_day",
                  kind: "weekly",
                  label: "Weekly",
                  usedPercent: 51,
                  resetsAt: futureLater,
                },
              ],
            },
          }),
        ];
        const providerInstances: Record<string, ProviderInstanceConfig> = {
          "claude_credits_apple-login": { driver: CLAUDE, routingTier: "credits" },
          claude_credits_halfjew22: { driver: CLAUDE, routingTier: "credits" },
          claude_credits_ld: { driver: CLAUDE, routingTier: "credits" },
          claude_halfjew22: { driver: CLAUDE },
          claude_ld: { driver: CLAUDE },
        };
        const probed: Array<string> = [];

        const layer = makeRoutingLayer({
          providers,
          providerInstances,
          stateFilePath,
          probeCreditLane: (input) =>
            Effect.sync(() => {
              probed.push(String(input.instanceId));
              return {
                status: "exhausted" as const,
                detail: "Credit balance is too low · Add funds: clau.de/add-funds",
              };
            }),
        });

        const first = yield* Effect.gen(function* () {
          const routing = yield* ProviderRouting.ProviderRoutingService;
          const resolved = yield* routing.resolveModelSelection({
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_credits_apple-login"),
              model: "claude-opus-5-6",
            },
          });
          const status = yield* routing.getStatus;
          return { resolved, status };
        }).pipe(Effect.provide(layer));

        assert.strictEqual(first.resolved.modelSelection.instanceId, "claude_halfjew22");
        assert.strictEqual(first.resolved.choice?.reason, "earliest_reset");
        assert.deepStrictEqual(probed.toSorted(), [
          "claude_credits_apple-login",
          "claude_credits_halfjew22",
          "claude_credits_ld",
        ]);
        const creditMembers = first.status.members.filter((m) => m.tier === "credits");
        assert.isTrue(
          creditMembers.every((m) => !m.ready && m.cooldownReason === "credit_exhausted"),
        );

        // A brand-new service instance (simulating server restart) loads persisted cooldowns
        // and immediately picks claude_halfjew22 without re-probing any dead credit lane.
        const restartProbes: Array<string> = [];
        const restartedLayer = makeRoutingLayer({
          providers,
          providerInstances,
          stateFilePath,
          probeCreditLane: (input) =>
            Effect.sync(() => {
              restartProbes.push(String(input.instanceId));
              return { status: "exhausted" as const };
            }),
        });

        const afterRestart = yield* Effect.gen(function* () {
          const routing = yield* ProviderRouting.ProviderRoutingService;
          return yield* routing.resolveModelSelection({
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_credits_apple-login"),
              model: "claude-opus-5-6",
            },
          });
        }).pipe(Effect.provide(restartedLayer));

        assert.strictEqual(afterRestart.modelSelection.instanceId, "claude_halfjew22");
        assert.deepStrictEqual(restartProbes, []);
      }),
  );

  it.effect(
    "routes straight to the first funded credit lane and caches its ok status across turns",
    () =>
      Effect.gen(function* () {
        const stateFilePath = yield* makeTempStateFile;
        const providers = [
          makeClaudeProvider("claude_credits_a"),
          makeClaudeProvider("claude_credits_b"),
          makeClaudeProvider("claude_sub"),
        ];
        const providerInstances: Record<string, ProviderInstanceConfig> = {
          claude_credits_a: { driver: CLAUDE, routingTier: "credits" },
          claude_credits_b: { driver: CLAUDE, routingTier: "credits" },
          claude_sub: { driver: CLAUDE },
        };
        let probeCalls = 0;

        const layer = makeRoutingLayer({
          providers,
          providerInstances,
          stateFilePath,
          probeCreditLane: (input) =>
            Effect.sync(() => {
              probeCalls += 1;
              return input.instanceId === "claude_credits_b"
                ? { status: "ok" as const }
                : { status: "exhausted" as const };
            }),
        });

        const results = yield* Effect.gen(function* () {
          const routing = yield* ProviderRouting.ProviderRoutingService;
          const first = yield* routing.resolveModelSelection({
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_sub"),
              model: "claude-opus-5-6",
            },
          });
          const countAfterFirst = probeCalls;
          const second = yield* routing.resolveModelSelection({
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_sub"),
              model: "claude-opus-5-6",
            },
          });
          return { first, second, countAfterFirst, countAfterSecond: probeCalls };
        }).pipe(Effect.provide(layer));

        assert.strictEqual(results.first.modelSelection.instanceId, "claude_credits_b");
        assert.strictEqual(results.first.choice?.reason, "credits");
        assert.strictEqual(results.second.modelSelection.instanceId, "claude_credits_b");
        assert.strictEqual(results.countAfterFirst, 2);
        assert.strictEqual(results.countAfterSecond, 2);
      }),
  );

  it.effect(
    "re-probes expired exhausted credit lanes silently in the background without routing the user turn into them",
    () =>
      Effect.gen(function* () {
        const stateFilePath = yield* makeTempStateFile;
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const fs = yield* FileSystem.FileSystem;
        // Seed persisted state where the credit lane was previously exhausted and its cooldown already expired.
        yield* fs.writeFileString(stateFilePath, serializeExpiredCreditState(nowMs));

        const providers = [
          makeClaudeProvider("claude_credits_a"),
          makeClaudeProvider("claude_sub"),
        ];
        const providerInstances: Record<string, ProviderInstanceConfig> = {
          claude_credits_a: { driver: CLAUDE, routingTier: "credits" },
          claude_sub: { driver: CLAUDE },
        };

        const bgSettled = yield* Deferred.make<void>();
        const layer = makeRoutingLayer({
          providers,
          providerInstances,
          stateFilePath,
          probeCreditLane: () => Effect.succeed({ status: "ok" as const }),
          onCreditProbeSettled: () => Deferred.succeed(bgSettled, undefined).pipe(Effect.asVoid),
        });

        const outcome = yield* Effect.gen(function* () {
          const routing = yield* ProviderRouting.ProviderRoutingService;
          // Immediate turn skips the previously-exhausted lane and uses the ready subscription.
          const immediate = yield* routing.resolveModelSelection({
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_credits_a"),
              model: "claude-opus-5-6",
            },
          });
          // Once the silent background re-probe finishes and sees credits were topped up,
          // the next turn uses the funded credit lane automatically.
          yield* Deferred.await(bgSettled);
          const afterTopUp = yield* routing.resolveModelSelection({
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_sub"),
              model: "claude-opus-5-6",
            },
          });
          return { immediate, afterTopUp };
        }).pipe(Effect.provide(layer));

        assert.strictEqual(outcome.immediate.modelSelection.instanceId, "claude_sub");
        assert.strictEqual(outcome.afterTopUp.modelSelection.instanceId, "claude_credits_a");
        assert.strictEqual(outcome.afterTopUp.choice?.reason, "credits");
      }),
  );

  it.effect(
    "normalizes credit-lane usage_limit hits to credit_exhausted and clears both cooldown and probe on clearCooldown",
    () =>
      Effect.gen(function* () {
        const stateFilePath = yield* makeTempStateFile;
        const providers = [
          makeClaudeProvider("claude_credits_a"),
          makeClaudeProvider("claude_sub"),
        ];
        const providerInstances: Record<string, ProviderInstanceConfig> = {
          claude_credits_a: { driver: CLAUDE, routingTier: "credits" },
          claude_sub: { driver: CLAUDE },
        };
        let probeCount = 0;

        const layer = makeRoutingLayer({
          providers,
          providerInstances,
          stateFilePath,
          probeCreditLane: () =>
            Effect.sync(() => {
              probeCount += 1;
              return { status: "ok" as const };
            }),
        });

        const outcome = yield* Effect.gen(function* () {
          const routing = yield* ProviderRouting.ProviderRoutingService;
          yield* routing.recordLimitHit({
            instanceId: ProviderInstanceId.make("claude_credits_a"),
            reason: "usage_limit",
          });
          const statusWhileBlocked = yield* routing.getStatus;
          const routedWhileBlocked = yield* routing.resolveModelSelection({
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_credits_a"),
              model: "claude-opus-5-6",
            },
          });
          yield* routing.clearCooldown(ProviderInstanceId.make("claude_credits_a"));
          const routedAfterClear = yield* routing.resolveModelSelection({
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_sub"),
              model: "claude-opus-5-6",
            },
          });
          return { statusWhileBlocked, routedWhileBlocked, routedAfterClear, probeCount };
        }).pipe(Effect.provide(layer));

        const creditMember = outcome.statusWhileBlocked.members.find(
          (m) => m.instanceId === "claude_credits_a",
        );
        assert.strictEqual(creditMember?.ready, false);
        assert.strictEqual(creditMember?.cooldownReason, "credit_exhausted");
        assert.strictEqual(outcome.routedWhileBlocked.modelSelection.instanceId, "claude_sub");
        assert.strictEqual(outcome.routedAfterClear.modelSelection.instanceId, "claude_credits_a");
        assert.strictEqual(outcome.probeCount, 1);
      }),
  );

  it.effect(
    "decorates ServerProvider snapshots with credit exhaustion and cooldown routingState",
    () =>
      Effect.gen(function* () {
        const stateFilePath = yield* makeTempStateFile;
        const providers = [
          makeClaudeProvider("claude_credits_a"),
          makeClaudeProvider("claude_sub"),
        ];
        const providerInstances: Record<string, ProviderInstanceConfig> = {
          claude_credits_a: { driver: CLAUDE, routingTier: "credits" },
          claude_sub: { driver: CLAUDE },
        };

        const layer = makeRoutingLayer({
          providers,
          providerInstances,
          stateFilePath,
          probeCreditLane: () =>
            Effect.succeed({ status: "exhausted" as const, detail: "Credit balance is too low" }),
        });

        const outcome = yield* Effect.gen(function* () {
          const routing = yield* ProviderRouting.ProviderRoutingService;
          yield* routing.recordLimitHit({
            instanceId: ProviderInstanceId.make("claude_credits_a"),
            reason: "credit_exhausted",
          });
          yield* routing.recordLimitHit({
            instanceId: ProviderInstanceId.make("claude_sub"),
            model: "claude-fable-5-2",
            reason: "model_unsupported",
          });
          const decorated = yield* routing.decorateProviders(providers);
          yield* routing.clearCooldown();
          const cleared = yield* routing.decorateProviders(providers);
          return { decorated, cleared };
        }).pipe(Effect.provide(layer));

        const decoratedCredit = outcome.decorated.find((p) => p.instanceId === "claude_credits_a");
        const decoratedSub = outcome.decorated.find((p) => p.instanceId === "claude_sub");
        assert.strictEqual(decoratedCredit?.routingState?.creditStatus, "exhausted");
        assert.strictEqual(decoratedCredit?.routingState?.cooldownReason, "credit_exhausted");
        assert.ok(decoratedCredit?.routingState?.cooldownUntil);
        assert.strictEqual(
          decoratedSub?.routingState?.modelCooldowns?.["claude-fable-5-2"]?.reason,
          "model_unsupported",
        );

        const clearedCredit = outcome.cleared.find((p) => p.instanceId === "claude_credits_a");
        const clearedSub = outcome.cleared.find((p) => p.instanceId === "claude_sub");
        assert.strictEqual(clearedCredit?.routingState, undefined);
        assert.strictEqual(clearedSub?.routingState, undefined);
      }),
  );

  it.effect("a refused login stays off server restarts, not user messages, across a restart", () =>
    Effect.gen(function* () {
      const stateFilePath = yield* makeTempStateFile;
      const now = yield* DateTime.now;
      const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 3 }));
      const login = ProviderInstanceId.make("claude_a");
      const model = "claude-opus-5-6";
      // Read just after the refusal, and still showing 96% left.
      const reading = {
        usageLimits: {
          checkedAt: DateTime.formatIso(DateTime.add(now, { seconds: 1 })),
          windows: [
            {
              id: "five_hour",
              kind: "session" as const,
              label: "Session",
              usedPercent: 4,
              resetsAt: DateTime.formatIso(DateTime.add(now, { hours: 5 })),
            },
          ],
        },
      };
      const layer = makeRoutingLayer({
        providers: [makeClaudeProvider("claude_a", reading)],
        providerInstances: { claude_a: { driver: CLAUDE } },
        stateFilePath,
        probeCreditLane: () => Effect.succeed({ status: "ok" as const }),
      });
      const looks = Effect.gen(function* () {
        const routing = yield* ProviderRouting.ProviderRoutingService;
        const modelSelection = { instanceId: login, model };
        const pool = yield* routing.pooledLoginAvailability({
          projectId: ProjectId.make("project"),
          modelSelection,
        });
        const [provider] = yield* routing.decorateProviders([
          makeClaudeProvider("claude_a", reading),
        ]);
        const { choice } = yield* routing.resolveModelSelection({ modelSelection });
        return {
          restartsAt: pool?.availableAtMs,
          shown: provider?.routingState?.resumeHolds,
          userMessage: choice?.candidates[0]?.cooldown ?? null,
        };
      });
      const held = {
        restartsAt: Date.parse(resetAt),
        shown: [{ until: resetAt }],
        userMessage: null,
      };

      yield* Effect.gen(function* () {
        const routing = yield* ProviderRouting.ProviderRoutingService;
        yield* routing.recordLimitHit({ instanceId: login, model, resetAt, reason: "usage_limit" });
        yield* TestClock.adjust("2 seconds");
        assert.deepEqual(yield* looks, held);
      }).pipe(Effect.provide(layer));
      assert.deepEqual(yield* looks.pipe(Effect.provide(layer)), held);
      yield* TestClock.adjust("3 hours");
      const after = yield* looks.pipe(Effect.provide(layer));
      assert.isUndefined(after.shown);
      assert.isBelow(after.restartsAt!, Date.parse(resetAt) + 3_000);
    }),
  );

  it.effect("keeps a thread off a refused login until the refusal ends, then returns it", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const inHours = (hours: number) => DateTime.formatIso(DateTime.add(now, { hours }));
      const login = (id: string, weekResetsInHours: number) =>
        makeAntigravityProvider(id, {
          usageLimits: {
            // Newer than the refusal and still showing 11% left, which lifts the cooldown.
            checkedAt: DateTime.formatIso(DateTime.add(now, { seconds: 1 })),
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                label: "Session",
                usedPercent: 89,
                resetsAt: inHours(2),
              },
              {
                id: "gemini-weekly",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 39,
                resetsAt: inHours(weekResetsInHours),
              },
            ],
          },
        });
      const layer = makeRoutingLayer({
        providers: [login("antigravity_late", 101), login("antigravity_soon", 15)],
        providerInstances: {
          antigravity_late: { driver: ANTIGRAVITY },
          antigravity_soon: { driver: ANTIGRAVITY },
        },
        stateFilePath: yield* makeTempStateFile,
        probeCreditLane: () => Effect.succeed({ status: "ok" as const }),
      });

      yield* Effect.gen(function* () {
        const routing = yield* ProviderRouting.ProviderRoutingService;
        const model = "gemini-4-neon";
        const nextLoginFrom = (current: string, isNewThread = false) => {
          const instanceId = ProviderInstanceId.make(current);
          return routing
            .resolveModelSelection({
              modelSelection: { instanceId, model },
              ...(isNewThread ? {} : { preferStickyInstanceId: instanceId }),
            })
            .pipe(Effect.map(({ modelSelection }) => String(modelSelection.instanceId)));
        };
        assert.strictEqual(yield* nextLoginFrom("antigravity_late"), "antigravity_soon");

        yield* routing.recordLimitHit({
          instanceId: ProviderInstanceId.make("antigravity_soon"),
          model,
          resetAt: inHours(2),
          reason: "usage_limit",
        });
        yield* TestClock.adjust("2 minutes");
        assert.strictEqual(yield* nextLoginFrom("antigravity_late", true), "antigravity_soon");
        assert.strictEqual(yield* nextLoginFrom("antigravity_late"), "antigravity_late");

        yield* TestClock.adjust("2 hours");
        assert.strictEqual(yield* nextLoginFrom("antigravity_late"), "antigravity_soon");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("keeps a login in use for the models a one-model limit does not cover", () =>
    Effect.gen(function* () {
      const stateFilePath = yield* makeTempStateFile;
      const resetAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 20 }));
      const layer = makeRoutingLayer({
        providers: [makeClaudeProvider("claude_a"), makeClaudeProvider("claude_b")],
        providerInstances: { claude_a: { driver: CLAUDE }, claude_b: { driver: CLAUDE } },
        stateFilePath,
        probeCreditLane: () => Effect.succeed({ status: "ok" as const }),
      });

      yield* Effect.gen(function* () {
        const routing = yield* ProviderRouting.ProviderRoutingService;
        const claudeB = ProviderInstanceId.make("claude_b");
        // A message sent into a thread whose own login is claude_b.
        const loginFor = (model: string) =>
          routing
            .resolveModelSelection({
              modelSelection: { instanceId: claudeB, model },
              preferStickyInstanceId: claudeB,
            })
            .pipe(Effect.map(({ modelSelection }) => modelSelection.instanceId));

        yield* routing.recordLimitHit({
          instanceId: claudeB,
          model: "claude-fable-5-2",
          resetAt,
          reason: "usage_limit",
          modelScoped: true,
        });
        assert.strictEqual(yield* loginFor("claude-opus-5-6"), "claude_b");
        assert.strictEqual(yield* loginFor("claude-fable-5-2"), "claude_a");

        yield* routing.clearCooldown();
        yield* routing.recordLimitHit({
          instanceId: claudeB,
          resetAt,
          reason: "usage_limit",
          modelScoped: true,
        });
        assert.strictEqual(yield* loginFor("claude-opus-5-6"), "claude_b");

        yield* routing.recordLimitHit({
          instanceId: claudeB,
          model: "claude-fable-5-2",
          resetAt,
          reason: "usage_limit",
        });
        assert.strictEqual(yield* loginFor("claude-opus-5-6"), "claude_a");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "scopes Antigravity usage_limit cooldowns per model and drops legacy whole-instance Antigravity cooldowns on boot",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateFilePath = yield* makeTempStateFile;
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 2 }));

        // Seed a legacy whole-instance Antigravity cooldown alongside a valid Claude cooldown.
        yield* fs.writeFileString(
          stateFilePath,
          JSON.stringify({
            version: 1,
            cooldowns: {
              antigravity_2: { untilMs: nowMs + 3_600_000, reason: "usage_limit" },
              claude_a: { untilMs: nowMs + 3_600_000, reason: "usage_limit" },
            },
            creditProbes: {},
          }),
        );

        const agyH22 = makeAntigravityProvider("antigravity_2");
        const agySl = makeAntigravityProvider("antigravity_sl");
        const claudeA = makeClaudeProvider("claude_a");
        const providers = [agyH22, agySl, claudeA];
        const layer = makeRoutingLayer({
          providers,
          providerInstances: {
            antigravity_2: { driver: ANTIGRAVITY, enabled: true },
            antigravity_sl: { driver: ANTIGRAVITY, enabled: true },
            claude_a: { driver: CLAUDE, enabled: true },
          },
          stateFilePath,
          probeCreditLane: () => Effect.succeed({ status: "ok" as const }),
        });

        yield* Effect.gen(function* () {
          const routing = yield* ProviderRouting.ProviderRoutingService;

          // Legacy whole-instance Antigravity cooldown is purged on startup; Claude's stays intact.
          const bootDecorated = yield* routing.decorateProviders(providers);
          assert.strictEqual(
            bootDecorated.find((p) => p.instanceId === "antigravity_2")?.routingState,
            undefined,
          );
          assert.strictEqual(
            bootDecorated.find((p) => p.instanceId === "claude_a")?.routingState?.cooldownReason,
            "usage_limit",
          );
          const persistedAfterBoot = JSON.parse(yield* fs.readFileString(stateFilePath)) as {
            cooldowns: Record<string, unknown>;
          };
          assert.isUndefined(persistedAfterBoot.cooldowns["antigravity_2"]);
          assert.isDefined(persistedAfterBoot.cooldowns["claude_a"]);

          // A 3P Claude usage_limit on antigravity_2 cools down only claude-opus-5-5, never Gemini.
          yield* routing.recordLimitHit({
            instanceId: agyH22.instanceId,
            model: "claude-opus-5-5",
            resetAt,
            reason: "usage_limit",
          });
          // An unnamed usage_limit on Antigravity must not block the whole login either.
          yield* routing.recordLimitHit({
            instanceId: agyH22.instanceId,
            resetAt,
            reason: "usage_limit",
          });

          const decorated = yield* routing.decorateProviders([agyH22, agySl]);
          const h22State = decorated.find((p) => p.instanceId === "antigravity_2")?.routingState;
          assert.isUndefined(h22State?.cooldownUntil);
          assert.isUndefined(h22State?.cooldownReason);
          assert.strictEqual(h22State?.modelCooldowns?.["claude-opus-5-5"]?.reason, "usage_limit");

          const geminiChoice = yield* routing.resolveModelSelection({
            modelSelection: { instanceId: agyH22.instanceId, model: "gemini-4-neon" },
            preferStickyInstanceId: agyH22.instanceId,
          });
          assert.strictEqual(geminiChoice.modelSelection.instanceId, "antigravity_2");

          const opusChoice = yield* routing.resolveModelSelection({
            modelSelection: { instanceId: agyH22.instanceId, model: "claude-opus-5-5" },
            driverKind: ANTIGRAVITY,
            preferStickyInstanceId: agyH22.instanceId,
          });
          assert.strictEqual(opusChoice.modelSelection.instanceId, "antigravity_sl");
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "self-heals legacy undated and superseded usage_limit cooldowns from fresh usageLimits and clears shared-family cooldowns on turn completion",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateFilePath = yield* makeTempStateFile;
        yield* TestClock.setTime(Date.parse("2026-12-29T17:30:00.000Z"));
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const untilMs = nowMs + 4 * 3_600_000;
        const checkedAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs - 30_000));
        const futureFiveHourReset = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 4 * 3_600_000));
        const futureWeeklyReset = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 4 * 86_400_000));

        // Seed both a legacy undated cooldown (`antigravity_sl\0gemini-4-neon`, no `recordedAtMs`)
        // and a timestamped cooldown recorded before `checkedAt` (`claude_a`).
        yield* fs.writeFileString(
          stateFilePath,
          JSON.stringify({
            version: 1,
            cooldowns: {
              "antigravity_sl\0gemini-4-neon": {
                untilMs,
                reason: "usage_limit",
              },
              claude_a: {
                untilMs,
                reason: "usage_limit",
                recordedAtMs: nowMs - 120_000,
              },
            },
            creditProbes: {},
          }),
        );

        // `antigravity_2` is genuinely 0% on Gemini 5h; `antigravity_sl` has 87% Gemini 5h left!
        const agyH22 = makeAntigravityProvider("antigravity_2", {
          usageLimits: {
            checkedAt,
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                familyId: "gemini",
                label: "Gemini session",
                usedPercent: 100,
                resetsAt: futureFiveHourReset,
                windowDurationMins: 300,
              },
              {
                id: "gemini-weekly",
                kind: "weekly",
                familyId: "gemini",
                label: "Gemini weekly",
                usedPercent: 81,
                resetsAt: futureWeeklyReset,
                windowDurationMins: 10_080,
              },
            ],
          },
        });
        const agySl = makeAntigravityProvider("antigravity_sl", {
          usageLimits: {
            checkedAt,
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                familyId: "gemini",
                label: "Gemini session",
                usedPercent: 13,
                resetsAt: futureFiveHourReset,
                windowDurationMins: 300,
              },
              {
                id: "gemini-weekly",
                kind: "weekly",
                familyId: "gemini",
                label: "Gemini weekly",
                usedPercent: 8,
                resetsAt: futureWeeklyReset,
                windowDurationMins: 10_080,
              },
            ],
          },
        });
        const claudeA = makeClaudeProvider("claude_a", {
          usageLimits: {
            checkedAt,
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "Session",
                usedPercent: 25,
                resetsAt: futureFiveHourReset,
                windowDurationMins: 300,
              },
            ],
          },
        });
        const providers = [agyH22, agySl, claudeA];
        const layer = makeRoutingLayer({
          providers,
          providerInstances: {
            antigravity_2: { driver: ANTIGRAVITY, enabled: true },
            antigravity_sl: { driver: ANTIGRAVITY, enabled: true },
            claude_a: { driver: CLAUDE, enabled: true },
          },
          stateFilePath,
          probeCreditLane: () => Effect.succeed({ status: "ok" as const }),
        });

        yield* Effect.gen(function* () {
          const routing = yield* ProviderRouting.ProviderRoutingService;

          // Instant failover from 0%-5h `antigravity_2` to healthy `antigravity_sl`
          // even though `antigravity_sl` had a stale undated `gemini-4-neon` cooldown on disk!
          const failoverChoice = yield* routing.resolveModelSelection({
            modelSelection: { instanceId: agyH22.instanceId, model: "gemini-4-carbon" },
            driverKind: ANTIGRAVITY,
            preferStickyInstanceId: agyH22.instanceId,
          });
          assert.strictEqual(failoverChoice.modelSelection.instanceId, "antigravity_sl");
          assert.isTrue(failoverChoice.routed);

          const decorated = yield* routing.decorateProviders(providers);
          assert.isUndefined(
            decorated.find((p) => p.instanceId === "antigravity_sl")?.routingState?.modelCooldowns,
          );
          assert.isUndefined(
            decorated.find((p) => p.instanceId === "claude_a")?.routingState?.cooldownReason,
          );

          // Both superseded cooldowns are pruned from disk automatically.
          const persistedAfterHeal = JSON.parse(yield* fs.readFileString(stateFilePath)) as {
            cooldowns: Record<string, unknown>;
          };
          assert.deepStrictEqual(persistedAfterHeal.cooldowns, {});

          // A newly recorded `usage_limit` (recorded AFTER `checkedAt`) stays active across the shared
          // Gemini quota family until either a fresher `usageLimits` snapshot arrives or a turn completes.
          yield* TestClock.adjust("10 seconds");
          yield* routing.recordLimitHit({
            instanceId: agySl.instanceId,
            model: "gemini-4-neon",
            resetAt: futureFiveHourReset,
            reason: "usage_limit",
          });
          yield* routing.recordLimitHit({
            instanceId: agySl.instanceId,
            model: "claude-opus-5-5",
            resetAt: futureFiveHourReset,
            reason: "usage_limit",
          });
          const afterFreshHit = yield* routing.decorateProviders([agySl]);
          assert.strictEqual(
            afterFreshHit[0]?.routingState?.modelCooldowns?.["gemini-4-neon"]?.reason,
            "usage_limit",
          );
          assert.isString(
            afterFreshHit[0]?.routingState?.modelCooldowns?.["gemini-4-neon"]?.recordedAt,
          );

          // Completing a turn on `gemini-4-carbon` clears `gemini-4-neon` (same Gemini quota family)
          // while leaving `claude-opus-5-5` (3P quota family) intact!
          yield* routing.clearUsageLimitCooldown({
            instanceId: agySl.instanceId,
            model: "gemini-4-carbon",
          });
          const afterTurnCompleted = yield* routing.decorateProviders([agySl]);
          assert.isUndefined(
            afterTurnCompleted[0]?.routingState?.modelCooldowns?.["gemini-4-neon"],
          );
          assert.strictEqual(
            afterTurnCompleted[0]?.routingState?.modelCooldowns?.["claude-opus-5-5"]?.reason,
            "usage_limit",
          );
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "keeps excluded logins pinned when explicitInstanceRequested is true with a matching driverKind while still failing over 0%-quota pooled logins",
    () =>
      Effect.gen(function* () {
        const stateFilePath = yield* makeTempStateFile;
        yield* TestClock.setTime(Date.parse("2026-12-29T17:30:00.000Z"));
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const checkedAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs - 15_000));
        const futureReset = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 3 * 3_600_000));

        const claudeIe = makeClaudeProvider("claude_ie");
        const claudePooled = makeClaudeProvider("claude_sl", {
          usageLimits: {
            checkedAt,
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "Session",
                usedPercent: 10,
                resetsAt: futureReset,
              },
            ],
          },
        });
        const agyExhausted = makeAntigravityProvider("antigravity_2", {
          usageLimits: {
            checkedAt,
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                familyId: "gemini",
                label: "Gemini session",
                usedPercent: 100,
                resetsAt: futureReset,
              },
            ],
          },
        });
        const agyHealthy = makeAntigravityProvider("antigravity_sl", {
          usageLimits: {
            checkedAt,
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                familyId: "gemini",
                label: "Gemini session",
                usedPercent: 15,
                resetsAt: futureReset,
              },
            ],
          },
        });
        const layer = makeRoutingLayer({
          providers: [claudeIe, claudePooled, agyExhausted, agyHealthy],
          providerInstances: {
            claude_ie: { driver: CLAUDE, enabled: true, routingTier: "excluded" },
            claude_sl: { driver: CLAUDE, enabled: true },
            antigravity_2: { driver: ANTIGRAVITY, enabled: true },
            antigravity_sl: { driver: ANTIGRAVITY, enabled: true },
          },
          stateFilePath,
          probeCreditLane: () => Effect.succeed({ status: "ok" as const }),
        });

        yield* Effect.gen(function* () {
          const routing = yield* ProviderRouting.ProviderRoutingService;

          const excludedInherited = yield* routing.resolveModelSelection({
            modelSelection: { instanceId: claudeIe.instanceId, model: "claude-opus-5-6" },
            driverKind: CLAUDE,
            preferStickyInstanceId: claudeIe.instanceId,
            explicitInstanceRequested: true,
          });
          assert.isFalse(excludedInherited.routed);
          assert.isNull(excludedInherited.choice);
          assert.strictEqual(excludedInherited.modelSelection.instanceId, "claude_ie");

          const pooledFailover = yield* routing.resolveModelSelection({
            modelSelection: { instanceId: agyExhausted.instanceId, model: "gemini-4-neon" },
            driverKind: ANTIGRAVITY,
            preferStickyInstanceId: agyExhausted.instanceId,
            explicitInstanceRequested: true,
          });
          assert.isTrue(pooledFailover.routed);
          assert.strictEqual(pooledFailover.modelSelection.instanceId, "antigravity_sl");
        }).pipe(Effect.provide(layer));
      }),
  );
});
