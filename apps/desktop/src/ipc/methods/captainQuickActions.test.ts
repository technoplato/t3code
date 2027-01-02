import { it } from "@effect/vitest";
import type { DesktopCaptainQuickAction } from "@t3tools/contracts/ipc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { describe, expect, vi } from "vite-plus/test";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopWebLinks from "../../app/DesktopWebLinks.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import { m } from "../../i18n/messages.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import {
  buildMacDockMenuTemplate,
  buildWindowsUserTasks,
  installCaptainQuickActions,
} from "./captainQuickActions.ts";

const ENV_ID = "a0dbf765-2746-4963-b6a6-1b6d112c00ed";

function makeCaptain(
  index: number,
  overrides: Partial<DesktopCaptainQuickAction> = {},
): DesktopCaptainQuickAction {
  const threadId = overrides.threadId ?? `thread-${index}`;
  const href = overrides.href ?? `/threads/${ENV_ID}/${encodeURIComponent(threadId)}`;
  return {
    id: `thread:${href}`,
    environmentId: ENV_ID,
    threadId,
    title: `captain ${index}`,
    captainKind: index === 0 ? "chief" : "project",
    href,
    deepLinkUrl: `t3-thread://v2/${ENV_ID}/${threadId}`,
    ...overrides,
  };
}

const FIVE_CAPTAINS: ReadonlyArray<DesktopCaptainQuickAction> = [
  makeCaptain(0, {
    threadId: "mcp:launch:chief01",
    title: "captain of captains",
    captainKind: "chief",
  }),
  makeCaptain(1, { threadId: "thread-t3", title: "captain t3", subtitle: "t3code" }),
  makeCaptain(2, { threadId: "thread-tandem", title: "captain tandem", subtitle: "Tandem & Co" }),
  makeCaptain(3, { threadId: "thread-silvia", title: "captain silvia" }),
  makeCaptain(4, { threadId: "thread-death", title: "captain death", subtitle: "death" }),
];

describe("captainQuickActions builders", () => {
  it("puts New chat at top and ALL captains at the bottom of the macOS Dock menu with Chief closest to the icon", () => {
    const onNewChat = vi.fn();
    const onOpenCaptain = vi.fn();
    const template = buildMacDockMenuTemplate(FIVE_CAPTAINS, { onNewChat, onOpenCaptain }, m);

    expect(
      template.map((item) => ({
        type: item.type,
        label: item.label,
        sublabel: item.sublabel,
        enabled: item.enabled,
      })),
    ).toEqual([
      { type: undefined, label: "New chat", sublabel: undefined, enabled: undefined },
      { type: "separator", label: undefined, sublabel: undefined, enabled: undefined },
      { type: undefined, label: "Captains", sublabel: undefined, enabled: false },
      { type: undefined, label: "captain death", sublabel: "death", enabled: undefined },
      { type: undefined, label: "captain silvia", sublabel: undefined, enabled: undefined },
      { type: undefined, label: "captain tandem", sublabel: "Tandem & Co", enabled: undefined },
      { type: undefined, label: "captain t3", sublabel: "t3code", enabled: undefined },
      {
        type: undefined,
        label: "captain of captains",
        sublabel: "Chief of captains",
        enabled: undefined,
      },
    ]);

    // Click New chat and bottom-most Chief item.
    template[0]?.click?.({} as never, undefined, {} as never);
    expect(onNewChat).toHaveBeenCalledTimes(1);

    template.at(-1)?.click?.({} as never, undefined, {} as never);
    expect(onOpenCaptain).toHaveBeenCalledWith(FIVE_CAPTAINS[0]);
  });

  it("escapes ampersands in macOS Dock menu captain labels and omits Captains header when empty", () => {
    const empty = buildMacDockMenuTemplate([], { onNewChat: vi.fn(), onOpenCaptain: vi.fn() }, m);
    expect(empty.map((item) => item.label)).toEqual(["New chat"]);

    const amp = buildMacDockMenuTemplate(
      [makeCaptain(1, { title: "R&D captain", subtitle: "research" })],
      { onNewChat: vi.fn(), onOpenCaptain: vi.fn() },
      m,
    );
    expect(amp.at(-1)?.label).toBe("R&&D captain");
  });

  it("builds Windows Jump List user tasks for ALL captains ordered closest to the taskbar icon", () => {
    const packaged = buildWindowsUserTasks(
      FIVE_CAPTAINS,
      {
        execPath: "C:\\Program Files\\T3 Code\\T3 Code.exe",
        isPackaged: true,
        appPath: "C:\\app",
      },
      m,
    );

    expect(packaged).toHaveLength(5);
    expect(packaged.map((task) => [task.title, task.arguments, task.description])).toEqual([
      ["captain death", `t3-thread://v2/${ENV_ID}/thread-death`, "death"],
      ["captain silvia", `t3-thread://v2/${ENV_ID}/thread-silvia`, "Captain"],
      ["captain tandem", `t3-thread://v2/${ENV_ID}/thread-tandem`, "Tandem & Co"],
      ["captain t3", `t3-thread://v2/${ENV_ID}/thread-t3`, "t3code"],
      ["captain of captains", `t3-thread://v2/${ENV_ID}/mcp:launch:chief01`, "Chief of captains"],
    ]);

    const unpackaged = buildWindowsUserTasks(
      FIVE_CAPTAINS.slice(0, 1),
      {
        execPath: "C:\\electron.exe",
        isPackaged: false,
        appPath: "C:\\dev\\t3code\\apps\\desktop",
      },
      m,
    );
    expect(unpackaged[0]?.arguments).toBe(
      `"C:\\dev\\t3code\\apps\\desktop" t3-thread://v2/${ENV_ID}/mcp:launch:chief01`,
    );

    expect(
      buildWindowsUserTasks(
        [],
        {
          execPath: "C:\\T3 Code.exe",
          isPackaged: true,
          appPath: "C:\\app",
        },
        m,
      ),
    ).toEqual([]);
  });
});

