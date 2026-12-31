import { assert, describe, it } from "@effect/vitest";

import {
  stripT3PromptInstructions,
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("T3 device instructions", () => {
  it.each([
    ["device", "## T3 Code devices"],
    ["browser", "## T3 Code browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const prompt = (input: {
        readonly granted: boolean;
        readonly orchestrationDelivered: boolean;
        readonly delivered: boolean;
      }) =>
        t3OrchestrationPrompt({
          prompt: "Check the login screen.",
          hasT3Mcp: true,
          hasDeviceTools: tool === "device" && input.granted,
          hasBrowserTools: tool === "browser" && input.granted,
          orchestrationDelivered: input.orchestrationDelivered,
          deviceInstructionsDelivered: tool === "device" && input.delivered,
          browserInstructionsDelivered: tool === "browser" && input.delivered,
        });
      const block =
        tool === "device"
          ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS
          : T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        t3OrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(t3OrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(t3OrchestrationSystemPrompt(false, true, true));

      assert.include(
        prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
        block,
      );
      assert.notInclude(
        prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
        heading,
      );

      const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
      assert.include(late, block);
      assert.notInclude(late, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
        "Check the login screen.",
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = t3AcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## T3 Code browser"), hasBrowserTools);
      assert.equal(
        t3AcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        t3AcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## T3 Code browser",
      );
    }
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## T3 Code devices");
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });

  it("strips echoed T3 prompt-instruction envelopes without mangling normal prose", () => {
    const wrappedAcp = t3AcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedAcp), "PR #123 checks failed.\nPlease fix them.");
    // Antigravity checkpoints have kept as little as about 1.1 KB of each message.
    assert.include(wrappedAcp.slice(0, 1_000), "Please fix them.");

    const wrappedWithEmbeddedClosingTag = t3AcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedWithEmbeddedClosingTag), "A\n</user_request>\nB");
    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripT3PromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripT3PromptInstructions(runtimeBlock), "");
    const fullRuntimeBlock = buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "auto",
      runtimePolicy: {
        cwd: "/repo/a",
        workspace: {
          folders: [{ name: "a", path: "/repo/a", isGitRepository: true }],
          extraRoots: [],
        },
      },
    });
    assert.equal(stripT3PromptInstructions(`Continue.${fullRuntimeBlock}`), "Continue.");
    assert.equal(stripT3PromptInstructions(`Continue.\n${fullRuntimeBlock}`), "Continue.");
    const quotedRuntimeBlock = `${fullRuntimeBlock}\nWhy is this in my prompt?`;
    assert.equal(stripT3PromptInstructions(quotedRuntimeBlock), quotedRuntimeBlock);
    const quotedWithFeedback = `Please explain this output: ${buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "on-request",
    })} Why does it say that?`;
    assert.equal(stripT3PromptInstructions(quotedWithFeedback), quotedWithFeedback);
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripT3PromptInstructions(proseExample), proseExample);

    const wrappedOrch = t3OrchestrationPrompt({
      prompt: "Run tests.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
    });
    assert.equal(stripT3PromptInstructions(wrappedOrch), "Run tests.");

    const instructionsFirst = `<t3_code_instructions>\n## T3 Code interaction mode: Default\n</t3_code_instructions>\n\n<user_request>\nOld turn.\n</user_request>`;
    assert.equal(stripT3PromptInstructions(instructionsFirst), "Old turn.");
    const quotesEnvelope = t3AcpPromptWithInstructions({
      prompt: `${wrappedAcp}\nWhat is this?`,
      state: {
        interactionMode: "plan",
        hasT3Mcp: false,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(quotesEnvelope), `${wrappedAcp}\nWhat is this?`);
    for (const own of [
      "<user_request>\nHi\n</user_request>\n\n<t3_code_instructions>\n## T3 Code interaction mode: default\nWhy is this present?\n</t3_code_instructions>",
      "<user_request>\nMine\n</user_request>\n\n<t3_code_instructions>\nMine too\n</t3_code_instructions>",
      `${wrappedAcp}\nWhat is this?</runtime_info>`,
      wrappedAcp.replace("\n</t3_code", "\nWhy did you run this command?\n</t3_code"),
      wrappedAcp.replace("\n\n[T3 Code ", "\nWhy did you run this command?\n\n[T3 Code "),
    ]) {
      assert.equal(stripT3PromptInstructions(own), own);
    }

    const prose = "Why does <t3_code_instructions> show up in chat?";
    assert.equal(stripT3PromptInstructions(prose), prose);
  });

  it("injects Gold Standard instructions on gold-standard turns and strips cleanly", () => {
    const wrapped = t3AcpPromptWithInstructions({
      prompt: "Build this provably right.",
      state: {
        interactionMode: "gold-standard",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.include(wrapped, T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS);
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

    // C6: No LaTeX math markup in Gold Standard instructions.
    assert.notInclude(T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS, "$P");
    assert.notInclude(T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS, "\\land");
    assert.notInclude(T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS, "\\equiv");

    // Codex truncates entries over 4,000 bytes; keep Gold Standard mode instructions strictly under budget.
    assert.isBelow(Buffer.byteLength(T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS, "utf8"), 4_000);
    assert.include(T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS, "evaluate_node");

    // B10: ACP without T3 MCP must not tell the model to call t3_gold_standard.
    const acpNoMcp = t3AcpPromptWithInstructions({
      prompt: "Build carefully.",
      state: {
        interactionMode: "gold-standard",
        hasT3Mcp: false,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.include(acpNoMcp, "## T3 Code interaction mode: Gold Standard");
    assert.notInclude(acpNoMcp, "t3_gold_standard");

    // B7: Leaving gold-standard on Cursor/prompt-based providers emits an explicit Default mode reset.
    const exitedGold = t3OrchestrationPrompt({
      prompt: "Normal follow-up.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: true,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
      interactionMode: "default",
      previousInteractionMode: "gold-standard",
    });
    assert.include(exitedGold, "## T3 Code interaction mode: Default");
    assert.notInclude(exitedGold, "## T3 Code interaction mode: Gold Standard");

    // B10: Non-MCP prompt/system-prompt providers still receive non-MCP Gold Standard mode text.
    const noMcpGold = t3OrchestrationPrompt({
      prompt: "Verify everything.",
      hasT3Mcp: false,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
      interactionMode: "gold-standard",
    });
    assert.include(noMcpGold, "## T3 Code interaction mode: Gold Standard");
    assert.notInclude(noMcpGold, "t3_gold_standard");

    // Captains in gold-standard mode receive Gold Standard MCP instructions without general orchestration/device/browser blocks.
    const acpCaptainGold = t3AcpPromptWithInstructions({
      prompt: "Coordinate carefully.",
      state: {
        interactionMode: "gold-standard",
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: true,
        captain: true,
        toolExposure: "deferred-proxy",
      },
    });
    assert.include(acpCaptainGold, T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS);
    assert.include(acpCaptainGold, "t3_gold_standard");
    assert.notInclude(acpCaptainGold, "## T3 Code orchestration");
    assert.notInclude(acpCaptainGold, "## T3 Code browser");
    assert.notInclude(acpCaptainGold, "## T3 Code devices");
    assert.notInclude(acpCaptainGold, "tool_call(");

    const acpCaptainDefault = t3AcpPromptWithInstructions({
      prompt: "Coordinate.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: true,
        captain: true,
      },
    });
    assert.notInclude(acpCaptainDefault, "## T3 Code interaction mode: Gold Standard");
    assert.notInclude(acpCaptainDefault, "## T3 Code orchestration");

    const cursorCaptainGold = t3OrchestrationPrompt({
      prompt: "Coordinate.",
      hasT3Mcp: true,
      hasDeviceTools: true,
      hasBrowserTools: true,
      captain: true,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
      interactionMode: "gold-standard",
      providerInstructions: "Cursor-only guidance.",
    });
    assert.include(cursorCaptainGold, T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS);
    assert.notInclude(cursorCaptainGold, "## T3 Code orchestration");
    assert.notInclude(cursorCaptainGold, "## T3 Code devices");
    assert.notInclude(cursorCaptainGold, "Cursor-only guidance.");

    assert.equal(
      t3OrchestrationPrompt({
        prompt: "Coordinate.",
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: true,
        captain: true,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        interactionMode: "default",
      }),
      "Coordinate.",
    );

    const openCodeCaptainGold = t3OrchestrationSystemPrompt(
      true,
      true,
      true,
      "gold-standard",
      true,
    );
    assert.equal(openCodeCaptainGold, T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS);
    assert.isUndefined(t3OrchestrationSystemPrompt(true, true, true, "default", true));
  });
});
