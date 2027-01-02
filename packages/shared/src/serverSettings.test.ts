import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_SERVER_SETTINGS,
  SecretProviderKind,
  ServerSettings,
  ServerSettingsPatch,
  THREAD_NAVIGATION_HISTORY_LIMIT,
  THREAD_SCROLL_POSITIONS_LIMIT,
} from "@t3tools/contracts/settings";
import * as Duration from "effect/Duration";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "./backgroundActivitySettings.ts";
import { createModelSelection } from "./model.ts";
import { resolveProjectScripts } from "./projectScripts.ts";
import {
  applyServerSettingsPatch,
  fallbackTextGenerationModelSelection,
  modelFavoriteChanges,
  modelPreferencesMigrationPatch,
  resolveModelFavoriteSlug,
  resolveModelPreferences,
  isModelSelectionProviderEnabled,
  parsePersistedServerExportClientView,
  parsePersistedServerObservabilitySettings,
  resolveReviewGuideModelSelection,
  resolveServerReadAloudPreference,
  resolveSourceControlWriterModelSelection,
  resolveSpeechPostProcessingModelSelection,
  resolveSyncedReadAloudSettings,
  stampAppQuickActionsUpdatedAt,
  stampReadAloudSettings,
} from "./serverSettings.ts";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);

const FOLDED_SERVER_SETTINGS = { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: true };

describe("fallbackTextGenerationModelSelection", () => {
  it("uses Big Pickle when only OpenCode is enabled", () => {
    expect(
      fallbackTextGenerationModelSelection({}, (instanceId) => instanceId === "opencode"),
    ).toEqual({ instanceId: "opencode", model: "opencode/big-pickle" });
    const threadDefault = {
      instanceId: ProviderInstanceId.make("opencode"),
      model: "opencode-go/glm-5.3",
    };
    const providerInstances = {
      [threadDefault.instanceId]: {
        driver: ProviderDriverKind.make("opencode"),
        config: { customModels: [threadDefault.model] },
      },
    };
    // An exhausted Go quota leaves the custom model unusable but Big Pickle still works.
    expect(
      fallbackTextGenerationModelSelection(
        providerInstances,
        (instanceId, _driver, model) =>
          instanceId === "opencode" && !model.startsWith("opencode-go/"),
        { defaultModelSelection: threadDefault },
      ),
    ).toEqual({ instanceId: "opencode", model: "opencode/big-pickle" });
  });
  it("replaces the sidebar row layout whole, so an empty one restores the stock layout", () => {
    const custom = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultSidebarRowLayout: { top: ["title"], keep: ["middle"] },
    });
    expect(
      applyServerSettingsPatch(custom, { defaultSidebarRowLayout: {} }).defaultSidebarRowLayout,
    ).toEqual({});
  });
  it.each(["claude_work"])("uses the configured driver's text model for %s", (id) => {
    const configured = ProviderInstanceId.make(id);
    const providerInstances = {
      [configured]: { driver: ProviderDriverKind.make("claudeAgent"), config: {} },
    };
    const fallback = fallbackTextGenerationModelSelection(
      providerInstances,
      (instanceId) => instanceId === configured,
    );
    expect(fallback).toEqual({ instanceId: configured, model: "claude-haiku-5-5" });
  });
  // Cursor retired Composer 2; its runs now fail with "Composer 2 is retired".
  it("uses Composer 2.5 when only Cursor is enabled", () => {
    expect(
      fallbackTextGenerationModelSelection({}, (instanceId) => instanceId === "cursor"),
    ).toEqual({ instanceId: "cursor", model: "composer-2.5" });
  });

  it("excludes company/excluded instances from text generation fallback unless the project explicitly opts in", () => {
    const workAgy = ProviderInstanceId.make("antigravity_ie");
    const workClaude = ProviderInstanceId.make("claude_ie");
    const providerInstances: ServerSettings["providerInstances"] = {
      [workAgy]: {
        driver: ProviderDriverKind.make("antigravity"),
        routingTier: "excluded",
        enabled: true,
      },
      [workClaude]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        routingTier: "excluded",
        enabled: true,
      },
    };

    expect(
      fallbackTextGenerationModelSelection(
        providerInstances,
        (instanceId) => instanceId === workAgy || instanceId === workClaude,
      ),
    ).toBeNull();

    expect(
      fallbackTextGenerationModelSelection(
        providerInstances,
        (instanceId) => instanceId === workAgy || instanceId === workClaude,
        { allowExcludedInstance: (instanceId) => instanceId === workAgy },
      ),
    ).toEqual({ instanceId: workAgy, model: "antigravity-default" });
  });
});

