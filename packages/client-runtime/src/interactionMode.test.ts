import { assert, describe, it } from "@effect/vitest";
import {
  GOLD_STANDARD_SLASH_COMMAND,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";

import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EXTRA_INTERACTION_MODES,
  effectiveThreadInteractionMode,
  hasExtraInteractionModes,
  isExtraInteractionMode,
  parseProviderInteractionMode,
  resolveInteractionModePromptSubmission,
  resolveUserSendInteractionMode,
  toggleExtraInteractionMode,
} from "./interactionMode.ts";

describe("interactionMode shipped off-side client-runtime seam", () => {
  it("exposes zero extra modes and parses only offered interaction modes", () => {
    assert.strictEqual(DEFAULT_PROVIDER_INTERACTION_MODE, "default");
    assert.deepStrictEqual(EXTRA_INTERACTION_MODES, []);
    assert.strictEqual(hasExtraInteractionModes(), false);
    assert.strictEqual(parseProviderInteractionMode("default"), "default");
    assert.strictEqual(parseProviderInteractionMode("plan"), "plan");
    assert.strictEqual(parseProviderInteractionMode(GOLD_STANDARD_WIRE_MODE), null);
    assert.strictEqual(parseProviderInteractionMode("invalid"), null);
    assert.strictEqual(parseProviderInteractionMode(null), null);
    assert.strictEqual(isExtraInteractionMode("default"), false);
    assert.strictEqual(isExtraInteractionMode("plan"), false);
    assert.strictEqual(isExtraInteractionMode(GOLD_STANDARD_WIRE_MODE as never), false);
  });

  it("preserves plan on read, defaults unoffered modes, and sends every turn as default", () => {
    assert.strictEqual(effectiveThreadInteractionMode("default"), "default");
    assert.strictEqual(effectiveThreadInteractionMode("plan"), "plan");
    assert.strictEqual(effectiveThreadInteractionMode(null), "default");
    assert.strictEqual(effectiveThreadInteractionMode(GOLD_STANDARD_WIRE_MODE as never), "default");

    assert.strictEqual(resolveUserSendInteractionMode("default"), "default");
    assert.strictEqual(resolveUserSendInteractionMode("plan"), "default");
    assert.strictEqual(resolveUserSendInteractionMode(null), "default");
    assert.strictEqual(resolveUserSendInteractionMode(GOLD_STANDARD_WIRE_MODE as never), "default");

    assert.strictEqual(toggleExtraInteractionMode("default"), "default");
    assert.strictEqual(toggleExtraInteractionMode("plan"), "default");
    assert.strictEqual(toggleExtraInteractionMode(GOLD_STANDARD_WIRE_MODE as never), "default");
  });

  it("passes unoffered slash commands through as plain text in default mode", () => {
    assert.deepStrictEqual(
      resolveInteractionModePromptSubmission({
        text: GOLD_STANDARD_SLASH_COMMAND,
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: GOLD_STANDARD_SLASH_COMMAND,
        interactionMode: "default",
        modeChanged: false,
      },
    );
    assert.deepStrictEqual(
      resolveInteractionModePromptSubmission({
        text: `${GOLD_STANDARD_SLASH_COMMAND} verify everything`,
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: `${GOLD_STANDARD_SLASH_COMMAND} verify everything`,
        interactionMode: "default",
        modeChanged: false,
      },
    );
  });
});
