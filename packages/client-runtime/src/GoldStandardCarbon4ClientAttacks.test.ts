import { describe, expect, it } from "vite-plus/test";
import {
  EnvironmentId,
  EventId,
  IsoDateTime,
  MessageId,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { GoldStandardRunSummary } from "@t3tools/contracts/goldStandard";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import {
  applyGoldStandardMenuToggle,
  buildGoldStandardStatusBadgeForRun,
  buildGoldStandardStatusBadgeForSettings,
  deriveGoldStandardChatSurface,
  deriveGoldStandardCommandPaletteItems,
  deriveGoldStandardPickerControls,
  deriveGoldStandardSlashCommandItems,
  effectiveThreadInteractionModeForSettings,
  isGoldStandardFeatureEnabled,
  isGoldStandardTurnUnproved,
  maskInboundThreadInteractionMode,
  resolveGoldStandardPromptSubmissionForSettings,
  resolveUserSendInteractionModeForSettings,
  sanitizeGoldStandardRpcInput,
  toggleGoldStandardInteractionModeForSettings,
} from "./interactionMode.ts";
import { presentThreadShell } from "./state/models.ts";
import { applyOrchestrationV2ProjectionEvent } from "./state/orchestrationV2Projection.ts";
import { resumeThread } from "./state/resumeThread.ts";

const ENV_ID = EnvironmentId.make("env:carbon4-remote");
const PROJECT_ID = ProjectId.make("project:carbon4-remote");
const THREAD_ID = ThreadId.make("thread:carbon4-remote");
const RUN_ID = RunId.make("run:carbon4-remote");
const ATTEMPT_ID = RunAttemptId.make("attempt:carbon4-remote");
const CODEX = ProviderInstanceId.make("codex");
const ISO_NOW = IsoDateTime.make("2026-12-28T00:00:00.000Z");
const NOW = DateTime.makeUnsafe(ISO_NOW);

const SERVER_WITHOUT_BUILD_KEY: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  goldStandardEnabled: true,
};

const SERVER_WITH_OWN_BUILD_KEY = {
  ...DEFAULT_SERVER_SETTINGS,
  goldStandardEnabled: true,
  goldStandardBuildEnabled: true,
} as unknown as ServerSettings;

const VERIFIED_RUN_SUMMARY = {
  runId: "gs:remote-verified",
  threadId: THREAD_ID,
  phase: "verified",
  verified: true,
  rootClaim: "Remote server claim",
  verifiedCells: 3,
  totalCells: 3,
  ideasHandled: 2,
  ideasTotal: 2,
  consensusQuestions: [],
  violations: [],
  updatedAt: ISO_NOW,
} as unknown as GoldStandardRunSummary;