describe("serverSettings helpers", () => {
  it("translates a shipped client's idle compaction switch into a mode", () => {
    const off = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, { idleCompaction: "off" });
    expect([off.idleCompaction, off.compactIdleThreads]).toEqual(["off", false]);
    // Turning the old switch off keeps "Never" instead of reverting to the default.
    const stillOff = applyServerSettingsPatch(off, { compactIdleThreads: false });
    expect(stillOff.idleCompaction).toBe("off");
    const on = applyServerSettingsPatch(off, { compactIdleThreads: true });
    expect([on.idleCompaction, on.compactIdleThreads]).toEqual(["beforeCacheExpires", true]);
  });

  it("changes a cleanup rule without replacing the machine's other rules", () => {
    const enabled = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      storageCleanup: { worktreeAfterDays: 8, worktreeOnMerge: true, logsAfterDays: 30 },
    });
    expect(
      applyServerSettingsPatch(enabled, {
        storageCleanup: { worktreeAfterDays: null },
      }).storageCleanup,
    ).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: true,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: 30,
    });
  });

  it("keeps a source control host's saved tokens when a patch sets another host's token", () => {
    const reference = { provider: "vault", reference: "github/token" };
    const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      sourceControlHosts: { github: { tokens: { "github.com": reference } } },
    });
    const patched = applyServerSettingsPatch(saved, {
      sourceControlHosts: { github: { tokens: { "ghe.example": "x" } } },
    });
    expect(patched.sourceControlHosts.github?.tokens).toEqual({
      "github.com": reference,
      "ghe.example": "x",
    });
    const recased = applyServerSettingsPatch(saved, {
      sourceControlHosts: { github: { tokens: { " GitHub.com ": "ghp_new" } } },
    });
    expect(recased.sourceControlHosts.github?.tokens).toEqual({ "github.com": "ghp_new" });
  });

  it("inherits actions, preserves existing actions, and supports empty overrides and reset", () => {
    const project = { id: ProjectId.make("project-actions"), scripts: [] };
    const action = {
      id: "check",
      name: "Check",
      command: "npm test",
      icon: "play" as const,
      runOnWorktreeCreate: false,
    };
    const existing = { ...project, scripts: [{ ...action, command: "npm run lint" }] };
    const unfolded = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultProjectScripts: [action],
    });
    expect(resolveProjectScripts(unfolded, existing)).toEqual(existing.scripts);
    const defaults = applyServerSettingsPatch(FOLDED_SERVER_SETTINGS, {
      defaultProjectScripts: [action],
    });
    expect(resolveProjectScripts(defaults, project)).toEqual([action]);
    expect(resolveProjectScripts(defaults, existing)).toEqual([action]);
    const disabled = applyServerSettingsPatch(defaults, {
      projectScriptOverrides: { [project.id]: [] },
    });
    expect(resolveProjectScripts(disabled, project)).toEqual([]);
    const changedDefault = applyServerSettingsPatch(disabled, {
      defaultProjectScripts: [{ ...action, command: "npm run build" }],
    });
    expect(resolveProjectScripts(changedDefault, project)).toEqual([]);
    const reset = applyServerSettingsPatch(changedDefault, {
      projectScriptOverrides: { [project.id]: null },
    });
    expect(resolveProjectScripts(reset, existing)).toEqual(changedDefault.defaultProjectScripts);
    expect(
      resolveProjectScripts(
        applyServerSettingsPatch(reset, { defaultProjectScripts: [] }),
        existing,
      ),
    ).toEqual([]);
  });

  it("preserves other projects' actions when overriding, clearing, or resetting one project", () => {
    const firstProject = { id: ProjectId.make("first-project"), scripts: [] };
    const secondProject = { id: ProjectId.make("second-project"), scripts: [] };
    const defaultAction = {
      id: "check",
      name: "Check",
      command: "npm test",
      icon: "play" as const,
      runOnWorktreeCreate: false,
    };
    const firstAction = { ...defaultAction, command: "npm run lint" };
    const secondAction = { ...defaultAction, command: "npm run build" };
    const firstUpdate = applyServerSettingsPatch(FOLDED_SERVER_SETTINGS, {
      defaultProjectScripts: [defaultAction],
      projectScriptOverrides: { [firstProject.id]: [firstAction] },
    });
    const secondUpdate = applyServerSettingsPatch(firstUpdate, {
      projectScriptOverrides: { [secondProject.id]: [secondAction] },
    });
    expect(resolveProjectScripts(secondUpdate, firstProject)).toEqual([firstAction]);
    expect(resolveProjectScripts(secondUpdate, secondProject)).toEqual([secondAction]);

    const cleared = applyServerSettingsPatch(secondUpdate, {
      projectScriptOverrides: { [firstProject.id]: [] },
    });
    expect(resolveProjectScripts(cleared, firstProject)).toEqual([]);
    expect(resolveProjectScripts(cleared, secondProject)).toEqual([secondAction]);

    const reset = applyServerSettingsPatch(cleared, {
      projectScriptOverrides: { [firstProject.id]: null },
    });
    expect(resolveProjectScripts(reset, { ...firstProject, scripts: [firstAction] })).toEqual([
      defaultAction,
    ]);
    expect(resolveProjectScripts(reset, secondProject)).toEqual([secondAction]);
    expect(resolveProjectScripts(secondUpdate, firstProject)).toEqual([firstAction]);
  });

  it("preserves other projects' boolean overrides across separate updates and resets", () => {
    const firstProjectId = ProjectId.make("first-project");
    const secondProjectId = ProjectId.make("second-project");
    const firstUpdate = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultAutoPull: true,
      projectAutoPullOverrides: { [firstProjectId]: false },
      projectAgentBrowserAccessOverrides: { [firstProjectId]: false },
    });
    const secondUpdate = applyServerSettingsPatch(firstUpdate, {
      projectAutoPullOverrides: { [secondProjectId]: false },
      projectAgentBrowserAccessOverrides: { [secondProjectId]: false },
    });
    expect(secondUpdate.projectAutoPullOverrides).toEqual({
      [firstProjectId]: false,
      [secondProjectId]: false,
    });
    expect(secondUpdate.projectAgentBrowserAccessOverrides).toEqual({
      [firstProjectId]: false,
      [secondProjectId]: false,
    });

    const reset = applyServerSettingsPatch(secondUpdate, {
      projectAutoPullOverrides: { [firstProjectId]: null },
      projectAgentBrowserAccessOverrides: { [firstProjectId]: null },
    });
    expect(reset.projectAutoPullOverrides[firstProjectId]).toBeUndefined();
    expect(reset.projectAgentBrowserAccessOverrides[firstProjectId]).toBeUndefined();
    expect(reset.projectAutoPullOverrides[secondProjectId]).toBe(false);
    expect(reset.projectAgentBrowserAccessOverrides[secondProjectId]).toBe(false);
    expect(secondUpdate.projectAutoPullOverrides[firstProjectId]).toBe(false);
    expect(secondUpdate.projectAgentBrowserAccessOverrides[firstProjectId]).toBe(false);
  });

  it("parses lenient persisted settings JSON and trims observability URLs", () => {
    expect(
      parsePersistedServerObservabilitySettings(
        JSON.stringify({
          observability: {
            otlpTracesUrl: "  http://localhost:4318/v1/traces  ",
            otlpMetricsUrl: "  http://localhost:4318/v1/metrics  ",
            otlpLogsUrl: "  http://localhost:4318/v1/logs  ",
          },
        }),
      ),
    ).toEqual({
      otlpTracesUrl: "http://localhost:4318/v1/traces",
      otlpMetricsUrl: "http://localhost:4318/v1/metrics",
      otlpLogsUrl: "http://localhost:4318/v1/logs",
    });
    // The server still loads a file holding the retired token streaming mode.
    expect(
      parsePersistedServerObservabilitySettings(
        JSON.stringify({
          responseStreamingMode: "token",
          observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
        }),
      ).otlpTracesUrl,
    ).toBe("http://localhost:4318/v1/traces");
  });

  it("falls back cleanly when persisted settings are invalid", () => {
    expect(parsePersistedServerObservabilitySettings("{")).toEqual({
      otlpTracesUrl: undefined,
      otlpMetricsUrl: undefined,
      otlpLogsUrl: undefined,
    });
    expect(parsePersistedServerExportClientView("{")).toBeUndefined();
    expect(parsePersistedServerExportClientView(JSON.stringify({}))).toBeUndefined();
    expect(parsePersistedServerExportClientView(JSON.stringify({ exportClientView: true }))).toBe(
      true,
    );
    expect(parsePersistedServerExportClientView(JSON.stringify({ exportClientView: false }))).toBe(
      false,
    );
    expect(
      parsePersistedServerExportClientView(JSON.stringify({ exportClientView: "yes" })),
    ).toBeUndefined();
  });

  it("still deep merges text generation selection when only options are provided", () => {
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: createModelSelection(
        ProviderInstanceId.make("codex"),
        "gpt-5.4-mini",
        [
          { id: "reasoningEffort", value: "high" },
          { id: "fastMode", value: true },
        ],
      ),
    };

    expect(
      applyServerSettingsPatch(current, {
        textGenerationModelSelection: {
          options: [{ id: "fastMode", value: false }],
        },
      }).textGenerationModelSelection,
    ).toEqual({
      instanceId: "codex",
      model: "gpt-5.4-mini",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: false },
      ],
    });
  });

  it("replaces text generation selection across providers without leaking stale options", () => {
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: createModelSelection(
        ProviderInstanceId.make("codex"),
        "gpt-5.4-mini",
        [
          { id: "reasoningEffort", value: "high" },
          { id: "fastMode", value: true },
        ],
      ),
    };

    expect(
      applyServerSettingsPatch(current, {
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("opencode"),
          model: "openai/gpt-5",
        },
      }).textGenerationModelSelection,
    ).toEqual({
      instanceId: "opencode",
      model: "openai/gpt-5",
    });
  });

  it("falls back from a disabled source control writer provider without clearing its selection", () => {
    const instanceId = ProviderInstanceId.make("codex_writer");
    const sourceControlWriterModelSelection = createModelSelection(instanceId, "gpt-5.4-mini");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
          config: {},
        },
      },
      sourceControlWriterModelSelection,
    };

    expect(isModelSelectionProviderEnabled(settings, sourceControlWriterModelSelection)).toBe(
      false,
    );
    expect(resolveSourceControlWriterModelSelection(settings, undefined, null)).toBe(
      settings.textGenerationModelSelection,
    );
    expect(settings.sourceControlWriterModelSelection).toBe(sourceControlWriterModelSelection);
  });

  it("routes every text task but review guides to a text generator, until it is turned off", () => {
    const generatorId = ProviderInstanceId.make("openrouter");
    const selection = createModelSelection(generatorId, "openai/gpt-5-mini");
    const settings = (enabled: boolean) => ({
      ...DEFAULT_SERVER_SETTINGS,
      textGenerators: {
        [generatorId]: {
          kind: "openaiCompatible" as const,
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: "",
          enabled,
        },
      },
      sourceControlWriterModelSelection: selection,
      reviewGuideModelSelection: selection,
      speechPostProcessingModelSelection: selection,
    });
    // A text generator has no provider snapshot; an empty list must not read as unusable.
    const on = settings(true);
    expect(resolveSourceControlWriterModelSelection(on, [], null)).toBe(selection);
    expect(resolveSpeechPostProcessingModelSelection(on, [])).toBe(selection);
    expect(resolveReviewGuideModelSelection(on, [], null)).toBe(selection);
    expect(
      resolveReviewGuideModelSelection(
        { ...on, sourceControlWriterModelSelection: null },
        [],
        null,
      ),
    ).toBe(on.textGenerationModelSelection);

    const off = settings(false);
    expect(resolveSourceControlWriterModelSelection(off, [], null)).toBe(
      off.textGenerationModelSelection,
    );
    expect(resolveSpeechPostProcessingModelSelection(off, [])).toBe(
      off.textGenerationModelSelection,
    );
  });

  it("falls back from a writer provider a project turned off, keeping it for other projects", () => {
    const instanceId = ProviderInstanceId.make("codex_writer");
    const projectId = ProjectId.make("project-a");
    const sourceControlWriterModelSelection = createModelSelection(instanceId, "gpt-5.4-mini");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true, config: {} },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
      sourceControlWriterModelSelection,
    };
    const provider = {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-07-27T00:00:00.000Z",
      availability: "available",
      models: [],
      slashCommands: [],
      skills: [],
    } satisfies ServerProvider;

    expect(resolveSourceControlWriterModelSelection(settings, [provider], projectId)).toBe(
      settings.textGenerationModelSelection,
    );
    expect(resolveSourceControlWriterModelSelection(settings, [provider], null)).toBe(
      sourceControlWriterModelSelection,
    );
  });

  it("replaces providerInstances maps so omitted instance fields are cleared", () => {
    const codexId = ProviderInstanceId.make("codex");
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: ProviderDriverKind.make("codex"),
          displayName: "Codex Work",
          accentColor: "#7c3aed",
          enabled: true,
          config: { homePath: "~/.codex" },
        },
      },
    };

    expect(
      applyServerSettingsPatch(current, {
        providerInstances: {
          [codexId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Work",
            enabled: true,
            config: { homePath: "~/.codex" },
          },
        },
      }).providerInstances[codexId],
    ).toEqual({
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex Work",
      enabled: true,
      config: { homePath: "~/.codex" },
    });
  });

  it("keeps a project's providerInstances override when a patch entry omits the key", () => {
    const instanceId = ProviderInstanceId.make("codex_work");
    const projectId = ProjectId.make("project-a");
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [projectId]: {
          newWorktreesStartFromOrigin: true,
          providerInstances: { [instanceId]: { enabled: false } },
        },
      },
    };

    const patched = applyServerSettingsPatch(current, {
      projectSettingsOverrides: {
        [projectId]: { newWorktreesStartFromOrigin: false },
      },
    });

    expect(patched.projectSettingsOverrides[projectId]).toEqual({
      newWorktreesStartFromOrigin: false,
      providerInstances: { [instanceId]: { enabled: false } },
    });
  });

  // regression: #18334 a newer client must still see this server drop a key it does not know
  it("drops an override key this server does not know from a patch and keeps one it stored", () => {
    const projectId = ProjectId.make("project-a");
    const current = decodeServerSettings({
      projectSettingsFolded: true,
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: 3 },
      },
    });
    const patch = decodeServerSettingsPatch({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: false, addedByNewerServer: 4, addedByNewerClient: "x" },
      },
    });

    const updated = applyServerSettingsPatch(current, patch);
    expect(updated.projectSettingsOverrides[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: 3,
    });
    const reset = applyServerSettingsPatch(updated, {
      projectSettingsOverrides: { [projectId]: {} },
    });
    expect(reset.projectSettingsOverrides[projectId]).toEqual({ addedByNewerServer: 3 });
    expect(
      applyServerSettingsPatch(reset, {
        projectSettingsOverrides: { [projectId]: null },
      }).projectSettingsOverrides[projectId],
    ).toBeUndefined();
  });

  it("upserts and removes secretProviders per entry so concurrent edits cannot clobber", () => {
    const personal = SecretProviderId.make("personal");
    const work = SecretProviderId.make("work");
    const onePassword = (label: string, account: string) => ({
      kind: SecretProviderKind.make("one_password"),
      label,
      config: { account },
    });
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      secretProviders: { [personal]: onePassword("Personal", "my.1password.com") },
    };

    const added = applyServerSettingsPatch(current, {
      secretProviders: { [work]: onePassword("Work", "team.1password.com") },
    });
    expect(Object.keys(added.secretProviders)).toEqual([personal, work]);

    const removed = applyServerSettingsPatch(added, { secretProviders: { [personal]: null } });
    expect(Object.keys(removed.secretProviders)).toEqual([work]);
  });

  it("applies a text generator update only while the generator exists", () => {
    const id = ProviderInstanceId.make("openrouter");
    const generator = {
      kind: "openaiCompatible" as const,
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "",
      enabled: true,
    };
    const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      textGenerators: { [id]: generator },
    });
    const edited = applyServerSettingsPatch(saved, {
      textGenerators: { [id]: { update: { ...generator, enabled: false } } },
    });
    expect(edited.textGenerators[id]?.enabled).toBe(false);

    // Removed elsewhere while an editor was open: its save must not bring it back.
    const removed = applyServerSettingsPatch(edited, { textGenerators: { [id]: null } });
    const lateEdit = applyServerSettingsPatch(removed, {
      textGenerators: { [id]: { update: generator } },
    });
    expect(lateEdit.textGenerators).toEqual({});
  });

  it("stores background activity profiles as a versioned object and syncs legacy aliases", () => {
    const next = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      backgroundActivity: {
        schemaVersion: 1,
        profile: "battery-saver",
        overrides: {},
      },
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "battery-saver",
      overrides: {},
    });
    expect(next.backgroundActivityProfile).toBe("battery-saver");
    expect(Duration.toMillis(next.automaticGitFetchInterval)).toBe(0);
    expect(Duration.toMillis(next.providerHealthRefreshInterval)).toBe(
      Duration.toMillis(Duration.minutes(15)),
    );
  });

  it("turns legacy interval patches into custom background activity overrides", () => {
    const next = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      automaticGitFetchInterval: Duration.seconds(15),
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: {
        automaticGitFetchInterval: Duration.seconds(15),
      },
    });
    expect(resolveServerBackgroundActivitySettings(next).profile).toBe("balanced");
    expect(
      Duration.toMillis(resolveServerBackgroundActivitySettings(next).automaticGitFetchInterval),
    ).toBe(15_000);
  });

  it("keeps the chosen base profile when custom values match another preset", () => {
    const { profile: _profile, ...performanceValues } =
      getBackgroundActivityPresetSettings("performance");
    const next = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      backgroundActivity: {
        schemaVersion: 1,
        profile: "custom",
        baseProfile: "balanced",
        overrides: performanceValues,
      },
    });

    expect(next.backgroundActivity.profile).toBe("custom");
    expect(next.backgroundActivity.baseProfile).toBe("balanced");
    expect(next.backgroundActivityProfile).toBe("balanced");
  });

  it("preserves legacy background activity settings when applying an unrelated patch", () => {
    const current = {
      ...DEFAULT_SERVER_SETTINGS,
      backgroundActivityProfile: "performance" as const,
      automaticGitFetchInterval: Duration.seconds(7),
      providerHealthRefreshInterval: Duration.minutes(4),
    };

    const next = applyServerSettingsPatch(current, {
      sourceControlWriterModelSelection: createModelSelection(
        ProviderInstanceId.make("codex"),
        "gpt-5.4-mini",
      ),
    });

    expect(next.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "performance",
      overrides: {
        automaticGitFetchInterval: Duration.seconds(7),
        providerHealthRefreshInterval: Duration.minutes(4),
      },
    });
    expect(next.backgroundActivityProfile).toBe("performance");
    expect(Duration.toMillis(next.automaticGitFetchInterval)).toBe(7_000);
    expect(Duration.toMillis(next.providerHealthRefreshInterval)).toBe(240_000);
  });
});

