/**
 * Red-first switch tests for the server-side `goldStandardEnabled` kill switch (#4313).
 * Verifies that while the single server setting is off (the default):
 * - No client RPC or MCP tool can flip it;
 * - GoldStandardService starts no run and answers status "off" / summary null even for runs on disk;
 * - Shared client helpers say hidden, /gold never toggles, and no client renders a badge.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ClientServerSettingsPatch, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { createGoldStandardRun } from "@t3tools/shared/goldStandard";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as InteractionModeHelpers from "../../../../packages/client-runtime/src/interactionMode.ts";
import {
  buildGoldStandardStatusBadge,
  isGoldStandardTurnUnproved,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
} from "../../../../packages/client-runtime/src/interactionMode.ts";
import { goldStandardBannerItem } from "../../../web/src/components/chat/ComposerGoldStandardBanner.tsx";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import * as ServerSettings from "../serverSettings.ts";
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

    // Web composer banner MUST render nothing (null) when off, even with a verified run from disk!
    const banner = goldStandardBannerItem({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: VERIFIED_SUMMARY,
    });
    assert.isNull(banner);

    // Requirement (c): reopening a thread previously saved with interactionMode "gold-standard"
    // after the switch is turned off MUST open in effective default mode with a plain notice line.
    const fallbackNoticeFn = (
      InteractionModeHelpers as Record<string, unknown>
    ).goldStandardDisabledFallbackNotice as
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
});
