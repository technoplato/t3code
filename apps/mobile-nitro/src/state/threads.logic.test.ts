import { describe, expect, it } from "@effect/vitest";

import { withGoldStandardClientBuildEnabled } from "../../../../packages/client-runtime/testkit/goldStandardClientBuildGate.ts";
import { resolveNitroThreadMessageSubmission } from "./threads.logic.ts";

describe("resolveNitroThreadMessageSubmission", () => {
  it("keeps /gold as a plain default-mode send when goldStandardEnabled is off", () => {
    expect(
      resolveNitroThreadMessageSubmission({
        text: "/gold",
        composerInteractionMode: "gold-standard",
        threadInteractionMode: "gold-standard",
        hasAttachmentsOrContext: false,
        serverSettings: { goldStandardEnabled: false },
      }),
    ).toEqual({
      kind: "send",
      text: "/gold",
      interactionMode: "default",
      modeChanged: false,
    });
  });

  it("downgrades a stale gold-standard composer mode to default while off", () => {
    expect(
      resolveNitroThreadMessageSubmission({
        text: "hello",
        composerInteractionMode: "gold-standard",
        threadInteractionMode: "default",
        hasAttachmentsOrContext: false,
        serverSettings: null,
      }),
    ).toEqual({
      kind: "send",
      text: "hello",
      interactionMode: "default",
      modeChanged: false,
    });

    // Key 2 proof (M39): even with client build gate enabled, serverSettings off still keeps /gold plain.
    withGoldStandardClientBuildEnabled(true, () => {
      expect(
        resolveNitroThreadMessageSubmission({
          text: "/gold",
          composerInteractionMode: "gold-standard",
          threadInteractionMode: "default",
          hasAttachmentsOrContext: false,
          serverSettings: { goldStandardEnabled: false },
        }),
      ).toEqual({
        kind: "send",
        text: "/gold",
        interactionMode: "default",
        modeChanged: false,
      });
    });
  });
});