describe("worktreesDirectory", () => {
  it("remembers previous custom locations so their worktrees stay managed", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, { worktreesDirectory: "/a" });
    expect(first.previousWorktreesDirectories).toEqual([]);
    const second = applyServerSettingsPatch(first, { worktreesDirectory: "/b" });
    expect(second.previousWorktreesDirectories).toEqual(["/a"]);
    const reset = applyServerSettingsPatch(second, { worktreesDirectory: "" });
    expect(reset.previousWorktreesDirectories).toEqual(["/a", "/b"]);
    const back = applyServerSettingsPatch(reset, { worktreesDirectory: "/a" });
    expect(back.previousWorktreesDirectories).toEqual(["/b"]);
  });
});

describe("synchronized model preferences", () => {
  const provider = ProviderInstanceId.make("codex_work");
  const legacy = {
    favorites: [{ provider, model: "sol" }],
    providerModelPreferences: { [provider]: { hiddenModels: ["astra"], modelOrder: ["sol"] } },
  };

  it("preserves unrelated models and providers during bulk visibility and order edits", () => {
    const otherProvider = ProviderInstanceId.make("claude_work");
    const initial = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      providerModelPreferences: {
        ...legacy.providerModelPreferences,
        [otherProvider]: { hiddenModels: ["opus"], modelOrder: ["sonnet", "opus"] },
      },
    });
    const mobile = applyServerSettingsPatch(initial, {
      setModelsHidden: [{ provider, model: "luna", hidden: true }],
    });
    const web = applyServerSettingsPatch(mobile, {
      setModelsHidden: [
        { provider, model: "astra", hidden: false },
        { provider, model: "sol", hidden: true },
      ],
      setProviderModelOrder: { provider, modelOrder: ["sol", "luna", "astra"] },
    });
    expect(initial.providerModelPreferences?.[provider]).toEqual(
      legacy.providerModelPreferences[provider],
    );
    expect(web.providerModelPreferences?.[provider]).toEqual({
      hiddenModels: ["luna", "sol"],
      modelOrder: ["sol", "luna", "astra"],
    });
    expect(web.providerModelPreferences?.[otherProvider]).toEqual(
      initial.providerModelPreferences?.[otherProvider],
    );
    expect(
      applyServerSettingsPatch(web, {
        setProviderModelOrder: { provider, modelOrder: [] },
      }).providerModelPreferences?.[provider],
    ).toEqual({ hiddenModels: ["luna", "sol"], modelOrder: [] });
  });

  it("migrates saved lists independently without claiming empty legacy lists", () => {
    expect(modelPreferencesMigrationPatch(DEFAULT_SERVER_SETTINGS, {})).toBeNull();
    const patch = modelPreferencesMigrationPatch(DEFAULT_SERVER_SETTINGS, legacy)!;
    const migrated = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, patch);
    expect(resolveModelPreferences(migrated)).toEqual(legacy);
    expect(modelPreferencesMigrationPatch(migrated, legacy)).toBeNull();
    const favoritesOnly = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, { favorites: [] });
    expect(modelPreferencesMigrationPatch(favoritesOnly, legacy)).toEqual({
      migrateModelPreferences: { providerModelPreferences: legacy.providerModelPreferences },
    });
  });

  it("sets favorites without losing changes from other clients", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      setModelFavorites: [{ provider, model: "sol", favorite: true }],
    });
    const second = applyServerSettingsPatch(first, {
      setModelFavorites: [{ provider, model: "astra", favorite: true }],
      migrateModelPreferences: { favorites: [] },
    });
    expect(second.favorites).toEqual([
      { provider, model: "sol" },
      { provider, model: "astra" },
    ]);
    const removed = applyServerSettingsPatch(second, {
      setModelFavorites: [{ provider, model: "sol", favorite: false }],
    });
    expect(removed.favorites).toEqual([{ provider, model: "astra" }]);
    expect(
      applyServerSettingsPatch(removed, {
        setModelFavorites: [{ provider, model: "astra", favorite: false }],
      }).favorites,
    ).toEqual([]);
  });

  it("unstars a favorite saved under an alias and stars it again by slug", () => {
    const other = ProviderInstanceId.make("codex_home");
    const model = (slug: string, aliases: ReadonlyArray<string>) => ({
      slug,
      name: slug,
      aliases,
      isCustom: false,
      capabilities: null,
    });
    // "carbon" is a slug here and an alias of another model. The slug wins.
    const providers = [
      { instanceId: provider, models: [model("carbon", ["default"]), model("flash", ["carbon"])] },
      { instanceId: other, models: [model("flash", ["default"])] },
    ];
    const favorites = [
      { provider, model: "default" },
      { provider, model: "carbon" },
      { provider, model: "default" },
      { provider, model: "sol" },
      { provider: other, model: "default" },
    ];
    expect(favorites.map((favorite) => resolveModelFavoriteSlug(providers, favorite))).toEqual([
      "carbon",
      "carbon",
      "carbon",
      "sol",
      "flash",
    ]);
    const row = { provider, model: "carbon" };
    const unstarred = applyServerSettingsPatch(
      { ...DEFAULT_SERVER_SETTINGS, favorites },
      { setModelFavorites: modelFavoriteChanges(providers, favorites, row, false) },
    );
    expect(unstarred.favorites).toEqual([favorites[3], favorites[4]]);
    expect(
      applyServerSettingsPatch(unstarred, {
        setModelFavorites: modelFavoriteChanges(providers, unstarred.favorites ?? [], row, true),
      }).favorites,
    ).toEqual([favorites[3], favorites[4], row]);
  });
});

