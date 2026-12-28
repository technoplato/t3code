// OPUS3 attack (#4313, scratch only). A client of this build has no build key of its own: it
// trusts whatever `goldStandardEnabled` the server it talks to sends. These assert the lock's
// rule for every client ("false whatever the settings say"); a failure is a way through when a
// STAGE1 client talks to a server that predates STAGE1 (BASE/GATE) with the setting on.
import { describe, expect, it } from "vitest";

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
    expect(resolveUserSendInteractionModeForSettings("gold-standard", olderServer)).toBe(
      "default",
    );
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
