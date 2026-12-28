import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Layer from "effect/Layer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { withGoldStandardClientBuildEnabled } from "../testkit/goldStandardClientBuildGate.ts";
import { readGoldStandardClientBuildEnabled } from "./goldStandardClientBuildGate.prod.ts";
import * as InteractionModeModule from "./interactionMode.ts";
import {
  applyGoldStandardMenuToggle,
  buildGoldStandardStatusBadge,
  buildGoldStandardStatusBadgeForRun,
  buildGoldStandardStatusBadgeForSettings,
  deriveGoldStandardChatSurface,
  deriveGoldStandardCommandPaletteItems,
  deriveGoldStandardPickerControls,
  deriveGoldStandardSlashCommandItems,
  effectiveThreadInteractionMode,
  effectiveThreadInteractionModeForSettings,
  isGoldStandardFeatureEnabled,
  isGoldStandardInteractionMode,
  isGoldStandardTurnUnproved,
  maskInboundThreadInteractionMode,
  parseGoldStandardSlashCommand,
  parseProviderInteractionMode,
  resolveGoldStandardPromptSubmission,
  resolveGoldStandardPromptSubmissionForSettings,
  resolveUserSendInteractionMode,
  resolveUserSendInteractionModeForSettings,
  sanitizeGoldStandardRpcInput,
  toggleGoldStandardInteractionMode,
  toggleGoldStandardInteractionModeForSettings,
} from "./interactionMode.ts";
import { presentThreadShell } from "./state/models.ts";
import { v2ThreadShell } from "./state/orchestrationV2TestFixtures.ts";
import { createServerEnvironmentAtoms } from "./state/server.ts";

