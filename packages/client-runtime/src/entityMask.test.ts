import { TANDEM_MASK_PUBLIC_VECTOR_KEY } from "@t3tools/shared/entityEmojiMask";
import { describe, expect, it } from "vite-plus/test";

import {
  entityMaskPresentation,
  maskDisplayText,
  resolveEntityMaskChipMetrics,
} from "./entityMask.ts";

describe("client-runtime entityMask helpers", () => {
  it("computes light/dark palette tokens from the shared entityEmojiMask hue", () => {
    const presentation = entityMaskPresentation("Professor X", {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-04",
    });

    expect(presentation.emojis).toEqual(["🍱", "🍇", "🐘"]);
    expect(presentation.stack).toBe("🍱🍇🐘");
    expect(presentation.hue).toBe(352);
    expect(presentation.paletteVersion).toBe("tandem-mask-palette-v1");
    expect(presentation.dateUtc).toBe("2027-01-04");
    expect(presentation.light.background).toBe("hsl(352, 45%, 93%)");
    expect(presentation.dark.background).toBe("hsl(352, 30%, 22%)");

    // Empty or nullish inputs fall back safely without throwing in UI views.
    const fallback = entityMaskPresentation("   ", { dateUtc: "2027-01-04" });
    expect(fallback.emojis).toHaveLength(3);

    // Unkeyed client masks stay stable per session/install without using any public hardcoded key.
    const unkeyedA = entityMaskPresentation("alice@example.com", { dateUtc: "2027-01-04" });
    const unkeyedB = entityMaskPresentation("alice@example.com", { dateUtc: "2027-01-04" });
    expect(unkeyedA).toEqual(unkeyedB);
    expect(unkeyedA.stack).not.toBe(
      entityMaskPresentation("alice@example.com", {
        secretKey: "tandem-code-entity-mask-key-v1",
        dateUtc: "2027-01-04",
      }).stack,
    );
  });

  it("scales mobile chip metrics cleanly under Dynamic Type while clamping extreme scales", () => {
    expect(resolveEntityMaskChipMetrics("sm", 1)).toEqual({
      diameter: 22,
      fontSize: 13,
      overlap: 7,
      step: 15,
      radius: 11,
      stackWidth: 52,
    });
    expect(resolveEntityMaskChipMetrics("md", 3)).toEqual(resolveEntityMaskChipMetrics("md", 1.35));
    expect(resolveEntityMaskChipMetrics("xs", 0.4)).toEqual(
      resolveEntityMaskChipMetrics("xs", 0.9),
    );
  });

  it("masks literal REDACTED tokens in display text while leaving clean text untouched", () => {
    const clean = "Network timed out after 30s.";
    expect(maskDisplayText(clean)).toBe(clean);

    const masked = maskDisplayText(
      "API rejected Bearer [REDACTED] at [REDACTED_URL] ([redacted credential]) and <redacted>",
      {
        secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
        dateUtc: "2027-01-04",
        scope: "provider-error",
      },
    );
    expect(masked).not.toMatch(/REDACTED|\[redacted|<redacted>/u);
    expect(masked).toContain("API rejected Bearer ");

    // Distinct error contexts with unnamed [REDACTED] placeholders must not imply shared identity.
    const openAi = maskDisplayText("openai key=[REDACTED]", { scope: "provider-error" });
    const github = maskDisplayText("github token=[REDACTED]", { scope: "provider-error" });
    expect(openAi.slice("openai key=".length)).not.toBe(github.slice("github token=".length));
  });
});
