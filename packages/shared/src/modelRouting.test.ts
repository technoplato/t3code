import { describe, expect, it } from "vite-plus/test";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL_ROUTING_SETTINGS } from "@t3tools/contracts/modelRouting";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { firstListedModel, isProviderRunnable, replaceHiddenModel } from "./listedModels.ts";
import {
  cooldownLookupKey,
  evaluateRoutingQuota,
  isInstanceAllowedForProjectCarry,
  isInstanceExcludedFromRouting,
  isUsageLimitCooldownSuperseded,
  parseModelFamily,
  resolveSotaModelFamilies,
  resolveTargetModelSlug,
  selectRoutedInstance,
  summarizePooledQuotaForModel,
  upgradeModelSelectionToSota,
  type RuntimeCooldown,
} from "./modelRouting.ts";
import {
  nextRefusal,
  refusalAfterServing,
  refusalHeldUntilMs,
  type RoutingRefusal,
} from "./routingRefusal.ts";

const CLAUDE = ProviderDriverKind.make("claudeAgent");
const ANTIGRAVITY = ProviderDriverKind.make("antigravity");

function makeProvider(input: {
  readonly id: string;
  readonly driver: ProviderDriverKind;
  readonly displayName?: string;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
    readonly isLegacy?: boolean;
  }>;
  readonly usageLimits?: ServerProvider["usageLimits"];
  readonly endpoint?: string;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.id),
    driver: input.driver,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: {
      status: "authenticated",
      ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    },
    checkedAt: "2026-12-17T12:00:00.000Z",
    models: input.models.map((model) => ({
      slug: model.slug,
      name: model.name,
      isCustom: false,
      ...(model.isLegacy ? { isLegacy: true } : {}),
      capabilities: null,
    })),
    slashCommands: [],
    skills: [],
    ...(input.usageLimits ? { usageLimits: input.usageLimits } : {}),
  };
}

