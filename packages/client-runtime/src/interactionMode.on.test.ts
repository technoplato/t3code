import { assert, describe, it } from "@effect/vitest";

import {
  GOLD_STANDARD_INTERACTION_MODE,
  GOLD_STANDARD_SLASH_COMMAND,
  buildGoldStandardStatusBadgeForRun,
  interactionModeClient,
  isGoldStandardTurnUnproved,
  parseGoldStandardSlashCommand,
} from "./interactionMode.on.ts";

describe("interactionMode on-side client-runtime seam", () => {
  it("exposes gold-standard as the extra mode and toggles cleanly", () => {
    assert.deepStrictEqual(interactionModeClient.extraModes, [GOLD_STANDARD_INTERACTION_MODE]);
    assert.strictEqual(
      interactionModeClient.isExtraInteractionMode(GOLD_STANDARD_INTERACTION_MODE),
      true,
    );
    assert.strictEqual(interactionModeClient.isExtraInteractionMode("default"), false);
    assert.strictEqual(
      interactionModeClient.toggleExtraInteractionMode("default"),
      GOLD_STANDARD_INTERACTION_MODE,
    );
    assert.strictEqual(
      interactionModeClient.toggleExtraInteractionMode(null),
      GOLD_STANDARD_INTERACTION_MODE,
    );
    assert.strictEqual(
      interactionModeClient.toggleExtraInteractionMode(GOLD_STANDARD_INTERACTION_MODE),
      "default",
    );
    assert.strictEqual(
      interactionModeClient.effectiveThreadInteractionMode(GOLD_STANDARD_INTERACTION_MODE),
      GOLD_STANDARD_INTERACTION_MODE,
    );
    assert.strictEqual(interactionModeClient.effectiveThreadInteractionMode("plan"), "plan");
    assert.strictEqual(
      interactionModeClient.resolveUserSendInteractionMode(GOLD_STANDARD_INTERACTION_MODE),
      GOLD_STANDARD_INTERACTION_MODE,
    );
    assert.strictEqual(interactionModeClient.resolveUserSendInteractionMode("plan"), "default");
  });

  it("parses and resolves the /gold slash command", () => {
    assert.deepStrictEqual(parseGoldStandardSlashCommand(GOLD_STANDARD_SLASH_COMMAND), {
      prompt: "",
    });
    assert.deepStrictEqual(
      parseGoldStandardSlashCommand(`  ${GOLD_STANDARD_SLASH_COMMAND}   ship it cleanly  `),
      { prompt: "ship it cleanly" },
    );
    assert.strictEqual(parseGoldStandardSlashCommand("/golden rule"), null);
    assert.strictEqual(parseGoldStandardSlashCommand(`hello ${GOLD_STANDARD_SLASH_COMMAND}`), null);

    assert.deepStrictEqual(
      interactionModeClient.resolvePromptSubmission({
        text: GOLD_STANDARD_SLASH_COMMAND,
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      { kind: "toggle-only", nextMode: GOLD_STANDARD_INTERACTION_MODE },
    );
    assert.deepStrictEqual(
      interactionModeClient.resolvePromptSubmission({
        text: `  ${GOLD_STANDARD_SLASH_COMMAND}   verify all verifiers  `,
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: "verify all verifiers",
        interactionMode: GOLD_STANDARD_INTERACTION_MODE,
        modeChanged: true,
      },
    );
  });

  it("flags unproved turns and hides badges when runStatus is off", () => {
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: GOLD_STANDARD_INTERACTION_MODE,
        isRunning: false,
        hasAssistantReply: true,
        runPhase: null,
      }),
      true,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: GOLD_STANDARD_INTERACTION_MODE,
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "verified",
      }),
      false,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "default",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "decomposing",
      }),
      true,
    );
    assert.strictEqual(
      buildGoldStandardStatusBadgeForRun({
        interactionMode: GOLD_STANDARD_INTERACTION_MODE,
        isRunning: false,
        hasAssistantReply: true,
        run: null,
        runStatus: "off",
      }).visible,
      false,
    );
    assert.strictEqual(
      buildGoldStandardStatusBadgeForRun({
        interactionMode: GOLD_STANDARD_INTERACTION_MODE,
        isRunning: false,
        hasAssistantReply: true,
        run: null,
        runStatus: "on",
      }).visible,
      true,
    );
  });
});
