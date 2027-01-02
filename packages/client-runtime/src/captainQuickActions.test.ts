import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCaptainQuickActions,
  captainQuickActionsEqual,
  captainThreadDeepLinkUrl,
  captainThreadHref,
  clampMobileQuickActionCount,
  createCaptainQuickActionsAtom,
  createCaptainQuickActionsReadyAtom,
  sanitizeQuickActionText,
  type CaptainQuickActionInput,
} from "./captainQuickActions.ts";
import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "./connection/model.ts";
import type { ListedCaptain } from "./state/captain.ts";
import type { EnvironmentCatalogState } from "./state/connections.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./state/environmentShells.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import { makeThreadOpenLedger } from "./state/threadSearch.ts";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";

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
      buildCaptainQuickActions([makeCaptain({ id: "thread-1", title: "captain t3" })], {
        maxCount: 0,
      }),
    ).toEqual([]);
  });

  it("ranks Chief first, then active before settled, then recency, then title", () => {
    const actions = buildCaptainQuickActions([
      makeCaptain({
        id: "thread-death",
        title: "captain death",
        threadSearch: { activityAt: 1_000, opens: null },
      }),
      makeCaptain({
        id: "thread-settled",
        title: "captain alpha",
        threadSearch: { activityAt: 9_000, opens: null, settled: true },
      }),
      makeCaptain({
        id: "thread-tandem",
        title: "captain tandem",
        threadSearch: { activityAt: 5_000, opens: null },
      }),
      makeCaptain({
        id: "thread-t3",
        title: "captain t3",
        threadSearch: { activityAt: 8_000, opens: null },
      }),
      makeCaptain({
        id: "thread-chief",
        title: "captain of captains",
        captainKind: "chief",
        threadSearch: { activityAt: 500, opens: null },
      }),
      makeCaptain({
        id: "thread-silvia",
        title: "captain silvia",
        threadSearch: { activityAt: 5_000, opens: null },
      }),
    ]);

    expect(actions.map((action) => [action.threadId, action.captainKind])).toEqual([
      ["thread-chief", "chief"],
      ["thread-t3", "project"],
      ["thread-silvia", "project"],
      ["thread-tandem", "project"],
      ["thread-death", "project"],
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
        id: "thread-t3",
        title: "captain t3",
        threadSearch: { activityAt: 500, opens: null },
      }),
      makeCaptain({
        id: "thread-tandem",
        title: "captain tandem",
        threadSearch: { activityAt: 400, opens: null },
      }),
      makeCaptain({
        id: "thread-silvia",
        title: "captain silvia",
        threadSearch: { activityAt: 300, opens: null },
      }),
      makeCaptain({
        id: "thread-death",
        title: "captain death",
        threadSearch: { activityAt: 200, opens: null },
      }),
    ];

    expect(buildCaptainQuickActions(fiveCaptains.slice(0, 1)).map((a) => a.title)).toEqual([
      "captain of captains",
    ]);
    expect(buildCaptainQuickActions(fiveCaptains.slice(0, 3)).map((a) => a.title)).toEqual([
      "captain of captains",
      "captain t3",
      "captain tandem",
    ]);
    // Unbounded (desktop macOS Dock / Windows Jump List): ALL 5 captains kept.
    expect(buildCaptainQuickActions(fiveCaptains).map((a) => a.title)).toEqual([
      "captain of captains",
      "captain t3",
      "captain tandem",
      "captain silvia",
      "captain death",
    ]);
    // Capped (mobile iOS/Android 4-item OS cap): Chief + top 3 project captains.
    expect(buildCaptainQuickActions(fiveCaptains, { maxCount: 4 }).map((a) => a.title)).toEqual([
      "captain of captains",
      "captain t3",
      "captain tandem",
      "captain silvia",
    ]);
  });

  it("encodes mcp:launch:* colons in href and produces round-trippable deepLinkUrl without double-encoding", () => {
    const mcpId = ThreadId.make("mcp:launch:deadbeef1234");
    const [action] = buildCaptainQuickActions([
      makeCaptain({
        id: mcpId,
        title: "captain t3",
        subtitle: "t3code",
      }),
    ]);

    expect(action).toEqual({
      id: `thread:/threads/${ENV_MAIN}/mcp%3Alaunch%3Adeadbeef1234`,
      environmentId: ENV_MAIN,
      threadId: mcpId,
      title: "captain t3",
      subtitle: "t3code",
      captainKind: "project",
      href: `/threads/${ENV_MAIN}/mcp%3Alaunch%3Adeadbeef1234`,
      deepLinkUrl: `t3-thread://v2/${ENV_MAIN}/mcp:launch:deadbeef1234`,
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
      makeCaptain({ id: "thread-normal", title: "captain t3", subtitle: "t3code" }),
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

  it("compares captain quick action arrays deeply", () => {
    const first = buildCaptainQuickActions([makeCaptain({ id: "t1", title: "captain t3" })]);
    const copy = buildCaptainQuickActions([makeCaptain({ id: "t1", title: "captain t3" })]);
    const renamed = buildCaptainQuickActions([makeCaptain({ id: "t1", title: "captain tandem" })]);

    expect(captainQuickActionsEqual(first, copy)).toBe(true);
    expect(captainQuickActionsEqual(first, renamed)).toBe(false);
  });

  it("derives reactive captain quick actions with Captain Mode gating, project subtitles, and equality dedupe", () => {
    const registry = AtomRegistry.make();
    const projectIdT3 = ProjectId.make("proj-t3");
    const projectIdScratch = ProjectId.make("proj-scratch");

    const listedCaptainsAtom = Atom.make<ReadonlyArray<ListedCaptain>>([
      { environmentId: ENV_MAIN, id: ThreadId.make("thread-t3"), title: "captain t3" },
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
      makeShell(ENV_MAIN, "thread-t3", projectIdT3, "2027-01-01T12:00:00.000Z"),
      makeShell(ENV_MAIN, "thread-chief", projectIdScratch, "2027-01-01T09:00:00.000Z"),
      makeShell(ENV_REMOTE, "thread-remote", projectIdT3, "2027-01-01T11:00:00.000Z"),
    ]);

    const projectsAtom = Atom.make<ReadonlyArray<EnvironmentProject>>([
      {
        environmentId: ENV_MAIN,
        id: projectIdT3,
        title: "t3code",
        isScratch: false,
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

    const quickActionsAtom = createCaptainQuickActionsAtom({
      listedCaptainsAtom,
      navigationThreadShellsAtom,
      projectsAtom,
      captainModeEnabledForEnvironment: (get, envId) => get(captainModeByEnvAtom)[envId] !== false,
    });

    let notifications = 0;
    const dispose = registry.subscribe(quickActionsAtom, () => {
      notifications += 1;
    });

    const initial = registry.get(quickActionsAtom);
    expect(initial.map((a) => [a.threadId, a.subtitle, a.captainKind])).toEqual([
      ["thread-chief", undefined, "chief"],
      ["thread-t3", "t3code", "project"],
      ["thread-remote", undefined, "project"],
    ]);

    // Activity timestamp tick that leaves order/title/subtitle unchanged must not emit a new value.
    registry.set(navigationThreadShellsAtom, [
      makeShell(ENV_MAIN, "thread-t3", projectIdT3, "2027-01-01T12:05:00.000Z"),
      makeShell(ENV_MAIN, "thread-chief", projectIdScratch, "2027-01-01T09:00:00.000Z"),
      makeShell(ENV_REMOTE, "thread-remote", projectIdT3, "2027-01-01T11:00:00.000Z"),
    ]);
    expect(notifications).toBe(0);

    // Turning Captain Mode off on remote drops only remote's captain.
    registry.set(captainModeByEnvAtom, { [ENV_MAIN]: true, [ENV_REMOTE]: false });
    expect(notifications).toBe(1);
    expect(registry.get(quickActionsAtom).map((a) => a.threadId)).toEqual([
      "thread-chief",
      "thread-t3",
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

  it("holds createCaptainQuickActionsReadyAtom false until shells and Captain Mode config hydrate", () => {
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

    // Shell snapshot arrives with a captain, but ServerConfig (captainModeEnabled) hasn't loaded yet -> still false.
    registry.set(shellAtom, {
      ...EMPTY_SHELL_STATE,
      status: "cached",
      snapshot: Option.some({} as never),
    });
    registry.set(listedCaptainsAtom, [
      { environmentId: ENV_MAIN, id: ThreadId.make("t1"), title: "captain t3" },
    ]);
    expect(registry.get(readyAtom)).toBe(false);

    // Once ServerConfig loads, ready flips true.
    registry.set(configAtom, {
      settings: { captainModeEnabled: false },
    } as unknown as ServerConfig);
    expect(registry.get(readyAtom)).toBe(true);

    registry.dispose();
  });
});
