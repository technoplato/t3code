// Cross-version client lock audit: verifies every client derives false regardless of server settings
// when talking to a server that predates the compiled client build key with goldStandardEnabled on.
import { describe, expect, it } from "vite-plus/test";

import {
  deriveGoldStandardChatSurface,
  deriveGoldStandardPickerControls,
  deriveGoldStandardSlashCommandItems,
  isGoldStandardFeatureEnabled,
  resolveUserSendInteractionModeForSettings,
  toggleGoldStandardInteractionModeForSettings,
} from "./interactionMode.ts";

const olderServer = { goldStandardEnabled: true } as const;

describe("OPUS3 client lock vs. a server without the build key", () => {
  it("OPUS3-X1 feature flag", () => {
    expect(isGoldStandardFeatureEnabled(olderServer)).toBe(false);
  });
  it("OPUS3-X2 toggle and send", () => {
    expect(toggleGoldStandardInteractionModeForSettings("default", olderServer)).toBe("default");
    expect(resolveUserSendInteractionModeForSettings("gold-standard", olderServer)).toBe("default");
  });
  it("OPUS3-X3 controls: slash item, picker row, palette toggle", () => {
    expect(deriveGoldStandardSlashCommandItems({ settings: olderServer, item: 1 })).toEqual([]);
    expect(
      deriveGoldStandardPickerControls({
        settings: olderServer,
        interactionMode: "gold-standard",
        onUpdateInteractionMode: () => {},
      }).showInteractionMode,
    ).toBe(false);
    expect(
      deriveGoldStandardChatSurface({
        settings: olderServer,
        interactionMode: "gold-standard",
        onInteractionModeChange: () => {},
        onDesktopToggle: () => true,
      }).desktopToggleProp,
    ).toEqual({});
  });
});
