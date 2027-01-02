import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { AppQuickActionSlot } from "@t3tools/contracts/settings";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import {
  addAppQuickActionSlot,
  ANDROID_DEFAULT_QUICK_ACTION_ICON,
  buildCaptainQuickActions,
  BUILTIN_QUICK_ACTION_SF_SYMBOLS,
  CAPTAIN_FALLBACK_SF_SYMBOLS,
  captainQuickActionsEqual,
  captainThreadDeepLinkUrl,
  captainThreadHref,
  CHIEF_QUICK_ACTION_SF_SYMBOL,
  clampMobileQuickActionCount,
  createCaptainQuickActionsAtom,
  createCaptainQuickActionsReadyAtom,
  createConfiguredAppQuickActionsAtom,
  createConfiguredAppQuickActionsStateAtom,
  mapProjectIconToSfSymbol,
  moveAppQuickActionSlot,
  removeAppQuickActionSlot,
  resolveEditableQuickActions,
  resolveMobileQuickActionEntries,
  resolveSyncedAppQuickActions,
  sanitizeQuickActionText,
  type CaptainQuickActionInput,
} from "./captainQuickActions.ts";
import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "./connection/model.ts";
import type { ListedCaptain } from "./state/captain.ts";
import type { EnvironmentCatalogState } from "./state/connections.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./state/environmentShells.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import { makeThreadOpenLedger } from "./state/threadSearch.ts";

const ENV_MAIN = EnvironmentId.make("a0dbf765-2746-4963-b6a6-1b6d112c00ed");
const ENV_REMOTE = EnvironmentId.make("env-remote");

function makeCaptain(
  overrides: Omit<Partial<CaptainQuickActionInput>, "id"> & {
    readonly id: string;
    readonly title: string;
  },
): CaptainQuickActionInput {
  return {
    environmentId: ENV_MAIN,
    ...overrides,
    id: ThreadId.make(overrides.id),
  };
}

