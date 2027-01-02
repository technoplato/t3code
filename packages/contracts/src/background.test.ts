import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  CLIENT_VIEW_MAX_ITEMS,
  CLIENT_VIEW_MAX_SELECTION_LENGTH,
  ClientActivityReportInput,
  FOCUSED_THREAD_MAX_RECENT,
  FOCUSED_THREAD_SCHEMA_VERSION,
  FOCUSED_THREAD_STALE_AFTER_SECONDS,
  FocusedThreadSnapshot,
} from "./background.ts";

const decodeReport = Schema.decodeUnknownSync(ClientActivityReportInput);
const decodeFocusedSnapshot = Schema.decodeUnknownSync(FocusedThreadSnapshot);
const encodeFocusedSnapshotJson = Schema.encodeSync(Schema.fromJsonString(FocusedThreadSnapshot));
const decodeFocusedSnapshotJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(FocusedThreadSnapshot),
);

// The report as servers built before the view, and before the identity, decode it.
const { identity: _identity, ...viewOnlyFields } = ClientActivityReportInput.fields;
const { view: _view, ...olderFields } = viewOnlyFields;
const decodeViewOnlyReport = Schema.decodeUnknownSync(Schema.Struct(viewOnlyFields));
const decodeOlderReport = Schema.decodeUnknownSync(Schema.Struct(olderFields));

const report = {
  clientId: "client-1",
  clientKind: "web",
  visible: true,
  focused: true,
  recentlyInteracted: true,
  scopes: [{ type: "provider-status" }],
  observedAt: DateTime.makeUnsafe("2026-05-13T00:00:00.000Z"),
} as const;

const view = {
  windowId: "window-1",
  seq: 3,
  focused: true,
  lastGestureAtMs: 1_000,
  environmentId: "environment-1",
  threadId: "thread-1",
  items: [{ id: "message-1", kind: "assistant", from: 0.25, to: 0.75 }],
  selection: { itemId: "message-1", text: "selected" },
} as const;

const identity = {
  formFactor: "tablet",
  os: "iPadOS",
  deviceName: "Studio iPad",
  appName: "T3 Code",
  connection: "relay",
} as const;

describe("ClientActivityReportInput", () => {
  it("decodes with and without a view", () => {
    expect(decodeReport(report).view).toBeUndefined();
    expect(decodeReport({ ...report, view }).view).toEqual(view);
    const { items: _items, selection: _selection, ...metadata } = view;
    expect(decodeReport({ ...report, view: metadata }).view).toEqual(metadata);
    // A client built before the identity sends none; one built after may name values unknown here.
    expect(decodeReport({ ...report, view }).identity).toBeUndefined();
    expect(decodeReport({ ...report, view, identity }).identity).toEqual(identity);
    expect(
      decodeReport({ ...report, view, identity: { formFactor: "headset", connection: "mesh" } })
        .identity,
    ).toEqual({ formFactor: "headset", connection: "mesh" });
    expect(() =>
      decodeReport({ ...report, view, identity: { deviceName: "x".repeat(129) } }),
    ).toThrow();
  });

  it("is ignored by a server whose schema predates the view or the identity", () => {
    const decoded = decodeOlderReport({ ...report, view, identity });
    expect(decoded).not.toHaveProperty("view");
    expect(decoded).not.toHaveProperty("identity");
    expect(decoded.scopes).toEqual(report.scopes);
    const viewOnly = decodeViewOnlyReport({ ...report, view, identity });
    expect(viewOnly.view).toEqual(view);
    expect(viewOnly).not.toHaveProperty("identity");
    // The RPC layer decodes with the default; this is the behaviour it relies on.
    expect(() => decodeOlderReport({ ...report, view }, { onExcessProperty: "error" })).toThrow();
  });

  it("bounds what a view can carry", () => {
    const item = { id: "message-1", from: 0, to: 1 };
    const decodeView = (overrides: object) =>
      decodeReport({ ...report, view: { ...view, ...overrides } });
    expect(decodeView({ items: [item] }).view?.items).toEqual([item]);
    expect(() => decodeView({ items: [{ ...item, to: 1.5 }] })).toThrow();
    expect(() => decodeView({ items: [{ ...item, from: -0.1 }] })).toThrow();
    expect(() =>
      decodeView({ items: Array.from({ length: CLIENT_VIEW_MAX_ITEMS + 1 }, () => item) }),
    ).toThrow();
    expect(() =>
      decodeView({ selection: { text: "x".repeat(CLIENT_VIEW_MAX_SELECTION_LENGTH + 1) } }),
    ).toThrow();
    expect(() => decodeView({ windowId: " " })).toThrow();
    expect(() => decodeView({ seq: -1 })).toThrow();
    expect(decodeView({ visible: false }).view?.visible).toBe(false);
  });
});

