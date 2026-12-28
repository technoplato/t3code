import { assert, describe, it } from "@effect/vitest";
import { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";

import { withGoldStandardClientBuildEnabled } from "../../../../../packages/client-runtime/testkit/goldStandardClientBuildGate.ts";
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

  it("renders nothing without client build gate even if an older server reports on, and renders when both keys are on", () => {
    assert.isNull(
      goldStandardBannerItem({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        run: VERIFIED_SUMMARY,
        runStatus: "on",
        goldStandardEnabled: true,
      }),
    );
    withGoldStandardClientBuildEnabled(true, () => {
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
  });
});
