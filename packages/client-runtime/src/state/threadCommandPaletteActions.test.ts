import { describe, expect, it } from "vite-plus/test";

import {
  buildCurrentThreadPaletteActions,
  type CurrentThreadPaletteInput,
} from "./threadCommandPaletteActions.ts";

function baseInput(overrides: Partial<CurrentThreadPaletteInput> = {}): CurrentThreadPaletteInput {
  return {
    canOperate: true,
    isPinned: false,
    isSettled: false,
    isSnoozed: false,
    canSnoozeNow: true,
    isRegeneratingTitle: false,
    isRunning: false,
    supports: {
      settlement: true,
      snooze: true,
      pinning: true,
      titleRegeneration: true,
    },
    snoozePresets: [
      {
        id: "hour",
        label: "In 1 hour",
        whenLabel: "2:00 PM",
        snoozedUntil: "2026-12-14T19:00:00.000Z",
      },
      {
        id: "tomorrow",
        label: "Tomorrow",
        whenLabel: "Tue 9:00 AM",
        snoozedUntil: "2026-12-15T14:00:00.000Z",
      },
    ],
    thinking: { effective: "collapsed", global: "collapsed", hasOverride: false },
    toolCalls: { effectiveExpanded: false, globalExpanded: false, hasOverride: false },
    inlineAssets: { effectiveExpanded: true, globalExpanded: true, hasOverride: false },
    ...overrides,
  };
}

describe("buildCurrentThreadPaletteActions", () => {
  it("builds settle, snooze presets, thinking, tool calls, inline previews, pin, unread, regenerate, and archive", () => {
    const items = buildCurrentThreadPaletteActions(baseInput());
    expect(items.map((item) => item.id)).toEqual([
      "settle",
      "thread-snooze",
      "thread-thinking",
      "thread-tool-calls",
      "thread-inline-assets",
      "rename",
      "pin",
      "mark-unread",
      "regenerate-title",
      "copy-thread-id",
      "archive",
      "delete",
    ]);

    const inlineAssets = items.find((item) => item.id === "thread-inline-assets");
    expect(inlineAssets?.kind).toBe("submenu");
    if (inlineAssets?.kind === "submenu") {
      expect(inlineAssets.detail).toBe("Thumbnails");
      expect(inlineAssets.groups[0]?.items.map((item) => item.title)).toEqual([
        "Thumbnails",
        "Links only",
      ]);
    }

    const snooze = items.find((item) => item.id === "thread-snooze");
    expect(snooze?.kind).toBe("submenu");
    if (snooze?.kind === "submenu") {
      expect(snooze.groups[0]?.items.map((item) => item.id)).toEqual([
        "snooze:hour",
        "snooze:tomorrow",
        "snooze:custom",
      ]);
      expect(snooze.groups[0]?.items[0]?.nestedTitle).toBe("Snooze for In 1 hour");
    }

    const thinking = items.find((item) => item.id === "thread-thinking");
    expect(thinking?.kind).toBe("submenu");
    if (thinking?.kind === "submenu") {
      expect(thinking.groups).toHaveLength(2);
      expect(thinking.groups[0]?.items.map((item) => [item.id, item.checked])).toEqual([
        ["thinking:thread:expanded", false],
        ["thinking:thread:collapsed", true],
        ["thinking:thread:hidden", false],
      ]);
      expect(thinking.groups[0]?.items[0]?.nestedTitle).toBe("Expand thinking");
    }
  });

  it("shows reverse states (Un-settle, Wake, Unpin, Follow global default) and omits operate actions for read-only clients", () => {
    const reversed = buildCurrentThreadPaletteActions(
      baseInput({
        isPinned: true,
        isSettled: true,
        isSnoozed: true,
        isRunning: true,
        thinking: { effective: "expanded", global: "collapsed", hasOverride: true },
        toolCalls: { effectiveExpanded: true, globalExpanded: false, hasOverride: true },
      }),
    );
    expect(reversed.map((item) => item.id)).toContain("unsettle");
    expect(reversed.map((item) => item.id)).toContain("unsnooze");
    // Snoozed threads cannot be pinned/unpinned while snoozed.
    expect(reversed.map((item) => item.id)).not.toContain("unpin");
    const archive = reversed.find((item) => item.id === "archive");
    expect(archive?.kind === "action" && archive.disabled).toBe(true);

    const thinking = reversed.find((item) => item.id === "thread-thinking");
    if (thinking?.kind === "submenu") {
      expect(thinking.groups[0]?.items.map((item) => item.id)).toContain("thinking:thread:reset");
    }

    const readOnly = buildCurrentThreadPaletteActions(baseInput({ canOperate: false }));
    expect(readOnly.map((item) => item.id)).toEqual([
      "thread-thinking",
      "thread-tool-calls",
      "thread-inline-assets",
      "mark-unread",
      "copy-thread-id",
    ]);

    const fullContext = buildCurrentThreadPaletteActions(
      baseInput({
        canFork: true,
        canOpenInNewWindow: true,
        canTurnIntoProject: true,
        branch: "feat/custom",
        hasWorkspacePath: true,
        autoSettleEnabled: false,
        supports: {
          settlement: true,
          autoSettleOptOut: true,
          snooze: true,
          pinning: true,
          titleRegeneration: true,
        },
      }),
    );
    expect(fullContext.map((item) => item.id)).toEqual([
      "settle",
      "thread-snooze",
      "thread-thinking",
      "thread-tool-calls",
      "thread-inline-assets",
      "thread-auto-settle",
      "fork",
      "rename",
      "open-in-new-window",
      "new-thread-on-branch",
      "turn-into-project",
      "pin",
      "mark-unread",
      "regenerate-title",
      "copy-path",
      "copy-branch",
      "copy-thread-id",
      "archive",
      "delete",
    ]);
  });
});
