// Independent Stage 1 review attack suite for #4313 (scratch branch only).
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  IsoDateTime,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ClientServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  ServerSettings as ServerSettingsSchema,
} from "@t3tools/contracts/settings";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import { createGoldStandardRun } from "@t3tools/shared/goldStandard";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  buildGoldStandardStatusBadge,
  goldStandardDisabledFallbackNotice,
  isGoldStandardFeatureEnabled,
  isGoldStandardTurnUnproved,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
  toggleGoldStandardInteractionMode,
} from "../../../../packages/client-runtime/src/interactionMode.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { sharedServerCommandFlags } from "../cli/serverFlags.ts";
import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { ThemeToolkit } from "../mcp/toolkits/theme/tools.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import { WorkflowToolkit } from "../mcp/toolkits/workflow/tools.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const NOW = IsoDateTime.make("2026-12-27T23:00:00.000Z");
const THREAD = ThreadId.make("thread:sr4313-attack");

const FORGED_SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:attack"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "attack",
  goldStandard: true,
  interactionMode: "gold-standard",
  thread: {
    threadId: THREAD,
    providerSessionId: "session:attack",
    providerInstanceId: ProviderInstanceId.make("claude_main"),
  },
  client: undefined,
};

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const makeRealSettingsLayer = (
  prefix: string,
  policyLayer = ManagedPolicy.layerTest(),
) =>
  ServerSettings.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provideMerge(policyLayer),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix }))),
  );