describe("resolveSpeechPostProcessingModelSelection", () => {
  it("follows the text generation model until a usable cleanup model is set", () => {
    const textGeneration = createModelSelection(ProviderInstanceId.make("codex"), "gpt-6-luna");
    const cleanup = createModelSelection(ProviderInstanceId.make("claudeAgent"), "claude-haiku", [
      { id: "effort", value: "low" },
    ]);
    const base = { ...DEFAULT_SERVER_SETTINGS, textGenerationModelSelection: textGeneration };
    expect(resolveSpeechPostProcessingModelSelection(base)).toBe(textGeneration);
    const pinned = applyServerSettingsPatch(base, { speechPostProcessingModelSelection: cleanup });
    expect(resolveSpeechPostProcessingModelSelection(pinned)).toEqual(cleanup);
    expect(
      resolveSpeechPostProcessingModelSelection({
        ...pinned,
        providerInstances: {
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: false,
            config: {},
          },
        },
      }),
    ).toBe(textGeneration);
    expect(
      resolveSpeechPostProcessingModelSelection(pinned, [
        {
          instanceId: "claudeAgent",
          enabled: true,
          installed: true,
          supportsTextGeneration: false,
        },
      ] as never),
    ).toBe(textGeneration);
    expect(
      applyServerSettingsPatch(pinned, { speechPostProcessingModelSelection: null })
        .speechPostProcessingModelSelection,
    ).toBeNull();
  });
});

