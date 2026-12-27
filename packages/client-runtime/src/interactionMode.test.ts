import { assert, describe, it } from "@effect/vitest";

import {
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

  it("toggles cleanly between default and gold-standard", () => {
    assert.strictEqual(toggleGoldStandardInteractionMode("default"), "gold-standard");
    assert.strictEqual(toggleGoldStandardInteractionMode(null), "gold-standard");
    assert.strictEqual(toggleGoldStandardInteractionMode("gold-standard"), "default");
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

  it("resolves /gold submissions identically for web, mobile, and mobile-nitro", () => {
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
        text: "  /gold   verify all verifiers  ",
        currentMode: "default",
        hasAttachmentsOrContext: false,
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
      }),
      {
        kind: "send",
        text: "plain message",
        interactionMode: "gold-standard",
        modeChanged: false,
      },
    );
  });

  it("maps Plan threads back to default on user sends while preserving gold-standard (B12)", () => {
    assert.strictEqual(resolveUserSendInteractionMode("plan"), "default");
    assert.strictEqual(resolveUserSendInteractionMode("default"), "default");
    assert.strictEqual(resolveUserSendInteractionMode(null), "default");
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard"), "gold-standard");
  });

  it("flags finished Gold Standard turns as unproved when no verified run exists (A3)", () => {
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: null,
      }),
      true,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "decomposing",
      }),
      true,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "verified",
      }),
      false,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "gold-standard",
        isRunning: true,
        hasAssistantReply: true,
        runPhase: "decomposing",
      }),
      false,
    );
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "default",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: null,
      }),
      false,
    );
    // Turning Gold mode off must NOT hide an existing unverified run warning (A3)
    assert.strictEqual(
      isGoldStandardTurnUnproved({
        interactionMode: "default",
        isRunning: false,
        hasAssistantReply: true,
        runPhase: "decomposing",
      }),
      true,
    );
  });
});