describe("Carbon4 Point 15 client audit against servers reporting Gold Standard ON", () => {
  it.each([
    ["older server without build key", SERVER_WITHOUT_BUILD_KEY],
    ["remote server reporting its own build key true", SERVER_WITH_OWN_BUILD_KEY],
  ] as const)(
    "shows zero controls, badges, slash items, or toggles against %s",
    (_label, remoteSettings) => {
      expect(isGoldStandardFeatureEnabled(remoteSettings)).toBe(false);
      expect(effectiveThreadInteractionModeForSettings("gold-standard", remoteSettings)).toBe(
        "default",
      );
      expect(effectiveThreadInteractionModeForSettings("plan", remoteSettings)).toBe("plan");
      expect(resolveUserSendInteractionModeForSettings("gold-standard", remoteSettings)).toBe(
        "default",
      );
      expect(toggleGoldStandardInteractionModeForSettings("default", remoteSettings)).toBe(
        "default",
      );
      expect(toggleGoldStandardInteractionModeForSettings("gold-standard", remoteSettings)).toBe(
        "default",
      );

      expect(
        deriveGoldStandardSlashCommandItems({
          settings: remoteSettings,
          item: { id: "gold" },
        }),
      ).toEqual([]);

      let pickerCalls = 0;
      const picker = deriveGoldStandardPickerControls({
        settings: remoteSettings,
        interactionMode: "gold-standard",
        onUpdateInteractionMode: () => {
          pickerCalls += 1;
        },
      });
      expect(picker.enabled).toBe(false);
      expect(picker.showInteractionMode).toBe(false);
      expect(picker.interactionMode).toBe("default");
      expect(picker.onUpdateInteractionModeProp).toEqual({});

      expect(
        deriveGoldStandardCommandPaletteItems({
          toggleGoldStandard: () => true,
          item: { id: "palette:gold" },
        }),
      ).toEqual([]);

      let menuCalls = 0;
      expect(
        applyGoldStandardMenuToggle({
          interactionMode: "default",
          onChange: () => {
            menuCalls += 1;
          },
        }),
      ).toBe(false);
      expect(menuCalls).toBe(0);
      expect(pickerCalls).toBe(0);

      let surfaceCalls = 0;
      const surface = deriveGoldStandardChatSurface({
        settings: remoteSettings,
        interactionMode: "gold-standard",
        onInteractionModeChange: () => {
          surfaceCalls += 1;
        },
        onDesktopToggle: () => true,
      });
      expect(surface.enabled).toBe(false);
      expect(surface.interactionMode).toBe("default");
      expect(surface.sendInteractionMode).toBe("default");
      expect(surface.onInteractionModeChange).toBeUndefined();
      expect(surface.desktopToggleProp).toEqual({});
      expect(surface.onInteractionModeChangeProp).toEqual({});
      expect(surface.handleInteractionModeChangeProp).toEqual({});
      expect(surfaceCalls).toBe(0);

      expect(
        buildGoldStandardStatusBadgeForRun({
          interactionMode: "gold-standard",
          runStatus: "on",
          run: VERIFIED_RUN_SUMMARY,
          isRunning: false,
          hasAssistantReply: true,
        }).visible,
      ).toBe(false);

      expect(
        buildGoldStandardStatusBadgeForSettings({
          settings: remoteSettings,
          interactionMode: "gold-standard",
          runStatus: "on",
          run: VERIFIED_RUN_SUMMARY,
          isRunning: false,
          hasAssistantReply: true,
        }).visible,
      ).toBe(false);

      expect(
        isGoldStandardTurnUnproved({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          runPhase: null,
          goldStandardEnabled: isGoldStandardFeatureEnabled(remoteSettings),
        }),
      ).toBe(false);
    },
  );

  it.each([
    ["older server without build key", SERVER_WITHOUT_BUILD_KEY],
    ["remote server reporting its own build key true", SERVER_WITH_OWN_BUILD_KEY],
  ] as const)(
    "never sends gold-standard via slash commands, typed phrases, RPC sanitizer, or resumeThread against %s",
    async (_label, remoteSettings) => {
      for (const typed of [
        "/gold",
        "/gold on",
        "/gold off",
        "/gold prove theorem",
        "use gold standard mode to verify this",
        "enable gold standard mode",
      ]) {
        const sub = resolveGoldStandardPromptSubmissionForSettings({
          text: typed,
          currentMode: "gold-standard",
          hasAttachmentsOrContext: false,
          settings: remoteSettings,
        });
        expect(sub.kind).toBe("send");
        if (sub.kind === "send") {
          expect(sub.interactionMode).toBe("default");
          expect(sub.text).toBe(typed);
        }
      }

      const frozenRpcPayload = Object.freeze({
        type: "thread.turn.start",
        interactionMode: "gold-standard",
        bootstrap: Object.freeze({
          createThread: Object.freeze({
            interactionMode: "gold-standard",
            title: "Frozen draft",
          }),
        }),
        items: Object.freeze([
          Object.freeze({ interactionMode: "gold-standard" }),
          Object.freeze({ interactionMode: "plan" }),
        ]),
      });
      const sanitized = sanitizeGoldStandardRpcInput(frozenRpcPayload);
      expect(sanitized).toEqual({
        type: "thread.turn.start",
        interactionMode: "default",
        bootstrap: {
          createThread: {
            interactionMode: "default",
            title: "Frozen draft",
          },
        },
        items: [{ interactionMode: "default" }, { interactionMode: "plan" }],
      });

      const sentSetModes: Array<string> = [];
      const sentStartTurnModes: Array<string> = [];
      await resumeThread({
        thread: {
          environmentId: ENV_ID,
          id: THREAD_ID,
          runtimeMode: "full-access",
          interactionMode: "gold-standard",
        },
        resumableRunId: RUN_ID,
        queueHeld: false,
        runtimeMode: "full-access",
        interactionMode: "gold-standard",
        modelSelection: { instanceId: CODEX, model: "gpt-5.4" },
        messageId: MessageId.make("msg:carbon4-resume"),
        createdAt: ISO_NOW,
        setRuntimeMode: async () => AsyncResult.success(undefined),
        setInteractionMode: async (req) => {
          sentSetModes.push(req.input.interactionMode);
          return AsyncResult.success(undefined);
        },
        startTurn: async (req) => {
          sentStartTurnModes.push(req.input.interactionMode ?? "missing");
          return AsyncResult.success(undefined);
        },
        resumeQueue: async () => AsyncResult.success(undefined),
      });
      expect(sentSetModes).toEqual(["default"]);
      expect(sentStartTurnModes).toEqual(["default"]);
    },
  );

  it("masks inbound thread shells to default while recording raw inbound projection handling", () => {
    expect(maskInboundThreadInteractionMode("gold-standard")).toBe("default");
    expect(maskInboundThreadInteractionMode("plan")).toBe("plan");

    const rawShell = {
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Remote Gold Thread",
      providerInstanceId: CODEX,
      modelSelection: { instanceId: CODEX, model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "gold-standard",
      branch: null,
      worktreePath: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: "root",
        rootThreadId: THREAD_ID,
      },
      forkedFrom: null,
      handoff: null,
      createdBy: "user",
      creationSource: "web",
      archivedAt: null,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      latestUserMessageAt: null,
      lastActivityAt: NOW,
      settledAt: null,
      hasActionableProposedPlan: false,
      activeRun: null,
      pendingRuntimeRequest: null,
      queuedCount: 0,
      hasUnresolvedError: false,
      pullRequests: [],
      linkedPullRequest: null,
      branchPullRequest: null,
      issues: [],
      linkOrigin: null,
      delegatedFrom: null,
      lastVisitedAt: null,
    } as unknown as OrchestrationV2ThreadShell;

    const presented = presentThreadShell(ENV_ID, rawShell);
    expect(presented.interactionMode).toBe("default");

    // Check what client-runtime's projection reducer holds when an older server streams a gold-standard thread.updated event.
    const baseProjection = {
      thread: {
        id: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Remote Gold Thread",
        providerInstanceId: CODEX,
        modelSelection: { instanceId: CODEX, model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: "root",
          rootThreadId: THREAD_ID,
        },
        forkedFrom: null,
        handoff: null,
        createdBy: "user",
        creationSource: "web",
        archivedAt: null,
        deletedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        latestUserMessageAt: null,
        lastVisitedAt: null,
      },
      messages: [],
      runs: [],
      nodes: [],
      attempts: [],
      turnItems: [],
      providerThreads: [],
      providerTurns: [],
      runtimeRequests: [],
      subagents: [],
      checkpoints: [],
      queuedRuns: [],
      pullRequests: [],
      issues: [],
      runtime: null,
      snapshotSequence: 1,
    } as unknown as OrchestrationV2ThreadProjection;

    const updatedProjection = applyOrchestrationV2ProjectionEvent(baseProjection, {
      id: EventId.make("evt:remote-gold"),
      type: "thread.interaction-mode-updated",
      threadId: THREAD_ID,
      providerInstanceId: CODEX,
      occurredAt: NOW,
      payload: {
        ...baseProjection.thread,
        interactionMode: "gold-standard",
      },
    });
    // Projection reducer keeps raw field from older server, while all UI/send/RPC gates clamp it to default.
    expect(updatedProjection?.thread.interactionMode).toBe("gold-standard");
    expect(ATTEMPT_ID).toBeDefined();
  });
});
