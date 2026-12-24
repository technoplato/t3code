import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts/ipc";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });

  it("includes Select when selectable and keeps it enabled without operate access", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      canSelect: true,
    });
    const selectItem = items.find((item) => item.id === "select");
    expect(selectItem).toBeDefined();
    expect(selectItem?.disabled).not.toBe(true);
  });

  it("includes Open in new window when supported and keeps it enabled without operate access", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      canOpenInNewWindow: true,
    });
    const openItem = items.find((item) => item.id === "open-in-new-window");
    expect(openItem).toBeDefined();
    expect(openItem?.disabled).not.toBe(true);
  });

  it("includes Thinking and Tool calls submenus with thread and global options even without operate access", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      thinkingMenu: {
        effective: "collapsed",
        global: "expanded",
        hasOverride: true,
      },
      toolCallsMenu: {
        effectiveExpanded: false,
        globalExpanded: true,
        hasOverride: true,
      },
    });
    const thinking = items.find((item) => item.id === "thinking");
    const toolCalls = items.find((item) => item.id === "tool-calls");
    expect(thinking?.disabled).not.toBe(true);
    expect(thinking?.children?.map((child) => child.id)).toEqual([
      "thinking:thread",
      "thinking:global",
    ]);
    expect(
      thinking?.children?.[0]?.children?.some((item) => item.id === "thinking:thread:reset"),
    ).toBe(true);
    expect(toolCalls?.disabled).not.toBe(true);
    expect(toolCalls?.children?.map((child) => child.id)).toEqual([
      "tool-calls:thread",
      "tool-calls:global",
    ]);
    expect(
      toolCalls?.children?.[0]?.children?.some((item) => item.id === "tool-calls:thread:reset"),
    ).toBe(true);
  });
});
