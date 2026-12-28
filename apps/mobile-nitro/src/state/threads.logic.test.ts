import { describe, expect, it } from "@effect/vitest";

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
  });
});