interface TestRuntimeContext {
  readonly handlers: Map<string, DesktopIpc.DesktopIpcHandleListener>;
  readonly receivedUrls: string[];
  readonly dispatchedActions: Array<{ readonly action: string; readonly reveal?: boolean }>;
  readonly macDockTemplates: Array<ReadonlyArray<Electron.MenuItemConstructorOptions>>;
  readonly windowsTaskCalls: Array<Electron.Task[]>;
  readonly appListeners: Map<string, () => void>;
  readonly localeListeners: Set<() => void>;
}

function runWithPlatform(
  platform: NodeJS.Platform,
  body: (ctx: TestRuntimeContext) => Effect.Effect<void>,
) {
  const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
  const receivedUrls: string[] = [];
  const dispatchedActions: Array<{ readonly action: string; readonly reveal?: boolean }> = [];
  const macDockTemplates: Array<ReadonlyArray<Electron.MenuItemConstructorOptions>> = [];
  const windowsTaskCalls: Array<Electron.Task[]> = [];
  const appListeners = new Map<string, () => void>();
  const localeListeners = new Set<() => void>();

  return Effect.scoped(
    Effect.gen(function* () {
      yield* installCaptainQuickActions({
        setMacDockMenu: (template) => {
          macDockTemplates.push(template);
        },
        setWindowsUserTasks: (tasks) => {
          windowsTaskCalls.push(tasks);
        },
        onLocaleChange: (listener) => {
          localeListeners.add(listener);
          return () => localeListeners.delete(listener);
        },
        resolveMessage: m,
      });
      yield* body({
        handlers,
        receivedUrls,
        dispatchedActions,
        macDockTemplates,
        windowsTaskCalls,
        appListeners,
        localeListeners,
      });
    }),
  ).pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(
      HostProcess.ExecutablePath,
      "/Applications/T3 Code.app/Contents/MacOS/T3",
    ),
    Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
      platform,
      isPackaged: true,
      appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
    } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
    Effect.provideService(DesktopWebLinks.DesktopWebLinks, {
      receive: (url) =>
        Effect.sync(() => {
          receivedUrls.push(url);
        }),
      setRendererReady: () => Effect.void,
    }),
    Effect.provideService(DesktopWindow.DesktopWindow, {
      dispatchMenuAction: (action: string, options?: { readonly reveal?: boolean }) =>
        Effect.sync(() => {
          dispatchedActions.push({
            action,
            ...(options?.reveal !== undefined ? { reveal: options.reveal } : {}),
          });
        }),
    } as unknown as DesktopWindow.DesktopWindow["Service"]),
    Effect.provideService(ElectronApp.ElectronApp, {
      on: (event: string, listener: () => void) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            appListeners.set(event, listener);
          }),
          () =>
            Effect.sync(() => {
              appListeners.delete(event);
            }),
        ).pipe(Effect.asVoid),
    } as unknown as ElectronApp.ElectronApp["Service"]),
    Effect.provide(
      DesktopIpc.layerTest({
        handle: (channel, handler) => {
          handlers.set(channel, handler);
        },
        removeHandler: (channel) => {
          handlers.delete(channel);
        },
        on: vi.fn(),
        removeAllListeners: vi.fn(),
      }),
    ),
    Effect.map(() => ({ appListeners, localeListeners, windowsTaskCalls, handlers })),
  );
}