describe("captainQuickActions", () => {
  it("returns an empty array for zero captains or maxCount 0", () => {
    expect(buildCaptainQuickActions([])).toEqual([]);
    expect(
      buildCaptainQuickActions([makeCaptain({ id: "thread-1", title: "captain alpha" })], {
        maxCount: 0,
      }),
    ).toEqual([]);
  });

  it("ranks Chief first, then active before settled, then recency, then title", () => {
    const actions = buildCaptainQuickActions([
      makeCaptain({
        id: "thread-delta",
        title: "captain delta",
        threadSearch: { activityAt: 1_000, opens: null },
      }),
      makeCaptain({
        id: "thread-settled",
        title: "captain settled",
        threadSearch: { activityAt: 9_000, opens: null, settled: true },
      }),
      makeCaptain({
        id: "thread-gamma",
        title: "captain gamma",
        threadSearch: { activityAt: 5_000, opens: null },
      }),
      makeCaptain({
        id: "thread-alpha",
        title: "captain alpha",
        threadSearch: { activityAt: 8_000, opens: null },
      }),
      makeCaptain({
        id: "thread-chief",
        title: "captain of captains",
        captainKind: "chief",
        threadSearch: { activityAt: 500, opens: null },
      }),
      makeCaptain({
        id: "thread-beta",
        title: "captain beta",
        threadSearch: { activityAt: 5_000, opens: null },
      }),
    ]);

    expect(actions.map((action) => [action.threadId, action.captainKind])).toEqual([
      ["thread-chief", "chief"],
      ["thread-alpha", "project"],
      ["thread-beta", "project"],
      ["thread-gamma", "project"],
      ["thread-delta", "project"],
      ["thread-settled", "project"],
    ]);
  });

  it("handles 1-3 captains and caps 5+ captains only when maxCount is given", () => {
    const fiveCaptains = [
      makeCaptain({
        id: "thread-chief",
        title: "captain of captains",
        captainKind: "chief",
        threadSearch: { activityAt: 100, opens: null },
      }),
      makeCaptain({
        id: "thread-alpha",
        title: "captain alpha",
        threadSearch: { activityAt: 500, opens: null },
      }),
      makeCaptain({
        id: "thread-beta",
        title: "captain beta",
        threadSearch: { activityAt: 400, opens: null },
      }),
      makeCaptain({
        id: "thread-gamma",
        title: "captain gamma",
        threadSearch: { activityAt: 300, opens: null },
      }),
      makeCaptain({
        id: "thread-delta",
        title: "captain delta",
        threadSearch: { activityAt: 200, opens: null },
      }),
    ];

    expect(buildCaptainQuickActions(fiveCaptains.slice(0, 1)).map((a) => a.title)).toEqual([
      "captain of captains",
    ]);
    expect(buildCaptainQuickActions(fiveCaptains.slice(0, 3)).map((a) => a.title)).toEqual([
      "captain of captains",
      "captain alpha",
      "captain beta",
    ]);
    // Unbounded (desktop macOS Dock / Windows Jump List): ALL 5 captains kept.
    expect(buildCaptainQuickActions(fiveCaptains).map((a) => a.title)).toEqual([
      "captain of captains",
      "captain alpha",
      "captain beta",
      "captain gamma",
      "captain delta",
    ]);
    expect(buildCaptainQuickActions(fiveCaptains, { maxCount: 4 }).map((a) => a.title)).toEqual([
      "captain of captains",
      "captain alpha",
      "captain beta",
      "captain gamma",
    ]);
  });

  it("maps Lucide projectIcon presets and common emojis cleanly to verified iOS 16+ SF Symbols", () => {
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "terminal", color: "blue" })).toBe(
      "terminal",
    );
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "smartphone", color: "teal" })).toBe(
      "iphone",
    );
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "music", color: "purple" })).toBe(
      "headphones",
    );
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "file-text", color: "gray" })).toBe(
      "doc.text",
    );
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "folder-code", color: "amber" })).toBe(
      "folder",
    );
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "brain", color: "pink" })).toBe(
      "brain",
    );
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "zap", color: "yellow" })).toBe(
      "bolt.circle",
    );
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "database", color: "cyan" })).toBe(
      "internaldrive",
    );
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "wrench", color: "orange" })).toBe(
      "wrench.and.screwdriver",
    );
    expect(mapProjectIconToSfSymbol({ kind: "lucide", name: "flask-conical", color: "lime" })).toBe(
      "testtube.2",
    );
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "🎙️" })).toBe("mic");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "🎤" })).toBe("mic");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "🗄️" })).toBe("folder");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "🗂️" })).toBe("folder");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "📁" })).toBe("folder");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "📱" })).toBe("iphone");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "💻" })).toBe("laptopcomputer");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "🤖" })).toBe("cpu");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "🧠" })).toBe("brain");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "📚" })).toBe("books.vertical");
    expect(mapProjectIconToSfSymbol({ kind: "emoji", emoji: "🚀" })).toBe("paperplane");
    expect(
      mapProjectIconToSfSymbol({ kind: "monogram", text: "AB", color: "blue" }),
    ).toBeUndefined();
    expect(mapProjectIconToSfSymbol(null)).toBeUndefined();
  });

  it("assigns distinct SF Symbols across 12+ captains with collision avoidance and reserved utility symbols", () => {
    const inputs: CaptainQuickActionInput[] = [
      makeCaptain({
        id: "thread-chief",
        title: "captain of captains",
        captainKind: "chief",
        threadSearch: { activityAt: 100, opens: null },
      }),
      // Two captains with the SAME projectIcon must resolve to different SF Symbols.
      makeCaptain({
        id: "thread-folder-1",
        title: "captain docs",
        projectId: ProjectId.make("proj-docs"),
        projectIcon: { kind: "lucide", name: "folder-code", color: "blue" },
        threadSearch: { activityAt: 900, opens: null },
      }),
      makeCaptain({
        id: "thread-folder-2",
        title: "captain notes",
        projectId: ProjectId.make("proj-notes"),
        projectIcon: { kind: "emoji", emoji: "🗂️" },
        threadSearch: { activityAt: 800, opens: null },
      }),
      // A captain whose icon matches a reserved symbol (e.g. square.and.pencil / chart.bar.xaxis) avoids it.
      ...Array.from({ length: 12 }, (_, index) =>
        makeCaptain({
          id: `thread-auto-${index}`,
          title: `captain auto ${index}`,
          projectId: ProjectId.make(`proj-auto-${index}`),
          threadSearch: { activityAt: 700 - index, opens: null },
        }),
      ),
    ];

    const reserved = [
      BUILTIN_QUICK_ACTION_SF_SYMBOLS["new-task"],
      BUILTIN_QUICK_ACTION_SF_SYMBOLS.usage,
      BUILTIN_QUICK_ACTION_SF_SYMBOLS.recents,
      BUILTIN_QUICK_ACTION_SF_SYMBOLS["unread-notifications"],
    ];
    const actions = buildCaptainQuickActions(inputs, { reservedSymbols: reserved });

    expect(actions[0]?.sfSymbol).toBe(CHIEF_QUICK_ACTION_SF_SYMBOL);
    expect(actions[1]?.sfSymbol).toBe("folder");
    expect(actions[2]?.sfSymbol).not.toBe("folder");
    expect(CAPTAIN_FALLBACK_SF_SYMBOLS).toContain(actions[2]?.sfSymbol);

    const symbols = actions.map((action) => action.sfSymbol);
    expect(new Set(symbols).size).toBe(symbols.length);
    for (const utilitySymbol of reserved) {
      expect(symbols).not.toContain(utilitySymbol);
    }
  });

  it("preserves Show quota on mobile by default even with 4-7+ captains and keeps 0 duplicates", () => {
    const sevenCaptains = buildCaptainQuickActions([
      makeCaptain({
        id: "thread-chief",
        title: "captain of captains",
        captainKind: "chief",
        threadSearch: { activityAt: 100, opens: null },
      }),
      makeCaptain({
        id: "thread-1",
        title: "captain one",
        projectId: ProjectId.make("proj-1"),
        projectIcon: { kind: "lucide", name: "terminal", color: "blue" },
        threadSearch: { activityAt: 700, opens: null },
      }),
      makeCaptain({
        id: "thread-2",
        title: "captain two",
        projectId: ProjectId.make("proj-2"),
        projectIcon: { kind: "lucide", name: "smartphone", color: "teal" },
        threadSearch: { activityAt: 600, opens: null },
      }),
      makeCaptain({
        id: "thread-3",
        title: "captain three",
        projectId: ProjectId.make("proj-3"),
        projectIcon: { kind: "emoji", emoji: "🎙️" },
        threadSearch: { activityAt: 500, opens: null },
      }),
      makeCaptain({
        id: "thread-4",
        title: "captain four",
        projectId: ProjectId.make("proj-4"),
        projectIcon: { kind: "emoji", emoji: "🗄️" },
        threadSearch: { activityAt: 400, opens: null },
      }),
      makeCaptain({
        id: "thread-5",
        title: "captain five",
        projectId: ProjectId.make("proj-5"),
        threadSearch: { activityAt: 300, opens: null },
      }),
      makeCaptain({
        id: "thread-6",
        title: "captain six",
        projectId: ProjectId.make("proj-6"),
        threadSearch: { activityAt: 200, opens: null },
      }),
    ]);

    // 0 captains: exact original 4-item utility order.
    expect(
      resolveMobileQuickActionEntries({ captains: [] }).map((e) =>
        e.kind === "builtin" ? e.id : e.captain.threadId,
      ),
    ).toEqual(["new-task", "usage", "recents", "unread-notifications"]);

    // 1 captain: C0 closest to icon, middle utility slots, Show quota reserved at outer index 3.
    expect(
      resolveMobileQuickActionEntries({ captains: sevenCaptains.slice(0, 1) }).map((e) =>
        e.kind === "builtin" ? e.id : e.captain.threadId,
      ),
    ).toEqual(["thread-chief", "new-task", "recents", "usage"]);

    // 2 captains: C0, C1 closest to icon, New chat, Show quota at outer index 3.
    expect(
      resolveMobileQuickActionEntries({ captains: sevenCaptains.slice(0, 2) }).map((e) =>
        e.kind === "builtin" ? e.id : e.captain.threadId,
      ),
    ).toEqual(["thread-chief", "thread-1", "new-task", "usage"]);

    // 7 captains: top 3 captains closest to icon + Show quota preserved at outer index 3.
    const defaultWithSeven = resolveMobileQuickActionEntries({ captains: sevenCaptains });
    expect(defaultWithSeven.map((e) => (e.kind === "builtin" ? e.id : e.captain.threadId))).toEqual(
      ["thread-chief", "thread-1", "thread-2", "usage"],
    );
    const defaultSymbols = defaultWithSeven.map((e) =>
      e.kind === "builtin" ? e.sfSymbol : e.captain.sfSymbol,
    );
    expect(defaultSymbols).toEqual(["crown", "terminal", "iphone", "chart.bar.xaxis"]);
    expect(new Set(defaultSymbols).size).toBe(4);

    // limit = 2 reserves Show quota at outer index 1.
    expect(
      resolveMobileQuickActionEntries({ captains: sevenCaptains, maxCount: 2 }).map((e) =>
        e.kind === "builtin" ? e.id : e.captain.threadId,
      ),
    ).toEqual(["thread-chief", "usage"]);

    // limit = 1 keeps only top captain (limit < 2 cannot reserve a second slot).
    expect(
      resolveMobileQuickActionEntries({ captains: sevenCaptains, maxCount: 1 }).map((e) =>
        e.kind === "builtin" ? e.id : e.captain.threadId,
      ),
    ).toEqual(["thread-chief"]);
  });

  it("honors custom appQuickActions slots (including excluding Chief or picking 4 captains) and backfills stale threadIds", () => {
    const captains = buildCaptainQuickActions([
      makeCaptain({
        id: "thread-chief",
        title: "captain of captains",
        captainKind: "chief",
        threadSearch: { activityAt: 100, opens: null },
      }),
      makeCaptain({
        id: "thread-1",
        title: "captain one",
        projectId: ProjectId.make("proj-1"),
        projectIcon: { kind: "lucide", name: "terminal", color: "blue" },
        threadSearch: { activityAt: 700, opens: null },
      }),
      makeCaptain({
        id: "thread-2",
        title: "captain two",
        projectId: ProjectId.make("proj-2"),
        projectIcon: { kind: "lucide", name: "smartphone", color: "teal" },
        threadSearch: { activityAt: 600, opens: null },
      }),
      makeCaptain({
        id: "thread-3",
        title: "captain three",
        projectId: ProjectId.make("proj-3"),
        projectIcon: { kind: "emoji", emoji: "🎙️" },
        threadSearch: { activityAt: 500, opens: null },
      }),
      makeCaptain({
        id: "thread-4",
        title: "captain four",
        projectId: ProjectId.make("proj-4"),
        projectIcon: { kind: "emoji", emoji: "🗄️" },
        threadSearch: { activityAt: 400, opens: null },
      }),
    ]);

    // Exact 4 project captains without Chief and without Quota.
    const fourCaptainsSlots: ReadonlyArray<AppQuickActionSlot> = [
      { kind: "captain", threadId: ThreadId.make("thread-1"), environmentId: ENV_MAIN },
      { kind: "captain", threadId: ThreadId.make("thread-2") },
      { kind: "captain", threadId: ThreadId.make("thread-3"), environmentId: ENV_MAIN },
      { kind: "captain", threadId: ThreadId.make("thread-4"), environmentId: ENV_MAIN },
    ];
    const resolvedFourCaptains = resolveMobileQuickActionEntries({
      captains,
      configuredSlots: fourCaptainsSlots,
    });
    expect(
      resolvedFourCaptains.map((e) => (e.kind === "builtin" ? e.id : e.captain.threadId)),
    ).toEqual(["thread-1", "thread-2", "thread-3", "thread-4"]);
    expect(
      resolvedFourCaptains.map((e) => (e.kind === "builtin" ? e.sfSymbol : e.captain.sfSymbol)),
    ).toEqual(["terminal", "iphone", "mic", "folder"]);

    // 3 project captains + Show quota without Chief.
    const threePlusQuota = resolveMobileQuickActionEntries({
      captains,
      configuredSlots: [
        { kind: "captain", threadId: ThreadId.make("thread-1") },
        { kind: "captain", threadId: ThreadId.make("thread-3") },
        { kind: "captain", threadId: ThreadId.make("thread-4") },
        { kind: "builtin", id: "usage" },
      ],
    });
    expect(threePlusQuota.map((e) => (e.kind === "builtin" ? e.id : e.captain.threadId))).toEqual([
      "thread-1",
      "thread-3",
      "thread-4",
      "usage",
    ]);

    // Removing Chief or Show quota yields a 3-item menu without backfilling the removed item back in.
    const removedChief = resolveMobileQuickActionEntries({
      captains,
      configuredSlots: [
        { kind: "captain", threadId: ThreadId.make("thread-1") },
        { kind: "captain", threadId: ThreadId.make("thread-2") },
        { kind: "builtin", id: "usage" },
      ],
    });
    expect(removedChief.map((e) => (e.kind === "builtin" ? e.id : e.captain.threadId))).toEqual([
      "thread-1",
      "thread-2",
      "usage",
    ]);

    const removedQuota = resolveMobileQuickActionEntries({
      captains,
      configuredSlots: [
        { kind: "captain", threadId: ThreadId.make("thread-chief") },
        { kind: "captain", threadId: ThreadId.make("thread-1") },
        { kind: "captain", threadId: ThreadId.make("thread-2") },
      ],
    });
    expect(removedQuota.map((e) => (e.kind === "builtin" ? e.id : e.captain.threadId))).toEqual([
      "thread-chief",
      "thread-1",
      "thread-2",
    ]);

    // Stale/deleted threadId backfills ONLY the missing unique slot without padding beyond configured count.
    const withStale = resolveMobileQuickActionEntries({
      captains,
      configuredSlots: [
        { kind: "captain", threadId: ThreadId.make("thread-4") },
        { kind: "captain", threadId: ThreadId.make("thread-deleted") },
        { kind: "captain", threadId: ThreadId.make("thread-4") },
        { kind: "builtin", id: "usage" },
      ],
    });
    expect(withStale.map((e) => (e.kind === "builtin" ? e.id : e.captain.threadId))).toEqual([
      "thread-4",
      "usage",
      "thread-chief",
    ]);

    // Four configured slots with one stale captain backfills back to 4 without duplicates.
    const fourWithOneStale = resolveMobileQuickActionEntries({
      captains,
      configuredSlots: [
        { kind: "captain", threadId: ThreadId.make("thread-4") },
        { kind: "captain", threadId: ThreadId.make("thread-deleted") },
        { kind: "captain", threadId: ThreadId.make("thread-2") },
        { kind: "builtin", id: "usage" },
      ],
    });
    expect(fourWithOneStale.map((e) => (e.kind === "builtin" ? e.id : e.captain.threadId))).toEqual(
      ["thread-4", "thread-2", "usage", "thread-chief"],
    );

    // All-stale configured list backfills up to its unique configured slot count.
    const oneStale = resolveMobileQuickActionEntries({
      captains,
      configuredSlots: [{ kind: "captain", threadId: ThreadId.make("thread-gone") }],
    });
    expect(oneStale.map((e) => (e.kind === "builtin" ? e.id : e.captain.threadId))).toEqual([
      "thread-chief",
    ]);

    const fourStale = resolveMobileQuickActionEntries({
      captains,
      configuredSlots: [
        { kind: "captain", threadId: ThreadId.make("thread-gone-1") },
        { kind: "captain", threadId: ThreadId.make("thread-gone-2") },
        { kind: "captain", threadId: ThreadId.make("thread-gone-3") },
        { kind: "captain", threadId: ThreadId.make("thread-gone-4") },
      ],
    });
    expect(fourStale.map((e) => (e.kind === "builtin" ? e.id : e.captain.threadId))).toEqual([
      "thread-chief",
      "thread-1",
      "thread-2",
      "usage",
    ]);

    // Desktop ordering prioritizes pinned captains first while keeping ALL captains.
    const desktopOrdered = buildCaptainQuickActions(
      [
        makeCaptain({
          id: "thread-chief",
          title: "captain of captains",
          captainKind: "chief",
          threadSearch: { activityAt: 100, opens: null },
        }),
        makeCaptain({
          id: "thread-1",
          title: "captain one",
          threadSearch: { activityAt: 500, opens: null },
        }),
        makeCaptain({
          id: "thread-2",
          title: "captain two",
          threadSearch: { activityAt: 400, opens: null },
        }),
        makeCaptain({
          id: "thread-3",
          title: "captain three",
          threadSearch: { activityAt: 300, opens: null },
        }),
      ],
      { configuredSlots: fourCaptainsSlots },
    );
    expect(desktopOrdered.map((a) => a.threadId)).toEqual([
      "thread-1",
      "thread-2",
      "thread-3",
      "thread-chief",
    ]);
  });

  it("supports editing quick action slots via shared add/remove/move helpers", () => {
    const captains = buildCaptainQuickActions([
      makeCaptain({
        id: "thread-chief",
        title: "captain of captains",
        captainKind: "chief",
        threadSearch: { activityAt: 100, opens: null },
      }),
      makeCaptain({
        id: "thread-1",
        title: "captain one",
        threadSearch: { activityAt: 500, opens: null },
      }),
      makeCaptain({
        id: "thread-2",
        title: "captain two",
        threadSearch: { activityAt: 400, opens: null },
      }),
      makeCaptain({
        id: "thread-3",
        title: "captain three",
        threadSearch: { activityAt: 300, opens: null },
      }),
    ]);

    const initial = resolveEditableQuickActions({ captains, configuredSlots: [] });
    expect(initial.isCustom).toBe(false);
    expect(
      initial.activeEntries.map((e) =>
        e.kind === "builtin"
          ? e.id
          : e.kind === "unresolved-captain"
            ? e.threadId
            : e.captain.threadId,
      ),
    ).toEqual(["thread-chief", "thread-1", "thread-2", "usage"]);

    // Removing Chief from default seeds custom list without Chief.
    const withoutChief = removeAppQuickActionSlot([], captains, 0);
    expect(withoutChief.map((s) => (s.kind === "builtin" ? s.id : s.threadId))).toEqual([
      "thread-1",
      "thread-2",
      "usage",
    ]);

    // Removing down to 1 item stops at 1 (users reset to automatic to return to []).
    const singleItem: ReadonlyArray<AppQuickActionSlot> = [{ kind: "builtin", id: "usage" }];
    expect(removeAppQuickActionSlot(singleItem, captains, 0)).toEqual(singleItem);

    // Adding thread-3 and moving it before usage yields [thread-1, thread-2, thread-3, usage].
    const withThird = addAppQuickActionSlot(withoutChief, captains, {
      kind: "captain",
      captain: captains[3]!,
    });
    const reordered = moveAppQuickActionSlot(withThird, captains, 3, -1);
    expect(reordered.map((s) => (s.kind === "builtin" ? s.id : s.threadId))).toEqual([
      "thread-1",
      "thread-2",
      "thread-3",
      "usage",
    ]);

    // Unresolved/offline captain pins are preserved intact when reordering, adding, or removing other items.
    const offlinePin: AppQuickActionSlot = {
      kind: "captain",
      threadId: ThreadId.make("thread-offline"),
      environmentId: ENV_REMOTE,
    };
    const mixedConfigured: ReadonlyArray<AppQuickActionSlot> = [
      offlinePin,
      { kind: "captain", threadId: ThreadId.make("thread-1"), environmentId: ENV_MAIN },
      { kind: "builtin", id: "usage" },
    ];
    const editableWithOffline = resolveEditableQuickActions({
      captains,
      configuredSlots: mixedConfigured,
    });
    expect(editableWithOffline.activeEntries.map((e) => e.kind)).toEqual([
      "unresolved-captain",
      "captain",
      "builtin",
    ]);
    // Moving index 1 (thread-1) down keeps index 0 (offlinePin) untouched.
    const movedWithOffline = moveAppQuickActionSlot(mixedConfigured, captains, 1, 1);
    expect(movedWithOffline).toEqual([
      offlinePin,
      { kind: "builtin", id: "usage" },
      { kind: "captain", threadId: ThreadId.make("thread-1"), environmentId: ENV_MAIN },
    ]);
    // Removing index 2 (usage) preserves offlinePin.
    const removedOther = removeAppQuickActionSlot(mixedConfigured, captains, 2);
    expect(removedOther).toEqual([
      offlinePin,
      { kind: "captain", threadId: ThreadId.make("thread-1"), environmentId: ENV_MAIN },
    ]);
    // Explicitly removing index 0 removes offlinePin itself.
    const removedOffline = removeAppQuickActionSlot(mixedConfigured, captains, 0);
    expect(removedOffline).toEqual([
      { kind: "captain", threadId: ThreadId.make("thread-1"), environmentId: ENV_MAIN },
      { kind: "builtin", id: "usage" },
    ]);
  });

  it("picks newest appQuickActionsUpdatedAt across environments so sleeping machines cannot override edits or Reset", () => {
    const registry = AtomRegistry.make();
    const ENV_SLEEPING_LAPTOP = EnvironmentId.make("env-sleeping-laptop");
    const ENV_BIG_MAC = EnvironmentId.make("env-big-mac");

    const oldPins: ReadonlyArray<AppQuickActionSlot> = [
      { kind: "captain", threadId: ThreadId.make("thread-old"), environmentId: ENV_BIG_MAC },
      { kind: "builtin", id: "usage" },
    ];
    const newPins: ReadonlyArray<AppQuickActionSlot> = [
      { kind: "captain", threadId: ThreadId.make("thread-new-1"), environmentId: ENV_BIG_MAC },
      { kind: "captain", threadId: ThreadId.make("thread-new-2"), environmentId: ENV_BIG_MAC },
    ];

    const catalogAtom = Atom.make<EnvironmentCatalogState>({
      isReady: true,
      // Sleeping laptop is listed FIRST in catalog order.
      entries: new Map([
        [ENV_SLEEPING_LAPTOP, { enabled: true } as never],
        [ENV_BIG_MAC, { enabled: true } as never],
      ]),
    });
    const laptopConfigAtom = Atom.make<ServerConfig | null>({
      settings: { appQuickActions: oldPins, appQuickActionsUpdatedAt: 1_000 },
    } as unknown as ServerConfig);
    const bigMacConfigAtom = Atom.make<ServerConfig | null>({
      settings: { appQuickActions: newPins, appQuickActionsUpdatedAt: 2_000 },
    } as unknown as ServerConfig);

    const serverConfigValueAtom = (envId: EnvironmentId) =>
      envId === ENV_SLEEPING_LAPTOP ? laptopConfigAtom : bigMacConfigAtom;

    const configuredAtom = createConfiguredAppQuickActionsAtom({
      catalogValueAtom: catalogAtom,
      serverConfigValueAtom,
    });
    const configuredStateAtom = createConfiguredAppQuickActionsStateAtom({
      catalogValueAtom: catalogAtom,
      serverConfigValueAtom,
    });

    // Big Mac's newer edit (2_000) beats sleeping laptop's older pins (1_000) despite catalog order.
    expect(registry.get(configuredAtom)).toEqual(newPins);
    expect(registry.get(configuredStateAtom)).toEqual({ slots: newPins, updatedAt: 2_000 });

    // Big Mac's newer Reset ([], 3_000) also beats sleeping laptop's old pins (1_000)!
    registry.set(bigMacConfigAtom, {
      settings: { appQuickActions: [], appQuickActionsUpdatedAt: 3_000 },
    } as unknown as ServerConfig);
    expect(registry.get(configuredAtom)).toEqual([]);
    expect(registry.get(configuredStateAtom)).toEqual({ slots: [], updatedAt: 3_000 });

    // Legacy unstamped (updatedAt: 0) non-empty pins still win over untouched defaults (updatedAt: 0, []),
    // but lose as soon as any machine saves or resets with updatedAt > 0.
    expect(
      resolveSyncedAppQuickActions([
        { slots: [], updatedAt: 0 },
        { slots: oldPins, updatedAt: 0 },
      ]),
    ).toEqual({ slots: oldPins, updatedAt: 0 });
    expect(
      resolveSyncedAppQuickActions([
        { slots: oldPins, updatedAt: 0 },
        { slots: [], updatedAt: 1 },
      ]),
    ).toEqual({ slots: [], updatedAt: 1 });

    registry.dispose();
  });

  it("encodes mcp:launch:* colons in href and produces round-trippable deepLinkUrl without double-encoding", () => {
    const mcpId = ThreadId.make("mcp:launch:deadbeef1234");
    const [action] = buildCaptainQuickActions([
      makeCaptain({
        id: mcpId,
        title: "captain alpha",
        subtitle: "workspace-a",
        projectIcon: { kind: "lucide", name: "terminal", color: "blue" },
      }),
    ]);

    expect(action).toEqual({
      id: `thread:/threads/${ENV_MAIN}/mcp%3Alaunch%3Adeadbeef1234`,
      environmentId: ENV_MAIN,
      threadId: mcpId,
      title: "captain alpha",
      subtitle: "workspace-a",
      captainKind: "project",
      href: `/threads/${ENV_MAIN}/mcp%3Alaunch%3Adeadbeef1234`,
      deepLinkUrl: `t3-thread://v2/${ENV_MAIN}/mcp:launch:deadbeef1234`,
      sfSymbol: "terminal",
      androidIcon: ANDROID_DEFAULT_QUICK_ACTION_ICON,
    });

    // DesktopWebLinks + DesktopClerk route deepLinkUrl through promptLinkAppPath.
    expect(promptLinkAppPath(action!.deepLinkUrl)).toBe(`/${ENV_MAIN}/mcp%3Alaunch%3Adeadbeef1234`);
  });

  it("falls back to hostedThreadLink for IDs containing characters unsafe for v2 links including single quotes", () => {
    const envWithSlash = EnvironmentId.make("env/with space");
    const threadWithQuery = ThreadId.make("thread?foo#bar");
    const href = captainThreadHref(envWithSlash, threadWithQuery);
    const deepLinkUrl = captainThreadDeepLinkUrl(envWithSlash, threadWithQuery);

    expect(href).toBe("/threads/env%2Fwith%20space/thread%3Ffoo%23bar");
    expect(deepLinkUrl).toBe("https://app.t3.codes/threads/env%2Fwith%20space/thread%3Ffoo%23bar");
    expect(promptLinkAppPath(deepLinkUrl)).toBe("/env%2Fwith%20space/thread%3Ffoo%23bar");

    const threadWithQuote = ThreadId.make("captain's-thread");
    const quoteDeepLink = captainThreadDeepLinkUrl(ENV_MAIN, threadWithQuote);
    expect(quoteDeepLink).toBe(`https://app.t3.codes/threads/${ENV_MAIN}/captain%27s-thread`);
    expect(quoteDeepLink).not.toContain("'");
    expect(promptLinkAppPath(quoteDeepLink)).toBe(`/${ENV_MAIN}/captain%27s-thread`);
  });

  it("collapses whitespace/newlines and truncates >256-char titles and subtitles without splitting surrogates", () => {
    const longTitle = `  first line\r\n\tsecond   line ${"a".repeat(260)}😀`;
    const longSubtitle = `proj\n${"b".repeat(300)}`;
    const actions = buildCaptainQuickActions([
      makeCaptain({ id: "thread-long", title: longTitle, subtitle: longSubtitle }),
      makeCaptain({ id: "thread-normal", title: "captain alpha", subtitle: "workspace-a" }),
    ]);

    const longAction = actions.find((a) => a.threadId === "thread-long")!;
    expect(longAction.title.length).toBeLessThanOrEqual(256);
    expect(longAction.title).not.toMatch(/[\r\n\t]/);
    expect(longAction.title.startsWith("first line second line ")).toBe(true);
    expect(longAction.subtitle!.length).toBeLessThanOrEqual(256);
    expect(longAction.subtitle).not.toMatch(/[\r\n]/);

    // Surrogate boundary check: 255 ASCII chars + 2-code-unit emoji must drop the lone high surrogate.
    const emojiBoundary = sanitizeQuickActionText(`${"x".repeat(255)}😀`, 256);
    expect(emojiBoundary).toBe("x".repeat(255));
  });

  it("deduplicates repeated captains, normalizes blank titles, and preserves empty fallbackTitle for UI localization", () => {
    const actions = buildCaptainQuickActions(
      [
        makeCaptain({ id: "thread-1", title: "   ", subtitle: "   " }),
        makeCaptain({ id: "thread-1", title: "duplicate", subtitle: "ignored" }),
      ],
      { fallbackTitle: "Captain" },
    );

    expect(actions).toHaveLength(1);
    expect(actions[0]?.title).toBe("Captain");
    expect(actions[0]?.subtitle).toBeUndefined();

    const localizedReady = buildCaptainQuickActions(
      [makeCaptain({ id: "thread-2", title: "  " })],
      {
        fallbackTitle: "",
      },
    );
    expect(localizedReady[0]?.title).toBe("");
  });

  it("clamps mobile quick action count safely to 0..4", () => {
    expect(clampMobileQuickActionCount(undefined)).toBe(4);
    expect(clampMobileQuickActionCount(null)).toBe(4);
    expect(clampMobileQuickActionCount(Number.NaN)).toBe(4);
    expect(clampMobileQuickActionCount(0)).toBe(0);
    expect(clampMobileQuickActionCount(-2)).toBe(0);
    expect(clampMobileQuickActionCount(2)).toBe(2);
    expect(clampMobileQuickActionCount(4)).toBe(4);
    expect(clampMobileQuickActionCount(8)).toBe(4);
  });

  it("compares captain quick action arrays deeply including sfSymbol", () => {
    const first = buildCaptainQuickActions([
      makeCaptain({
        id: "t1",
        title: "captain alpha",
        projectIcon: { kind: "lucide", name: "terminal", color: "blue" },
      }),
    ]);
    const copy = buildCaptainQuickActions([
      makeCaptain({
        id: "t1",
        title: "captain alpha",
        projectIcon: { kind: "lucide", name: "terminal", color: "blue" },
      }),
    ]);
    const reiconed = buildCaptainQuickActions([
      makeCaptain({
        id: "t1",
        title: "captain alpha",
        projectIcon: { kind: "lucide", name: "smartphone", color: "blue" },
      }),
    ]);

    expect(captainQuickActionsEqual(first, copy)).toBe(true);
    expect(captainQuickActionsEqual(first, reiconed)).toBe(false);
  });

  it("derives reactive captain quick actions with projectIcon SF Symbols, Captain Mode gating, and configured slots", () => {
    const registry = AtomRegistry.make();
    const projectIdAlpha = ProjectId.make("proj-alpha");
    const projectIdScratch = ProjectId.make("proj-scratch");

    const listedCaptainsAtom = Atom.make<ReadonlyArray<ListedCaptain>>([
      { environmentId: ENV_MAIN, id: ThreadId.make("thread-alpha"), title: "captain alpha" },
      {
        environmentId: ENV_MAIN,
        id: ThreadId.make("thread-chief"),
        title: "captain of captains",
        captainKind: "chief",
      },
      { environmentId: ENV_REMOTE, id: ThreadId.make("thread-remote"), title: "captain remote" },
    ]);

    const makeShell = (
      environmentId: EnvironmentId,
      id: string,
      projectId: ProjectId,
      updatedAt: string,
    ): EnvironmentThreadShell =>
      ({
        environmentId,
        id: ThreadId.make(id),
        projectId,
        title: id,
        updatedAt,
        createdAt: updatedAt,
        latestUserMessageAt: updatedAt,
        latestRun: null,
        opens: null,
        settledAt: null,
        settledOverride: null,
      }) as unknown as EnvironmentThreadShell;

    const navigationThreadShellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([
      makeShell(ENV_MAIN, "thread-alpha", projectIdAlpha, "2027-01-01T12:00:00.000Z"),
      makeShell(ENV_MAIN, "thread-chief", projectIdScratch, "2027-01-01T09:00:00.000Z"),
      makeShell(ENV_REMOTE, "thread-remote", projectIdAlpha, "2027-01-01T11:00:00.000Z"),
    ]);

    const projectsAtom = Atom.make<ReadonlyArray<EnvironmentProject>>([
      {
        environmentId: ENV_MAIN,
        id: projectIdAlpha,
        title: "workspace-a",
        isScratch: false,
        projectIcon: { kind: "lucide", name: "terminal", color: "blue" },
      } as unknown as EnvironmentProject,
      {
        environmentId: ENV_MAIN,
        id: projectIdScratch,
        title: "Scratch",
        isScratch: true,
      } as unknown as EnvironmentProject,
    ]);

    const captainModeByEnvAtom = Atom.make<Readonly<Record<string, boolean>>>({
      [ENV_MAIN]: true,
      [ENV_REMOTE]: true,
    });

    const catalogAtom = Atom.make<EnvironmentCatalogState>({
      isReady: true,
      entries: new Map([[ENV_MAIN, { enabled: true } as never]]),
    });
    const configAtom = Atom.make<ServerConfig | null>({
      settings: { appQuickActions: [] },
    } as unknown as ServerConfig);
    const configuredSlotsAtom = createConfiguredAppQuickActionsAtom({
      catalogValueAtom: catalogAtom,
      serverConfigValueAtom: () => configAtom,
    });

    const quickActionsAtom = createCaptainQuickActionsAtom({
      listedCaptainsAtom,
      navigationThreadShellsAtom,
      projectsAtom,
      configuredSlotsAtom,
      captainModeEnabledForEnvironment: (get, envId) => get(captainModeByEnvAtom)[envId] !== false,
    });

    let notifications = 0;
    const dispose = registry.subscribe(quickActionsAtom, () => {
      notifications += 1;
    });

    const initial = registry.get(quickActionsAtom);
    expect(initial.map((a) => [a.threadId, a.subtitle, a.captainKind, a.sfSymbol])).toEqual([
      ["thread-chief", undefined, "chief", "crown"],
      ["thread-alpha", "workspace-a", "project", "terminal"],
      ["thread-remote", undefined, "project", expect.any(String)],
    ]);
    expect(new Set(initial.map((a) => a.sfSymbol)).size).toBe(3);

    // Activity timestamp tick that leaves order/title/subtitle/sfSymbol unchanged must not emit.
    registry.set(navigationThreadShellsAtom, [
      makeShell(ENV_MAIN, "thread-alpha", projectIdAlpha, "2027-01-01T12:05:00.000Z"),
      makeShell(ENV_MAIN, "thread-chief", projectIdScratch, "2027-01-01T09:00:00.000Z"),
      makeShell(ENV_REMOTE, "thread-remote", projectIdAlpha, "2027-01-01T11:00:00.000Z"),
    ]);
    expect(notifications).toBe(0);

    // Changing projectIcon updates sfSymbol reactively.
    registry.set(projectsAtom, [
      {
        environmentId: ENV_MAIN,
        id: projectIdAlpha,
        title: "workspace-a",
        isScratch: false,
        projectIcon: { kind: "emoji", emoji: "🎙️" },
      } as unknown as EnvironmentProject,
      {
        environmentId: ENV_MAIN,
        id: projectIdScratch,
        title: "Scratch",
        isScratch: true,
      } as unknown as EnvironmentProject,
    ]);
    expect(notifications).toBe(1);
    expect(registry.get(quickActionsAtom)[1]?.sfSymbol).toBe("mic");

    // Updating ServerSettings.appQuickActions reorders prioritized captains immediately.
    registry.set(configAtom, {
      settings: {
        appQuickActions: [{ kind: "captain", threadId: ThreadId.make("thread-alpha") }],
      },
    } as unknown as ServerConfig);
    expect(notifications).toBe(2);
    expect(registry.get(quickActionsAtom).map((a) => a.threadId)).toEqual([
      "thread-alpha",
      "thread-chief",
      "thread-remote",
    ]);

    // Turning Captain Mode off on remote drops only remote's captain.
    registry.set(captainModeByEnvAtom, { [ENV_MAIN]: true, [ENV_REMOTE]: false });
    expect(notifications).toBe(3);
    expect(registry.get(quickActionsAtom).map((a) => a.threadId)).toEqual([
      "thread-alpha",
      "thread-chief",
    ]);

    // Turning Captain Mode off everywhere drops all captains cleanly.
    registry.set(captainModeByEnvAtom, { [ENV_MAIN]: false, [ENV_REMOTE]: false });
    expect(registry.get(quickActionsAtom)).toEqual([]);

    dispose();
    registry.dispose();
  });

  it("aligns ranking with Command Palette on local thread opens and manual settle vs auto-settle", () => {
    const registry = AtomRegistry.make();
    const threadOpens = makeThreadOpenLedger();
    const projectId = ProjectId.make("proj-1");

    const makeShell = (
      id: string,
      updatedAt: string,
      extra?: { settledAt?: string | null; settledOverride?: "active" | "settled" | null },
    ): EnvironmentThreadShell =>
      ({
        environmentId: ENV_MAIN,
        id: ThreadId.make(id),
        projectId,
        title: id,
        updatedAt,
        createdAt: updatedAt,
        latestUserMessageAt: updatedAt,
        latestUserAuthoredMessageAt: updatedAt,
        latestRun: null,
        opens: null,
        settledAt: extra?.settledAt ?? null,
        settledOverride: extra?.settledOverride ?? null,
      }) as unknown as EnvironmentThreadShell;

    const listedCaptainsAtom = Atom.make<ReadonlyArray<ListedCaptain>>([
      { environmentId: ENV_MAIN, id: ThreadId.make("thread-auto-settled"), title: "auto settled" },
      { environmentId: ENV_MAIN, id: ThreadId.make("thread-active-older"), title: "active older" },
      {
        environmentId: ENV_MAIN,
        id: ThreadId.make("thread-manual-settled"),
        title: "manual settled",
      },
    ]);

    const navigationThreadShellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([
      // Auto-settled (finished turn) with newer activity must stay ABOVE older active thread (matches Command Palette).
      makeShell("thread-auto-settled", "2027-01-01T12:00:00.000Z", {
        settledAt: "2027-01-01T12:00:00.000Z",
        settledOverride: null,
      }),
      makeShell("thread-active-older", "2027-01-01T10:00:00.000Z"),
      // Explicitly settled by user drops below non-settled threads even with newest timestamp.
      makeShell("thread-manual-settled", "2027-01-01T13:00:00.000Z", {
        settledAt: "2027-01-01T13:00:00.000Z",
        settledOverride: "settled",
      }),
    ]);

    const quickActionsAtom = createCaptainQuickActionsAtom({
      listedCaptainsAtom,
      navigationThreadShellsAtom,
      threadOpens,
    });

    const observed: Array<ReadonlyArray<string>> = [];
    const dispose = registry.subscribe(
      quickActionsAtom,
      (actions) => {
        observed.push(actions.map((a) => a.threadId));
      },
      { immediate: true },
    );

    expect(observed.at(-1)).toEqual([
      "thread-auto-settled",
      "thread-active-older",
      "thread-manual-settled",
    ]);

    // Opening thread-active-older locally moves it above thread-auto-settled immediately.
    threadOpens.claim(ENV_MAIN, "thread-active-older", Date.parse("2027-01-01T14:00:00.000Z"));
    expect(observed.at(-1)).toEqual([
      "thread-active-older",
      "thread-auto-settled",
      "thread-manual-settled",
    ]);

    dispose();
    registry.dispose();
  });

  it("holds createCaptainQuickActionsReadyAtom false until shells and ServerConfig hydrate", () => {
    const registry = AtomRegistry.make();
    const catalogAtom = Atom.make<EnvironmentCatalogState>({
      isReady: false,
      entries: new Map(),
    });
    const shellAtom = Atom.make<EnvironmentShellState>(EMPTY_SHELL_STATE);
    const connectionAtom = Atom.make<AsyncResult.AsyncResult<SupervisorConnectionState, never>>(
      AsyncResult.success(AVAILABLE_CONNECTION_STATE),
    );
    const configAtom = Atom.make<ServerConfig | null>(null);
    const listedCaptainsAtom = Atom.make<ReadonlyArray<ListedCaptain>>([]);

    const readyAtom = createCaptainQuickActionsReadyAtom({
      catalogValueAtom: catalogAtom,
      shellStateValueAtom: () => shellAtom,
      connectionStateAtom: () => connectionAtom,
      serverConfigValueAtom: () => configAtom,
      listedCaptainsAtom,
    });

    expect(registry.get(readyAtom)).toBe(false);

    // Catalog ready with an enabled environment whose shell hasn't loaded yet -> still false.
    registry.set(catalogAtom, {
      isReady: true,
      entries: new Map([[ENV_MAIN, { enabled: true } as never]]),
    });
    expect(registry.get(readyAtom)).toBe(false);

    // Shell snapshot arrives with a captain, but ServerConfig (captainModeEnabled & appQuickActions) hasn't loaded yet -> still false.
    registry.set(shellAtom, {
      ...EMPTY_SHELL_STATE,
      status: "cached",
      snapshot: Option.some({} as never),
    });
    registry.set(listedCaptainsAtom, [
      { environmentId: ENV_MAIN, id: ThreadId.make("t1"), title: "captain alpha" },
    ]);
    expect(registry.get(readyAtom)).toBe(false);

    // Once ServerConfig loads, ready flips true.
    registry.set(configAtom, {
      settings: { captainModeEnabled: false, appQuickActions: [] },
    } as unknown as ServerConfig);
    expect(registry.get(readyAtom)).toBe(true);

    registry.dispose();
  });
});
