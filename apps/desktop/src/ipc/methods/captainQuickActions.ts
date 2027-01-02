import {
  BUILTIN_QUICK_ACTION_SF_SYMBOLS,
  CHIEF_QUICK_ACTION_SF_SYMBOL,
} from "@t3tools/client-runtime/captain-quick-actions";
import {
  DesktopCaptainQuickActionSchema,
  MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS,
  type DesktopCaptainQuickAction,
} from "@t3tools/contracts/ipc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg, type M } from "gt-i18n";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopWebLinks from "../../app/DesktopWebLinks.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import { m, onLocaleChange } from "../../i18n/messages.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { SET_CAPTAIN_QUICK_ACTIONS_CHANNEL } from "../channels.ts";

/** Windows taskbar Jump Lists cap the Tasks category at ~10 slots before truncating from the bottom. */
export const MAX_WINDOWS_JUMP_LIST_TASKS = 10;

/** Deep link for macOS Dock "Show quota" so clicks during cold startup queue in DesktopWebLinks. */
export const DESKTOP_SHOW_QUOTA_DEEP_LINK = "t3code://usage?tab=limits";

const UNSAFE_JUMP_LIST_ARG = /[\s"'\r\n\0]/;
const APP_PATH_THREAD_SEGMENTS = /^\/([^/]+)\/([^/]+)$/;

const CaptainQuickActionsRawPayload = Schema.Array(Schema.Unknown);
const decodeCaptainQuickAction = Schema.decodeUnknownOption(DesktopCaptainQuickActionSchema);

function isAllowedCaptainQuickAction(captain: DesktopCaptainQuickAction): boolean {
  const expectedHref = `/threads/${encodeURIComponent(captain.environmentId)}/${encodeURIComponent(captain.threadId)}`;
  if (captain.href !== expectedHref) return false;
  if (UNSAFE_JUMP_LIST_ARG.test(captain.deepLinkUrl)) return false;
  const appPath = promptLinkAppPath(captain.deepLinkUrl);
  if (appPath === null || appPath.includes("?")) return false;
  const match = APP_PATH_THREAD_SEGMENTS.exec(appPath);
  if (!match) return false;
  try {
    return (
      decodeURIComponent(match[1]!) === captain.environmentId &&
      decodeURIComponent(match[2]!) === captain.threadId
    );
  } catch {
    return false;
  }
}

/** Validates captain quick actions per row so one malformed entry never breaks the entire menu. */
export function sanitizeDesktopCaptainQuickActions(rawItems: ReadonlyArray<unknown>): {
  readonly captains: ReadonlyArray<DesktopCaptainQuickAction>;
  readonly skippedCount: number;
} {
  const captains: DesktopCaptainQuickAction[] = [];
  let skippedCount = 0;
  for (const item of rawItems) {
    if (captains.length >= MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS) {
      skippedCount += 1;
      continue;
    }
    const decoded = decodeCaptainQuickAction(item);
    if (Option.isNone(decoded) || !isAllowedCaptainQuickAction(decoded.value)) {
      skippedCount += 1;
      continue;
    }
    captains.push(decoded.value);
  }
  return { captains, skippedCount };
}

function quoteWindowsArg(value: string): string {
  // Double backslashes immediately before a quote or end of string per CommandLineToArgvW.
  const escaped = value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
  return `"${escaped}"`;
}

export type MacDockSymbolResolver = (symbolName: string) => Electron.NativeImage | undefined;

export function createMacDockMenuSymbol(symbolName: string): Electron.NativeImage | undefined {
  try {
    if (typeof Electron.nativeImage?.createMenuSymbol === "function") {
      const image = Electron.nativeImage.createMenuSymbol(symbolName);
      if (image && !image.isEmpty()) return image;
    }
    if (typeof Electron.nativeImage?.createFromNamedImage === "function") {
      const fallback = Electron.nativeImage.createFromNamedImage(symbolName);
      if (fallback && !fallback.isEmpty()) {
        fallback.setTemplateImage(true);
        return fallback;
      }
    }
  } catch {
    // Guard against unavailable SF Symbols or headless environments so menu items still render.
  }
  return undefined;
}

export interface MacDockMenuHandlers {
  readonly onNewChat: () => void;
  readonly onShowQuota: () => void;
  readonly onOpenCaptain: (captain: DesktopCaptainQuickAction) => void;
}

export interface WindowsJumpListLaunch {
  readonly execPath: string;
  readonly isPackaged: boolean;
  readonly appPath: string;
}

export interface CaptainQuickActionsAdapter {
  readonly setMacDockMenu: (template: readonly Electron.MenuItemConstructorOptions[]) => void;
  readonly setWindowsUserTasks: (tasks: Electron.Task[]) => void;
  readonly onLocaleChange: (listener: () => void) => () => void;
  readonly resolveMessage: M;
  readonly createMenuSymbol?: MacDockSymbolResolver | undefined;
  readonly watchSenderDestroyed?: (senderId: number, onDestroyed: () => void) => () => void;
}

const defaultAdapter: CaptainQuickActionsAdapter = {
  setMacDockMenu: (template) => {
    Electron.app.dock?.setMenu(Electron.Menu.buildFromTemplate([...template]));
  },
  setWindowsUserTasks: (tasks) => {
    Electron.app.setUserTasks(tasks);
  },
  onLocaleChange,
  resolveMessage: m,
  createMenuSymbol: createMacDockMenuSymbol,
  watchSenderDestroyed: (senderId, onDestroyed) => {
    const contents = Electron.webContents.fromId(senderId);
    if (!contents || contents.isDestroyed()) {
      onDestroyed();
      return () => {};
    }
    contents.once("destroyed", onDestroyed);
    return () => {
      if (!contents.isDestroyed()) {
        contents.removeListener("destroyed", onDestroyed);
      }
    };
  },
};

function captainDockSfSymbol(captain: DesktopCaptainQuickAction): string {
  return (
    captain.sfSymbol ??
    (captain.captainKind === "chief" ? CHIEF_QUICK_ACTION_SF_SYMBOL : "terminal")
  );
}

/**
 * macOS Dock menu: `New chat` and `Show quota` at top with native SF Symbols, followed by ALL
 * active captains at bottom in reversed priority order so the highest-priority captain sits
 * immediately above the Dock icon.
 */
export function buildMacDockMenuTemplate(
  captains: ReadonlyArray<DesktopCaptainQuickAction>,
  handlers: MacDockMenuHandlers,
  resolve: M = m,
  createMenuSymbol: MacDockSymbolResolver | undefined = defaultAdapter.createMenuSymbol,
): Electron.MenuItemConstructorOptions[] {
  const newChatIcon = createMenuSymbol?.(BUILTIN_QUICK_ACTION_SF_SYMBOLS["new-task"]);
  const showQuotaIcon = createMenuSymbol?.(BUILTIN_QUICK_ACTION_SF_SYMBOLS.usage);
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: resolve(msg("New chat")),
      ...(newChatIcon !== undefined ? { icon: newChatIcon } : {}),
      click: handlers.onNewChat,
    },
    {
      label: resolve(msg("Show quota")),
      ...(showQuotaIcon !== undefined ? { icon: showQuotaIcon } : {}),
      click: handlers.onShowQuota,
    },
  ];
  if (captains.length === 0) {
    return template;
  }

  template.push(
    { type: "separator" },
    {
      label: resolve(msg("Captains")),
      enabled: false,
    },
  );

  for (let index = captains.length - 1; index >= 0; index -= 1) {
    const captain = captains[index]!;
    const displayTitle = captain.title.trim() || resolve(msg("Captain"));
    const sublabel =
      captain.subtitle && captain.subtitle !== displayTitle
        ? captain.subtitle
        : captain.captainKind === "chief"
          ? resolve(msg("Chief of captains"))
          : undefined;
    const icon = createMenuSymbol?.(captainDockSfSymbol(captain));
    template.push({
      label: displayTitle.replaceAll("&", "&&"),
      ...(sublabel !== undefined ? { sublabel } : {}),
      ...(icon !== undefined ? { icon } : {}),
      click: () => handlers.onOpenCaptain(captain),
    });
  }

  return template;
}