describe("FocusedThreadSnapshot", () => {
  it("round-trips both active (with parentCaptain and recentFocused) and empty v1 snapshots", () => {
    const entry = {
      windowId: "window-1",
      focusedThreadId: "thread-worker",
      threadUri: "t3-thread://v2/env-1/thread-worker",
      projectId: "project-1",
      projectTitle: "t3code",
      title: "worker task",
      captain: false,
      captainKind: null,
      parentCaptainThreadId: "thread-captain",
      parentCaptainTitle: "captain t3",
      parentCaptainKind: "chief" as const,
      surface: "desktop" as const,
      appActive: false,
      visible: true,
      lastActiveAt: "2027-01-02T05:22:31.000Z",
      leaseExpiresAt: "2027-01-02T05:24:39.000Z",
      device: {
        clientId: "client-1",
        deviceName: "M5 Mac mini",
        formFactor: "desktop",
        os: "macOS",
      },
    };
    const active = decodeFocusedSnapshot({
      schemaVersion: FOCUSED_THREAD_SCHEMA_VERSION,
      updatedAt: "2027-01-02T05:22:39.047Z",
      staleAfterSeconds: FOCUSED_THREAD_STALE_AFTER_SECONDS,
      serverPid: 4242,
      environmentId: "env-1",
      focusedThreadId: entry.focusedThreadId,
      threadUri: entry.threadUri,
      projectId: entry.projectId,
      projectTitle: entry.projectTitle,
      title: entry.title,
      captain: entry.captain,
      captainKind: entry.captainKind,
      parentCaptainThreadId: entry.parentCaptainThreadId,
      parentCaptainTitle: entry.parentCaptainTitle,
      parentCaptainKind: entry.parentCaptainKind,
      surface: entry.surface,
      appActive: entry.appActive,
      visible: entry.visible,
      lastActiveAt: entry.lastActiveAt,
      leaseExpiresAt: entry.leaseExpiresAt,
      device: entry.device,
      recentFocused: [entry],
    });
    expect(decodeFocusedSnapshotJson(encodeFocusedSnapshotJson(active))).toEqual(active);
    const withListen = decodeFocusedSnapshot({
      ...active,
      tandemListen: {
        active: true,
        threadId: entry.focusedThreadId,
        startedAt: "2027-01-02T05:22:35.000Z",
      },
    });
    expect(decodeFocusedSnapshotJson(encodeFocusedSnapshotJson(withListen))).toEqual(withListen);

    const empty = decodeFocusedSnapshot({
      schemaVersion: FOCUSED_THREAD_SCHEMA_VERSION,
      updatedAt: "2027-01-02T05:22:39.047Z",
      staleAfterSeconds: FOCUSED_THREAD_STALE_AFTER_SECONDS,
      serverPid: 4242,
      environmentId: "env-1",
      focusedThreadId: null,
      threadUri: null,
      projectId: null,
      projectTitle: null,
      title: null,
      captain: false,
      captainKind: null,
      parentCaptainThreadId: null,
      parentCaptainTitle: null,
      parentCaptainKind: null,
      surface: null,
      appActive: false,
      visible: false,
      lastActiveAt: null,
      leaseExpiresAt: null,
      device: null,
      recentFocused: [],
    });
    expect(decodeFocusedSnapshotJson(encodeFocusedSnapshotJson(empty))).toEqual(empty);

    expect(() =>
      decodeFocusedSnapshot({
        ...active,
        recentFocused: Array.from({ length: FOCUSED_THREAD_MAX_RECENT + 1 }, () => entry),
      }),
    ).toThrow();
  });
});
