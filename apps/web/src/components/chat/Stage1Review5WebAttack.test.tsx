import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  GOLD_STANDARD_SLASH_COMMAND,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import {
  effectiveThreadInteractionMode,
  parseProviderInteractionMode,
  resolveInteractionModePromptSubmission,
  resolveUserSendInteractionMode,
  toggleExtraInteractionMode,
} from "@t3tools/client-runtime/interaction-mode";
import * as Schema from "effect/Schema";
import { mSource } from "gt-react";

import { interactionModeUi } from "./interactionModeUi";

describe("Stage 1 Review 5 — Web & Desktop Client Attack Suite (neon5)", () => {
  it("Part 6 — off-side web UI seam exposes zero controls, banners, slash commands, palette actions, or toasts even when handed unoffered mode", () => {
    const rawUnoffered = GOLD_STANDARD_WIRE_MODE as never;
    assert.strictEqual(interactionModeUi.hasExtraModes, false);
    assert.deepStrictEqual(
      interactionModeUi.useExtraModeBannerItems({
        environmentId: EnvironmentId.make("env:peer-with-gs"),
        threadId: ThreadId.make("thread:peer-gs"),
        interactionMode: rawUnoffered,
        isRunning: false,
        hasAssistantReply: true,
        resolve: mSource,
      }),
      [],
    );
    assert.isNull(
      interactionModeUi.ExtraModeChip({
        interactionMode: rawUnoffered,
        size: "sm",
        accessDisplay: "label",
        onInteractionModeChange: () => {},
      }),
    );
    assert.isNull(
      interactionModeUi.ExtraModePermissionsSection({
        interactionMode: rawUnoffered,
        onInteractionModeChange: () => {},
      }),
    );
    assert.isNull(
      interactionModeUi.ExtraModePermissionsIndicator({
        interactionMode: rawUnoffered,
        onInteractionModeChange: () => {},
      }),
    );
    assert.deepStrictEqual(interactionModeUi.extraModeSlashCommandItems(mSource), []);
    assert.deepStrictEqual(
      interactionModeUi.extraModeCommandPaletteActions({
        iconClassName: "size-4",
        toggleInteractionMode: () => true,
        resolve: mSource,
      }),
      [],
    );
    assert.isNull(interactionModeUi.extraModeToggleToastTitle(rawUnoffered, mSource));
  });

  it("Part 6 — server thread or saved draft in gold-standard normalizes to default and /gold slash submission never toggles or sends unoffered mode", () => {
    const decoded = Schema.decodeUnknownSync(ProviderInteractionMode)(GOLD_STANDARD_WIRE_MODE);
    assert.strictEqual(decoded, "default");
    assert.isNull(parseProviderInteractionMode(GOLD_STANDARD_WIRE_MODE));
    assert.strictEqual(effectiveThreadInteractionMode(GOLD_STANDARD_WIRE_MODE as never), "default");
    assert.strictEqual(resolveUserSendInteractionMode(GOLD_STANDARD_WIRE_MODE as never), "default");
    assert.strictEqual(toggleExtraInteractionMode(GOLD_STANDARD_WIRE_MODE as never), "default");
    assert.deepStrictEqual(
      resolveInteractionModePromptSubmission({
        text: GOLD_STANDARD_SLASH_COMMAND,
        currentMode: GOLD_STANDARD_WIRE_MODE as never,
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: GOLD_STANDARD_SLASH_COMMAND,
        interactionMode: "default",
        modeChanged: false,
      },
    );
    assert.deepStrictEqual(
      resolveInteractionModePromptSubmission({
        text: `${GOLD_STANDARD_SLASH_COMMAND} run full audit`,
        currentMode: "default",
        hasAttachmentsOrContext: false,
      }),
      {
        kind: "send",
        text: `${GOLD_STANDARD_SLASH_COMMAND} run full audit`,
        interactionMode: "default",
        modeChanged: false,
      },
    );
  });
});
