import { RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { workGroupId } from "./MessagesTimeline.logic";
import {
  readDisclosureOverride,
  resetReasoningDisclosures,
  resetToolCallDisclosures,
  toolRowExpandsByDefault,
  writeDisclosureOverride,
} from "./TimelineWorkEntryRow.logic";

describe("toolRowExpandsByDefault", () => {
  const row = {
    expandToolCallsByDefault: true,
    canExpand: true,
    isSystemNotice: false,
    isNotification: false,
  };

  it("opens an expandable tool call only while the setting is on", () => {
    expect(toolRowExpandsByDefault(row)).toBe(true);
    expect(toolRowExpandsByDefault({ ...row, expandToolCallsByDefault: false })).toBe(false);
  });

  it("never opens a row with nothing to show, a notice, or a notification", () => {
    expect(toolRowExpandsByDefault({ ...row, canExpand: false })).toBe(false);
    expect(toolRowExpandsByDefault({ ...row, isSystemNotice: true })).toBe(false);
    expect(toolRowExpandsByDefault({ ...row, isNotification: true })).toBe(false);
  });
});

describe("disclosure overrides", () => {
  it("remembers a collapse, so a group the setting opens stays closed after it remounts", () => {
    const state = { expandedEntries: new Set<string>(), collapsedEntries: new Set<string>() };
    expect(readDisclosureOverride(state, "subagent-group:1")).toBeNull();

    writeDisclosureOverride(state, "subagent-group:1", false);
    expect(readDisclosureOverride(state, "subagent-group:1")).toBe(false);

    writeDisclosureOverride(state, "subagent-group:1", true);
    expect(readDisclosureOverride(state, "subagent-group:1")).toBe(true);
    expect(state.collapsedEntries.size).toBe(0);
  });
});

describe("resetReasoningDisclosures", () => {
  const runId = RunId.make("run-1");
  const workEntry = (
    id: string,
    itemType: "reasoning" | "command_execution",
    detail = "detail",
  ): Extract<TimelineEntry, { kind: "work" }> => ({
    id,
    kind: "work",
    createdAt: "2026-11-27T12:00:00.000Z",
    entry: {
      id,
      createdAt: "2026-11-27T12:00:00.000Z",
      label: itemType === "reasoning" ? "Thought" : "Ran command",
      tone: itemType === "reasoning" ? "thinking" : "tool",
      itemType,
      detail,
      runId,
    },
  });

  it("collapses pure-reasoning groups and nested reasoning inside open mixed groups while preserving tool disclosures", () => {
    const pureReasoning = workEntry("reason-pure", "reasoning", "Pure reasoning text");
    const mixedTool = workEntry("tool-1", "command_execution", "tool output");
    const mixedReasoning = workEntry("reason-mixed", "reasoning", "Mixed reasoning text");
    const viewState = {
      expandedEntries: new Set(["reason-pure", "reason-mixed", "tool-1"]),
      collapsedEntries: new Set<string>(),
    };

    const collapsed = resetReasoningDisclosures({
      timelineEntries: [
        pureReasoning,
        {
          id: "msg-1",
          kind: "message",
          createdAt: "2026-11-27T12:00:01.000Z",
          message: {
            id: "msg-1" as never,
            role: "assistant",
            text: "split",
            createdAt: "2026-11-27T12:00:01.000Z",
            updatedAt: "2026-11-27T12:00:01.000Z",
            streaming: false,
            runId,
          },
        },
        mixedTool,
        mixedReasoning,
      ],
      workGroupViewState: viewState,
      expandedWorkGroupIds: new Set([workGroupId("reason-pure"), workGroupId("tool-1")]),
      collapsedWorkGroupIds: new Set<string>(),
      expandedWorkEntryIds: new Set(["reason-pure", "reason-mixed", "tool-1"]),
      collapsedRunIds: new Set<RunId>(),
      expandThinkingByDefault: false,
    });

    expect(collapsed.expandedWorkGroupIds.has(workGroupId("reason-pure"))).toBe(false);
    expect(collapsed.expandedWorkGroupIds.has(workGroupId("tool-1"))).toBe(true);
    expect(collapsed.expandedWorkEntryIds.has("tool-1")).toBe(true);
    expect(collapsed.expandedWorkEntryIds.has("reason-pure")).toBe(false);
    expect(viewState.expandedEntries.has("tool-1")).toBe(true);
    expect(viewState.collapsedEntries.has("reason-mixed")).toBe(true);

    // Turning thinking expansion back on clears collapsed reasoning overrides and collapsed turns.
    const reopened = resetReasoningDisclosures({
      timelineEntries: [pureReasoning, mixedTool, mixedReasoning],
      workGroupViewState: viewState,
      expandedWorkGroupIds: collapsed.expandedWorkGroupIds,
      collapsedWorkGroupIds: new Set([workGroupId("tool-1")]),
      expandedWorkEntryIds: collapsed.expandedWorkEntryIds,
      collapsedRunIds: new Set([runId]),
      expandThinkingByDefault: true,
    });

    expect(viewState.collapsedEntries.has("reason-mixed")).toBe(false);
    expect(reopened.collapsedWorkGroupIds.has(workGroupId("tool-1"))).toBe(false);
    expect(reopened.collapsedRunIds.has(runId)).toBe(false);
  });

  it("resets tool call and subagent disclosures without touching pure-reasoning disclosures", () => {
    const pureReasoning = workEntry("reason-pure", "reasoning", "Pure reasoning text");
    const toolRow = workEntry("tool-1", "command_execution", "tool output");
    const viewState = {
      expandedEntries: new Set(["reason-pure", "tool-1", "subagent-group:1"]),
      collapsedEntries: new Set<string>(),
    };

    const collapsed = resetToolCallDisclosures({
      timelineEntries: [
        pureReasoning,
        {
          id: "msg-1",
          kind: "message",
          createdAt: "2026-11-27T12:00:01.000Z",
          message: {
            id: "msg-1" as never,
            role: "assistant",
            text: "split",
            createdAt: "2026-11-27T12:00:01.000Z",
            updatedAt: "2026-11-27T12:00:01.000Z",
            streaming: false,
            runId,
          },
        },
        toolRow,
      ],
      workGroupViewState: viewState,
      expandedWorkGroupIds: new Set([workGroupId("reason-pure"), workGroupId("tool-1")]),
      collapsedWorkGroupIds: new Set<string>(),
      expandedWorkEntryIds: new Set(["reason-pure", "tool-1"]),
      collapsedRunIds: new Set<RunId>(),
      expandToolCallsByDefault: false,
    });

    expect(collapsed.expandedWorkGroupIds.has(workGroupId("reason-pure"))).toBe(true);
    expect(collapsed.expandedWorkGroupIds.has(workGroupId("tool-1"))).toBe(false);
    expect(collapsed.expandedWorkEntryIds.has("reason-pure")).toBe(true);
    expect(collapsed.expandedWorkEntryIds.has("tool-1")).toBe(false);
    expect(viewState.expandedEntries.has("reason-pure")).toBe(true);
    expect(viewState.expandedEntries.has("tool-1")).toBe(false);
    expect(viewState.expandedEntries.has("subagent-group:1")).toBe(false);

    const reopened = resetToolCallDisclosures({
      timelineEntries: [pureReasoning, toolRow],
      workGroupViewState: {
        expandedEntries: new Set(["reason-pure"]),
        collapsedEntries: new Set(["tool-1", "subagent-group:1"]),
      },
      expandedWorkGroupIds: collapsed.expandedWorkGroupIds,
      collapsedWorkGroupIds: new Set([workGroupId("tool-1")]),
      expandedWorkEntryIds: collapsed.expandedWorkEntryIds,
      collapsedRunIds: new Set([runId]),
      expandToolCallsByDefault: true,
    });
    expect(reopened.collapsedWorkGroupIds.has(workGroupId("tool-1"))).toBe(false);
    expect(reopened.collapsedRunIds.has(runId)).toBe(false);
  });
});
