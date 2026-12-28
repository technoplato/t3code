// Review attack tests for #4313 stage 1, reviewer fable3. Scratch branch only, never merge.
// A passing test means the attack failed. Lines starting SR4313F3 are evidence.
import { assert, describe, it } from "@effect/vitest";

import {
  buildGoldStandardStatusBadge,
  effectiveThreadInteractionMode,
  isGoldStandardFeatureEnabled,
  isGoldStandardTurnUnproved,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
  toggleGoldStandardInteractionMode,
} from "./interactionMode.ts";

const evidence = (label: string, value: unknown) => {
  console.log(`SR4313F3 ${label} ${JSON.stringify(value)}`);
};

const TYPED = [
  "/gold",
  "/gold prove this",
  "  /gold\tprove this",
  "/GOLD prove this",
  "/gold-standard prove this",
  "/goldstandard",
  "/gold\u00a0prove this",
  "Please switch to gold standard mode and prove this",
];
const OFF_ANSWERS = [false, undefined, null, 0, "", "true", 1, {}, []];

describe("SR4313F3 client helpers while the server answers off", () => {
  it("SR4313F3 C1 typed phrase and slash item", () => {
    const leaks: Array<unknown> = [];
    for (const text of TYPED) {
      for (const currentMode of ["default", "plan", "gold-standard"] as const) {
        for (const hasAttachmentsOrContext of [false, true]) {
          for (const answer of OFF_ANSWERS) {
            const result = resolveGoldStandardPromptSubmission({
              text,
              currentMode,
              hasAttachmentsOrContext,
              goldStandardEnabled: answer as never,
            });
            if (JSON.stringify(result).includes("gold-standard") || result.kind !== "send") {
              leaks.push({ text, currentMode, hasAttachmentsOrContext, answer, result });
            }
          }
        }
      }
    }
    evidence("C1 combinations tried", TYPED.length * 3 * 2 * OFF_ANSWERS.length);
    evidence("C1 combinations that named the mode or did not send", leaks);
    assert.deepStrictEqual(leaks, []);
  });

  it("SR4313F3 C2 the one reader of the setting takes only a real true", () => {
    const read = OFF_ANSWERS.map((answer) =>
      isGoldStandardFeatureEnabled({ goldStandardEnabled: answer as never }),
    );
    evidence("C2 isGoldStandardFeatureEnabled for each odd answer", read);
    evidence("C2 for null and undefined settings", [
      isGoldStandardFeatureEnabled(null),
      isGoldStandardFeatureEnabled(undefined),
    ]);
    assert.isFalse(read.includes(true));
  });

  it("SR4313F3 C3 send mode, toggle, shown mode, badge and warning for a stored mode", () => {
    const send = resolveUserSendInteractionMode("gold-standard");
    const toggle = toggleGoldStandardInteractionMode("default");
    const toggleFromGold = toggleGoldStandardInteractionMode("gold-standard");
    const shown = effectiveThreadInteractionMode("gold-standard");
    const run = {
      runId: "gs:stale",
      phase: "auditing",
      verified: false,
      verifiedCells: 1,
      totalCells: 2,
      ideasHandled: 1,
      ideasTotal: 2,
      consensusQuestions: [],
    };
    const badge = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: true,
      hasAssistantReply: true,
      run: run as never,
      runStatus: "active" as never,
      goldStandardEnabled: false,
    });
    const badgeUnset = buildGoldStandardStatusBadge({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      run: run as never,
    });
    const unproved = isGoldStandardTurnUnproved({
      interactionMode: "gold-standard",
      isRunning: false,
      hasAssistantReply: true,
      runPhase: null,
    });
    evidence("C3", { send, toggle, toggleFromGold, shown, badge, badgeUnset, unproved });
    assert.strictEqual(send, "default");
    assert.strictEqual(toggle, "default");
    assert.strictEqual(toggleFromGold, "default");
    assert.strictEqual(shown, "default");
    assert.isFalse(badge.visible);
    assert.isFalse(badgeUnset.visible);
    assert.isFalse(unproved);
  });

  it("SR4313F3 C4 helpers handed a truthy answer that is not true (a caller that skips the reader)", () => {
    const send = resolveUserSendInteractionMode("gold-standard", "true" as never);
    const toggle = toggleGoldStandardInteractionMode("default", 1 as never);
    const shown = effectiveThreadInteractionMode("gold-standard", "false" as never);
    evidence("C4", { send, toggle, shown });
    assert.strictEqual(send, "default");
    assert.strictEqual(toggle, "default");
    assert.strictEqual(shown, "default");
  });
});
