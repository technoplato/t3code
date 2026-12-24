import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_MODEL_ROUTING_SETTINGS } from "@t3tools/contracts/modelRouting";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  cooldownLookupKey,
  evaluateRoutingQuota,
  isInstanceExcludedFromRouting,
  parseModelFamily,
  resolveSotaModelFamilies,
  resolveTargetModelSlug,
  selectRoutedInstance,
  upgradeModelSelectionToSota,
  type RuntimeCooldown,
} from "./modelRouting.ts";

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
});