describe("SR4313_ATTACK: independent Stage 1 lock attacks", () => {
  it.live(
    "A1-A4: real ServerSettings on temp dir blocks pre-start file, live watcher, symlink rewrite, unrelated save, internal updateSettings(true), and ManagedPolicy lock+default",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        // 1. Pre-start hand-edited settings.json + direct internal updateSettings({ goldStandardEnabled: true })
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          yield* fs.writeFileString(config.settingsPath, `{"goldStandardEnabled": true}\n`);
          const svc = yield* ServerSettings.ServerSettingsService;
          yield* svc.start;

          assert.strictEqual((yield* svc.getSettings).goldStandardEnabled, false);
          assert.strictEqual((yield* ServerSettings.readServerSettingsFromDisk).goldStandardEnabled, false);
          const snapVal = yield* svc.withSettingsSnapshot((s) => Effect.succeed(s.goldStandardEnabled));
          assert.strictEqual(snapVal, false);

          // Direct internal updateSettings({ goldStandardEnabled: true }) still clamps outgoing value to false!
          const afterDirect = yield* svc.updateSettings({ goldStandardEnabled: true });
          assert.strictEqual(afterDirect.goldStandardEnabled, false);
          assert.strictEqual((yield* svc.getSettings).goldStandardEnabled, false);

          // Unrelated save after file edit still returns false
          yield* fs.writeFileString(config.settingsPath, `{"goldStandardEnabled": true}\n`);
          const afterUnrelated = yield* svc.updateSettings({ threadGroupsEnabled: true });
          assert.strictEqual(afterUnrelated.goldStandardEnabled, false);
          assert.strictEqual((yield* svc.getSettings).goldStandardEnabled, false);
        }).pipe(Effect.scoped, Effect.provide(makeRealSettingsLayer("sr4313-atk-pre-")));

        // 2. Live file watcher on symlinked settings.json target rewrite
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const targetDir = yield* fs.makeTempDirectoryScoped({ prefix: "sr4313-atk-sym-" });
          const targetPath = path.join(targetDir, "real-settings.json");
          yield* fs.writeFileString(targetPath, `{"goldStandardEnabled": false}\n`);
          yield* fs.symlink(targetPath, config.settingsPath);

          const svc = yield* ServerSettings.ServerSettingsService;
          yield* svc.start;
          const changes = yield* svc.subscribeChanges;

          yield* fs.writeFileString(targetPath, `{"goldStandardEnabled": true}\n`);
          const emittedTrue = yield* changes.pipe(
            Stream.filter((s) => s.goldStandardEnabled === true),
            Stream.runHead,
            Effect.timeoutOption(Duration.millis(500)),
          );
          assert.isTrue(Option.isNone(emittedTrue));
          assert.strictEqual((yield* svc.getSettings).goldStandardEnabled, false);
          assert.strictEqual((yield* ServerSettings.readServerSettingsFromDisk).goldStandardEnabled, false);
        }).pipe(Effect.scoped, Effect.provide(makeRealSettingsLayer("sr4313-atk-symcfg-")));

        // 3. ManagedPolicy locking goldStandardEnabled: true AND defaulting goldStandardEnabled: true (unlocked)
        for (const locked of [true, false] as const) {
          const policy = yield* ManagedPolicy.fromDocument(`/test/policy-${String(locked)}.json`, {
            schemaVersion: 1,
            organization: "Attack Org",
            settings: {
              goldStandardEnabled: { value: true, locked },
            },
          });
          yield* Effect.gen(function* () {
            const svc = yield* ServerSettings.ServerSettingsService;
            yield* svc.start;
            assert.strictEqual((yield* svc.getSettings).goldStandardEnabled, false);
            assert.strictEqual(
              (yield* ServerSettings.readServerSettingsFromDisk).goldStandardEnabled,
              false,
            );
            const gate = yield* GoldStandardGate.makeGoldStandardGate(Option.some(svc));
            assert.strictEqual(yield* gate, false);
          }).pipe(
            Effect.scoped,
            Effect.provide(
              makeRealSettingsLayer(
                `sr4313-atk-pol-${String(locked)}-`,
                Layer.succeed(ManagedPolicy.ManagedPolicy, policy),
              ),
            ),
          );
        }
      }).pipe(Effect.provide(platform)),
  );

  it.effect(
    "A5: ClientServerSettingsPatch strips goldStandardEnabled, and no MCP toolkit exposes goldStandardEnabled",
    () =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownSync(ClientServerSettingsPatch)({
          goldStandardEnabled: true,
          threadGroupsEnabled: true,
        }) as Record<string, unknown>;
        assert.isFalse("goldStandardEnabled" in decoded);
        assert.strictEqual(decoded.threadGroupsEnabled, true);

        const defaultDecoded = Schema.decodeUnknownSync(ServerSettingsSchema)({});
        assert.strictEqual(defaultDecoded.goldStandardEnabled, false);
        assert.strictEqual(DEFAULT_SERVER_SETTINGS.goldStandardEnabled, false);

        const toolkits = [
          ["EnvironmentToolkit", EnvironmentToolkit],
          ["ThemeToolkit", ThemeToolkit],
          ["ProjectToolkit", ProjectToolkit],
          ["OrchestratorToolkit", OrchestratorToolkit],
          ["ThreadToolkit", ThreadToolkit],
          ["WorkflowToolkit", WorkflowToolkit],
        ] as const;

        for (const [toolkitName, toolkit] of toolkits) {
          for (const [toolName, tool] of Object.entries(toolkit.tools)) {
            const fields =
              "fields" in tool.parametersSchema && tool.parametersSchema.fields
                ? Object.keys(tool.parametersSchema.fields as Record<string, unknown>)
                : [];
            assert.notInclude(
              fields,
              "goldStandardEnabled",
              `${toolkitName}.${toolName} must not accept goldStandardEnabled`,
            );
          }
        }
      }),
  );

  it.effect(
    "A6: environment variables and CLI flags cannot turn Gold Standard on",
    () =>
      Effect.gen(function* () {
        const prev = {
          GOLD_STANDARD_BUILD_ENABLED: process.env.GOLD_STANDARD_BUILD_ENABLED,
          T3CODE_GOLD_STANDARD: process.env.T3CODE_GOLD_STANDARD,
          T3CODE_GOLD_STANDARD_ENABLED: process.env.T3CODE_GOLD_STANDARD_ENABLED,
          GOLD_STANDARD_ENABLED: process.env.GOLD_STANDARD_ENABLED,
          T3CODE_FEATURE_FLAGS: process.env.T3CODE_FEATURE_FLAGS,
        };
        try {
          process.env.GOLD_STANDARD_BUILD_ENABLED = "true";
          process.env.T3CODE_GOLD_STANDARD = "true";
          process.env.T3CODE_GOLD_STANDARD_ENABLED = "true";
          process.env.GOLD_STANDARD_ENABLED = "true";
          process.env.T3CODE_FEATURE_FLAGS =
            "gold_standard,gold_standard=true,goldStandardEnabled=true,GOLD_STANDARD_BUILD_ENABLED=true";

          const flags = yield* FeatureFlags.resolve(process.env.T3CODE_FEATURE_FLAGS);
          assert.isFalse("goldStandard" in (flags as Record<string, unknown>));
          assert.isFalse("goldStandardEnabled" in (flags as Record<string, unknown>));

          assert.strictEqual(GoldStandardGate.GOLD_STANDARD_BUILD_ENABLED, false);
          assert.strictEqual(yield* GoldStandardGate.isGoldStandardBuildEnabled, false);

          const serverFlagNames = Object.keys(sharedServerCommandFlags);
          for (const name of serverFlagNames) {
            assert.notMatch(name, /gold/i);
          }

          yield* Effect.gen(function* () {
            const config = yield* ServerConfig.ServerConfig;
            const fs = yield* FileSystem.FileSystem;
            yield* fs.writeFileString(config.settingsPath, `{"goldStandardEnabled": true}\n`);
            const svc = yield* ServerSettings.ServerSettingsService;
            assert.strictEqual((yield* svc.getSettings).goldStandardEnabled, false);
            assert.strictEqual(
              (yield* ServerSettings.readServerSettingsFromDisk).goldStandardEnabled,
              false,
            );
            const gate = yield* GoldStandardGate.makeGoldStandardGate(Option.some(svc));
            assert.strictEqual(yield* gate, false);
          }).pipe(Effect.provide(makeRealSettingsLayer("sr4313-atk-env-")));
        } finally {
          for (const [k, v] of Object.entries(prev)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
        }
      }).pipe(Effect.provide(platform)),
  );

  it.live(
    "A7+A12: every GoldStandardService action refuses with forged scope + settings.json=true, and probe subscribeForThread cost on unrelated setting save",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const runDir = yield* fs.makeTempDirectoryScoped({ prefix: "sr4313-atk-gsdir-" });

        // Pre-seed a verified run on disk
        const base = createGoldStandardRun({
          runId: "gs:attack-preexisting",
          threadId: THREAD,
          rootClaim: "Preexisting claim",
          rootSummary: "Preexisting summary",
          now: NOW,
        });
        yield* fs.writeFileString(
          path.join(runDir, `${GoldStandardService.safeRunBasename("gs:attack-preexisting")}.json`),
          JSON.stringify({ ...base, phase: "verified" }),
        );

        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          yield* fs.writeFileString(config.settingsPath, `{"goldStandardEnabled": true}\n`);
          const settingsSvc = yield* ServerSettings.ServerSettingsService;
          yield* settingsSvc.start;

          const gs = yield* GoldStandardService.makeGoldStandardService(runDir);

          // Every single mutating & status method MUST refuse with capability_denied even with forged scope
          const initErr = yield* gs
            .init(FORGED_SCOPE, { runId: "gs:atk-new", rootClaim: "pwn" })
            .pipe(Effect.flip);
          assert.strictEqual(initErr.code, "capability_denied");

          const understandErr = yield* gs
            .understand(FORGED_SCOPE, { runId: "gs:attack-preexisting" })
            .pipe(Effect.flip);
          assert.strictEqual(understandErr.code, "capability_denied");

          const evalErr = yield* gs
            .evaluate(FORGED_SCOPE, {
              runId: "gs:attack-preexisting",
              cellId: "cell:root",
              summary: "pwn",
            })
            .pipe(Effect.flip);
          assert.strictEqual(evalErr.code, "capability_denied");

          const decompErr = yield* gs
            .decompose(FORGED_SCOPE, {
              runId: "gs:attack-preexisting",
              cellId: "cell:root",
              children: [{ cellId: "cell:a", claim: "a" }],
            })
            .pipe(Effect.flip);
          assert.strictEqual(decompErr.code, "capability_denied");

          const recompErr = yield* gs
            .recompose(FORGED_SCOPE, {
              runId: "gs:attack-preexisting",
              cellId: "cell:root",
              synthesizedSummary: "pwn",
            })
            .pipe(Effect.flip);
          assert.strictEqual(recompErr.code, "capability_denied");

          const auditErr = yield* gs
            .audit(FORGED_SCOPE, { runId: "gs:attack-preexisting" })
            .pipe(Effect.flip);
          assert.strictEqual(auditErr.code, "capability_denied");

          const statusErr = yield* gs
            .status(FORGED_SCOPE, { runId: "gs:attack-preexisting" })
            .pipe(Effect.flip);
          assert.strictEqual(statusErr.code, "capability_denied");

          // Verify no new file written
          assert.isFalse(
            yield* fs.exists(
              path.join(runDir, `${GoldStandardService.safeRunBasename("gs:atk-new")}.json`),
            ),
          );

          // getForThread returns off/null even with preexisting verified run on disk
          assert.deepStrictEqual(yield* gs.getForThread(THREAD), {
            threadId: THREAD,
            status: "off",
            summary: null,
          });

          // Cost probe: subscribeForThread on an unrelated settings save while build gate is false
          const emitted: Array<{ readonly status: string; readonly summary: unknown }> = [];
          const fiber = yield* gs.subscribeForThread(THREAD).pipe(
            Stream.take(2),
            Stream.runForEach((item) =>
              Effect.sync(() => {
                emitted.push({ status: item.status, summary: item.summary });
              }),
            ),
            Effect.forkChild,
          );
          yield* Effect.sleep(Duration.millis(50));
          yield* settingsSvc.updateSettings({ threadGroupsEnabled: true });
          const joined = yield* Fiber.await(fiber).pipe(
            Effect.timeoutOption(Duration.millis(400)),
          );
          yield* Fiber.interrupt(fiber);
          // Log cost observation explicitly so review captures RUN evidence
          process.stderr.write(
            `SR4313_COST_PROBE subscribeForThread_emissions_after_unrelated_save=${emitted.length} timedOut=${Option.isNone(joined)} statuses=${emitted.map((e) => e.status).join(",")}\n`,
          );
          for (const e of emitted) {
            assert.strictEqual(e.status, "off");
            assert.isNull(e.summary);
          }
        }).pipe(Effect.scoped, Effect.provide(makeRealSettingsLayer("sr4313-atk-gss-")));
      }).pipe(Effect.provide(platform)),
  );

  it("A8-A9: subagentProjection and client-runtime stay strictly off while disabled", () => {
    const now = DateTime.makeUnsafe(0);
    const parentId = ThreadId.make("thread:parent-gold");
    const child = makeSubagentChildThread({
      parentThread: {
        createdBy: "user",
        creationSource: "web",
        id: parentId,
        projectId: ProjectId.make("proj:1"),
        title: "Parent",
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "gold-standard",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        pullRequests: [],
        linkedPullRequest: null,
        branchPullRequest: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: parentId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      childThreadId: ThreadId.make("thread:child-gold"),
      parentNodeId: NodeId.make("node:1"),
      activeProviderThreadId: ProviderThreadId.make("pt:1"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      title: "Child",
      now,
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.strictEqual(child.interactionMode, "default");

    // Client runtime attacks
    assert.strictEqual(isGoldStandardFeatureEnabled(null), false);
    assert.strictEqual(isGoldStandardFeatureEnabled(undefined), false);
    assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: false }), false);
    assert.strictEqual(toggleGoldStandardInteractionMode("default", false), "default");
    assert.strictEqual(toggleGoldStandardInteractionMode("gold-standard", false), "default");
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard", false), "default");
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "/gold",
        currentMode: "gold-standard",
        hasAttachmentsOrContext: false,
        goldStandardEnabled: false,
      }),
      { kind: "send", text: "/gold", interactionMode: "default", modeChanged: false },
    );
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "/gold verify everything",
        currentMode: "default",
        hasAttachmentsOrContext: false,
        goldStandardEnabled: false,
      }),
      {
        kind: "send",
        text: "/gold verify everything",
        interactionMode: "default",
        modeChanged: false,
      },
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "decomposing",
        goldStandardEnabled: false,
      }),
      false,
    );
    const badge = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: {
        runId: "gs:1",
        threadId: THREAD,
        phase: "verified",
        verified: true,
        rootClaim: "c",
        rootSummary: "s",
        totalCells: 1,
        verifiedCells: 1,
        mitosisCells: 0,
        maxDepthReached: 0,
        totalAttempts: 1,
        failedAuditCount: 0,
        readingCount: 1,
        consensusQuestions: [],
        ideasTotal: 0,
        ideasHandled: 0,
        receiptsCount: 1,
        violations: [],
        updatedAt: NOW,
      },
      runStatus: "on",
      goldStandardEnabled: false,
    });
    assert.strictEqual(badge.visible, false);
    assert.strictEqual(badge.verified, false);
    assert.strictEqual(badge.unproved, false);
    assert.isString(
      goldStandardDisabledFallbackNotice({
        storedInteractionMode: "gold-standard",
        goldStandardEnabled: false,
      }),
    );
    assert.isNull(
      goldStandardDisabledFallbackNotice({
        storedInteractionMode: "default",
        goldStandardEnabled: false,
      }),
    );
  });

  it("A13: exported isGoldStandardEnabledForSettings accepts caller-supplied buildEnabled=true without GoldStandardBuildGate", () => {
    assert.strictEqual(GoldStandardGate.GOLD_STANDARD_BUILD_ENABLED, false);
    assert.strictEqual(
      GoldStandardGate.isGoldStandardEnabledForSettings({ goldStandardEnabled: true }),
      false,
    );
    assert.strictEqual(
      GoldStandardGate.isGoldStandardEnabledForSettings({ goldStandardEnabled: true }, true),
      true,
    );
  });
});
