import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  buildGoldStandardStatusBadge,
  goldStandardDisabledFallbackNotice,
  isGoldStandardFeatureEnabled,
  isGoldStandardInteractionMode,
  isGoldStandardTurnUnproved,
  parseGoldStandardSlashCommand,
  parseProviderInteractionMode,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
  toggleGoldStandardInteractionMode,
} from "./interactionMode.ts";
import { createServerEnvironmentAtoms } from "./state/server.ts";

describe("interactionMode shared client-runtime logic", () => {
  it("parses all supported interaction modes and rejects unknown strings", () => {
    assert.strictEqual(parseProviderInteractionMode("default"), "default");
    assert.strictEqual(parseProviderInteractionMode("plan"), "plan");
    assert.strictEqual(parseProviderInteractionMode("gold-standard"), "gold-standard");
    assert.strictEqual(parseProviderInteractionMode("invalid"), null);
    assert.strictEqual(parseProviderInteractionMode(null), null);
  });

  it("derives Gold Standard availability from server settings (off by default)", () => {
    assert.strictEqual(isGoldStandardFeatureEnabled(null), false);
    assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: false }), false);
    assert.strictEqual(isGoldStandardFeatureEnabled({ goldStandardEnabled: true }), true);
    assert.strictEqual(toggleGoldStandardInteractionMode("default", false), "default");
    assert.strictEqual(toggleGoldStandardInteractionMode("gold-standard", false), "default");
  });

  it("toggles cleanly between default and gold-standard when enabled", () => {
    assert.strictEqual(toggleGoldStandardInteractionMode("default", true), "gold-standard");
    assert.strictEqual(toggleGoldStandardInteractionMode(null, true), "gold-standard");
    assert.strictEqual(toggleGoldStandardInteractionMode("gold-standard", true), "default");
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

  it("maps Plan threads back to default on user sends while preserving gold-standard only when enabled (B12)", () => {
    assert.strictEqual(resolveUserSendInteractionMode("plan", true), "default");
    assert.strictEqual(resolveUserSendInteractionMode("default", true), "default");
    assert.strictEqual(resolveUserSendInteractionMode(null, true), "default");
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard", true), "gold-standard");
    assert.strictEqual(resolveUserSendInteractionMode("gold-standard", false), "default");
  });

  it("flags finished Gold Standard turns as unproved only when enabled and hides badge when off (A3, #4313)", () => {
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

  it("shows a plain fallback notice only when opening a previously saved gold-standard thread while the switch is off (#4313)", () => {
    const notice = goldStandardDisabledFallbackNotice({
      storedInteractionMode: "gold-standard",
      goldStandardEnabled: false,
    });
    assert.isString(notice);
    assert.include(notice!.toLowerCase(), "gold standard");
    assert.include(notice!.toLowerCase(), "default");
    assert.isNull(
      goldStandardDisabledFallbackNotice({
        storedInteractionMode: "default",
        goldStandardEnabled: false,
      }),
    );
    assert.isNull(
      goldStandardDisabledFallbackNotice({
        storedInteractionMode: "gold-standard",
        goldStandardEnabled: true,
      }),
    );
  });

  it("goldStandardEnabledAtom reads false until server settings explicitly say true", () => {
    const envId = EnvironmentId.make("env:gold-atom-test");
    const configAtom = Atom.make<ServerConfig | null>(null);
    const runtime = Atom.runtime(Layer.empty) as unknown as Parameters<
      typeof createServerEnvironmentAtoms
    >[0];
    const serverEnv = createServerEnvironmentAtoms(runtime, {
      initialConfigValueAtom: () => configAtom,
    });
    const registry = AtomRegistry.make();
    const atom = serverEnv.goldStandardEnabledAtom(envId);

    assert.strictEqual(registry.get(atom), false);
    registry.set(configAtom, { settings: {} } as unknown as ServerConfig);
    assert.strictEqual(registry.get(atom), false);
    registry.set(configAtom, {
      settings: { goldStandardEnabled: false },
    } as unknown as ServerConfig);
    assert.strictEqual(registry.get(atom), false);
    registry.set(configAtom, {
      settings: { goldStandardEnabled: true },
    } as unknown as ServerConfig);
    assert.strictEqual(registry.get(atom), true);
  });
});