describe("interactionMode shared client-runtime logic", () => {
  it("parses all supported interaction modes and rejects unknown strings", () => {
    assert.strictEqual(parseProviderInteractionMode("default"), "default");
    assert.strictEqual(parseProviderInteractionMode("plan"), "plan");
    assert.strictEqual(parseProviderInteractionMode("gold-standard"), "gold-standard");
    assert.strictEqual(parseProviderInteractionMode("invalid"), null);
    assert.strictEqual(parseProviderInteractionMode(null), null);
  });

  it("derives Gold Standard availability from BOTH the client build gate and server settings (W-D)", () => {
    assert.strictEqual(
      "GOLD_STANDARD_CLIENT_BUILD_ENABLED" in (InteractionModeModule as Record<string, unknown>),
      false,
    );
    assert.strictEqual(readGoldStandardClientBuildEnabled(false), false);
    // With client build gate false (shipping default), even an older server sending true stays off.
    assert.strictEqual(isGoldStandardFeatureEnabled(null), false);
    assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: false }), false);
    assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: true }), false);
    assert.strictEqual(toggleGoldStandardInteractionMode("default", true), "default");
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard", true), "default");
    assert.strictEqual(effectiveThreadInteractionMode("gold-standard", true), "default");
    assert.strictEqual(
      buildGoldStandardStatusBadge({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        run: null,
        goldStandardEnabled: true,
      }).visible,
      false,
    );
    // With client build gate enabled in testkit, server setting still gates availability.
    withGoldStandardClientBuildEnabled(true, () => {
      assert.strictEqual(isGoldStandardFeatureEnabled(null), false);
      assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: false }), false);
      assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: true }), true);
      assert.strictEqual(toggleGoldStandardInteractionMode("default", false), "default");
      assert.strictEqual(toggleGoldStandardInteractionMode("gold-standard", false), "default");
    });
  });

  it("toggles cleanly between default and gold-standard when both keys are enabled", () => {
    withGoldStandardClientBuildEnabled(true, () => {
      assert.strictEqual(toggleGoldStandardInteractionMode("default", true), "gold-standard");
      assert.strictEqual(toggleGoldStandardInteractionMode(null, true), "gold-standard");
      assert.strictEqual(toggleGoldStandardInteractionMode("gold-standard", true), "default");
    });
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

  it("never toggles /gold when disabled and resolves cleanly when enabled", () => {
    withGoldStandardClientBuildEnabled(true, () => {
      assert.deepStrictEqual(
        resolveGoldStandardPromptSubmission({
          text: "/gold",
          currentMode: "default",
          hasAttachmentsOrContext: false,
        }),
        { kind: "send", text: "/gold", interactionMode: "default", modeChanged: false },
      );
      assert.deepStrictEqual(
        resolveGoldStandardPromptSubmission({
          text: "/gold",
          currentMode: "default",
          hasAttachmentsOrContext: false,
          goldStandardEnabled: true,
        }),
        { kind: "toggle-only", nextMode: "gold-standard" },
      );
      assert.deepStrictEqual(
        resolveGoldStandardPromptSubmission({
          text: "  /gold   verify all verifiers  ",
          currentMode: "default",
          hasAttachmentsOrContext: false,
          goldStandardEnabled: true,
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
          goldStandardEnabled: true,
        }),
        {
          kind: "send",
          text: "plain message",
          interactionMode: "gold-standard",
          modeChanged: false,
        },
      );
    });
  });

  it("maps Plan threads back to default on user sends while preserving gold-standard only when enabled (B12)", () => {
    withGoldStandardClientBuildEnabled(true, () => {
      assert.strictEqual(resolveUserSendInteractionMode("plan", true), "default");
      assert.strictEqual(resolveUserSendInteractionMode("default", true), "default");
      assert.strictEqual(resolveUserSendInteractionMode(null, true), "default");
      assert.strictEqual(resolveUserSendInteractionMode("gold-standard", true), "gold-standard");
      assert.strictEqual(resolveUserSendInteractionMode("gold-standard", false), "default");
    });
  });

  it("flags finished Gold Standard turns as unproved only when enabled and hides badge when off (A3, #4313)", () => {
    withGoldStandardClientBuildEnabled(true, () => {
      assert.strictEqual(
        isGoldStandardTurnUnproved({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          runPhase: null,
          goldStandardEnabled: false,
        }),
        false,
      );
      assert.strictEqual(
        buildGoldStandardStatusBadge({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          run: null,
          goldStandardEnabled: false,
        }).visible,
        false,
      );
      assert.strictEqual(
        isGoldStandardTurnUnproved({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          runPhase: null,
          goldStandardEnabled: true,
        }),
        true,
      );
      assert.strictEqual(
        isGoldStandardTurnUnproved({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          runPhase: "decomposing",
          goldStandardEnabled: true,
        }),
        true,
      );
      assert.strictEqual(
        isGoldStandardTurnUnproved({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          runPhase: "verified",
          goldStandardEnabled: true,
        }),
        false,
      );
      assert.strictEqual(
        isGoldStandardTurnUnproved({
          interactionMode: "gold-standard",
          isRunning: true,
          hasAssistantReply: true,
          runPhase: "decomposing",
          goldStandardEnabled: true,
        }),
        false,
      );
      assert.strictEqual(
        isGoldStandardTurnUnproved({
          interactionMode: "default",
          isRunning: false,
          hasAssistantReply: true,
          runPhase: null,
          goldStandardEnabled: true,
        }),
        false,
      );
      // Turning Gold mode off on a thread while the server switch is on must NOT hide an existing unverified run warning (A3)
      assert.strictEqual(
        isGoldStandardTurnUnproved({
          interactionMode: "default",
          isRunning: false,
          hasAssistantReply: true,
          runPhase: "decomposing",
          goldStandardEnabled: true,
        }),
        true,
      );
    });
  });

  it("downgrades gold-standard to default while off and preserves plan in effectiveThreadInteractionMode", () => {
    withGoldStandardClientBuildEnabled(true, () => {
      assert.strictEqual(effectiveThreadInteractionMode("gold-standard", false), "default");
      assert.strictEqual(effectiveThreadInteractionMode("gold-standard", true), "gold-standard");
      assert.strictEqual(effectiveThreadInteractionMode("plan", false), "plan");
      assert.strictEqual(effectiveThreadInteractionMode("default", false), "default");
      assert.strictEqual(effectiveThreadInteractionMode(null, false), "default");
    });
  });

  it("rejects non-boolean truthy flags strictly (C4) and derives all UI controls from settings", () => {
    withGoldStandardClientBuildEnabled(true, () => {
      for (const truthy of ["true", "false", 1, {}, []]) {
        const coerced = truthy as unknown as boolean;
        assert.strictEqual(effectiveThreadInteractionMode("gold-standard", coerced), "default");
        assert.strictEqual(resolveUserSendInteractionMode("gold-standard", coerced), "default");
        assert.strictEqual(toggleGoldStandardInteractionMode("default", coerced), "default");
        assert.strictEqual(toggleGoldStandardInteractionMode("gold-standard", coerced), "default");
      }

      const offSettings = { goldStandardEnabled: false };
      const onSettings = { goldStandardEnabled: true };
      const onChange = () => {};
      const onToggle = () => true;

      assert.strictEqual(
        effectiveThreadInteractionModeForSettings("gold-standard", offSettings),
        "default",
      );
      assert.strictEqual(
        resolveUserSendInteractionModeForSettings("gold-standard", offSettings),
        "default",
      );
      assert.strictEqual(
        toggleGoldStandardInteractionModeForSettings("default", offSettings),
        "default",
      );
      assert.deepStrictEqual(
        resolveGoldStandardPromptSubmissionForSettings({
          text: "/gold",
          currentMode: "gold-standard",
          hasAttachmentsOrContext: false,
          settings: offSettings,
        }),
        { kind: "send", text: "/gold", interactionMode: "default", modeChanged: false },
      );
      assert.strictEqual(
        buildGoldStandardStatusBadgeForSettings({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          run: null,
          settings: offSettings,
        }).visible,
        false,
      );
      assert.strictEqual(
        buildGoldStandardStatusBadge({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          run: null,
          runStatus: "off",
          goldStandardEnabled: true,
        }).visible,
        false,
      );

      const chatOff = deriveGoldStandardChatSurface({
        settings: offSettings,
        interactionMode: "gold-standard",
        onInteractionModeChange: onChange,
        onDesktopToggle: onToggle,
      });
      assert.strictEqual(chatOff.enabled, false);
      assert.strictEqual(chatOff.interactionMode, "default");
      assert.strictEqual(chatOff.sendInteractionMode, "default");
      assert.strictEqual(chatOff.onInteractionModeChange, undefined);
      assert.deepStrictEqual(chatOff.onInteractionModeChangeProp, {});
      assert.deepStrictEqual(chatOff.handleInteractionModeChangeProp, {});
      assert.deepStrictEqual(chatOff.desktopToggleProp, {});

      const chatOn = deriveGoldStandardChatSurface({
        settings: onSettings,
        interactionMode: "gold-standard",
        onInteractionModeChange: onChange,
        onDesktopToggle: onToggle,
      });
      assert.strictEqual(chatOn.enabled, true);
      assert.strictEqual(chatOn.interactionMode, "gold-standard");
      assert.strictEqual(chatOn.sendInteractionMode, "gold-standard");
      assert.strictEqual(chatOn.onInteractionModeChange, onChange);
      assert.deepStrictEqual(chatOn.desktopToggleProp, { toggleGoldStandard: onToggle });

      const pickerOff = deriveGoldStandardPickerControls({
        settings: offSettings,
        interactionMode: "gold-standard",
        onUpdateInteractionMode: onChange,
      });
      assert.strictEqual(pickerOff.enabled, false);
      assert.strictEqual(pickerOff.interactionMode, "default");
      assert.strictEqual(pickerOff.showInteractionMode, false);
      assert.deepStrictEqual(pickerOff.onUpdateInteractionModeProp, {});

      const pickerOn = deriveGoldStandardPickerControls({
        settings: onSettings,
        interactionMode: "gold-standard",
        onUpdateInteractionMode: onChange,
      });
      assert.strictEqual(pickerOn.enabled, true);
      assert.strictEqual(pickerOn.interactionMode, "gold-standard");
      assert.strictEqual(pickerOn.showInteractionMode, true);
      assert.deepStrictEqual(pickerOn.onUpdateInteractionModeProp, {
        onUpdateInteractionMode: onChange,
      });

      assert.deepStrictEqual(
        deriveGoldStandardSlashCommandItems({ settings: offSettings, item: { id: "slash:gold" } }),
        [],
      );
      assert.deepStrictEqual(
        deriveGoldStandardSlashCommandItems({ settings: onSettings, item: { id: "slash:gold" } }),
        [{ id: "slash:gold" }],
      );
    });
  });

  it("goldStandardThreadRun returns off without opening an RPC subscription while disabled", () => {
    const envId = EnvironmentId.make("env:gold-sub-gate");
    const threadId = ThreadId.make("thread:gold-sub-gate");
    const configAtom = Atom.make<ServerConfig | null>({
      settings: { goldStandardEnabled: false },
    } as unknown as ServerConfig);
    let blockRpc = false;
    let rpcSubscriptions = 0;
    const baseRuntime = Atom.runtime(Layer.empty);
    const runtime = Object.assign(Object.create(Object.getPrototypeOf(baseRuntime)), baseRuntime, {
      atom: (...args: ReadonlyArray<unknown>) => {
        if (blockRpc) {
          rpcSubscriptions += 1;
          throw new Error("should not subscribe when goldStandardEnabled is false");
        }
        return (baseRuntime.atom as (...a: ReadonlyArray<unknown>) => unknown)(...args);
      },
    }) as unknown as Parameters<typeof createServerEnvironmentAtoms>[0];
    const serverEnv = createServerEnvironmentAtoms(runtime, {
      initialConfigValueAtom: () => configAtom,
    });
    const registry = AtomRegistry.make();
    assert.strictEqual(registry.get(serverEnv.goldStandardEnabledAtom(envId)), false);

    blockRpc = true;
    const result = registry.get(
      serverEnv.goldStandardThreadRun({ environmentId: envId, input: { threadId } }),
    );
    assert.strictEqual(rpcSubscriptions, 0);
    assert.strictEqual(AsyncResult.isSuccess(result), true);
    if (AsyncResult.isSuccess(result)) {
      assert.deepStrictEqual(result.value, { threadId, status: "off", summary: null });
    }
  });

  it("goldStandardEnabledAtom requires BOTH client build gate and server setting true", () => {
    const envId = EnvironmentId.make("env:gold-atom-test");
    const configAtom = Atom.make<ServerConfig | null>({
      settings: { goldStandardEnabled: true },
    } as unknown as ServerConfig);
    const runtime = Atom.runtime(Layer.empty) as unknown as Parameters<
      typeof createServerEnvironmentAtoms
    >[0];
    const serverEnv = createServerEnvironmentAtoms(runtime, {
      initialConfigValueAtom: () => configAtom,
    });
    const registry = AtomRegistry.make();
    const atom = serverEnv.goldStandardEnabledAtom(envId);

    // Without client build gate, even an older server sending goldStandardEnabled: true yields false.
    assert.strictEqual(registry.get(atom), false);

    withGoldStandardClientBuildEnabled(true, () => {
      const enabledEnv = createServerEnvironmentAtoms(runtime, {
        initialConfigValueAtom: () => configAtom,
      });
      const enabledAtom = enabledEnv.goldStandardEnabledAtom(envId);
      const enabledRegistry = AtomRegistry.make();
      enabledRegistry.set(configAtom, null);
      assert.strictEqual(enabledRegistry.get(enabledAtom), false);
      enabledRegistry.set(configAtom, { settings: {} } as unknown as ServerConfig);
      assert.strictEqual(enabledRegistry.get(enabledAtom), false);
      enabledRegistry.set(configAtom, {
        settings: { goldStandardEnabled: false },
      } as unknown as ServerConfig);
      assert.strictEqual(enabledRegistry.get(enabledAtom), false);
      enabledRegistry.set(configAtom, {
        settings: { goldStandardEnabled: true },
      } as unknown as ServerConfig);
      assert.strictEqual(enabledRegistry.get(enabledAtom), true);
    });
  });

  it("single-source client-runtime constructors guard inbound models, outbound RPC payloads, badges, palette, and slash toggle", () => {
    assert.strictEqual(maskInboundThreadInteractionMode("gold-standard"), "default");
    assert.strictEqual(maskInboundThreadInteractionMode("plan"), "plan");
    const presented = presentThreadShell(EnvironmentId.make("env:inbound-mask"), {
      ...v2ThreadShell,
      id: ThreadId.make("thread:older-server-gold"),
      interactionMode: "gold-standard",
    });
    assert.strictEqual(presented.interactionMode, "default");
    assert.deepStrictEqual(
      sanitizeGoldStandardRpcInput({
        command: { type: "thread.create", interactionMode: "gold-standard" },
        nested: [{ interactionMode: "gold-standard" }, { interactionMode: "plan" }],
      }),
      {
        command: { type: "thread.create", interactionMode: "default" },
        nested: [{ interactionMode: "default" }, { interactionMode: "plan" }],
      },
    );
    assert.strictEqual(
      buildGoldStandardStatusBadgeForRun({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        run: null,
        runStatus: "on",
      }).visible,
      false,
    );
    assert.deepStrictEqual(
      deriveGoldStandardCommandPaletteItems({
        toggleGoldStandard: () => true,
        item: { value: "action:toggle-gold-standard" },
      }),
      [],
    );
    let toggled: string | null = null;
    assert.strictEqual(
      applyGoldStandardMenuToggle({
        interactionMode: "default",
        onChange: (mode) => {
          toggled = mode;
        },
      }),
      false,
    );
    assert.isNull(toggled);

    withGoldStandardClientBuildEnabled(true, () => {
      assert.strictEqual(maskInboundThreadInteractionMode("gold-standard"), "gold-standard");
      assert.deepStrictEqual(sanitizeGoldStandardRpcInput({ interactionMode: "gold-standard" }), {
        interactionMode: "gold-standard",
      });
      assert.strictEqual(
        buildGoldStandardStatusBadgeForRun({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          run: null,
          runStatus: "on",
        }).visible,
        true,
      );
      assert.strictEqual(
        buildGoldStandardStatusBadgeForRun({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          run: null,
          runStatus: "off",
        }).visible,
        false,
      );
      assert.strictEqual(
        buildGoldStandardStatusBadgeForRun({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          run: null,
          runStatus: undefined,
        }).visible,
        false,
      );
      assert.deepStrictEqual(
        deriveGoldStandardCommandPaletteItems({
          toggleGoldStandard: () => true,
          item: { value: "action:toggle-gold-standard" },
        }),
        [{ value: "action:toggle-gold-standard" }],
      );
      assert.deepStrictEqual(
        deriveGoldStandardCommandPaletteItems({
          toggleGoldStandard: undefined,
          item: { value: "action:toggle-gold-standard" },
        }),
        [],
      );
      assert.strictEqual(
        applyGoldStandardMenuToggle({
          interactionMode: "default",
          onChange: (mode) => {
            toggled = mode;
          },
        }),
        true,
      );
      assert.strictEqual(toggled, "gold-standard");
    });
  });
});
