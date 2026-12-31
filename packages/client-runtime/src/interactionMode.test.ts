import { assert, describe, it } from "@effect/vitest";

import {
  buildGoldStandardStatusBadge,
  goldStandardDisabledFallbackNotice,
  isGoldStandardFeatureEnabled,
  isGoldStandardInteractionMode,
  isGoldStandardTurnUnproved,
  parseGoldStandardSlashCommand,
  parseProviderInteractionMode,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
  toggleGoldStandardInteractionMode,
} from "./interactionMode.ts";

describe("interactionMode shared client-runtime logic", () => {
  it("parses all supported interaction modes and rejects unknown strings", () => {
    assert.strictEqual(parseProviderInteractionMode("default"), "default");
    assert.strictEqual(parseProviderInteractionMode("plan"), "plan");
    assert.strictEqual(parseProviderInteractionMode("gold-standard"), "gold-standard");
    assert.strictEqual(parseProviderInteractionMode("invalid"), null);
    assert.strictEqual(parseProviderInteractionMode(null), null);
  });

  it("derives Gold Standard availability from server settings (on by default)", () => {
    assert.strictEqual(isGoldStandardFeatureEnabled(null), true);
    assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: false }), false);
    assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: true }), true);
    assert.strictEqual(toggleGoldStandardInteractionMode("default", false), "default");
    assert.strictEqual(toggleGoldStandardInteractionMode("gold-standard", false), "default");
  });

  it("toggles cleanly between default and gold-standard when enabled", () => {
    assert.strictEqual(toggleGoldStandardInteractionMode("default", true), "gold-standard");
    assert.strictEqual(toggleGoldStandardInteractionMode(null, true), "gold-standard");
    assert.strictEqual(toggleGoldStandardInteractionMode("gold-standard", true), "default");
    assert.strictEqual(isGoldStandardInteractionMode("gold-standard"), true);
    assert.strictEqual(isGoldStandardInteractionMode("default"), false);
  });

  it("parses /gold slash commands with or without trailing prompt text", () => {
    assert.deepStrictEqual(parseGoldStandardSlashCommand("/gold"), { prompt: "" });
    assert.deepStrictEqual(parseGoldStandardSlashCommand("  /gold   ship it cleanly  "), {
      prompt: "ship it cleanly",
    });
    assert.strictEqual(parseGoldStandardSlashCommand("/golden rule"), null);
    assert.strictEqual(parseGoldStandardSlashCommand("hello /gold"), null);
  });

  it("never toggles /gold when disabled and resolves cleanly when enabled", () => {
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "/gold",
        currentMode: "default",
        hasAttachmentsOrContext: false,
        goldStandardEnabled: false,
      }),
      { kind: "send", text: "/gold", interactionMode: "default", modeChanged: false },
    );
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "/gold",
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      { kind: "toggle-only", nextMode: "gold-standard" },
    );
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "/gold",
        currentMode: "default",
        hasAttachmentsOrContext: false,
        goldStandardEnabled: true,
      }),
      { kind: "toggle-only", nextMode: "gold-standard" },
    );
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "  /gold   verify all verifiers  ",
        currentMode: "default",
        hasAttachmentsOrContext: false,
        goldStandardEnabled: true,
      }),
      {
        kind: "send",
        text: "verify all verifiers",
        interactionMode: "gold-standard",
        modeChanged: true,
      },
    );
    assert.deepStrictEqual(
      resolveGoldStandardPromptSubmission({
        text: "plain message",
        currentMode: "gold-standard",
        hasAttachmentsOrContext: false,
        goldStandardEnabled: true,
      }),
      {
        kind: "send",
        text: "plain message",
        interactionMode: "gold-standard",
        modeChanged: false,
      },
    );
  });

  it("maps Plan threads back to default on user sends while preserving gold-standard only when enabled (B12)", () => {
    assert.strictEqual(resolveUserSendInteractionMode("plan", true), "default");
    assert.strictEqual(resolveUserSendInteractionMode("default", true), "default");
    assert.strictEqual(resolveUserSendInteractionMode(null, true), "default");
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard", true), "gold-standard");
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard", false), "default");
  });

  it("flags finished Gold Standard turns as unproved only when enabled and hides badge when off (A3, #4313)", () => {
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: null,
        goldStandardEnabled: false,
      }),
      false,
    );
    assert.strictEqual(
      buildGoldStandardStatusBadge({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        run: null,
        goldStandardEnabled: false,
      }).visible,
      false,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: null,
        goldStandardEnabled: true,
      }),
      true,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "decomposing",
        goldStandardEnabled: true,
      }),
      true,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "verified",
        goldStandardEnabled: true,
      }),
      false,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: true,
        hasAssistantReply: true,
        runPhase: "decomposing",
        goldStandardEnabled: true,
      }),
      false,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "default",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: null,
        goldStandardEnabled: true,
      }),
      false,
    );
    // Turning Gold mode off on a thread while the server switch is on must NOT hide an existing unverified run warning (A3)
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "default",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "decomposing",
        goldStandardEnabled: true,
      }),
      true,
    );
    // F13a: Even if runPhase is "verified", runVerified=false MUST still flag unproved!
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "verified",
        runVerified: false,
        goldStandardEnabled: true,
      }),
      true,
    );
  });

  it("exposes verifiedSummary when verified and flags unproved when verified is false (F13)", () => {
    const baseRun = {
      runId: "r1",
      threadId: "thread:1" as never,
      phase: "verified" as const,
      verified: true,
      rootClaim: "Deliver A, B, C",
      rootSummary: "Delivered A, B, and C cleanly.",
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
      receiptsCount: 4,
      violations: [],
      updatedAt: "2026-12-27T21:00:00.000Z" as never,
    };
    const verifiedBadge = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: baseRun,
      goldStandardEnabled: true,
    });
    assert.strictEqual(verifiedBadge.verified, true);
    assert.strictEqual(verifiedBadge.unproved, false);
    assert.strictEqual(verifiedBadge.verifiedSummary, "Delivered A, B, and C cleanly.");

    const voidedBadge = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: { ...baseRun, verified: false },
      goldStandardEnabled: true,
    });
    assert.strictEqual(voidedBadge.verified, false);
    assert.strictEqual(voidedBadge.unproved, true);
    assert.strictEqual(voidedBadge.verifiedSummary, null);
  });

  it("shows a plain fallback notice only when opening a previously saved gold-standard thread while the switch is off (#4313)", () => {
    const notice = goldStandardDisabledFallbackNotice({
      storedInteractionMode: "gold-standard",
      goldStandardEnabled: false,
    });
    assert.isString(notice);
    assert.include(notice!.toLowerCase(), "gold standard");
    assert.include(notice!.toLowerCase(), "default");
    assert.isNull(
      goldStandardDisabledFallbackNotice({
        storedInteractionMode: "default",
        goldStandardEnabled: false,
      }),
    );
    assert.isNull(
      goldStandardDisabledFallbackNotice({
        storedInteractionMode: "gold-standard",
        goldStandardEnabled: true,
      }),
    );
  });

  it("keeps invisible passing/active runs hidden across all clients and surfaces only on block/unproved/open-question (#4936)", () => {
    const invisibleBase = {
      runId: "gs:inv-1",
      threadId: "thread:inv-1" as never,
      phase: "executing" as const,
      verified: false,
      rootClaim: "Keep commits aligned with plan",
      rootSummary: "",
      totalCells: 1,
      verifiedCells: 0,
      mitosisCells: 0,
      maxDepthReached: 0,
      totalAttempts: 0,
      failedAuditCount: 0,
      readingCount: 1,
      consensusQuestions: [],
      ideasTotal: 1,
      ideasHandled: 0,
      receiptsCount: 2,
      violations: [],
      visibility: "invisible" as const,
      invisible: true,
      blockingNodeReason: null,
      nodeRollup: null,
      evaluatedNodeCount: 1,
      blockedNodeCount: 0,
      unprovedNodeCount: 0,
      updatedAt: "2026-12-31T18:00:00.000Z" as never,
    };

    // Active invisible run while working -> strictly invisible (visible: false)
    const activeInvisible = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: true,
      hasAssistantReply: true,
      run: invisibleBase,
      goldStandardEnabled: true,
    });
    assert.strictEqual(activeInvisible.visible, false);
    assert.strictEqual(activeInvisible.invisible, true);
    assert.strictEqual(activeInvisible.unproved, false);
    assert.isNull(activeInvisible.blockingNodeReason);

    // Verified passing invisible run -> strictly invisible (visible: false) while keeping verified metadata
    const passingVerified = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: {
        ...invisibleBase,
        phase: "verified",
        verified: true,
        rootSummary: "All commits matched the pinned plan.",
      },
      goldStandardEnabled: true,
    });
    assert.strictEqual(passingVerified.visible, false);
    assert.strictEqual(passingVerified.verified, true);
    assert.strictEqual(passingVerified.unproved, false);
    assert.strictEqual(passingVerified.verifiedSummary, "All commits matched the pinned plan.");

    // Blocked node even while active -> surfaces visibly with plain-English reason
    const blockedNode = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: true,
      hasAssistantReply: true,
      run: {
        ...invisibleBase,
        blockingNodeReason: "Commit skipped the required migration guard.",
        blockedNodeCount: 1,
      },
      goldStandardEnabled: true,
    });
    assert.strictEqual(blockedNode.visible, true);
    assert.strictEqual(blockedNode.unproved, true);
    assert.strictEqual(
      blockedNode.blockingNodeReason,
      "Commit skipped the required migration guard.",
    );

    // Unproved node -> surfaces visibly
    const unprovedNode = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: true,
      hasAssistantReply: true,
      run: {
        ...invisibleBase,
        unprovedNodeCount: 1,
      },
      goldStandardEnabled: true,
    });
    assert.strictEqual(unprovedNode.visible, true);
    assert.strictEqual(unprovedNode.unproved, true);

    // Open clarifying question -> surfaces visibly even while running
    const openQuestion = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: true,
      hasAssistantReply: false,
      run: {
        ...invisibleBase,
        phase: "understanding",
        consensusQuestions: [
          {
            question: "Should offline commits warn only?",
            agreedByScouts: ["s1", "s2"],
            why: "Avoids breaking local workflow",
          },
        ],
      },
      goldStandardEnabled: true,
    });
    assert.strictEqual(openQuestion.visible, true);
    assert.strictEqual(openQuestion.questionsCount, 1);

    // Standard visibility mode remains visible even when active and passing
    const standardActive = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: true,
      hasAssistantReply: false,
      run: { ...invisibleBase, visibility: "standard", invisible: false },
      goldStandardEnabled: true,
    });
    assert.strictEqual(standardActive.visible, true);
    assert.strictEqual(standardActive.invisible, false);
  });
});
