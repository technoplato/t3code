import { assert, describe, it } from "@effect/vitest";
import { GOLD_STANDARD_INTERACTION_MODE } from "@t3tools/client-runtime/interaction-mode.on";
import { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";

import { goldStandardBannerItem } from "./ComposerGoldStandardBanner.on";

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

describe("ComposerGoldStandardBanner on-side seam", () => {
  it("renders nothing when runStatus is off", () => {
    assert.isNull(
      goldStandardBannerItem({
        interactionMode: GOLD_STANDARD_INTERACTION_MODE,
        isRunning: false,
        hasAssistantReply: true,
        run: VERIFIED_SUMMARY,
        runStatus: "off",
      }),
    );
  });

  it("renders gold-standard-status banner when runStatus is on", () => {
    const item = goldStandardBannerItem({
      interactionMode: GOLD_STANDARD_INTERACTION_MODE,
      isRunning: false,
      hasAssistantReply: true,
      run: VERIFIED_SUMMARY,
      runStatus: "on",
    });
    assert.isNotNull(item);
    assert.strictEqual(item!.id, "gold-standard-status");
  });
});