describe("synchronized thread navigation history", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");
  const project = ProjectId.make("project-1");
  const entry = (
    threadId: string,
    visitedAt: number,
    overrides: { environmentId?: EnvironmentId; title?: string } = {},
  ) => ({
    environmentId: overrides.environmentId ?? envA,
    threadId: ThreadId.make(threadId),
    projectId: project,
    title: overrides.title ?? threadId,
    visitedAt,
  });

  it("merges visits by recency, prefers incoming on ties, caps length, and removes entries", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      recordThreadNavigationVisits: [entry("a", 100, { title: "New thread" }), entry("b", 200)],
    });
    expect(first.threadNavigationHistory.map((item) => item.threadId)).toEqual(["b", "a"]);

    // Older visit from a lagging client does not overwrite newer visit, while equal timestamp updates title.
    const merged = applyServerSettingsPatch(first, {
      recordThreadNavigationVisits: [
        entry("b", 150, { title: "Stale title" }),
        entry("a", 100, { title: "Renamed thread" }),
        entry("b", 300, { environmentId: envB, title: "Other env" }),
      ],
    });
    expect(
      merged.threadNavigationHistory.map((item) => [
        item.environmentId,
        item.threadId,
        item.title,
        item.visitedAt,
      ]),
    ).toEqual([
      [envB, "b", "Other env", 300],
      [envA, "b", "b", 200],
      [envA, "a", "Renamed thread", 100],
    ]);

    const removed = applyServerSettingsPatch(merged, {
      removeThreadNavigationVisit: { environmentId: envA, threadId: ThreadId.make("b") },
    });
    expect(
      removed.threadNavigationHistory.map((item) => [item.environmentId, item.threadId]),
    ).toEqual([
      [envB, "b"],
      [envA, "a"],
    ]);

    const overflow = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      recordThreadNavigationVisits: Array.from(
        { length: THREAD_NAVIGATION_HISTORY_LIMIT + 5 },
        (_, index) => entry(`t-${index}`, index + 1),
      ),
    });
    expect(overflow.threadNavigationHistory).toHaveLength(THREAD_NAVIGATION_HISTORY_LIMIT);
    expect(overflow.threadNavigationHistory[0]?.threadId).toBe(
      `t-${THREAD_NAVIGATION_HISTORY_LIMIT + 4}`,
    );
  });

  it("drops malformed entries individually when decoding persisted settings", () => {
    const decoded = decodeServerSettings({
      threadNavigationHistory: [entry("valid", 500), { bad: true }, "not-an-entry"],
    });
    expect(decoded.threadNavigationHistory).toEqual([entry("valid", 500)]);
  });

  it("replaces appQuickActions whole on patch including clearing to empty", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      appQuickActions: [
        { kind: "captain", threadId: ThreadId.make("t-1"), environmentId: envA },
        { kind: "builtin", id: "usage" },
      ],
    });
    expect(first.appQuickActions).toEqual([
      { kind: "captain", threadId: ThreadId.make("t-1"), environmentId: envA },
      { kind: "builtin", id: "usage" },
    ]);

    const cleared = applyServerSettingsPatch(first, { appQuickActions: [] });
    expect(cleared.appQuickActions).toEqual([]);
  });
});