describe("modelRouting", () => {
  it("parses SOTA model families and ignores orchestrator slugs and cross-driver duplicates", () => {
    expect(parseModelFamily("antigravity", "gemini-4-neon")).toMatchObject({
      familyId: "gemini-neon",
      version: [4, 0],
    });
    expect(parseModelFamily("antigravity", "gemini-4.5-hydrogen")).toMatchObject({
      familyId: "gemini-hydrogen",
      version: [4, 5],
    });
    expect(parseModelFamily("antigravity", "gemini-pro-orchestrator-v2")).toBeNull();
    expect(parseModelFamily("antigravity", "claude-opus-5-5")).toBeNull();
    expect(parseModelFamily("claudeAgent", "claude-fable-5-2")).toMatchObject({
      familyId: "claude-fable",
      version: [5, 2],
    });
    expect(parseModelFamily("claudeAgent", "claude-opus-5-5")).toMatchObject({
      familyId: "claude-opus",
      version: [5, 5],
    });
  });

  it("strictly excludes Claude IE credentials and custom gateways without affecting legitimate accounts", () => {
    const ieConfig: ProviderInstanceConfig = {
      driver: CLAUDE,
      displayName: "Claude IE",
      config: { homePath: "~/.claude-ie" },
    };
    expect(
      isInstanceExcludedFromRouting(ProviderInstanceId.make("claude_ie"), ieConfig, undefined),
    ).toBe(true);

    const keychainIeConfig: ProviderInstanceConfig = {
      driver: CLAUDE,
      displayName: "Work Account",
      environment: [
        {
          name: "ANTHROPIC_API_KEY",
          value: {
            provider: SecretProviderId.make("macos-keychain"),
            reference: "keychain://claude-ie/api-key",
          },
          sensitive: true,
        },
      ],
    };
    expect(
      isInstanceExcludedFromRouting(
        ProviderInstanceId.make("claude_work"),
        keychainIeConfig,
        undefined,
      ),
    ).toBe(true);

    const customGateway: ProviderInstanceConfig = {
      driver: CLAUDE,
      environment: [
        {
          name: "ANTHROPIC_BASE_URL",
          value: "http://127.0.0.1:8080",
          sensitive: false,
        },
      ],
    };
    expect(
      isInstanceExcludedFromRouting(
        ProviderInstanceId.make("glm53_colab"),
        customGateway,
        undefined,
      ),
    ).toBe(true);

    for (const id of [
      "claude_strangelearning",
      "claude_halfjew22",
      "claude_ld",
      "claude_al",
      "claude_pp",
    ]) {
      expect(
        isInstanceExcludedFromRouting(
          ProviderInstanceId.make(id),
          { driver: CLAUDE, config: { homePath: `~/.claude-${id}` } },
          undefined,
        ),
      ).toBe(false);
    }
  });

  it("prioritizes API credit lanes first, then drains soonest-expiring subscriptions, respecting model-scoped exhaustion", () => {
    const nowMs = Date.parse("2026-12-17T12:00:00.000Z");
    const claudeModels = [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
      { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
      { slug: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
    ];

    const providers = [
      makeProvider({
        id: "claude_ie",
        driver: CLAUDE,
        displayName: "Claude IE",
        models: claudeModels,
      }),
      makeProvider({
        id: "claude_credits_a",
        driver: CLAUDE,
        displayName: "Claude API Credits (A)",
        models: claudeModels,
      }),
      makeProvider({
        id: "claude_sub_later",
        driver: CLAUDE,
        models: claudeModels,
        usageLimits: {
          checkedAt: "2026-12-17T12:00:00.000Z",
          windows: [
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 20,
              resetsAt: "2026-12-23T00:00:00.000Z",
            },
          ],
        },
      }),
      makeProvider({
        id: "claude_sub_soon_fable_spent",
        driver: CLAUDE,
        models: claudeModels,
        usageLimits: {
          checkedAt: "2026-12-17T12:00:00.000Z",
          windows: [
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 30,
              resetsAt: "2026-12-18T00:00:00.000Z",
            },
            {
              id: "seven_day_fable",
              kind: "weekly",
              label: "Fable weekly",
              usedPercent: 100,
              resetsAt: "2026-12-18T00:00:00.000Z",
            },
          ],
        },
      }),
      makeProvider({
        id: "claude_sub_mid",
        driver: CLAUDE,
        models: claudeModels,
        usageLimits: {
          checkedAt: "2026-12-17T12:00:00.000Z",
          windows: [
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 50,
              resetsAt: "2026-12-19T12:00:00.000Z",
            },
          ],
        },
      }),
    ];

    const providerInstances: Record<string, ProviderInstanceConfig> = {
      claude_ie: { driver: CLAUDE, routingTier: "credits" },
      claude_credits_a: { driver: CLAUDE, routingTier: "credits" },
      claude_sub_later: { driver: CLAUDE },
      claude_sub_soon_fable_spent: { driver: CLAUDE },
      claude_sub_mid: { driver: CLAUDE },
    };

    // 1. Complementary API credit lane wins first (claude_ie is excluded even if marked credits).
    const first = selectRoutedInstance({
      model: "fable",
      providers,
      providerInstances,
      routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
      nowMs,
    });
    expect(first?.instanceId).toBe("claude_credits_a");
    expect(first?.model).toBe("claude-fable-5-2");
    expect(first?.reason).toBe("credits");

    // 2. After credit lane hits cooldown, Fable skips `claude_sub_soon_fable_spent` (seven_day_fable=100%)
    //    and picks `claude_sub_mid` (resets sooner than `claude_sub_later`).
    const cooldowns = new Map<string, RuntimeCooldown>([
      [
        cooldownLookupKey(ProviderInstanceId.make("claude_credits_a")),
        { untilMs: nowMs + 60 * 60 * 1000, reason: "credit_exhausted" },
      ],
    ]);
    const fableFailover = selectRoutedInstance({
      model: "claude-fable-5-2",
      providers,
      providerInstances,
      routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
      nowMs,
      cooldowns,
    });
    expect(fableFailover?.instanceId).toBe("claude_sub_mid");
    expect(fableFailover?.reason).toBe("earliest_reset");

    // 3. Meanwhile Opus 5.5 IS still eligible on `claude_sub_soon_fable_spent` (its weekly resets soonest!).
    const opusChoice = selectRoutedInstance({
      model: "opus",
      providers,
      providerInstances,
      routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
      nowMs,
      cooldowns,
    });
    expect(opusChoice?.instanceId).toBe("claude_sub_soon_fable_spent");
    expect(opusChoice?.model).toBe("claude-opus-5-5");
  });

  it("auto-increments SOTA families and upgrades saved selections to newer releases", () => {
    const providers = [
      makeProvider({
        id: "antigravity_sl",
        driver: ANTIGRAVITY,
        models: [
          { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
          { slug: "gemini-4.5-neon", name: "Gemini 4.5 Neon" },
          { slug: "gemini-4-carbon", name: "Gemini 4 Carbon" },
          { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
        ],
      }),
      makeProvider({
        id: "claude_sl",
        driver: CLAUDE,
        models: [
          { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
          { slug: "claude-fable-5-3", name: "Claude Fable 5.3" },
        ],
      }),
    ];
    const providerInstances: Record<string, ProviderInstanceConfig> = {
      antigravity_sl: { driver: ANTIGRAVITY },
      claude_sl: { driver: CLAUDE },
    };

    const families = resolveSotaModelFamilies({
      providers,
      providerInstances,
      routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
    });
    expect(families.find((entry) => entry.family.familyId === "gemini-neon")?.model?.slug).toBe(
      "gemini-4.5-neon",
    );
    expect(families.find((entry) => entry.family.familyId === "claude-fable")?.model?.slug).toBe(
      "claude-fable-5-3",
    );

    expect(
      resolveTargetModelSlug({
        model: "neon",
        providers,
        providerInstances,
        routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
      }),
    ).toEqual({ model: "gemini-4.5-neon", driver: ANTIGRAVITY });

    const upgraded = upgradeModelSelectionToSota({
      selection: {
        instanceId: ProviderInstanceId.make("claude_sl"),
        model: "claude-fable-5-2",
        options: [{ id: "effort", value: "high" }],
      },
      providers,
      providerInstances,
      routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
    });
    expect(upgraded).toEqual({
      instanceId: ProviderInstanceId.make("claude_sl"),
      model: "claude-fable-5-3",
      options: [{ id: "effort", value: "high" }],
    });

    // Excluded company accounts (e.g. antigravity_ie on Silvia) must NEVER have their instanceId
    // rewritten onto personal antigravity_2/antigravity_sl during SOTA boot upgrades.
    const workInstanceId = ProviderInstanceId.make("antigravity_ie");
    const instancesWithWork: Record<string, ProviderInstanceConfig> = {
      ...providerInstances,
      [workInstanceId]: { driver: ANTIGRAVITY, routingTier: "excluded", enabled: false },
    };
    expect(
      upgradeModelSelectionToSota({
        selection: {
          instanceId: workInstanceId,
          model: "gemini-4-neon",
          options: [{ id: "thought_level", value: "high" }],
        },
        providers,
        providerInstances: instancesWithWork,
        routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
      }),
    ).toBeNull();

    // When the excluded company account itself advertises a newer release in that family,
    // upgradeModelSelectionToSota advances only the model slug while preserving workInstanceId.
    const workProvider = makeProvider({
      id: "antigravity_ie",
      driver: ANTIGRAVITY,
      models: [{ slug: "gemini-4.5-neon", name: "Gemini 4.5 Neon" }],
    });
    expect(
      upgradeModelSelectionToSota({
        selection: {
          instanceId: workInstanceId,
          model: "gemini-4-neon",
          options: [{ id: "thought_level", value: "high" }],
        },
        providers: [...providers, workProvider],
        providerInstances: instancesWithWork,
        routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
      }),
    ).toEqual({
      instanceId: workInstanceId,
      model: "gemini-4.5-neon",
      options: [{ id: "thought_level", value: "high" }],
    });

    const silviaId = ProjectId.make("silvia");
    const scribeId = ProjectId.make("scribe");
    const carrySettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        ...instancesWithWork,
        [ProviderInstanceId.make("claude_ie")]: {
          driver: CLAUDE,
          routingTier: "excluded" as const,
          enabled: true,
        },
      },
      projectSettingsOverrides: {
        [silviaId]: {
          providerInstances: { [workInstanceId]: { enabled: true } },
          defaultModelSelection: { instanceId: workInstanceId, model: "gemini-4-neon" },
        },
      },
    };
    expect(
      isInstanceAllowedForProjectCarry({
        instanceId: workInstanceId,
        settings: carrySettings,
        projectId: silviaId,
      }),
    ).toBe(true);
    expect(
      isInstanceAllowedForProjectCarry({
        instanceId: workInstanceId,
        settings: carrySettings,
        projectId: scribeId,
      }),
    ).toBe(false);
    expect(
      isInstanceAllowedForProjectCarry({
        instanceId: ProviderInstanceId.make("claude_ie"),
        settings: carrySettings,
        projectId: scribeId,
      }),
    ).toBe(false);

    const claudeIeId = ProviderInstanceId.make("claude_ie");
    const claudePersonalId = ProviderInstanceId.make("claude_h22");
    const listedSettings = {
      ...carrySettings,
      providerInstances: {
        ...carrySettings.providerInstances,
        [claudePersonalId]: { driver: CLAUDE, enabled: true },
      },
      providerModelPreferences: {
        [claudePersonalId]: { hiddenModels: ["claude-opus-5-5"], modelOrder: [] },
      },
    };
    const listedProviders = [
      makeProvider({
        id: "claude_ie",
        driver: CLAUDE,
        models: [{ slug: "claude-opus-5-6", name: "Claude Opus 5.6" }],
      }),
      makeProvider({
        id: "claude_h22",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
          { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
        ],
      }),
    ];
    const claudeIeProvider = listedProviders[0]!;
    expect(isProviderRunnable({ settings: listedSettings }, scribeId, claudeIeProvider)).toBe(
      false,
    );
    expect(
      firstListedModel({ settings: listedSettings, providers: listedProviders }, scribeId, null),
    ).toEqual({ instanceId: claudePersonalId, model: "claude-opus-5-6" });
    expect(
      replaceHiddenModel({ settings: listedSettings, providers: listedProviders }, scribeId, {
        instanceId: claudePersonalId,
        model: "claude-opus-5-5",
      }),
    ).toEqual({ instanceId: claudePersonalId, model: "claude-opus-5-6" });
    expect(
      isProviderRunnable(
        {
          settings: {
            ...listedSettings,
            projectSettingsOverrides: {
              [silviaId]: { providerInstances: { [claudeIeId]: { enabled: true } } },
            },
          },
        },
        silviaId,
        claudeIeProvider,
      ),
    ).toBe(true);
  });

  it("evaluates Antigravity weekly exhaustion cleanly", () => {
    const nowMs = Date.parse("2026-12-17T12:00:00.000Z");
    const exhausted = makeProvider({
      id: "antigravity_2",
      driver: ANTIGRAVITY,
      models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon" }],
      usageLimits: {
        checkedAt: "2026-12-17T12:00:00.000Z",
        windows: [
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 100,
            resetsAt: "2026-12-19T18:00:00.000Z",
          },
        ],
      },
    });
    const reading = evaluateRoutingQuota(exhausted, "gemini-4-neon", nowMs);
    expect(reading.status).toBe("exhausted");
    expect(reading.remainingPercent).toBe(0);
    // Antigravity 1.6+ meters Gemini 4 Carbon inside gemini-weekly when no gemini-carbon-* bucket exists.
    const carbonReading = evaluateRoutingQuota(exhausted, "gemini-4-carbon", nowMs);
    expect(carbonReading.status).toBe("exhausted");
    expect(carbonReading.remainingPercent).toBe(0);
  });

  it("classifies generation-less Gemini Helium slugs cleanly", () => {
    expect(parseModelFamily(ANTIGRAVITY, "gemini-helium")).toEqual({
      familyId: "gemini-helium",
      driver: ANTIGRAVITY,
      version: [5, 0],
      variantPenalty: 0,
    });
  });

  it("self-heals legacy undated and stale timestamped usage_limit cooldowns, matches Antigravity shared quota families, and fails over from 0%-5h antigravity_2 to antigravity_sl", () => {
    const nowMs = Date.parse("2026-12-29T17:26:00.000Z");
    const models = [
      { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
      { slug: "gemini-4-carbon", name: "Gemini 4 Carbon" },
      { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
    ];
    const antigravitySl: ServerProvider = {
      ...makeProvider({
        id: "antigravity_sl",
        driver: ANTIGRAVITY,
        models,
        usageLimits: {
          checkedAt: "2026-12-29T17:25:00.000Z",
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              familyId: "gemini",
              label: "Gemini session",
              usedPercent: 13,
              resetsAt: "2026-12-29T19:39:00.000Z",
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              familyId: "gemini",
              label: "Gemini weekly",
              usedPercent: 8,
              resetsAt: "2026-12-31T17:38:22.000Z",
            },
          ],
        },
      }),
      routingState: {
        modelCooldowns: {
          // Legacy undated cooldown from Dec 28 before Ultra quota arrived.
          "gemini-4-neon": {
            until: "2026-12-31T17:38:22.000Z",
            reason: "usage_limit",
          },
        },
      },
    };
    const antigravityH22 = makeProvider({
      id: "antigravity_2",
      driver: ANTIGRAVITY,
      models,
      usageLimits: {
        checkedAt: "2026-12-29T17:25:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            familyId: "gemini",
            label: "Gemini session",
            usedPercent: 100,
            resetsAt: "2026-12-29T17:30:02.000Z",
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            familyId: "gemini",
            label: "Gemini weekly",
            usedPercent: 81,
            resetsAt: "2027-01-02T21:30:00.000Z",
          },
          {
            id: "3p-5h",
            kind: "session",
            familyId: "3p",
            label: "Claude and GPT session",
            usedPercent: 0,
          },
        ],
      },
    });
    const providerInstances: Record<string, ProviderInstanceConfig> = {
      antigravity_sl: { driver: ANTIGRAVITY },
      antigravity_2: { driver: ANTIGRAVITY },
    };

    // Legacy undated entry is superseded by antigravity_sl's valid usageLimits snapshot (>0% remaining).
    const legacyCooldown: RuntimeCooldown = {
      untilMs: Date.parse("2026-12-31T17:38:22.000Z"),
      reason: "usage_limit",
    };
    expect(
      isUsageLimitCooldownSuperseded(antigravitySl, "gemini-4-neon", legacyCooldown, nowMs),
    ).toBe(true);

    // Freshly recorded cooldown (recorded AFTER last usageLimits poll) is NOT prematurely superseded.
    const freshCooldown: RuntimeCooldown = {
      untilMs: Date.parse("2026-12-29T17:30:02.000Z"),
      reason: "usage_limit",
      recordedAtMs: Date.parse("2026-12-29T17:25:30.000Z"),
    };
    expect(
      isUsageLimitCooldownSuperseded(antigravitySl, "gemini-4-neon", freshCooldown, nowMs),
    ).toBe(false);

    // Shared Antigravity family cooldown on gemini-4-neon also blocks gemini-4-hydrogen & gemini-4-carbon,
    // while leaving 3P claude-opus-5-5 open.
    const freshMap = new Map<string, RuntimeCooldown>([
      [cooldownLookupKey(ProviderInstanceId.make("antigravity_2"), "gemini-4-neon"), freshCooldown],
    ]);
    const routedHydrogen = selectRoutedInstance({
      model: "gemini-4-hydrogen",
      providers: [antigravityH22, antigravitySl],
      providerInstances,
      routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
      nowMs,
      cooldowns: freshMap,
      preferStickyInstanceId: ProviderInstanceId.make("antigravity_2"),
    });
    expect(routedHydrogen?.instanceId).toBe("antigravity_sl");
    expect(routedHydrogen?.reason).toBe("earliest_reset");

    const routedNeon = selectRoutedInstance({
      model: "gemini-4-neon",
      providers: [antigravityH22, antigravitySl],
      providerInstances,
      routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
      nowMs,
      cooldowns: new Map([
        [
          cooldownLookupKey(ProviderInstanceId.make("antigravity_sl"), "gemini-4-neon"),
          legacyCooldown,
        ],
      ]),
      preferStickyInstanceId: ProviderInstanceId.make("antigravity_2"),
    });
    expect(routedNeon?.instanceId).toBe("antigravity_sl");
    expect(routedNeon?.reason).toBe("earliest_reset");

    // Model Picker pooled summary matches Usage -> Limits (87% session left, +19% in 4m before 12:30:02; 111% weekly once 5h elapses).
    const summaryBeforeReset = summarizePooledQuotaForModel({
      providers: [antigravitySl, antigravityH22],
      providerInstances,
      model: "gemini-4-neon",
      nowMs,
    });
    expect(summaryBeforeReset.remainingPercentSum).toBe(87);
    expect(summaryBeforeReset.nextResetRestoresPercent).toBe(19);

    const summaryAfter5hElapse = summarizePooledQuotaForModel({
      providers: [antigravitySl, antigravityH22],
      providerInstances,
      model: "gemini-4-neon",
      nowMs: Date.parse("2026-12-29T17:30:05.000Z"),
    });
    // Once h22's 5h session elapses (87% + 100% = 187% session), tightest pool is weekly (92% + 19% = 111%).
    expect(summaryAfter5hElapse.remainingPercentSum).toBe(111);
  });

  it("serves from a login with a fraction of a percent left, after fuller logins and before a spent one (#4808)", () => {
    const nowMs = Date.parse("2026-12-30T22:00:00.000Z");
    const login = (
      id: string,
      session: readonly [usedPercent: number, resetsAt: string],
      weekly: readonly [usedPercent: number, resetsAt: string],
    ): ServerProvider => ({
      ...makeProvider({
        id,
        driver: ANTIGRAVITY,
        models: [{ slug: "gemini-4-neon", name: "Gemini Neon" }],
        usageLimits: {
          checkedAt: "2026-12-30T21:59:33.000Z",
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              label: "Session",
              usedPercent: session[0],
              resetsAt: session[1],
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Weekly",
              usedPercent: weekly[0],
              resetsAt: weekly[1],
            },
          ],
        },
      }),
    });
    const ld = login(
      "antigravity",
      [100, "2026-12-30T22:54:27.000Z"],
      [48.70033, "2027-01-06T12:54:27.000Z"],
    );
    const h22 = login(
      "antigravity_2",
      [1.15, "2026-12-31T02:29:30.000Z"],
      [99.70931417999999, "2027-01-02T21:52:47.000Z"],
    );
    const sl = login(
      "antigravity_sl",
      [0, "2026-12-31T02:52:51.000Z"],
      [99.86540550000001, "2026-12-31T17:38:22.000Z"],
    );
    const block = (id: string, until: string, recordedAt?: string) =>
      [
        cooldownLookupKey(ProviderInstanceId.make(id), "gemini-4-neon"),
        {
          untilMs: Date.parse(until),
          reason: "usage_limit",
          ...(recordedAt ? { recordedAtMs: Date.parse(recordedAt) } : {}),
        },
      ] as const satisfies readonly [string, RuntimeCooldown];
    const ldBlock = block("antigravity", "2026-12-30T22:54:27.000Z");
    const route = (
      providers: ReadonlyArray<ServerProvider>,
      cooldowns: ReadonlyArray<readonly [string, RuntimeCooldown]>,
      current = "antigravity",
    ) =>
      selectRoutedInstance({
        model: "gemini-4-neon",
        providers,
        providerInstances: {},
        routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
        nowMs,
        cooldowns: new Map(cooldowns),
        preferStickyInstanceId: ProviderInstanceId.make(current),
      });

    // Blocks from this morning are older than a reading that shows quota left.
    const thisMorning = "2026-12-30T12:50:00.000Z";
    expect(
      route(
        [ld, h22, sl],
        [
          ldBlock,
          block("antigravity_2", "2027-01-02T21:52:47.000Z", thisMorning),
          block("antigravity_sl", "2026-12-31T17:38:22.000Z", thisMorning),
        ],
      ),
    ).toMatchObject({ instanceId: "antigravity_sl", reason: "earliest_reset" });

    const fuller = login(
      "antigravity_z",
      [10, "2026-12-31T02:00:00.000Z"],
      [40, "2027-01-06T00:00:00.000Z"],
    );
    expect(route([ld, h22, sl, fuller], [ldBlock])?.instanceId).toBe("antigravity_z");
    expect(route([ld, h22, sl, fuller], [ldBlock], "antigravity_2")?.instanceId).toBe(
      "antigravity_z",
    );
    expect(route([ld, h22, sl], [ldBlock], "antigravity_2")).toMatchObject({
      instanceId: "antigravity_2",
      reason: "sticky",
    });

    // The 51% of the login waiting on its session is not usable yet; it returns first.
    expect(
      summarizePooledQuotaForModel({ providers: [ld, h22, sl], model: "gemini-4-neon", nowMs }),
    ).toMatchObject({
      remainingPercentSum: 1,
      nextResetAtMs: Date.parse("2026-12-30T22:54:27.000Z"),
      nextResetRestoresPercent: 51,
    });

    // A sliver on the meter does not lift a fresh refusal: wait on the one that is back first.
    const refusedAt = "2026-12-30T21:55:00.000Z";
    expect(
      route(
        [h22, sl, ld],
        [
          block("antigravity_2", "2027-01-02T21:52:47.000Z", refusedAt),
          block("antigravity_sl", "2026-12-31T17:38:22.000Z", refusedAt),
        ],
      ),
    ).toMatchObject({ instanceId: "antigravity", reason: "fallback" });

    // The sliver counts an hour after the refusal, or at once after a reset or a fuller reading.
    const lifted = (provider: ServerProvider, minutesBeforeReading: number | null, atMs = nowMs) =>
      isUsageLimitCooldownSuperseded(
        provider,
        "gemini-4-neon",
        {
          untilMs: Date.parse("2027-01-09T00:00:00.000Z"),
          reason: "usage_limit",
          ...(minutesBeforeReading === null
            ? {}
            : {
                recordedAtMs:
                  Date.parse(provider.usageLimits!.checkedAt) - minutesBeforeReading * 60_000,
              }),
        },
        atMs,
      );
    expect(lifted(h22, 59)).toBe(false);
    expect(lifted(h22, 60)).toBe(true);
    expect(lifted(h22, null)).toBe(false);
    expect(lifted(h22, 1, Date.parse("2027-01-02T21:52:48.000Z"))).toBe(true);
    expect(lifted(fuller, 1)).toBe(true);

    // Nearly spent is no reason to start paying: API credits take over only from a spent login.
    const credits = makeProvider({
      id: "antigravity_credits",
      driver: ANTIGRAVITY,
      models: [{ slug: "gemini-4-neon", name: "Gemini Neon" }],
    });
    const besideCredits = (others: ReadonlyArray<ServerProvider>) =>
      selectRoutedInstance({
        model: "gemini-4-neon",
        providers: [h22, credits, ...others],
        providerInstances: { antigravity_credits: { driver: ANTIGRAVITY, routingTier: "credits" } },
        routingSettings: DEFAULT_MODEL_ROUTING_SETTINGS,
        nowMs,
        cooldowns: new Map(),
        preferStickyInstanceId: h22.instanceId,
      });
    expect(besideCredits([])?.instanceId).toBe("antigravity_2");
    expect(besideCredits([fuller])?.instanceId).toBe("antigravity_z");
  });

  it("drains the login whose week resets soonest, also for a thread on another login (#5241)", () => {
    const nowMs = Date.parse("2027-01-02T07:05:00.000Z");
    type Reading = readonly [leftPercent: number, resetsAt?: string];
    const login = (id: string, session: Reading, weekly?: Reading, checkedAtMs = nowMs) => {
      const window = (kind: "session" | "weekly", [left, resetsAt]: Reading) => ({
        id: kind === "session" ? "gemini-5h" : "gemini-weekly",
        kind,
        familyId: "gemini",
        label: kind,
        usedPercent: 100 - left,
        ...(resetsAt ? { resetsAt } : {}),
      });
      return makeProvider({
        id,
        driver: ANTIGRAVITY,
        models: [{ slug: "gemini-4-neon", name: "Gemini Neon" }],
        usageLimits: {
          checkedAt: DateTime.formatIso(DateTime.makeUnsafe(checkedAtMs)),
          windows: [window("session", session), ...(weekly ? [window("weekly", weekly)] : [])],
        },
      });
    };
    const soonWeek: Reading = [61, "2027-01-02T21:52:00.000Z"];
    const soonSessionReset = "2027-01-02T08:41:00.000Z";
    const soon = login("soon", [11, soonSessionReset], soonWeek);
    const soonSpent = login("soon", [0, soonSessionReset], soonWeek);
    const middle = login(
      "middle",
      [64, "2027-01-02T08:41:30.000Z"],
      [73, "2027-01-06T12:54:00.000Z"],
    );
    const late = login("late", [96, "2027-01-02T11:20:00.000Z"], [60, "2027-01-07T17:38:00.000Z"]);
    const route = (
      current: string | null,
      providers: ReadonlyArray<ServerProvider>,
      atMs = nowMs,
      strategy = DEFAULT_MODEL_ROUTING_SETTINGS.strategy,
    ) =>
      selectRoutedInstance({
        model: "gemini-4-neon",
        providers,
        providerInstances: {},
        routingSettings: { ...DEFAULT_MODEL_ROUTING_SETTINGS, strategy },
        nowMs: atMs,
        preferStickyInstanceId: current === null ? null : ProviderInstanceId.make(current),
      })?.instanceId;

    for (const current of [null, "soon", "middle", "late"]) {
      expect(route(current, [late, middle, soon])).toBe("soon");
      // Its session is spent: the next soonest week, until the session resets by the clock alone.
      expect(route(current, [late, middle, soonSpent])).toBe("middle");
      expect(route(current, [late, middle, soonSpent], Date.parse(soonSessionReset))).toBe("soon");
    }

    // A chosen "most remaining" order and a login without a reading still keep their threads.
    expect(route("middle", [late, middle, soon], nowMs, "most_remaining")).toBe("middle");
    const unread = makeProvider({
      id: "unread",
      driver: ANTIGRAVITY,
      models: [{ slug: "gemini-4-neon", name: "Gemini Neon" }],
    });
    expect(route("unread", [unread, soon])).toBe("unread");

    // Readings of one reset that differ by seconds move no thread back and forth.
    const twin = login("twin", [50, soonSessionReset], [50, "2027-01-02T21:51:30.000Z"]);
    expect(route("soon", [soon, twin])).toBe("soon");
    expect(route("twin", [soon, twin])).toBe("twin");

    // A week that has not started loses nothing yet, however soon its session resets.
    const unstarted = login("unstarted", [50, "2027-01-02T07:30:00.000Z"], [100]);
    expect(route(null, [unstarted, soon])).toBe("soon");
    expect(route("unstarted", [unstarted, soon])).toBe("soon");

    // Almost no session left: new threads use it up, and no running thread is handed over for it.
    const sliver = login("soon", [2, soonSessionReset], soonWeek);
    expect(route(null, [late, middle, sliver])).toBe("soon");
    expect(route("soon", [late, middle, sliver])).toBe("soon");
    expect(route("middle", [late, middle, sliver])).toBe("middle");
    expect(route("late", [late, middle, sliver])).toBe("middle");

    // It refused this model with no real change since: no thread leaves its own login for it.
    const refused: ServerProvider = {
      ...soon,
      routingState: { resumeHolds: [{ model: "gemini-4-neon", until: soonSessionReset }] },
    };
    expect(route("middle", [late, middle, refused])).toBe("middle");
    const middleSpent = login("middle", [1, soonSessionReset], [73, "2027-01-06T12:54:00.000Z"]);
    expect(route("middle", [late, middleSpent, refused])).toBe("late");
    expect(route("middle", [late, middle, refused], Date.parse(soonSessionReset))).toBe("soon");

    // A streamed reading can show a session and no week. Its clock is not compared with a week's.
    const streamed = login("streamed", [90, "2027-01-02T08:00:00.000Z"]);
    const streamedLater = login("streamed_later", [90, "2027-01-02T11:00:00.000Z"]);
    expect(route(null, [streamed, soon])).toBe("soon");
    expect(route(null, [streamed, unstarted])).toBe("unstarted");
    expect(route("soon", [streamed, soon])).toBe("soon");
    expect(route("unstarted", [streamed, unstarted])).toBe("unstarted");
    expect(route("streamed", [streamed, soon])).toBe("streamed");
    expect(route("streamed_later", [streamed, streamedLater])).toBe("streamed_later");
  });

  it("holds a login that refused until something really changes", () => {
    const refusedAtMs = Date.parse("2026-12-30T22:00:00.000Z");
    const minutes = (count: number) => refusedAtMs + count * 60_000;
    const reading = (usedPercent: number) =>
      makeProvider({
        id: "antigravity",
        driver: ANTIGRAVITY,
        models: [{ slug: "gemini-4-neon", name: "Gemini Neon" }],
        usageLimits: {
          checkedAt: "2026-12-30T22:00:00.000Z",
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              familyId: "gemini",
              label: "Session",
              usedPercent,
              resetsAt: DateTime.formatIso(DateTime.makeUnsafe(minutes(120))),
            },
          ],
        },
      });
    const refuse = (
      previous: RoutingRefusal | undefined,
      atMinute: number,
      blockedUntilMs: number | undefined = minutes(300),
    ) =>
      nextRefusal({
        previous,
        provider: reading(40),
        model: "gemini-4-neon",
        blockedUntilMs,
        nowMs: minutes(atMinute),
      });
    const heldUntil = (refusal: RoutingRefusal, usedPercent: number, atMinute: number) => {
      const untilMs = refusalHeldUntilMs(
        refusal,
        reading(usedPercent),
        "gemini-4-neon",
        minutes(atMinute),
      );
      return untilMs === null ? null : (untilMs - refusedAtMs) / 60_000;
    };

    const first = refuse(undefined, 0);
    // The meter showed 60% left while it refused, so 60% left is no news. The window's reset is.
    expect(heldUntil(first, 40, 1)).toBe(120);
    expect(heldUntil(first, 36, 1)).toBe(120);
    expect(heldUntil(first, 35, 1)).toBeNull();
    expect(heldUntil(first, 40, 120)).toBeNull();
    expect(heldUntil(refuse(undefined, 0, minutes(30)), 40, 29)).toBe(30);
    expect(heldUntil(refuse(undefined, 0, minutes(30)), 40, 30)).toBeNull();

    // Each refusal after an apparent change waits longer, and the fourth stops trusting the meter.
    const second = refuse({ ...first, remainingPercent: 50 }, 10);
    expect(second.count).toBe(2);
    expect(heldUntil(second, 0, 11)).toBe(12);
    const fourth = { ...second, count: 4 };
    expect(heldUntil(fourth, 0, 130)).toBe(300);
    // The wait its refusals earned never outlasts the window, whatever date the provider gave.
    const sixth = { ...second, count: 6, blockedUntilMs: minutes(20) };
    expect(heldUntil({ ...sixth, windowResetsAtMs: minutes(20) }, 0, 11)).toBe(20);
    expect(heldUntil({ ...sixth, windowResetsAtMs: minutes(20) }, 0, 20)).toBeNull();
    expect(heldUntil(sixth, 0, 20)).toBe(120);
    // A turn that finished on it opens it again, after the wait its refusals earned.
    expect(heldUntil(refusalAfterServing(fourth, minutes(11))!, 0, 12)).toBe(25);
    expect(refusalAfterServing(fourth, minutes(300))).toBeUndefined();
  });

  it("caps session refill by structural familyId weekly remaining quota and scopes short 5h cooldowns to session without clobbering weekly headers", () => {
    const nowMs = Date.parse("2026-12-29T17:26:00.000Z");
    const models = [{ slug: "gemini-4-neon", name: "Gemini 4 Neon" }];

    // Structural `familyId: "gemini"` without a `gemini-` prefix on window `id`.
    const structuralCapped = makeProvider({
      id: "antigravity_2",
      driver: ANTIGRAVITY,
      models,
      usageLimits: {
        checkedAt: "2026-12-29T17:25:00.000Z",
        windows: [
          {
            id: "primary-session",
            kind: "session",
            familyId: "gemini",
            label: "Gemini session",
            usedPercent: 100,
            resetsAt: "2026-12-29T17:30:00.000Z",
          },
          {
            id: "primary-weekly",
            kind: "weekly",
            familyId: "gemini",
            label: "Gemini weekly",
            usedPercent: 81,
            resetsAt: "2027-01-02T21:30:00.000Z",
          },
        ],
      },
    });
    expect(
      summarizePooledQuotaForModel({
        providers: [structuralCapped],
        model: "gemini-4-neon",
        nowMs,
      }),
    ).toMatchObject({
      remainingPercentSum: 0,
      nextResetAtMs: Date.parse("2026-12-29T17:30:00.000Z"),
      nextResetRestoresPercent: 19,
    });

    const structuralWeeklySpent = makeProvider({
      id: "antigravity_2",
      driver: ANTIGRAVITY,
      models,
      usageLimits: {
        checkedAt: "2026-12-29T17:25:00.000Z",
        windows: [
          {
            id: "primary-session",
            kind: "session",
            familyId: "gemini",
            label: "Gemini session",
            usedPercent: 0,
          },
          {
            id: "primary-weekly",
            kind: "weekly",
            familyId: "gemini",
            label: "Gemini weekly",
            usedPercent: 100,
            resetsAt: "2027-01-02T21:30:00.000Z",
          },
        ],
      },
    });
    expect(
      summarizePooledQuotaForModel({
        providers: [structuralWeeklySpent],
        model: "gemini-4-neon",
        nowMs,
      }),
    ).toMatchObject({
      remainingPercentSum: 0,
      nextResetAtMs: Date.parse("2027-01-02T21:30:00.000Z"),
      nextResetRestoresPercent: 100,
    });

    // Short 5h runtime cooldown recorded after the last usageLimits poll:
    // - `model === null` weekly group header remains accurate (80% + 90% = 170% weekly left)
    // - `model !== null` marks 5h-cooled accounts at 0% usable quota right now (`remainingPercentSum: 0` when all accounts are 5h-exhausted)
    const fiveHourCooldownUntil = "2026-12-29T21:00:00.000Z";
    const cooledA: ServerProvider = {
      ...makeProvider({
        id: "antigravity_2",
        driver: ANTIGRAVITY,
        models,
        usageLimits: {
          checkedAt: "2026-12-29T17:20:00.000Z",
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              familyId: "gemini",
              label: "Gemini session",
              usedPercent: 40,
              resetsAt: fiveHourCooldownUntil,
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              familyId: "gemini",
              label: "Gemini weekly",
              usedPercent: 20,
              resetsAt: "2027-01-03T17:00:00.000Z",
            },
          ],
        },
      }),
      routingState: {
        modelCooldowns: {
          "gemini-4-neon": {
            until: fiveHourCooldownUntil,
            reason: "usage_limit",
            recordedAt: "2026-12-29T17:25:00.000Z",
          },
        },
      },
    };
    const cooledB: ServerProvider = {
      ...makeProvider({
        id: "antigravity_sl",
        driver: ANTIGRAVITY,
        models,
        usageLimits: {
          checkedAt: "2026-12-29T17:20:00.000Z",
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              familyId: "gemini",
              label: "Gemini session",
              usedPercent: 55,
              resetsAt: "2026-12-29T21:30:00.000Z",
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              familyId: "gemini",
              label: "Gemini weekly",
              usedPercent: 10,
              resetsAt: "2027-01-04T17:00:00.000Z",
            },
          ],
        },
      }),
      routingState: {
        modelCooldowns: {
          "gemini-4-neon": {
            until: "2026-12-29T21:30:00.000Z",
            reason: "usage_limit",
            recordedAt: "2026-12-29T17:25:00.000Z",
          },
        },
      },
    };

    const groupHeaderSummary = summarizePooledQuotaForModel({
      providers: [cooledA, cooledB],
      model: null,
      nowMs,
    });
    expect(groupHeaderSummary.remainingPercentSum).toBe(170);
    expect(groupHeaderSummary.nextResetRestoresPercent).toBe(20);

    const modelSummary = summarizePooledQuotaForModel({
      providers: [cooledA, cooledB],
      model: "gemini-4-neon",
      nowMs,
    });
    expect(modelSummary.remainingPercentSum).toBe(0);
    expect(modelSummary.nextResetAtMs).toBe(Date.parse(fiveHourCooldownUntil));
    expect(modelSummary.nextResetRestoresPercent).toBe(80);
  });
});
