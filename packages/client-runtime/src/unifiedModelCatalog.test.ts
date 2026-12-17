import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { buildUnifiedModelCatalog } from "./unifiedModelCatalog.ts";

const CLAUDE = ProviderDriverKind.make("claudeAgent");
const ANTIGRAVITY = ProviderDriverKind.make("antigravity");

function provider(input: {
  readonly id: string;
  readonly driver: ProviderDriverKind;
  readonly models: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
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
      isCustom: false,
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
});
