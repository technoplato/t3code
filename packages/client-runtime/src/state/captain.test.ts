import { describe, expect, it } from "vite-plus/test";

import { deriveCaptainMessageSeparators, type CaptainSeparatorRowInput } from "./captain.ts";

const T1 = "2027-01-02T01:00:00.000Z";
const T2 = "2027-01-02T01:05:00.000Z";
const T3 = "2027-01-02T01:10:00.000Z";
const T4 = "2027-01-02T01:15:00.000Z";

function webSent(id: string, createdAt: string): CaptainSeparatorRowInput {
  return { kind: "sent-message", id, createdAt };
}

function webUser(id: string, createdAt: string): CaptainSeparatorRowInput {
  return { kind: "message", id, createdAt };
}

function mobileSent(id: string, createdAt: string): CaptainSeparatorRowInput {
  return { type: "sent-message", id, createdAt };
}

function mobileUser(id: string, createdAt: string): CaptainSeparatorRowInput {
  return { type: "message", id, createdAt };
}

describe("deriveCaptainMessageSeparators", () => {
  it("leaves non-captain threads untouched even when consecutive sent-message rows exist", () => {
    const result = deriveCaptainMessageSeparators({
      isCaptain: false,
      rows: [webSent("m1", T1), webSent("m2", T2), webSent("m3", T3)],
      unreadWatermarkMs: Date.parse(T1),
    });

    expect(result.size).toBe(0);
  });

  it("marks consecutive captain messages with hairline separators when all are read or watermark is unset", () => {
    const rows = [webSent("m1", T1), webSent("m2", T2), webSent("m3", T3)];

    const withoutWatermark = deriveCaptainMessageSeparators({
      isCaptain: true,
      rows,
      unreadWatermarkMs: null,
    });
    expect([...withoutWatermark.entries()]).toEqual([
      ["m2", "consecutive"],
      ["m3", "consecutive"],
    ]);

    const allRead = deriveCaptainMessageSeparators({
      isCaptain: true,
      rows,
      unreadWatermarkMs: Date.parse(T3),
    });
    expect([...allRead.entries()]).toEqual([
      ["m2", "consecutive"],
      ["m3", "consecutive"],
    ]);
  });

  it("resets consecutive grouping when a user message or event interrupts the run", () => {
    const result = deriveCaptainMessageSeparators({
      isCaptain: true,
      rows: [
        mobileSent("m1", T1),
        mobileUser("u1", T2),
        mobileSent("m2", T3),
        mobileSent("m3", T4),
      ],
      unreadWatermarkMs: Date.parse(T4),
    });

    expect([...result.entries()]).toEqual([["m3", "consecutive"]]);

    const withNotice = deriveCaptainMessageSeparators({
      isCaptain: true,
      rows: [
        webSent("m1", T1),
        { kind: "event", id: "notice-1", createdAt: T2 },
        webSent("m2", T3),
      ],
      unreadWatermarkMs: null,
    });
    expect(withNotice.size).toBe(0);
  });

  it("marks the first unread consecutive captain message with an unread boundary and subsequent ones as consecutive", () => {
    const result = deriveCaptainMessageSeparators({
      isCaptain: true,
      rows: [webSent("m1", T1), webSent("m2", T2), webSent("m3", T3), webSent("m4", T4)],
      unreadWatermarkMs: Date.parse(T2),
    });

    expect([...result.entries()]).toEqual([
      ["m2", "consecutive"],
      ["m3", "unread"],
      ["m4", "consecutive"],
    ]);
  });

  it("places the unread boundary above the first unread captain message even after a read user message", () => {
    const result = deriveCaptainMessageSeparators({
      isCaptain: true,
      rows: [mobileUser("u1", T1), mobileSent("m1", T2), mobileSent("m2", T3)],
      unreadWatermarkMs: Date.parse(T1),
    });

    expect([...result.entries()]).toEqual([
      ["m1", "unread"],
      ["m2", "consecutive"],
    ]);
  });

  it("handles all-unread captain threads by placing one unread boundary before the first message and hairlines after", () => {
    const beforeAll = Date.parse("2027-01-02T00:30:00.000Z");
    const result = deriveCaptainMessageSeparators({
      isCaptain: true,
      rows: [mobileSent("m1", T1), mobileSent("m2", T2), mobileSent("m3", T3)],
      unreadWatermarkMs: beforeAll,
    });

    expect([...result.entries()]).toEqual([
      ["m1", "unread"],
      ["m2", "consecutive"],
      ["m3", "consecutive"],
    ]);
  });

  it("emits at most one unread boundary even if a user message appears between unread captain messages", () => {
    const result = deriveCaptainMessageSeparators({
      isCaptain: true,
      rows: [webSent("m1", T1), webSent("m2", T2), webUser("u2", T3), webSent("m3", T4)],
      unreadWatermarkMs: Date.parse(T1),
    });

    expect([...result.entries()]).toEqual([["m2", "unread"]]);
  });

  it("handles missing or invalid timestamps gracefully without throwing", () => {
    const result = deriveCaptainMessageSeparators({
      isCaptain: true,
      rows: [
        { kind: "sent-message", id: "m1", createdAt: "not-a-date" },
        { kind: "sent-message", id: "m2", createdAt: null },
      ],
      unreadWatermarkMs: Date.parse(T1),
    });

    expect([...result.entries()]).toEqual([["m2", "consecutive"]]);
  });
});
