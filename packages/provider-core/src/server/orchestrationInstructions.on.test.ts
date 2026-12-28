import { assert, describe, it } from "@effect/vitest";
import { GOLD_STANDARD_MODE_INSTRUCTIONS } from "@t3tools/contracts/goldStandardStrings.on";
import { GOLD_STANDARD_INTERACTION_MODE } from "@t3tools/contracts/interactionModes.on";

import {
  stripT3PromptInstructions,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
} from "./orchestrationInstructions.ts";

describe("orchestrationInstructions (on-side)", () => {
  it("injects Gold Standard instructions on gold-standard turns and strips cleanly", () => {
    const wrapped = t3AcpPromptWithInstructions({
      prompt: "Build this provably right.",
      state: {
        interactionMode: GOLD_STANDARD_INTERACTION_MODE,
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.include(wrapped, GOLD_STANDARD_MODE_INSTRUCTIONS);
    assert.equal(stripT3PromptInstructions(wrapped), "Build this provably right.");

    const defaultWrapped = t3AcpPromptWithInstructions({
      prompt: "Regular turn.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.notInclude(defaultWrapped, "## T3 Code interaction mode: Gold Standard");

    assert.notInclude(GOLD_STANDARD_MODE_INSTRUCTIONS, "$P");
    assert.notInclude(GOLD_STANDARD_MODE_INSTRUCTIONS, "\\land");
    assert.notInclude(GOLD_STANDARD_MODE_INSTRUCTIONS, "\\equiv");

    const acpNoMcp = t3AcpPromptWithInstructions({
      prompt: "Build carefully.",
      state: {
        interactionMode: GOLD_STANDARD_INTERACTION_MODE,
        hasT3Mcp: false,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.include(acpNoMcp, "## T3 Code interaction mode: Gold Standard");
    assert.notInclude(acpNoMcp, "t3_gold_standard");

    const exitedGold = t3OrchestrationPrompt({
      prompt: "Normal follow-up.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: true,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
      interactionMode: "default",
      previousInteractionMode: GOLD_STANDARD_INTERACTION_MODE,
    });
    assert.include(exitedGold, "## T3 Code interaction mode: Default");
    assert.notInclude(exitedGold, "## T3 Code interaction mode: Gold Standard");

    const noMcpGold = t3OrchestrationPrompt({
      prompt: "Verify everything.",
      hasT3Mcp: false,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
      interactionMode: GOLD_STANDARD_INTERACTION_MODE,
    });
    assert.include(noMcpGold, "## T3 Code interaction mode: Gold Standard");
    assert.notInclude(noMcpGold, "t3_gold_standard");
  });
});
