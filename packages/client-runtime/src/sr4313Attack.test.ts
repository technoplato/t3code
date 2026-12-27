// Review attacks for #4313 (scratch branch only): the shared client helpers with the switch off.
import { describe, expect, it } from "vite-plus/test";

import {
  buildGoldStandardStatusBadge,
  goldStandardDisabledFallbackNotice,
  isGoldStandardFeatureEnabled,
  isGoldStandardTurnUnproved,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
  toggleGoldStandardInteractionMode,
} from "./interactionMode.ts";

const VERIFIED = {
  runId: "gs:on-disk",
  threadId: "thread:sr4313" as never,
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
  updatedAt: "2026-12-27T21:00:00.000Z" as never,
};

describe("sr4313 attacks: shared client helpers", () => {
  it("the typed phrase and the slash item never switch the mode while off", () => {
    const rows: Array<string> = [];
    for (const enabled of [false, undefined, null, "true", 1] as const) {
      for (const currentMode of ["default", "gold-standard", "plan"] as const) {
        for (const text of ["/gold", "/gold verify this", "/GOLD", " /gold ", "plain"]) {
          const result = resolveGoldStandardPromptSubmission({
            text,
            currentMode,
            hasAttachmentsOrContext: false,
            goldStandardEnabled: enabled as never,
          });
          const next = result.kind === "send" ? result.interactionMode : result.nextMode;
          if (result.kind !== "send" || next === "gold-standard" || result.text !== text) {
            rows.push(`${String(enabled)}|${currentMode}|${text}=>${JSON.stringify(result)}`);
          }
        }
      }
    }
    console.log("SR4313 client slash ways-through:", JSON.stringify(rows));
    expect(rows).toEqual([]);
    expect(toggleGoldStandardInteractionMode("default")).toBe("default");
    expect(toggleGoldStandardInteractionMode("default", false)).toBe("default");
    expect(resolveUserSendInteractionMode("gold-standard")).toBe("default");
    expect(resolveUserSendInteractionMode("gold-standard", false)).toBe("default");
  });

  it("the setting reads as off unless it is exactly true", () => {
    const rows = [undefined, null, {}, { goldStandardEnabled: false }, { goldStandardEnabled: "true" }, { goldStandardEnabled: 1 }].map(
      (settings) => isGoldStandardFeatureEnabled(settings as never),
    );
    console.log("SR4313 client feature-enabled:", JSON.stringify(rows));
    expect(rows).toEqual([false, false, false, false, false, false]);
    expect(isGoldStandardFeatureEnabled({ goldStandardEnabled: true })).toBe(true);
  });

  it("a run on disk marked verified never shows a badge while off", () => {
    const rows: Array<string> = [];
    for (const goldStandardEnabled of [false, undefined] as const) {
      for (const runStatus of ["off", "on", undefined] as const) {
        for (const interactionMode of ["gold-standard", "default", "plan"] as const) {
          const badge = buildGoldStandardStatusBadge({
            interactionMode,
            isRunning: false,
            hasAssistantReply: true,
            run: VERIFIED,
            runStatus,
            goldStandardEnabled,
          });
          if (badge.visible || badge.verified || badge.unproved || badge.phase !== null) {
            rows.push(`${String(goldStandardEnabled)}|${String(runStatus)}|${interactionMode}`);
          }
        }
      }
    }
    // A client whose copy of the setting is stale (still on) while the server answers off.
    const stale = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: VERIFIED,
      runStatus: "off",
      goldStandardEnabled: true,
    });
    // A client whose setting is on and whose run answer has not loaded (no status yet).
    const unloaded = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: VERIFIED,
      goldStandardEnabled: true,
    });
    console.log(
      "SR4313 client badge:",
      JSON.stringify({ visibleWhileOff: rows, staleVisible: stale.visible, onVisible: unloaded.visible }),
    );
    expect(rows).toEqual([]);
    expect(stale.visible).toBe(false);
    expect(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: null,
      }),
    ).toBe(false);
    expect(
      goldStandardDisabledFallbackNotice({ storedInteractionMode: "gold-standard" }),
    ).toContain("off");
  });
});
