import { formatPoolLimit } from "@t3tools/shared/usageLimitsCopy";
import { describe, expect, it } from "vite-plus/test";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { buildUnifiedModelCatalog } from "./unifiedModelCatalog.ts";
import {
  colabIcon,
  getCustomHostedProviderIcon,
  modalIcon,
  resolveCustomHostedProviderIconKey,
} from "./providerClients.ts";

const CLAUDE = ProviderDriverKind.make("claudeAgent");
const ANTIGRAVITY = ProviderDriverKind.make("antigravity");

function provider(input: {
  readonly id: string;
  readonly driver: ProviderDriverKind;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
    readonly isCustom?: boolean;
  }>;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.id),
    driver: input.driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-17T12:00:00.000Z",
    models: input.models.map((m) => ({
      slug: m.slug,
      name: m.name,
      isCustom: m.isCustom ?? false,
      capabilities: null,
    })),
    slashCommands: [],
    skills: [],
  };
}

describe("buildUnifiedModelCatalog", () => {
  it("bundles multiple Google and Anthropic accounts into curated SOTA groups and hides excluded IE accounts", () => {
    const providers = [
      provider({
        id: "antigravity_2",
        driver: ANTIGRAVITY,
        models: [
          { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
          { slug: "gemini-4-carbon", name: "Gemini 4 Carbon" },
          { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
          { slug: "gemini-pro-orchestrator", name: "Orchestrator" },
          { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
        ],
      }),
      provider({
        id: "antigravity_sl",
        driver: ANTIGRAVITY,
        models: [
          { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
          { slug: "gemini-4-carbon", name: "Gemini 4 Carbon" },
          { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
        ],
      }),
      provider({
        id: "claude_credits_a",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
          { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
          { slug: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
          { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
        ],
      }),
      provider({
        id: "claude_ie",
        driver: CLAUDE,
        models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5" }],
      }),
    ];
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [ProviderInstanceId.make("antigravity_2")]: { driver: ANTIGRAVITY, enabled: true },
        [ProviderInstanceId.make("antigravity_sl")]: { driver: ANTIGRAVITY, enabled: true },
        [ProviderInstanceId.make("claude_credits_a")]: {
          driver: CLAUDE,
          enabled: true,
          routingTier: "credits",
        },
        [ProviderInstanceId.make("claude_ie")]: { driver: CLAUDE, enabled: true },
      },
    };

    const curated = buildUnifiedModelCatalog({
      providers,
      settings,
      projectId: null,
      nowMs: Date.parse("2026-12-17T12:00:00.000Z"),
    });

    expect(curated.enabled).toBe(true);
    expect(curated.groups.map((g) => g.groupLabel)).toEqual(["Google", "Anthropic"]);
    expect(curated.groups[0]!.models.map((m) => m.slug)).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
    ]);
    expect(curated.groups[1]!.models.map((m) => m.slug)).toEqual([
      "claude-opus-5-5",
      "claude-fable-5-2",
      "claude-haiku-5-5",
    ]);
    expect(curated.pooledInstanceIds.has(ProviderInstanceId.make("claude_ie"))).toBe(false);

    // Search mode (`includeAllModels: true`) surfaces non-curated models like Sonnet 5.5 too.
    const searchable = buildUnifiedModelCatalog({
      providers,
      settings,
      projectId: null,
      nowMs: Date.parse("2026-12-17T12:00:00.000Z"),
      includeAllModels: true,
    });
    expect(searchable.models.some((m) => m.slug === "claude-sonnet-5-5")).toBe(true);
  });

  it("includes cold-start Antigravity accounts with live usage and computes single-account-scale sums and tier labels", () => {
    const nowMs = Date.parse("2026-12-17T12:00:00.000Z");
    const agyExhausted: ServerProvider = {
      ...provider({
        id: "antigravity_2",
        driver: ANTIGRAVITY,
        models: [
          { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
          { slug: "gemini-4-carbon", name: "Gemini 4 Carbon" },
          { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
        ],
      }),
      displayName: "antigravity-h22",
      auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
      usageLimits: {
        checkedAt: "2026-12-17T11:55:00.000Z",
        windows: [
          { id: "gemini-5h", kind: "session", label: "Session", usedPercent: 0 },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 100,
            resetsAt: "2026-12-19T12:00:00.000Z",
          },
        ],
      },
    };
    // Simulates a freshly booted Antigravity instance whose usage probe succeeded before any ACP session populated models.
    const agyColdStartSl: ServerProvider = {
      ...provider({
        id: "antigravity_sl",
        driver: ANTIGRAVITY,
        models: [],
      }),
      status: "warning",
      displayName: "antigravity-sl",
      auth: {
        status: "unknown",
        type: "oauth-personal",
        email: "strangelearning@gmail.com",
      },
      usageLimits: {
        checkedAt: "2026-12-17T11:55:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 13,
            resetsAt: "2026-12-17T13:30:00.000Z",
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 5,
            resetsAt: "2026-12-24T08:00:00.000Z",
          },
        ],
      },
    };
    const claudeUltraA: ServerProvider = {
      ...provider({
        id: "claude_bsj",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
          { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
          { slug: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
        ],
      }),
      displayName: "claude-bsj",
      auth: { status: "authenticated", type: "Claude Ultra", label: "Claude Ultra Subscription" },
      usageLimits: {
        checkedAt: "2026-12-17T11:55:00.000Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 51,
            resetsAt: "2026-12-17T21:51:00.000Z",
          },
          {
            id: "seven_day_fable",
            kind: "weekly",
            label: "Fable",
            usedPercent: 99,
            resetsAt: "2026-12-17T21:51:00.000Z",
          },
        ],
      },
    };
    const claudeUltraB: ServerProvider = {
      ...provider({
        id: "claude_pp",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
          { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
          { slug: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
        ],
      }),
      displayName: "claude-pp",
      auth: { status: "authenticated", type: "Claude Ultra", label: "Claude Ultra Subscription" },
      usageLimits: {
        checkedAt: "2026-12-17T11:55:00.000Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 26,
            resetsAt: "2026-12-24T00:00:00.000Z",
          },
          {
            id: "seven_day_fable",
            kind: "weekly",
            label: "Fable",
            usedPercent: 50,
            resetsAt: "2026-12-24T00:00:00.000Z",
          },
        ],
      },
    };

    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [agyExhausted.instanceId]: { driver: ANTIGRAVITY, enabled: true },
        [agyColdStartSl.instanceId]: { driver: ANTIGRAVITY, enabled: true },
        [claudeUltraA.instanceId]: { driver: CLAUDE, enabled: true },
        [claudeUltraB.instanceId]: { driver: CLAUDE, enabled: true },
      },
    };

    const catalog = buildUnifiedModelCatalog({
      providers: [agyExhausted, agyColdStartSl, claudeUltraA, claudeUltraB],
      settings,
      projectId: null,
      nowMs,
    });

    const google = catalog.groups.find((g) => g.driverKind === ANTIGRAVITY)!;
    expect(google.accounts).toHaveLength(2);
    expect(google.planSummary).toBe("2 Ultra");
    expect(google.remainingPercentSum).toBe(95);
    expect(google.nextResetRestoresPercent).toBe(100);
    // Every Gemini family model (including Carbon!) gets the 87% tightest usable session pool
    // (antigravity_2 session suppressed by its 100% spent weekly; antigravity_sl at 87% session left, +13% at 13:30Z)
    // and routes to antigravity_sl, while the group header reports the 95% weekly pool.
    for (const slug of ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"]) {
      const entry = google.models.find((m) => m.slug === slug)!;
      expect(entry.allExhausted).toBe(false);
      expect(entry.instanceId).toBe(agyColdStartSl.instanceId);
      expect(entry.remainingPercentSum).toBe(87);
      expect(entry.nextResetRestoresPercent).toBe(13);
    }

    // When both accounts hit a short 5h session cooldown, individual models report 0% usable / allExhausted
    // while the weekly group header stays unaffected (95% weekly left).
    const fiveHourCooledSl: ServerProvider = {
      ...agyColdStartSl,
      routingState: {
        modelCooldowns: {
          "gemini-4-neon": {
            until: "2026-12-17T13:30:00.000Z",
            reason: "usage_limit",
            recordedAt: "2026-12-17T11:58:00.000Z",
          },
        },
      },
    };
    const cooledCatalog = buildUnifiedModelCatalog({
      providers: [agyExhausted, fiveHourCooledSl],
      settings,
      projectId: null,
      nowMs,
    });
    const cooledGoogle = cooledCatalog.groups.find((g) => g.driverKind === ANTIGRAVITY)!;
    expect(cooledGoogle.remainingPercentSum).toBe(95);
    const cooledNeon = cooledGoogle.models.find((m) => m.slug === "gemini-4-neon")!;
    expect(cooledNeon.allExhausted).toBe(true);
    expect(cooledNeon.remainingPercentSum).toBe(0);
    expect(cooledNeon.nextResetRestoresPercent).toBe(95);
    // The header names the same block as the rows, not the weekly pool nobody can use.
    expect(google.limit).toBeNull();
    expect(cooledNeon.nextResetAtMs).toBe(Date.parse("2026-12-17T13:30:00.000Z"));
    expect(cooledGoogle.limit).toEqual({
      nextAvailableAtMs: cooledNeon.nextResetAtMs,
      weeklyPercentLeft: 95,
    });
    // A model with quota of its own does not make the Gemini percentage usable.
    const gptOss = {
      slug: "gpt-oss-120b-medium",
      name: "GPT-OSS 120B",
      isCustom: false,
      capabilities: null,
    };
    const withGptOss = (login: ServerProvider): ServerProvider => ({
      ...login,
      ...(login.models.length > 0 ? { models: [...login.models, gptOss] } : {}),
      usageLimits: {
        ...login.usageLimits!,
        windows: [
          ...login.usageLimits!.windows,
          {
            id: "3p-weekly",
            kind: "weekly",
            familyId: "3p",
            label: "Claude and GPT weekly",
            usedPercent: 0,
          },
        ],
      },
    });
    const allModels = buildUnifiedModelCatalog({
      providers: [withGptOss(agyExhausted), withGptOss(fiveHourCooledSl)],
      settings: {
        ...settings,
        modelRouting: { ...settings.modelRouting, curatedModelsOnly: false },
      },
      projectId: null,
      nowMs,
    }).groups.find((g) => g.driverKind === ANTIGRAVITY)!;
    expect(allModels.models.find((m) => m.slug === gptOss.slug)?.allExhausted).toBe(false);
    expect(allModels.limit).toEqual(cooledGoogle.limit);
    expect(formatPoolLimit(cooledGoogle.limit!, nowMs)).toEqual({
      short: "Reset 2h",
      full: "All pooled accounts are exhausted. Next reset in 2h. 95% of the weekly limit is left.",
    });

    const anthropic = catalog.groups.find((g) => g.driverKind === CLAUDE)!;
    expect(anthropic.planSummary).toBe("2 Ultra");
    expect(anthropic.remainingPercentSum).toBe(123);
    expect(anthropic.models.find((m) => m.slug === "claude-fable-5-2")?.remainingPercentSum).toBe(
      51,
    );
    expect(
      anthropic.models.find((m) => m.slug === "claude-fable-5-2")?.nextResetRestoresPercent,
    ).toBe(99);
    expect(anthropic.models.find((m) => m.slug === "claude-opus-5-5")?.remainingPercentSum).toBe(
      123,
    );
  });

  it("shows custom-hosted Colab/Modal endpoints as standalone drawer sections while excluding them from Anthropic pooling", () => {
    const nowMs = Date.parse("2026-12-18T21:50:00.000Z");
    const claudeSub = provider({
      id: "claude_sl",
      driver: CLAUDE,
      models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5" }],
    });
    const claudeIe = provider({
      id: "claude_ie",
      driver: CLAUDE,
      models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5" }],
    });
    const colab: ServerProvider = {
      ...provider({
        id: "colab",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
          {
            slug: "OBLITERATUS/NemoChonk-Nano-95B-A7B-OBLITERATED",
            name: "NemoChonk-Nano-95B-A7B-OBLITERATED",
            isCustom: true,
          },
        ],
      }),
      displayName: "Colab",
      auth: { status: "authenticated", endpoint: "http://127.0.0.1:18105" },
    };

    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [claudeSub.instanceId]: { driver: CLAUDE, enabled: true },
        [claudeIe.instanceId]: { driver: CLAUDE, enabled: true },
        [colab.instanceId]: {
          driver: CLAUDE,
          displayName: "Colab",
          routingTier: "excluded",
          enabled: true,
          environment: [
            { name: "ANTHROPIC_BASE_URL", value: "http://127.0.0.1:18105", sensitive: false },
          ],
        },
      },
      providerModelPreferences: {
        [colab.instanceId]: {
          hiddenModels: ["claude-opus-5-5"],
          modelOrder: ["OBLITERATUS/NemoChonk-Nano-95B-A7B-OBLITERATED"],
        },
      },
    };

    const catalog = buildUnifiedModelCatalog({
      providers: [claudeSub, claudeIe, colab],
      settings,
      projectId: null,
      nowMs,
    });

    // Colab must NOT enter the Anthropic pool, and Claude IE must stay completely hidden.
    expect(catalog.pooledInstanceIds.has(claudeSub.instanceId)).toBe(true);
    expect(catalog.pooledInstanceIds.has(colab.instanceId)).toBe(false);
    expect(catalog.pooledInstanceIds.has(claudeIe.instanceId)).toBe(false);
    expect(catalog.groups.some((g) => g.groupKey === "standalone:claude_ie")).toBe(false);

    // Colab MUST appear as its own standalone section with only its non-hidden custom model.
    const colabGroup = catalog.groups.find((g) => g.groupKey === "standalone:colab");
    expect(colabGroup).toBeDefined();
    expect(colabGroup?.groupLabel).toBe("Colab");
    expect(colabGroup?.pooled).toBe(false);
    expect(colabGroup?.planSummary).toBeNull();
    expect(colabGroup?.models.map((m) => m.slug)).toEqual([
      "OBLITERATUS/NemoChonk-Nano-95B-A7B-OBLITERATED",
    ]);

    // Custom hosted brand icons resolve cleanly without falling back to Claude's icon.
    expect(resolveCustomHostedProviderIconKey({ displayName: "Colab" })).toBe("colab");
    expect(resolveCustomHostedProviderIconKey({ instanceId: "glm53_colab" })).toBe("colab");
    expect(resolveCustomHostedProviderIconKey({ displayName: "Modal" })).toBe("modal");
    expect(resolveCustomHostedProviderIconKey({ displayName: "claude-sl" })).toBeNull();
    expect(getCustomHostedProviderIcon({ displayName: "Colab" })).toBe(colabIcon);
    expect(getCustomHostedProviderIcon({ displayName: "Modal" })).toBe(modalIcon);
  });

  it("keeps an active thread sticky on its current pooled account when preferStickyInstanceId is set", () => {
    const nowMs = Date.parse("2026-12-22T12:00:00.000Z");
    const claudeCredits = provider({
      id: "claude_credits_pp",
      driver: CLAUDE,
      models: [{ slug: "claude-opus-5-6", name: "Opus 5.6" }],
    });
    const claudeSub: ServerProvider = {
      ...provider({
        id: "claude_pp",
        driver: CLAUDE,
        models: [{ slug: "claude-opus-5-6", name: "Opus 5.6" }],
      }),
      usageLimits: {
        checkedAt: "2026-12-22T12:00:00.000Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 10,
            resetsAt: "2026-12-25T00:00:00.000Z",
          },
        ],
      },
    };
    const settings: Pick<
      ServerSettings,
      "modelRouting" | "providerInstances" | "projectSettingsOverrides" | "providerModelPreferences"
    > = {
      modelRouting: {
        ...DEFAULT_SERVER_SETTINGS.modelRouting,
        enabled: true,
        preferApiCreditsFirst: true,
      },
      providerInstances: {
        [claudeCredits.instanceId]: {
          driver: CLAUDE,
          routingTier: "credits",
          enabled: true,
        },
        [claudeSub.instanceId]: {
          driver: CLAUDE,
          enabled: true,
        },
      },
      projectSettingsOverrides: {},
      providerModelPreferences: {},
    };

    const unsticky = buildUnifiedModelCatalog({
      providers: [claudeCredits, claudeSub],
      settings,
      projectId: null,
      nowMs,
    });
    expect(unsticky.models[0]?.instanceId).toBe(claudeCredits.instanceId);

    const sticky = buildUnifiedModelCatalog({
      providers: [claudeCredits, claudeSub],
      settings,
      projectId: null,
      nowMs,
      preferStickyInstanceId: claudeSub.instanceId,
    });
    expect(sticky.models[0]?.instanceId).toBe(claudeSub.instanceId);
  });

  it("hides exhausted API credit lanes from credit badges and counts live streamed windows", () => {
    const nowMs = Date.parse("2026-12-23T12:25:00.000Z");
    const claudeCreditsExhausted: ServerProvider = {
      ...provider({
        id: "claude_credits_apple-login",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
          { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
        ],
      }),
      routingState: {
        creditStatus: "exhausted",
        cooldownUntil: "2026-12-23T13:02:06.000Z",
        cooldownReason: "credit_exhausted",
      },
    };
    const claudeSubExhausted: ServerProvider = {
      ...provider({
        id: "claude_halfjew22",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
          { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
        ],
      }),
      auth: { status: "authenticated", type: "Claude Ultra", label: "Claude Ultra Subscription" },
      usageLimits: {
        checkedAt: "2026-12-23T12:17:45.000Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 100,
            resetsAt: "2026-12-23T15:00:00.000Z",
          },
          {
            id: "seven_day_fable",
            kind: "weekly",
            label: "Fable",
            usedPercent: 100,
            resetsAt: "2026-12-23T15:00:00.000Z",
          },
        ],
      },
    };
    const claudeSubStreamed: ServerProvider = {
      ...provider({
        id: "claude_ld",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
          { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
        ],
      }),
      auth: { status: "authenticated", type: "Claude Ultra", label: "Claude Ultra Subscription" },
      usageLimits: {
        checkedAt: "2026-12-23T12:23:39.000Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 79,
            resetsAt: "2026-12-26T08:00:00.000Z",
          },
        ],
        unavailable: { reason: "probeFailed" },
      },
    };
    const settings: Pick<
      ServerSettings,
      "modelRouting" | "providerInstances" | "projectSettingsOverrides" | "providerModelPreferences"
    > = {
      modelRouting: {
        ...DEFAULT_SERVER_SETTINGS.modelRouting,
        enabled: true,
        preferApiCreditsFirst: true,
      },
      providerInstances: {
        [claudeCreditsExhausted.instanceId]: {
          driver: CLAUDE,
          routingTier: "credits",
          enabled: true,
        },
        [claudeSubExhausted.instanceId]: { driver: CLAUDE, enabled: true },
        [claudeSubStreamed.instanceId]: { driver: CLAUDE, enabled: true },
      },
      projectSettingsOverrides: {},
      providerModelPreferences: {},
    };

    const catalog = buildUnifiedModelCatalog({
      providers: [claudeCreditsExhausted, claudeSubExhausted, claudeSubStreamed],
      settings,
      projectId: null,
      nowMs,
    });
    const anthropic = catalog.groups.find((group) => group.driverKind === CLAUDE)!;
    expect(anthropic.creditLaneCount).toBe(0);
    expect(anthropic.planSummary).toBe("2 Ultra");
    expect(anthropic.remainingPercentSum).toBe(21);

    const opus = anthropic.models.find((model) => model.slug === "claude-opus-5-6")!;
    expect(opus.creditLaneCount).toBe(0);
    expect(opus.instanceId).toBe(claudeSubStreamed.instanceId);
    expect(opus.remainingPercentSum).toBe(21);
    expect(opus.allExhausted).toBe(false);

    // When all subscription accounts are also exhausted, the exhausted credit lane must not mask allExhausted.
    const allSpentCatalog = buildUnifiedModelCatalog({
      providers: [claudeCreditsExhausted, claudeSubExhausted],
      settings,
      projectId: null,
      nowMs,
    });
    const spentOpus = allSpentCatalog.models.find((model) => model.slug === "claude-opus-5-6")!;
    expect(spentOpus.creditLaneCount).toBe(0);
    expect(spentOpus.availableAccountCount).toBe(0);
    expect(spentOpus.allExhausted).toBe(true);
  });

  it("keeps Gemini pooled totals intact when an Antigravity account has a 3P model cooldown and caps Fable on weekly-exhausted Claude accounts", () => {
    const nowMs = Date.parse("2026-12-28T02:59:00.000Z");
    const agySl: ServerProvider = {
      ...provider({
        id: "antigravity_sl",
        driver: ANTIGRAVITY,
        models: [
          { slug: "gemini-4-neon", name: "Gemini Neon" },
          { slug: "gemini-4-carbon", name: "Gemini Carbon" },
          { slug: "gemini-4-hydrogen", name: "Gemini Hydrogen" },
        ],
      }),
      displayName: "antigravity-sl",
      auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
      usageLimits: {
        checkedAt: "2026-12-28T02:54:46.079Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 90,
            resetsAt: "2026-12-28T02:55:00.000Z",
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 70,
            resetsAt: "2026-12-31T17:38:22.000Z",
          },
        ],
      },
    };
    const agyH22: ServerProvider = {
      ...provider({
        id: "antigravity_2",
        driver: ANTIGRAVITY,
        models: [
          { slug: "gemini-4-neon", name: "Gemini Neon" },
          { slug: "gemini-4-carbon", name: "Gemini Carbon" },
          { slug: "gemini-4-hydrogen", name: "Gemini Hydrogen" },
          { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
        ],
      }),
      displayName: "antigravity-h22",
      auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
      usageLimits: {
        checkedAt: "2026-12-28T02:54:46.051Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 4,
            resetsAt: "2026-12-28T06:30:02.000Z",
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 39,
            resetsAt: "2027-01-02T21:52:47.000Z",
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT session",
            usedPercent: 100,
            resetsAt: "2026-12-28T04:01:31.000Z",
          },
        ],
      },
      routingState: {
        modelCooldowns: {
          "claude-opus-5-5": {
            until: "2026-12-28T04:01:31.000Z",
            reason: "usage_limit",
          },
        },
      },
    };
    const claudeWeeklyExhausted: ServerProvider = {
      ...provider({
        id: "claude_sl",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
          { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
        ],
      }),
      auth: { status: "authenticated", type: "Claude Ultra", label: "Claude Ultra Subscription" },
      usageLimits: {
        checkedAt: "2026-12-28T02:58:10.749Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 100,
            resetsAt: "2027-01-01T10:00:00.000Z",
          },
          {
            id: "seven_day_fable",
            kind: "weekly",
            label: "Fable",
            usedPercent: 39,
            resetsAt: "2027-01-01T10:00:00.000Z",
          },
        ],
      },
    };
    const claudeLd: ServerProvider = {
      ...provider({
        id: "claude_ld",
        driver: CLAUDE,
        models: [
          { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
          { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
        ],
      }),
      auth: { status: "authenticated", type: "Claude Ultra", label: "Claude Ultra Subscription" },
      usageLimits: {
        checkedAt: "2026-12-28T02:58:10.861Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 50,
            resetsAt: "2027-01-02T08:00:00.000Z",
          },
          {
            id: "seven_day_fable",
            kind: "weekly",
            label: "Fable",
            usedPercent: 90,
            resetsAt: "2027-01-02T08:00:00.000Z",
          },
        ],
      },
    };

    const catalog = buildUnifiedModelCatalog({
      providers: [agySl, agyH22, claudeWeeklyExhausted, claudeLd],
      settings: {
        modelRouting: DEFAULT_SERVER_SETTINGS.modelRouting,
        providerInstances: {
          [agySl.instanceId]: { driver: ANTIGRAVITY, enabled: true },
          [agyH22.instanceId]: { driver: ANTIGRAVITY, enabled: true },
          [claudeWeeklyExhausted.instanceId]: { driver: CLAUDE, enabled: true },
          [claudeLd.instanceId]: { driver: CLAUDE, enabled: true },
        },
        projectSettingsOverrides: {},
        providerModelPreferences: {},
      },
      projectId: null,
      nowMs,
    });

    const google = catalog.groups.find((group) => group.driverKind === ANTIGRAVITY)!;
    expect(google.remainingPercentSum).toBe(91);
    for (const slug of ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"]) {
      const entry = google.models.find((model) => model.slug === slug)!;
      expect(entry.remainingPercentSum).toBe(91);
      expect(entry.availableAccountCount).toBe(2);
    }

    const anthropic = catalog.groups.find((group) => group.driverKind === CLAUDE)!;
    expect(anthropic.remainingPercentSum).toBe(50);
    expect(
      anthropic.models.find((model) => model.slug === "claude-fable-5-2")?.remainingPercentSum,
    ).toBe(10);
  });

  it("shows excluded work accounts as standalone groups inside opted-in projects while hiding them in Scribe and global views", () => {
    const nowMs = Date.parse("2026-12-30T12:00:00.000Z");
    const silviaId = ProjectId.make("abac9e2f-0daf-40c6-ab2b-0a629efac470");
    const scribeId = ProjectId.make("a9e4873b-499f-4638-92e9-a879035e7972");
    const personalAgy = provider({
      id: "antigravity_2",
      driver: ANTIGRAVITY,
      models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon" }],
    });
    const workAgy: ServerProvider = {
      ...provider({
        id: "antigravity_ie",
        driver: ANTIGRAVITY,
        models: [
          { slug: ANTIGRAVITY_DEFAULT_MODEL, name: "Default" },
          { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
          { slug: "gemini-4-carbon", name: "Gemini 4 Carbon" },
        ],
      }),
      displayName: "antigravity-ie",
    };
    const workClaude: ServerProvider = {
      ...provider({
        id: "claude_ie",
        driver: CLAUDE,
        models: [{ slug: "claude-opus-5-6", name: "Claude Opus 5.6" }],
      }),
      displayName: "claude-ie",
    };

    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [personalAgy.instanceId]: { driver: ANTIGRAVITY, enabled: true },
        [workAgy.instanceId]: {
          driver: ANTIGRAVITY,
          displayName: "antigravity-ie",
          routingTier: "excluded",
          enabled: false,
        },
        [workClaude.instanceId]: {
          driver: CLAUDE,
          displayName: "claude-ie",
          routingTier: "excluded",
          enabled: true,
        },
      },
      projectSettingsOverrides: {
        [silviaId]: {
          providerInstances: {
            [workAgy.instanceId]: { enabled: true },
          },
          defaultModelSelection: {
            instanceId: workAgy.instanceId,
            model: "gemini-4-neon",
          },
        },
      },
    };

    const providers = [personalAgy, workAgy, workClaude];

    for (const nonWorkProjectId of [null, scribeId] as const) {
      const catalog = buildUnifiedModelCatalog({
        providers,
        settings,
        projectId: nonWorkProjectId,
        nowMs,
      });
      expect(catalog.pooledInstanceIds.has(workAgy.instanceId)).toBe(false);
      expect(catalog.pooledInstanceIds.has(workClaude.instanceId)).toBe(false);
      expect(catalog.groups.map((group) => group.groupKey)).toEqual(["unified:antigravity"]);
    }

    const silviaCatalog = buildUnifiedModelCatalog({
      providers,
      settings,
      projectId: silviaId,
      nowMs,
    });
    expect(silviaCatalog.pooledInstanceIds.has(workAgy.instanceId)).toBe(false);
    expect(silviaCatalog.pooledInstanceIds.has(workClaude.instanceId)).toBe(false);
    expect(silviaCatalog.groups.map((group) => group.groupKey)).toEqual([
      "unified:antigravity",
      "standalone:antigravity_ie",
    ]);
    const workGroup = silviaCatalog.groups.find(
      (group) => group.groupKey === "standalone:antigravity_ie",
    )!;
    expect(workGroup.pooled).toBe(false);
    expect(workGroup.groupLabel).toBe("antigravity-ie");
    expect(workGroup.models.map((model) => model.slug)).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
    ]);
  });
});
