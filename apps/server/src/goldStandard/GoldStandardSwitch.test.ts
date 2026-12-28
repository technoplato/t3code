// Server-side `goldStandardEnabled` switch tests: off by default, non-client-mutable, fail-closed.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ClientServerSettingsPatch, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { createGoldStandardRun } from "@t3tools/shared/goldStandard";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as InteractionModeHelpers from "../../../../packages/client-runtime/src/interactionMode.ts";
import {
  buildGoldStandardStatusBadge,
  isGoldStandardTurnUnproved,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
} from "../../../../packages/client-runtime/src/interactionMode.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const NOW = IsoDateTime.make("2026-12-27T21:00:00.000Z");
const THREAD = ThreadId.make("thread:gold-switch-test");

const SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:test"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "test",
  interactionMode: "gold-standard",
  thread: {
    threadId: THREAD,
    providerSessionId: "session:test",
    providerInstanceId: ProviderInstanceId.make("claude_main"),
  },
  client: undefined,
};

const VERIFIED_SUMMARY = {
  runId: "gs:on-disk",
  threadId: THREAD,
  phase: "verified" as const,
  verified: true,
  rootClaim: "Everything requested",
  rootSummary: "Verified earlier on disk.",
  totalCells: 1,
  verifiedCells: 1,
  mitosisCells: 0,
  maxDepthReached: 0,
  totalAttempts: 1,
  failedAuditCount: 0,
  readingCount: 1,
  consensusQuestions: [],
  ideasTotal: 1,
  ideasHandled: 1,
  receiptsCount: 3,
  violations: [],
  updatedAt: NOW,
};