/**
 * Windows Jump List user tasks for the top 10 active captains, reversed so Chief sits at the
 * bottom of the Tasks section closest to the taskbar icon without being truncated by Windows Shell.
 */
export function buildWindowsUserTasks(
  captains: ReadonlyArray<DesktopCaptainQuickAction>,
  launch: WindowsJumpListLaunch,
  resolve: M = m,
): Electron.Task[] {
  if (captains.length === 0) return [];
  const visible = captains.slice(0, MAX_WINDOWS_JUMP_LIST_TASKS);
  const tasks: Electron.Task[] = [];
  for (let index = visible.length - 1; index >= 0; index -= 1) {
    const captain = visible[index]!;
    const displayTitle = captain.title.trim() || resolve(msg("Captain"));
    const args = launch.isPackaged
      ? captain.deepLinkUrl
      : `${quoteWindowsArg(launch.appPath)} ${captain.deepLinkUrl}`;
    const description =
      captain.subtitle && captain.subtitle !== displayTitle
        ? captain.subtitle
        : captain.captainKind === "chief"
          ? resolve(msg("Chief of captains"))
          : resolve(msg("Captain"));
    tasks.push({
      program: launch.execPath,
      arguments: args,
      iconPath: launch.execPath,
      iconIndex: 0,
      title: displayTitle,
      description,
    });
  }
  return tasks;
}

