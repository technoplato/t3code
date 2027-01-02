import { describe, expect, it } from "vite-plus/test";
import {
  resolveRestingComposerControlsLayout,
  resolveScrollToEndClearance,
} from "./composerFooterLayout";

describe("progressive composer controls", () => {
  const measurement = {
    gap: 4,
    naturalFixedWidth: 140,
    minimumFixedWidth: 80,
    blockWidths: [80, 140],
    iconOnlyBlockWidths: [40, 60],
    overflowWidth: 24,
  };

  it("settles through fractional label-width changes at each threshold", () => {
    for (const hostWidth of [368, 288, 248]) {
      let previous = resolveRestingComposerControlsLayout({ ...measurement, hostWidth });
      for (let index = 0; index < 10; index += 1) {
        const next = resolveRestingComposerControlsLayout({
          ...measurement,
          hostWidth,
          previous,
          naturalFixedWidth: 140 + (index % 2) * 0.5,
        });
        if (index > 1) expect(next).toEqual(previous);
        previous = next;
      }
    }
  });
});

describe("resolveScrollToEndClearance", () => {
  it("clears full-width docked request cards above narrow attached banners", () => {
    const clearance = resolveScrollToEndClearance({
      overlayHeight: 400,
      mainSurfaceTop: 720,
      button: { left: 450, right: 550 },
      attachments: [
        // Narrow left-aligned banner that does not overlap the centered jump button.
        { top: 688, left: 200, right: 400 },
        // Full-width docked CaptainRequests or ChildThreadApprovals card above the composer.
        { top: 408, left: 180, right: 820 },
      ],
    });

    expect(clearance).toBe(400);
  });
});