describe("thread scroll positions", () => {
  const envA = EnvironmentId.make("environment-a");
  const envB = EnvironmentId.make("environment-b");
  const entry = (
    threadId: string,
    updatedAt: number,
    overrides: {
      environmentId?: EnvironmentId;
      atEnd?: boolean;
      itemId?: string;
      from?: number;
    } = {},
  ) => ({
    environmentId: overrides.environmentId ?? envA,
    threadId: ThreadId.make(threadId),
    atEnd: overrides.atEnd ?? false,
    ...(overrides.atEnd
      ? {}
      : { itemId: overrides.itemId ?? "msg-1", from: overrides.from ?? 0.25 }),
    updatedAt,
  });

  it("merges scroll positions LWW by updatedAt, caps length, and removes entries", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      recordThreadScrollPositions: [
        entry("a", 100, { itemId: "msg-2", from: 0.4 }),
        entry("b", 200),
      ],
    });
    expect(first.threadScrollPositions.map((item) => item.threadId)).toEqual(["b", "a"]);

    const merged = applyServerSettingsPatch(first, {
      recordThreadScrollPositions: [
        entry("b", 150, { itemId: "stale-msg" }),
        entry("a", 300, { atEnd: true }),
        entry("b", 250, { environmentId: envB, itemId: "msg-9", from: 0.8 }),
      ],
    });
    expect(
      merged.threadScrollPositions.map((item) => [
        item.environmentId,
        item.threadId,
        item.atEnd,
        item.itemId ?? null,
        item.updatedAt,
      ]),
    ).toEqual([
      [envA, "a", true, null, 300],
      [envB, "b", false, "msg-9", 250],
      [envA, "b", false, "msg-1", 200],
    ]);

    const removed = applyServerSettingsPatch(merged, {
      removeThreadScrollPosition: { environmentId: envA, threadId: ThreadId.make("b") },
    });
    expect(
      removed.threadScrollPositions.map((item) => [item.environmentId, item.threadId]),
    ).toEqual([
      [envA, "a"],
      [envB, "b"],
    ]);

    const overflow = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      recordThreadScrollPositions: Array.from(
        { length: THREAD_SCROLL_POSITIONS_LIMIT + 5 },
        (_, index) => entry(`t-${index}`, index + 1),
      ),
    });
    expect(overflow.threadScrollPositions).toHaveLength(THREAD_SCROLL_POSITIONS_LIMIT);
    expect(overflow.threadScrollPositions[0]?.threadId).toBe(
      `t-${THREAD_SCROLL_POSITIONS_LIMIT + 4}`,
    );
  });

  it("drops malformed scroll entries individually when decoding persisted settings", () => {
    const decoded = decodeServerSettings({
      threadScrollPositions: [entry("valid", 500), { bad: true }, "not-an-entry"],
    });
    expect(decoded.threadScrollPositions).toEqual([entry("valid", 500)]);
  });
});

