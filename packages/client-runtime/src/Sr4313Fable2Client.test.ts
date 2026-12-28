// Review probe for #4313 stage 1 (scratch branch only, never merge): what the shared client
// helpers do with whatever a server hands them. Web, desktop and both mobile apps all call these.
import { describe, expect, it } from "@effect/vitest";

import {
  buildGoldStandardStatusBadge,
  goldStandardDisabledFallbackNotice,
  isGoldStandardFeatureEnabled,
  isGoldStandardTurnUnproved,
  resolveGoldStandardPromptSubmission,
  resolveUserSendInteractionMode,
  toggleGoldStandardInteractionMode,
} from "./interactionMode.ts";

describe("sr4313f2 client helpers", () => {
  it("sr4313f2 C1: every value short of the boolean true reads as off", () => {
    const offs: ReadonlyArray<unknown> = [
      undefined,
      null,
      {},
      { goldStandardEnabled: false },
      { goldStandardEnabled: "true" },
      { goldStandardEnabled: 1 },
      { goldStandardEnabled: { value: true } },
      { settings: { goldStandardEnabled: true } },
    ];
    for (const value of offs) {
      expect(isGoldStandardFeatureEnabled(value as never), JSON.stringify(value)).toBe(false);
    }
  });

  it("sr4313f2 C2: while off, the typed phrase, the toggle and a stored mode all stay ordinary", () => {
    for (const enabled of [false, undefined]) {
      for (const text of ["/gold", "/gold verify this", "/GOLD", " /gold ", "/gold\nmore"]) {
        for (const currentMode of ["default", "plan", "gold-standard"] as const) {
          const result = resolveGoldStandardPromptSubmission({
            text,
            currentMode,
            hasAttachmentsOrContext: false,
            goldStandardEnabled: enabled,
          });
          expect(result.kind, `${text}|${currentMode}`).toBe("send");
          if (result.kind !== "send") continue;
          expect(result.text).toBe(text);
          expect(result.modeChanged).toBe(false);
          expect(result.interactionMode).not.toBe("gold-standard");
        }
      }
      expect(resolveUserSendInteractionMode("gold-standard", enabled)).toBe("default");
      expect(toggleGoldStandardInteractionMode("default", enabled)).toBe("default");
      expect(toggleGoldStandardInteractionMode("plan", enabled)).not.toBe("gold-standard");
      const badge = buildGoldStandardStatusBadge({
        interactionMode: "gold-standard",
        isRunning: false,
        hasAssistantReply: true,
        run: null,
        runStatus: "on",
        goldStandardEnabled: enabled,
      } as never);
      expect(badge.visible).toBe(false);
      expect(
        isGoldStandardTurnUnproved({
          interactionMode: "gold-standard",
          isRunning: false,
          hasAssistantReply: true,
          runPhase: "decomposing",
          goldStandardEnabled: enabled,
        }),
      ).toBe(false);
      expect(
        goldStandardDisabledFallbackNotice({
          storedInteractionMode: "gold-standard",
          goldStandardEnabled: enabled,
        }),
      ).toBeTypeOf("string");
    }
  });

  it("sr4313f2 C3: a client handed goldStandardEnabled true by its server (record only)", () => {
    // The clients have no constant of their own: this is what a STAGE1 client does when the
    // server it is connected to answers true (a server from another build, or anything else
    // that speaks the protocol). Printed for the report, not asserted as right or wrong.
    const settings = { goldStandardEnabled: true };
    const enabled = isGoldStandardFeatureEnabled(settings as never);
    const typed = resolveGoldStandardPromptSubmission({
      text: "/gold verify this",
      currentMode: "default",
      hasAttachmentsOrContext: false,
      goldStandardEnabled: enabled,
    });
    const toggled = toggleGoldStandardInteractionMode("default", enabled);
    const sent = resolveUserSendInteractionMode("gold-standard", enabled);
    console.log(
      `SRF2 C3 enabled=${String(enabled)} typed=${JSON.stringify(typed)} toggle=${toggled} send=${sent}`,
    );
    expect(typeof enabled).toBe("boolean");
  });
});