it.effect(
  "validates IPC, updates macOS Dock menu with all captains, routes clicks, refreshes on locale change, and clears on quit/disposal",
  () =>
    Effect.gen(function* () {
      const after = yield* runWithPlatform(
        "darwin",
        ({
          handlers,
          receivedUrls,
          dispatchedActions,
          macDockTemplates,
          appListeners,
          localeListeners,
        }) =>
          Effect.gen(function* () {
            const handler = handlers.get("desktop:set-captain-quick-actions")!;
            const event = { sender: { id: 1 } };

            for (const invalid of [
              "not-an-array",
              [makeCaptain(1, { deepLinkUrl: "https://evil.example/threads/a/b" })],
              [makeCaptain(1, { deepLinkUrl: "file:///etc/passwd" })],
              [makeCaptain(1, { deepLinkUrl: `t3-thread://v2/${ENV_ID}/bad" --flag` })],
              [makeCaptain(1, { href: "/settings/labs" })],
            ]) {
              yield* Effect.promise(() => expect(handler(event, invalid)).rejects.toBeDefined());
            }
            expect(macDockTemplates).toHaveLength(0);

            yield* Effect.promise(() => Promise.resolve(handler(event, FIVE_CAPTAINS)));
            expect(macDockTemplates).toHaveLength(1);
            const builtTemplate = macDockTemplates[0]!;
            expect(builtTemplate.at(-1)?.label).toBe("captain of captains");

            // Clicking a captain focuses/opens via DesktopWebLinks.receive.
            builtTemplate.at(-1)?.click?.({} as never, undefined, {} as never);
            expect(receivedUrls).toEqual([`t3-thread://v2/${ENV_ID}/mcp:launch:chief01`]);

            // Clicking New chat dispatches the new-chat menu action with reveal.
            builtTemplate[0]?.click?.({} as never, undefined, {} as never);
            expect(dispatchedActions).toEqual([{ action: "new-chat", reveal: true }]);

            // Locale change rebuilds the Dock menu.
            for (const listener of localeListeners) listener();
            expect(macDockTemplates).toHaveLength(2);

            // Empty list clears captains while keeping New chat.
            yield* Effect.promise(() => Promise.resolve(handler(event, [])));
            expect(macDockTemplates.at(-1)?.map((item) => item.label)).toEqual(["New chat"]);

            // before-quit clears the Dock menu.
            appListeners.get("before-quit")?.();
            expect(macDockTemplates.at(-1)).toEqual([]);
          }),
      );

      expect(after.appListeners.size).toBe(0);
      expect(after.localeListeners.size).toBe(0);
      expect(after.handlers.size).toBe(0);
    }),
);

it.effect("updates Windows Jump List with all captains and preserves tasks on quit", () =>
  Effect.gen(function* () {
    const after = yield* runWithPlatform("win32", ({ handlers, windowsTaskCalls, appListeners }) =>
      Effect.gen(function* () {
        const handler = handlers.get("desktop:set-captain-quick-actions")!;
        const event = { sender: { id: 1 } };

        yield* Effect.promise(() => Promise.resolve(handler(event, FIVE_CAPTAINS)));
        expect(windowsTaskCalls).toHaveLength(1);
        expect(windowsTaskCalls[0]).toHaveLength(5);

        // before-quit on Windows preserves Jump List tasks so pinned icons can still launch captains.
        appListeners.get("before-quit")?.();
        expect(windowsTaskCalls).toHaveLength(1);

        // Empty captain list explicitly clears Jump List tasks.
        yield* Effect.promise(() => Promise.resolve(handler(event, [])));
        expect(windowsTaskCalls).toHaveLength(2);
        expect(windowsTaskCalls[1]).toEqual([]);
      }),
    );

    // Finalizer on Windows does not wipe Jump List tasks either.
    expect(after.windowsTaskCalls).toHaveLength(2);
  }),
);
