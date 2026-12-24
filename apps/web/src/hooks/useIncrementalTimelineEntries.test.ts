import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import type { ChatMessage } from "../types";
import { sameTimelineEntriesInput } from "./useIncrementalTimelineEntries";

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: MessageId.make("msg-1"),
    role: "user",
    text: "hello",
    createdAt: "2026-12-11T17:50:45.000Z",
    updatedAt: "2026-12-11T17:50:45.000Z",
    streaming: false,
    runId: null,
    ...overrides,
  };
}

describe("sameTimelineEntriesInput", () => {
  it("treats freshly allocated filtered arrays and anchored messages with equal content as unchanged", () => {
    const turnItem = { sourceItemId: "item-1" } as unknown as OrchestrationV2ProjectedTurnItem;
    const optimistic = makeMessage({ id: MessageId.make("opt-1") });
    const left = {
      visibleTurnItems: [turnItem],
      optimisticMessages: [optimistic],
      anchoredMessages: [makeMessage({ id: MessageId.make("fb-1"), text: "/feedback" })],
      attachmentUrlById: new Map([["att-1", "blob:1"]]),
    };
    const right = {
      visibleTurnItems: [turnItem],
      optimisticMessages: [optimistic],
      anchoredMessages: [makeMessage({ id: MessageId.make("fb-1"), text: "/feedback" })],
      attachmentUrlById: new Map([["att-1", "blob:1"]]),
    };

    expect(sameTimelineEntriesInput(left, right)).toBe(true);
  });

  it("detects changes in turn items, anchored message text, or attachment URLs", () => {
    const itemA = { sourceItemId: "item-a" } as unknown as OrchestrationV2ProjectedTurnItem;
    const itemB = { sourceItemId: "item-b" } as unknown as OrchestrationV2ProjectedTurnItem;
    const base = {
      visibleTurnItems: [itemA],
      optimisticMessages: [],
      anchoredMessages: [makeMessage({ id: MessageId.make("fb-1"), text: "Sending..." })],
      attachmentUrlById: new Map([["att-1", "blob:1"]]),
    };

    expect(sameTimelineEntriesInput(base, { ...base, visibleTurnItems: [itemB] })).toBe(false);
    expect(
      sameTimelineEntriesInput(base, {
        ...base,
        anchoredMessages: [makeMessage({ id: MessageId.make("fb-1"), text: "Sent" })],
      }),
    ).toBe(false);
    expect(
      sameTimelineEntriesInput(base, {
        ...base,
        attachmentUrlById: new Map([["att-1", "blob:2"]]),
      }),
    ).toBe(false);
  });
});
