import { assert, describe, it } from "@effect/vitest";

import {
  isGoldStandardInteractionMode,
  parseGoldStandardSlashCommand,
  parseProviderInteractionMode,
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
});
