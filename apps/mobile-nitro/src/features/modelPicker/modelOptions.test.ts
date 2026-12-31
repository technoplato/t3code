import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";

import { buildModelOptions, findModelOption, groupByProvider } from "./modelOptions.ts";

const makeConfig = (hiddenModels: ReadonlyArray<string>) =>
  ({
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: ["a", "b", "c"].map((slug) => ({ slug, name: slug, isCustom: false })),
      },
    ],
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {},
      providerModelPreferences: { codex: { hiddenModels, modelOrder: [] } },
    },
  }) as unknown as ServerConfig;

const select = (model: string) => ({ instanceId: "codex", model }) as ModelSelection;
const keys = (options: ReturnType<typeof buildModelOptions>) => options.map((o) => o.key);

describe("buildModelOptions", () => {
  it("reuses one list across visible selections", () => {
    const config = makeConfig(["c"]);
    const first = buildModelOptions(config, select("a"), null);
    expect(buildModelOptions(config, select("b"), null)).toBe(first);
    expect(keys(first)).toEqual(["codex:a", "codex:b"]);
  });

  it("drops a spent group's limit once its reset passes, without a new config", () => {
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers({ now: Date.parse("2026-12-30T18:00:00.000Z") });
    const instanceId = ProviderInstanceId.make("antigravity");
    const driver = ProviderDriverKind.make("antigravity");
    const config = {
      providers: [
        {
          instanceId,
          driver,
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false }],
          usageLimits: {
            checkedAt: "2026-12-30T18:00:00.000Z",
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                familyId: "gemini",
                label: "Session",
                usedPercent: 100,
                resetsAt: "2026-12-30T19:00:00.000Z",
              },
            ],
          },
        },
      ],
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        modelRouting: { ...DEFAULT_SERVER_SETTINGS.modelRouting, enabled: true },
        providerInstances: { [instanceId]: { driver, enabled: true } },
      },
    } as unknown as ServerConfig;
    const limit = () => buildModelOptions(config, null, null)[0]?.groupLimit;
    expect(limit()?.nextAvailableAtMs).toBe(Date.parse("2026-12-30T19:00:00.000Z"));
    vi.setSystemTime(Date.parse("2026-12-30T19:00:00.000Z"));
    expect(limit()).toBeUndefined();
  });

  it("keeps a selected hidden model listed", () => {
    const config = makeConfig(["c"]);
    buildModelOptions(config, select("a"), null);
    expect(keys(buildModelOptions(config, select("c"), null))).toEqual([
      "codex:a",
      "codex:b",
      "codex:c",
    ]);
    expect(keys(buildModelOptions(config, select("b"), null))).toEqual(["codex:a", "codex:b"]);
  });

  it("preserves official ACP provider icon URLs on options and groups", () => {
    const iconUrl = "https://cdn.agentclientprotocol.com/registry/v1/latest/devin.svg";
    const config = {
      providers: [
        {
          instanceId: "acpRegistry_devin",
          driver: "acpRegistry",
          displayName: "Devin",
          iconUrl,
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "swe-2-flash", name: "SWE-2 Flash", isCustom: false }],
        },
        {
          instanceId: "codex",
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "gpt", name: "GPT", isCustom: false }],
        },
      ],
      settings: {
        providerInstances: {
          acpRegistry_devin: { enabled: true, driver: "acpRegistry" },
        },
        projectSettingsOverrides: {},
        providerModelPreferences: {},
      },
    } as unknown as ServerConfig;

    const options = buildModelOptions(config, null, null);
    expect(options.map((o) => [o.providerKey, o.providerIconUrl])).toEqual([
      ["acpRegistry_devin", iconUrl],
      ["codex", null],
    ]);

    const groups = groupByProvider(options);
    expect(groups.map((g) => [g.providerKey, g.providerIconUrl])).toEqual([
      ["acpRegistry_devin", iconUrl],
      ["codex", null],
    ]);
  });

  it("shows Silvia's excluded work provider as standalone inside Silvia and hides/blocks it in Scribe", () => {
    const silviaId = ProjectId.make("silvia");
    const scribeId = ProjectId.make("scribe");
    const agyDriver = ProviderDriverKind.make("antigravity");
    const personalId = ProviderInstanceId.make("antigravity_sl");
    const workId = ProviderInstanceId.make("antigravity_ie");
    const config = {
      providers: [
        {
          instanceId: personalId,
          driver: agyDriver,
          displayName: "antigravity-sl",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false }],
        },
        {
          instanceId: workId,
          driver: agyDriver,
          displayName: "antigravity-ie",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false }],
        },
      ],
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [personalId]: { driver: agyDriver, enabled: true },
          [workId]: { driver: agyDriver, enabled: false, routingTier: "excluded" },
        },
        projectSettingsOverrides: {
          [silviaId]: {
            providerInstances: { [workId]: { enabled: true } },
            defaultModelSelection: { instanceId: workId, model: "gemini-4-neon" },
          },
        },
        providerModelPreferences: {},
      },
    } as unknown as ServerConfig;

    const silviaOptions = buildModelOptions(config, null, silviaId);
    expect(
      findModelOption(config, silviaOptions, { instanceId: workId, model: "gemini-4-neon" })
        ?.selection.instanceId,
    ).toBe(workId);

    // Chatting in Silvia (lastUsed = workId) then opening Scribe never matches personal Google.
    const scribeOptions = buildModelOptions(config, null, scribeId);
    expect(scribeOptions.some((o) => o.selection.instanceId === workId)).toBe(false);
    expect(
      findModelOption(config, scribeOptions, { instanceId: workId, model: "gemini-4-neon" }),
    ).toBeNull();

    // Isolation also holds when modelRouting.enabled is false and a work login is globally enabled.
    const routingOffConfig = {
      ...config,
      settings: {
        ...config.settings,
        modelRouting: { ...DEFAULT_SERVER_SETTINGS.modelRouting, enabled: false },
        providerInstances: {
          [personalId]: { driver: agyDriver, enabled: true },
          [workId]: { driver: agyDriver, enabled: true, routingTier: "excluded" },
        },
      },
    } as unknown as ServerConfig;
    expect(
      buildModelOptions(routingOffConfig, null, scribeId).some(
        (o) => o.selection.instanceId === workId,
      ),
    ).toBe(false);
    expect(
      buildModelOptions(routingOffConfig, null, silviaId).some(
        (o) => o.selection.instanceId === workId,
      ),
    ).toBe(true);
  });
});
