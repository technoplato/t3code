import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GOLD_STANDARD_WIRE_MODE } from "@t3tools/contracts/goldStandardStrings.on";
import { ScheduledTask, ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as Schema from "effect/Schema";
import { mSource } from "gt-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { taskToDraft } from "../settings/scheduledTasksSettings.logic";
import { interactionModeUi } from "./interactionModeUi";

const decodeScheduledTask = Schema.decodeUnknownSync(ScheduledTask);
const encodeScheduledTaskUpsert = Schema.encodeUnknownSync(ScheduledTaskUpsertInput);

function WebSeamProbe() {
  const unoffered = GOLD_STANDARD_WIRE_MODE as never;
  const noopChange = () => {};
  const banners = interactionModeUi.useExtraModeBannerItems({
    environmentId: EnvironmentId.make("env:web-carbon5"),
    threadId: ThreadId.make("thread:web-carbon5"),
    interactionMode: unoffered,
    isRunning: false,
    hasAssistantReply: true,
    resolve: mSource,
  });
  return createElement(
    "div",
    { "data-banner-count": String(banners.length) },
    createElement(interactionModeUi.ExtraModeChip, {
      interactionMode: unoffered,
      size: "sm",
      accessDisplay: "label",
      onInteractionModeChange: noopChange,
    }),
    createElement(interactionModeUi.ExtraModePermissionsSection, {
      interactionMode: unoffered,
      onInteractionModeChange: noopChange,
    }),
    createElement(interactionModeUi.ExtraModePermissionsIndicator, {
      interactionMode: unoffered,
      onInteractionModeChange: noopChange,
    }),
  );
}

describe("Stage 1 carbon5 web and desktop UI seam attacks", () => {
  it("renders zero controls, chips, banners, slash commands, or command palette entries for a server thread in gold-standard mode", () => {
    const unoffered = GOLD_STANDARD_WIRE_MODE as never;

    assert.isFalse(interactionModeUi.hasExtraModes);
    const html = renderToStaticMarkup(createElement(WebSeamProbe));
    assert.strictEqual(html, '<div data-banner-count="0"></div>');
    assert.deepStrictEqual(interactionModeUi.extraModeSlashCommandItems(mSource), []);
    assert.deepStrictEqual(
      interactionModeUi.extraModeCommandPaletteActions({
        iconClassName: "size-4",
        toggleInteractionMode: () => true,
        resolve: mSource,
      }),
      [],
    );
    assert.isNull(interactionModeUi.extraModeToggleToastTitle(unoffered, mSource));
    assert.isNull(interactionModeUi.extraModeToggleToastTitle("default", mSource));
  });

  it("normalizes server scheduled tasks carrying gold-standard to default in web editor drafts and refuses outbound encoding", () => {
    const decodedTask = decodeScheduledTask({
      id: "task:web-carbon5",
      title: "Nightly check",
      prompt: "Run checks",
      enabled: true,
      schedule: { type: "interval", everyMs: 60_000 },
      projectId: "proj:web-carbon5",
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: GOLD_STANDARD_WIRE_MODE,
      createdBy: "user",
      creationSource: "web",
      createdAt: "2026-12-28T00:00:00.000Z",
      updatedAt: "2026-12-28T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
    });
    assert.strictEqual(decodedTask.interactionMode, "default");
    const draft = taskToDraft(decodedTask);
    assert.strictEqual(draft.interactionMode, "default");

    assert.throws(() =>
      encodeScheduledTaskUpsert({
        title: "Nightly check",
        prompt: "Run checks",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: decodedTask.projectId,
        workspaceStrategy: { type: "root" },
        modelSelection: decodedTask.modelSelection,
        runtimeMode: "full-access",
        interactionMode: GOLD_STANDARD_WIRE_MODE as never,
      }),
    );
  });
});
