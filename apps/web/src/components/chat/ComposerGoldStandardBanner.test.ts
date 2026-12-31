import { assert, describe, it } from "@effect/vitest";
import { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";

import { goldStandardBannerItem } from "./ComposerGoldStandardBanner";

const VERIFIED_SUMMARY = {
  runId: "gs:on-disk",
  threadId: ThreadId.make("thread:web-gold-switch"),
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
  updatedAt: IsoDateTime.make("2026-12-27T21:00:00.000Z"),
};

describe("ComposerGoldStandardBanner server switch gating", () => {
  it("renders nothing when goldStandardEnabled is off, even for a verified run on disk", () => {
    assert.isNull(
      goldStandardBannerItem({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        run: VERIFIED_SUMMARY,
        goldStandardEnabled: false,
      }),
    );
    assert.isNull(
      goldStandardBannerItem({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        run: VERIFIED_SUMMARY,
        runStatus: "off",
        goldStandardEnabled: true,
      }),
    );
  });

  it("renders the verified banner only when goldStandardEnabled is on and server status is on", () => {
    const item = goldStandardBannerItem({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: VERIFIED_SUMMARY,
      runStatus: "on",
      goldStandardEnabled: true,
    });
    assert.isNotNull(item);
    assert.strictEqual(item!.id, "gold-standard-status");
  });

  it("hides passing or active invisible runs and surfaces plain-English blockingNodeReason on block (#4936)", () => {
    assert.isNull(
      goldStandardBannerItem({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        run: {
          ...VERIFIED_SUMMARY,
          visibility: "invisible",
          invisible: true,
          blockingNodeReason: null,
          blockedNodeCount: 0,
          unprovedNodeCount: 0,
        },
        runStatus: "on",
        goldStandardEnabled: true,
      }),
    );

    const blockedItem = goldStandardBannerItem({
      interactionMode: "gold-standard",
      isRunning: true,
      hasAssistantReply: true,
      run: {
        ...VERIFIED_SUMMARY,
        phase: "executing",
        verified: false,
        visibility: "invisible",
        invisible: true,
        blockingNodeReason: "Commit dropped error handling for offline sessions.",
        blockedNodeCount: 1,
        unprovedNodeCount: 0,
      },
      runStatus: "on",
      goldStandardEnabled: true,
    });
    assert.isNotNull(blockedItem);
    assert.strictEqual(blockedItem!.variant, "warning");
    assert.include(
      blockedItem!.description ?? "",
      "Commit dropped error handling for offline sessions.",
    );

    // Unproved invisible run with no specific blockingNodeReason/violations still shows a non-empty plain-English fallback
    const unprovedInvisible = goldStandardBannerItem({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: {
        ...VERIFIED_SUMMARY,
        phase: "executing",
        verified: false,
        visibility: "invisible",
        invisible: true,
        blockingNodeReason: null,
        blockedNodeCount: 0,
        unprovedNodeCount: 0,
        violations: [],
        consensusQuestions: [],
      },
      runStatus: "on",
      goldStandardEnabled: true,
    });
    assert.isNotNull(unprovedInvisible);
    assert.strictEqual(unprovedInvisible!.variant, "warning");
    assert.isString(unprovedInvisible!.description);
    assert.isAbove(String(unprovedInvisible!.description).length, 10);
    assert.include(String(unprovedInvisible!.description), "Verification did not finish");
  });
});
