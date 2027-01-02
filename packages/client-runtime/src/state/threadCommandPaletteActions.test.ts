import { describe, expect, it } from "vite-plus/test";

import {
  buildCurrentThreadPaletteActions,
  buildReadAloudPaletteActions,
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

  it("includes an Open on… nested submenu with direct search phrases for paired devices", () => {
    const items = buildCurrentThreadPaletteActions(
      baseInput({
        remoteOpenDevices: [
          {
            id: "iphone",
            label: "iPhone",
            platform: "ios",
            connected: true,
            status: "connected",
            aliases: ["iphone", "phone"],
            isCurrent: false,
          },
          {
            id: "m5",
            label: "M5 Mac mini",
            platform: "macos",
            connected: true,
            status: "connected",
            aliases: ["m5", "mac mini"],
            isCurrent: true,
          },
          {
            id: "laptop",
            label: "MacBook Pro",
            platform: "macos",
            connected: false,
            status: "reachable",
            aliases: ["macbook", "laptop"],
            isCurrent: false,
          },
        ],
      }),
    );

    const submenu = items.find((item) => item.id === "thread-open-on-device");
    expect(submenu?.kind).toBe("submenu");
    if (!submenu || submenu.kind !== "submenu") return;
    expect(submenu.title).toBe("Open on…");
    expect(submenu.searchTerms).toContain("open in");
    const children = submenu.groups[0]?.items ?? [];
    expect(
      children.map((c) => ({
        id: c.id,
        title: c.title,
        nestedTitle: c.nestedTitle,
        detail: c.detail,
      })),
    ).toEqual([
      {
        id: "open-on-device:iphone",
        title: "iPhone",
        nestedTitle: "Open on iPhone",
        detail: "Connected",
      },
      {
        id: "open-on-device:m5",
        title: "M5 Mac mini",
        nestedTitle: "Open on M5 Mac mini",
        detail: "This device",
      },
      {
        id: "open-on-device:laptop",
        title: "MacBook Pro",
        nestedTitle: "Open on MacBook Pro",
        detail: "Installed · Ready",
      },
    ]);
    expect(children[0]?.nestedSearchTerms).toContain("Open in iPhone");
    expect(children[2]?.nestedSearchTerms).toContain("open in laptop");
  });

  it("includes Read Aloud quick toggle, read last reply, and stop actions across thread states", () => {
    const idle = buildReadAloudPaletteActions({
      enabled: true,
      isReading: false,
      hasAssistantReply: true,
    });
    expect(idle.map((item) => ({ id: item.id, icon: item.icon, detail: item.detail }))).toEqual([
      { id: "read-aloud:read-last", icon: "read-aloud", detail: undefined },
      { id: "read-aloud:toggle", icon: "read-aloud", detail: "On" },
    ]);

    const reading = buildReadAloudPaletteActions({
      enabled: true,
      isReading: true,
      hasAssistantReply: true,
    });
    expect(reading.map((item) => ({ id: item.id, icon: item.icon }))).toEqual([
      { id: "read-aloud:stop", icon: "read-aloud-stop" },
      { id: "read-aloud:toggle", icon: "read-aloud" },
    ]);

    const disabledGlobal = buildReadAloudPaletteActions({
      enabled: false,
      isReading: false,
      hasAssistantReply: false,
    });
    expect(
      disabledGlobal.map((item) => ({ id: item.id, icon: item.icon, detail: item.detail })),
    ).toEqual([{ id: "read-aloud:toggle", icon: "read-aloud-off", detail: "Off" }]);

    const inThread = buildCurrentThreadPaletteActions(
      baseInput({
        readAloud: { enabled: true, isReading: false, hasAssistantReply: true },
      }),
    );
    expect(inThread.map((item) => item.id)).toContain("read-aloud:toggle");
    expect(inThread.map((item) => item.id)).toContain("read-aloud:read-last");
  });
});