describe("usage limit accounts arrangement", () => {
  const view = {
    sort: "manual" as const,
    hideEmptySessions: false,
    hideEmptyWeeks: false,
    order: [],
  };

  it("replaces the saved arrangement whole and ignores a save older than it", () => {
    const dragged = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      usageLimitAccounts: {
        view: { ...view, providerOrder: ["cursor"], windowOrder: { cursor: ["weekly:a"] } },
        updatedAt: 200,
      },
    });
    const reset = applyServerSettingsPatch(dragged, {
      usageLimitAccounts: { view, updatedAt: 300 },
    });
    expect(reset.usageLimitAccounts).toEqual({ view, updatedAt: 300 });

    const lagging = applyServerSettingsPatch(reset, {
      usageLimitAccounts: { view: { ...view, providerOrder: ["codex"] }, updatedAt: 250 },
    });
    expect(lagging.usageLimitAccounts).toEqual({ view, updatedAt: 300 });
  });
});

describe("synced read aloud settings", () => {
  it("merges readAloud LWW by readAloudUpdatedAt and preserves explicit off", () => {
    const enabled = {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "system" as const,
      speed: 1.25,
      autoReadReplies: true,
    };
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      readAloud: enabled,
      readAloudUpdatedAt: 200,
    });
    expect(first.readAloud).toEqual(enabled);
    expect(first.readAloudUpdatedAt).toBe(200);

    const disabled = { ...enabled, provider: "off" as const };
    const turnedOff = applyServerSettingsPatch(first, {
      readAloud: disabled,
      readAloudUpdatedAt: 300,
    });
    expect(turnedOff.readAloud).toEqual(disabled);
    expect(turnedOff.readAloudUpdatedAt).toBe(300);

    const lagging = applyServerSettingsPatch(turnedOff, {
      readAloud: enabled,
      readAloudUpdatedAt: 250,
    });
    expect(lagging.readAloud).toEqual(disabled);
    expect(lagging.readAloudUpdatedAt).toBe(300);
  });

  it("upgrades pre-sync unstamped local off to system while preserving explicit off and server copies", () => {
    const legacyOff = { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "off" as const, speed: 1.5 };
    const upgraded = resolveSyncedReadAloudSettings({
      local: { settings: legacyOff, updatedAt: 0 },
      synced: [{ settings: null, updatedAt: 0 }],
    });
    expect(upgraded.settings).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "system",
      speed: 1.5,
    });
    expect(upgraded.source).toBe("local");

    const explicitOff = resolveSyncedReadAloudSettings({
      local: { settings: legacyOff, updatedAt: 500 },
      synced: [{ settings: null, updatedAt: 0 }],
    });
    expect(explicitOff.settings.provider).toBe("off");
    expect(explicitOff.updatedAt).toBe(500);

    const syncedNewer = {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "system" as const,
      autoReadReplies: true,
      speed: 1.75,
    };
    const merged = resolveSyncedReadAloudSettings({
      local: { settings: legacyOff, updatedAt: 500 },
      synced: [
        { settings: { ...DEFAULT_READ_ALOUD_SETTINGS, speed: 1.25 }, updatedAt: 600 },
        { settings: syncedNewer, updatedAt: 900 },
      ],
    });
    expect(merged).toEqual({ settings: syncedNewer, updatedAt: 900, source: "synced" });

    // Hand-edited server config with updatedAt: 0 is honored as an explicit server preference.
    const handEdited = resolveServerReadAloudPreference(
      { readAloud: legacyOff, readAloudUpdatedAt: 0 },
      { readAloud: DEFAULT_READ_ALOUD_SETTINGS, readAloudUpdatedAt: 0 },
    );
    expect(handEdited.readAloud.provider).toBe("off");

    expect(stampReadAloudSettings(syncedNewer, 1_000, () => 900).updatedAt).toBe(1_001);
  });

  it("merges appQuickActions LWW by appQuickActionsUpdatedAt, honors newer Reset, and auto-stamps unstamped patches", () => {
    const slotA = { kind: "captain" as const, threadId: ThreadId.make("thread-a") };
    const slotQuota = { kind: "builtin" as const, id: "usage" as const };

    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      appQuickActions: [slotA, slotQuota],
      appQuickActionsUpdatedAt: 200,
    });
    expect(first.appQuickActions).toEqual([slotA, slotQuota]);
    expect(first.appQuickActionsUpdatedAt).toBe(200);

    // Newer Reset ([]) replaces custom slots and advances timestamp.
    const reset = applyServerSettingsPatch(first, {
      appQuickActions: [],
      appQuickActionsUpdatedAt: 300,
    });
    expect(reset.appQuickActions).toEqual([]);
    expect(reset.appQuickActionsUpdatedAt).toBe(300);

    // Lagging client with older timestamp cannot resurrect old pins over a newer Reset.
    const lagging = applyServerSettingsPatch(reset, {
      appQuickActions: [slotA],
      appQuickActionsUpdatedAt: 250,
    });
    expect(lagging.appQuickActions).toEqual([]);
    expect(lagging.appQuickActionsUpdatedAt).toBe(300);

    // Unstamped patch (e.g. MCP update) auto-bumps timestamp strictly above previous value.
    const mcpUpdated = applyServerSettingsPatch(reset, {
      appQuickActions: [slotQuota],
    });
    expect(mcpUpdated.appQuickActions).toEqual([slotQuota]);
    expect(mcpUpdated.appQuickActionsUpdatedAt).toBeGreaterThan(300);

    expect(stampAppQuickActionsUpdatedAt(1_000, () => 900)).toBe(1_001);
  });
});