export const installCaptainQuickActions = Effect.fn("desktop.ipc.installCaptainQuickActions")(
  function* (adapter: CaptainQuickActionsAdapter = defaultAdapter) {
    const ipc = yield* DesktopIpc.DesktopIpc;
    const app = yield* ElectronApp.ElectronApp;
    const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const platform = yield* HostProcess.Platform;
    const execPath = yield* HostProcess.ExecutablePath;
    const context = yield* Effect.context<never>();
    const runPromise = Effect.runPromiseWith(context);
    const runSync = Effect.runSyncWith(context);

    const captainsBySender = new Map<number, ReadonlyArray<DesktopCaptainQuickAction>>();
    const senderDestroyCleanups = new Map<number, () => void>();
    let currentCaptains: ReadonlyArray<DesktopCaptainQuickAction> = [];
    let hasApplied = false;

    const handlers: MacDockMenuHandlers = {
      onNewChat: () => {
        void runPromise(
          desktopWindow
            .dispatchMenuAction("new-chat", { reveal: true })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not dispatch new-chat from Dock menu", cause),
              ),
            ),
        );
      },
      onShowQuota: () => {
        void runPromise(
          webLinks
            .receive(DESKTOP_SHOW_QUOTA_DEEP_LINK)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not open usage from Dock menu", cause),
              ),
            ),
        );
      },
      onOpenCaptain: (captain) => {
        void runPromise(
          webLinks
            .receive(captain.deepLinkUrl)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not open captain from Dock menu", cause),
              ),
            ),
        );
      },
    };

    const resolveEffectiveCaptains = (
      senderId: number | undefined,
      nextCaptains: ReadonlyArray<DesktopCaptainQuickAction>,
    ): ReadonlyArray<DesktopCaptainQuickAction> => {
      if (senderId === undefined) return nextCaptains;
      captainsBySender.delete(senderId);
      captainsBySender.set(senderId, nextCaptains);
      if (!senderDestroyCleanups.has(senderId) && adapter.watchSenderDestroyed) {
        let disposedWatcher = false;
        const cleanup = adapter.watchSenderDestroyed(senderId, () => {
          if (disposedWatcher) return;
          disposedWatcher = true;
          captainsBySender.delete(senderId);
          senderDestroyCleanups.delete(senderId);
        });
        if (!disposedWatcher) {
          senderDestroyCleanups.set(senderId, () => {
            disposedWatcher = true;
            cleanup();
          });
        }
      }
      if (nextCaptains.length > 0) return nextCaptains;
      // Preserve a live window's non-empty captains if a freshly opened secondary window sends [].
      let fallback: ReadonlyArray<DesktopCaptainQuickAction> = [];
      for (const list of captainsBySender.values()) {
        if (list.length > 0) fallback = list;
      }
      return fallback;
    };

    const apply = (captains: ReadonlyArray<DesktopCaptainQuickAction>) => {
      try {
        if (platform === "darwin") {
          const template = buildMacDockMenuTemplate(
            captains,
            handlers,
            adapter.resolveMessage,
            adapter.createMenuSymbol,
          );
          adapter.setMacDockMenu(template);
        } else if (platform === "win32") {
          const tasks = buildWindowsUserTasks(
            captains,
            {
              execPath,
              isPackaged: environment.isPackaged,
              appPath: environment.appPath,
            },
            adapter.resolveMessage,
          );
          adapter.setWindowsUserTasks(tasks);
        }
      } catch (error) {
        runSync(Effect.logWarning("Could not update captain quick actions", error));
      }
    };

    const clearMacDockMenu = () => {
      if (platform !== "darwin") return;
      try {
        adapter.setMacDockMenu([]);
      } catch (error) {
        runSync(Effect.logWarning("Could not clear Dock menu", error));
      }
    };

    const unsubscribeLocale = adapter.onLocaleChange(() => {
      if (hasApplied) apply(currentCaptains);
    });

    // Expose "New chat" and "Show quota" on the macOS Dock menu right away without wiping persisted Windows tasks.
    if (platform === "darwin") {
      apply(currentCaptains);
      hasApplied = true;
    }

    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: SET_CAPTAIN_QUICK_ACTIONS_CHANNEL,
        payload: CaptainQuickActionsRawPayload,
        result: Schema.Void,
        handler: (rawItems, event) =>
          Effect.sync(() => {
            const { captains, skippedCount } = sanitizeDesktopCaptainQuickActions(rawItems);
            if (skippedCount > 0) {
              runSync(
                Effect.logWarning(
                  `Skipped ${skippedCount} invalid captain quick action(s) from desktop IPC`,
                ),
              );
            }
            // Do not wipe a live menu when a non-empty payload had zero valid entries.
            if (rawItems.length > 0 && captains.length === 0) return;
            const effective = resolveEffectiveCaptains(event?.sender.id, captains);
            const isEmptyNoop = effective.length === 0 && currentCaptains.length === 0;
            if (hasApplied && (effective === currentCaptains || isEmptyNoop)) return;
            currentCaptains = effective;
            hasApplied = true;
            apply(currentCaptains);
          }),
      }),
    );

    yield* app.on("before-quit", clearMacDockMenu);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unsubscribeLocale();
        for (const cleanup of senderDestroyCleanups.values()) cleanup();
        senderDestroyCleanups.clear();
        captainsBySender.clear();
        clearMacDockMenu();
      }),
    );
  },
);