describe("Gold Standard server switch — off by default (#4313)", () => {
  it("defaults goldStandardEnabled to false and blocks client RPC and MCP tools from flipping it", () => {
    const defaults = DEFAULT_SERVER_SETTINGS as Record<string, unknown>;
    assert.strictEqual(defaults.goldStandardEnabled, false);
    assert.isFalse("goldStandardEnabled" in ClientServerSettingsPatch.fields);
    const envPrefFields = Object.keys(
      EnvironmentToolkit.tools.t3_environment_preferences_update.parametersSchema.fields,
    );
    assert.notInclude(envPrefFields, "goldStandardEnabled");
  });

  it.effect(
    "(a) GoldStandardService starts no run and answers 'off' / summary null even for runs already on disk",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gold-switch-" });

        // Pre-seed a verified run file already on disk for this thread.
        const base = createGoldStandardRun({
          runId: "gs:preexisting",
          threadId: THREAD,
          rootClaim: "Preexisting verified run",
          rootSummary: "Verified before the switch existed.",
          now: NOW,
        });
        const preexisting = {
          ...base,
          phase: "verified",
          cells: { "cell:root": { ...base.cells["cell:root"], status: "verified" } },
          metaAudit: {
            passed: true,
            sourceCaptured: true,
            totalCells: 1,
            verifiedCells: 1,
            maxDepthReached: 0,
            understandingComplete: true,
            readingCount: 1,
            allRoutesBlindAndCalibrated: true,
            isolationDisjoint: true,
            isolationVerifiedFromThreads: true,
            crossFamilyVerified: true,
            receiptsCount: 1,
            receiptsFresh: true,
            ideasTotal: 0,
            ideasHandled: 0,
            canaryPassed: true,
            metaAuditorPassed: true,
            violations: [],
            auditedAt: NOW,
          },
        };
        yield* fs.writeFileString(
          path.join(dir, `${GoldStandardService.safeRunBasename("gs:preexisting")}.json`),
          JSON.stringify(preexisting),
        );

        const service = yield* GoldStandardService.makeGoldStandardService(dir).pipe(
          Effect.provide(ServerSettings.layerTest({})),
        );

        // Starting a new run MUST be refused when off, writing no file on disk.
        const initErr = yield* service
          .init(SCOPE, { runId: "gs:blocked", rootClaim: "Should not start" })
          .pipe(Effect.flip);
        assert.strictEqual(initErr.code, "capability_denied");
        const createdFile = yield* fs.exists(
          path.join(dir, `${GoldStandardService.safeRunBasename("gs:blocked")}.json`),
        );
        assert.isFalse(createdFile);

        // Even for a verified run already on disk, goldStandardThreadRun answers status "off" and summary null!
        const threadRun = (yield* service.getForThread(THREAD)) as {
          readonly threadId: ThreadId;
          readonly status?: string;
          readonly summary: unknown;
        };
        assert.strictEqual(threadRun.status, "off");
        assert.isNull(threadRun.summary);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("(c) shared client helpers say hidden, /gold never toggles, and no client renders a badge when off (including runs already on disk)", () => {
    // /gold must NEVER toggle when the server setting is off (default).
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "/gold",
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: "/gold",
        interactionMode: "default",
        modeChanged: false,
      },
    );
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "/gold verify this",
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: "/gold verify this",
        interactionMode: "default",
        modeChanged: false,
      },
    );
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard"), "default");

    // Shared status badge helper MUST hide everything — never verified, never unproved — even with a verified run from disk!
    const badge = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: VERIFIED_SUMMARY,
    });
    assert.strictEqual(badge.visible, false);
    assert.strictEqual(badge.verified, false);
    assert.strictEqual(badge.unproved, false);
    assert.isNull(badge.phase);

    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "decomposing",
      }),
      false,
    );

    // Requirement (c): reopening a thread previously saved with interactionMode "gold-standard"
    // after the switch is turned off MUST open in effective default mode with a plain notice line.
    const fallbackNoticeFn = (InteractionModeHelpers as Record<string, unknown>)
      .goldStandardDisabledFallbackNotice as
      | ((input: {
          readonly storedInteractionMode: "default" | "plan" | "gold-standard";
          readonly goldStandardEnabled?: boolean | undefined;
        }) => string | null)
      | undefined;
    assert.strictEqual(typeof fallbackNoticeFn, "function");
    const savedGoldNotice = fallbackNoticeFn!({
      storedInteractionMode: "gold-standard",
      goldStandardEnabled: false,
    });
    assert.isString(savedGoldNotice);
    assert.include(savedGoldNotice!.toLowerCase(), "gold standard");
    assert.include(savedGoldNotice!.toLowerCase(), "default");
    assert.isNull(
      fallbackNoticeFn!({ storedInteractionMode: "default", goldStandardEnabled: false }),
    );
    assert.isNull(
      fallbackNoticeFn!({ storedInteractionMode: "gold-standard", goldStandardEnabled: true }),
    );
  });

  it.effect(
    "ignores hand-edited settings.json, managed policy locks, and layerTest true while compiled build gate is off",
    () => {
      const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const makeRealSettingsLayer = (policyLayer = ManagedPolicy.layerTest()) =>
        ServerSettings.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provideMerge(policyLayer),
          Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
          Layer.provideMerge(
            Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "gs-two-key-edit-" })),
          ),
        );

      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        // 1. Hand-editing settings.json before server start must still read false and refuse runs.
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const runDir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-two-key-start-" });
          yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);

          const settingsService = yield* ServerSettings.ServerSettingsService;
          const atStart = yield* settingsService.getSettings;
          assert.strictEqual(atStart.goldStandardEnabled, false);

          const fromDisk = yield* ServerSettings.readServerSettingsFromDisk;
          assert.strictEqual(fromDisk.goldStandardEnabled, false);

          const service = yield* GoldStandardService.makeGoldStandardService(runDir);
          const initErr = yield* service
            .init(SCOPE, { runId: "gs:file-edit-start", rootClaim: "Should stay blocked" })
            .pipe(Effect.flip);
          assert.strictEqual(initErr.code, "capability_denied");
          const threadRun = yield* service.getForThread(THREAD);
          assert.strictEqual(threadRun.status, "off");
          assert.isNull(threadRun.summary);
        }).pipe(Effect.provide(makeRealSettingsLayer()));

        // 2. Writing settings.json followed by an unrelated save must still leave goldStandardEnabled false.
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const settingsService = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settingsService.getSettings).goldStandardEnabled, false);
          yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
          const afterSave = yield* settingsService.updateSettings({ threadGroupsEnabled: true });
          assert.strictEqual(afterSave.goldStandardEnabled, false);
          assert.strictEqual((yield* settingsService.getSettings).goldStandardEnabled, false);
        }).pipe(Effect.provide(makeRealSettingsLayer()));

        // 3. Even a ManagedPolicy locking goldStandardEnabled: true cannot bypass the compiled build gate.
        const lockedTruePolicy = yield* ManagedPolicy.fromDocument("/test/policy.json", {
          schemaVersion: 1,
          organization: "Test Org",
          settings: {
            goldStandardEnabled: { value: true, locked: true },
          },
        });
        yield* Effect.gen(function* () {
          const settingsService = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settingsService.getSettings).goldStandardEnabled, false);
          const fromDisk = yield* ServerSettings.readServerSettingsFromDisk;
          assert.strictEqual(fromDisk.goldStandardEnabled, false);
        }).pipe(
          Effect.provide(
            makeRealSettingsLayer(Layer.succeed(ManagedPolicy.ManagedPolicy, lockedTruePolicy)),
          ),
        );

        // 4. ServerSettings.layerTest({ goldStandardEnabled: true }) alone without the test build-gate layer stays off.
        const testDir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-two-key-test-" });
        yield* Effect.gen(function* () {
          const settingsService = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settingsService.getSettings).goldStandardEnabled, false);
          const service = yield* GoldStandardService.makeGoldStandardService(testDir);
          const initErr = yield* service
            .init(SCOPE, { runId: "gs:layer-test-only", rootClaim: "Needs both keys" })
            .pipe(Effect.flip);
          assert.strictEqual(initErr.code, "capability_denied");
          const created = yield* fs.exists(
            path.join(testDir, `${GoldStandardService.safeRunBasename("gs:layer-test-only")}.json`),
          );
          assert.isFalse(created);
        }).pipe(Effect.provide(ServerSettings.layerTest({ goldStandardEnabled: true })));
      }).pipe(Effect.provide(platform));
    },
  );

  it.live(
    "running settings file watcher never emits goldStandardEnabled true after a hand edit while build gate is off",
    () => {
      const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const realSettingsLayer = ServerSettings.layer.pipe(
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
        Layer.provideMerge(
          Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "gs-two-key-watch-" })),
        ),
      );
      return Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const service = yield* ServerSettings.ServerSettingsService;
        yield* service.start;
        const changes = yield* service.subscribeChanges;
        yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
        const emittedTrue = yield* changes.pipe(
          Stream.filter((settings) => settings.goldStandardEnabled === true),
          Stream.runHead,
          Effect.timeoutOption(Duration.millis(500)),
        );
        assert.isTrue(Option.isNone(emittedTrue));
        assert.strictEqual((yield* service.getSettings).goldStandardEnabled, false);
      }).pipe(Effect.scoped, Effect.provide(realSettingsLayer.pipe(Layer.provideMerge(platform))));
    },
  );

  it("compiled GOLD_STANDARD_BUILD_ENABLED constant stays false until a reviewed rollout", () => {
    assert.strictEqual(GoldStandardGate.GOLD_STANDARD_BUILD_ENABLED, false);
  });

  it("GoldStandardGate exposes no caller-supplied buildEnabled override or unallowlisted exports", () => {
    assert.deepStrictEqual(Object.keys(GoldStandardGate).sort(), [
      "GOLD_STANDARD_BUILD_ENABLED",
      "GoldStandardBuildGate",
      "clampGoldStandardSettings",
      "isGoldStandardBuildEnabled",
      "makeGoldStandardGate",
      "makeGoldStandardSettingsClamper",
    ]);
  });

  it.effect(
    "never writes goldStandardEnabled true back to settings.json on save while compiled build gate is off",
    () => {
      const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const makeRealSettingsLayer = () =>
        ServerSettings.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provideMerge(ManagedPolicy.layerTest()),
          Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
          Layer.provideMerge(
            Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "gs-disk-clamp-" })),
          ),
        );
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;

        // A3: hand-edit to true, then unrelated save must scrub goldStandardEnabled from disk.
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
          yield* settings.updateSettings({ threadGroupsEnabled: true });
          const rawOnDisk = yield* fs.readFileString(config.settingsPath);
          assert.isFalse(rawOnDisk.includes('"goldStandardEnabled": true'));
        }).pipe(Effect.provide(makeRealSettingsLayer()));

        // A5: direct updateSettings({ goldStandardEnabled: true }) must never persist true on disk.
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* settings.updateSettings({ goldStandardEnabled: true });
          const rawOnDisk = yield* fs.readFileString(config.settingsPath);
          assert.isFalse(rawOnDisk.includes('"goldStandardEnabled": true'));
        }).pipe(Effect.provide(makeRealSettingsLayer()));
      }).pipe(Effect.provide(platform));
    },
  );

  it.live(
    "subscribeForThread emits no duplicate off frames on unrelated settings updates while build gate is off",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-sub-cost-" });
        const settings = yield* ServerSettings.ServerSettingsService;
        const service = yield* GoldStandardService.makeGoldStandardService(dir);
        const collected: Array<{ readonly status: string }> = [];
        const fiber = yield* service
          .subscribeForThread(THREAD)
          .pipe(
            Stream.take(2),
            Stream.runForEach((entry) =>
              Effect.sync(() => {
                collected.push(entry);
              }),
            ),
            Effect.forkScoped,
          );
        yield* Effect.sleep(Duration.millis(50));
        yield* settings.updateSettings({ threadGroupsEnabled: true });
        yield* Effect.sleep(Duration.millis(100));
        assert.strictEqual(collected.length, 1);
        assert.strictEqual(collected[0]?.status, "off");
        yield* Fiber.interrupt(fiber);
      }).pipe(
        Effect.scoped,
        Effect.provide(ServerSettings.layerTest({})),
        Effect.provide(NodeServices.layer),
      ),
  );

  it.effect(
    "no non-test source file under apps/ or packages/ references GoldStandardBuildGate",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoRoot = path.resolve(import.meta.dirname, "../../../..");
        const offenders: Array<string> = [];
        const skipDirs = new Set([
          "node_modules",
          "dist",
          "build",
          ".git",
          ".turbo",
          ".expo",
          ".vite",
          "coverage",
        ]);
        const isTestPath = (rel: string) =>
          /(?:^|\/)(?:__tests__\/|.*\.test\.[cm]?[jt]sx?$|.*\.spec\.[cm]?[jt]sx?$)/.test(rel);
        const isSourceFile = (name: string) => /\.[cm]?[jt]sx?$/.test(name);
        const gateSelfRel = "apps/server/src/goldStandard/GoldStandardGate.ts";
        const stack = ["apps", "packages"];
        while (stack.length > 0) {
          const relDir = stack.pop()!;
          const absDir = path.join(repoRoot, relDir);
          const entries = yield* fs
            .readDirectory(absDir)
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
          for (const entry of entries) {
            if (skipDirs.has(entry)) continue;
            const relPath = `${relDir}/${entry}`;
            const absPath = path.join(repoRoot, relPath);
            const info = yield* fs.stat(absPath).pipe(Effect.orElseSucceed(() => null));
            if (info === null) continue;
            if (info.type === "Directory") {
              stack.push(relPath);
              continue;
            }
            if (!isSourceFile(entry) || isTestPath(relPath) || relPath === gateSelfRel) continue;
            const text = yield* fs.readFileString(absPath).pipe(Effect.orElseSucceed(() => ""));
            if (text.includes("GoldStandardBuildGate")) {
              offenders.push(relPath);
            }
          }
        }
        assert.deepStrictEqual(offenders, []);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("user documentation states Gold Standard mode is not available in this build", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const docPath = path.resolve(import.meta.dirname, "../../../../docs/user/gold-standard.md");
      const content = yield* fs.readFileString(docPath);
      assert.match(content, /not available in this build/i);
      assert.isFalse(
        content.includes("type `/gold`"),
        "docs/user/gold-standard.md must not instruct users to activate Gold Standard via /gold while disabled",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enables Gold Standard only when BOTH GoldStandardBuildGate.layerTest(true) AND settings.goldStandardEnabled true are active",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(GoldStandardGate.GOLD_STANDARD_BUILD_ENABLED, false);
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "gs-two-key-truth-" });

        // (build=true via test layer, setting=false default) -> STILL OFF
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
          const service = yield* GoldStandardService.makeGoldStandardService(dir);
          const err = yield* service
            .init(SCOPE, { runId: "gs:build-only", rootClaim: "Needs setting too" })
            .pipe(Effect.flip);
          assert.strictEqual(err.code, "capability_denied");
          assert.strictEqual((yield* service.getForThread(THREAD)).status, "off");
        }).pipe(
          Effect.provide(
            ServerSettings.layerTest({ goldStandardEnabled: false }).pipe(
              Layer.provideMerge(GoldStandardGate.GoldStandardBuildGate.layerTest(true)),
            ),
          ),
        );

        // (build=true via test layer, setting=true) -> ON, and toggling setting back to false turns it OFF live
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, true);
          const service = yield* GoldStandardService.makeGoldStandardService(dir);
          assert.strictEqual((yield* service.getForThread(THREAD)).status, "on");
          yield* settings.updateSettings({ goldStandardEnabled: false });
          assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
          assert.strictEqual((yield* service.getForThread(THREAD)).status, "off");
        }).pipe(
          Effect.provide(
            ServerSettings.layerTest({ goldStandardEnabled: true }).pipe(
              Layer.provideMerge(GoldStandardGate.GoldStandardBuildGate.layerTest(true)),
            ),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
