import {
  DesktopCaptainQuickActionSchema,
  type DesktopCaptainQuickAction,
} from "@t3tools/contracts/ipc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import * as Effect from "effect/Effect";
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

const MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS = 200;
const UNSAFE_JUMP_LIST_ARG = /[\s"'\r\n\0]/;

function isAllowedCaptainDeepLink(url: string): boolean {
  return !UNSAFE_JUMP_LIST_ARG.test(url) && promptLinkAppPath(url) !== null;
}

const ValidatedCaptainQuickAction = DesktopCaptainQuickActionSchema.check(
  Schema.makeFilter(
    (captain) => isAllowedCaptainDeepLink(captain.deepLinkUrl) || "Invalid captain deep link URL.",
  ),
);

const CaptainQuickActionsPayload = Schema.Array(ValidatedCaptainQuickAction).check(
  Schema.isMaxLength(MAX_DESKTOP_CAPTAIN_QUICK_ACTIONS),
);

export interface MacDockMenuHandlers {
  readonly onNewChat: () => void;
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
};

/**
 * macOS Dock menu: `New chat` at top, ALL active captains at bottom in reversed priority order so
 * the highest-priority captain (Chief) sits immediately above the Dock icon.
 */
export function buildMacDockMenuTemplate(
  captains: ReadonlyArray<DesktopCaptainQuickAction>,
  handlers: MacDockMenuHandlers,
  resolve: M = m,
): Electron.MenuItemConstructorOptions[] {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: resolve(msg("New chat")),
      click: handlers.onNewChat,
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
    const sublabel =
      captain.subtitle && captain.subtitle !== captain.title
        ? captain.subtitle
        : captain.captainKind === "chief"
          ? resolve(msg("Chief of captains"))
          : undefined;
    template.push({
      label: captain.title.replaceAll("&", "&&"),
      ...(sublabel !== undefined ? { sublabel } : {}),
      click: () => handlers.onOpenCaptain(captain),
    });
  }

  return template;
}

/**
 * Builds Windows taskbar Jump List user tasks for ALL active captains, ordered so the highest-
 * priority captain (Chief) sits at the bottom of the Tasks section closest to the taskbar icon.
 */
export function buildWindowsUserTasks(
  captains: ReadonlyArray<DesktopCaptainQuickAction>,
  launch: WindowsJumpListLaunch,
  resolve: M = m,
): Electron.Task[] {
  if (captains.length === 0) return [];
  const tasks: Electron.Task[] = [];
  for (let index = captains.length - 1; index >= 0; index -= 1) {
    const captain = captains[index]!;
    const args = launch.isPackaged
      ? captain.deepLinkUrl
      : `"${launch.appPath}" ${captain.deepLinkUrl}`;
    const description =
      captain.subtitle ??
      (captain.captainKind === "chief"
        ? resolve(msg("Chief of captains"))
        : resolve(msg("Captain")));
    tasks.push({
      program: launch.execPath,
      arguments: args,
      iconPath: launch.execPath,
      iconIndex: 0,
      title: captain.title,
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

    let currentCaptains: ReadonlyArray<DesktopCaptainQuickAction> = [];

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

    const apply = (captains: ReadonlyArray<DesktopCaptainQuickAction>) => {
      try {
        if (platform === "darwin") {
          const template = buildMacDockMenuTemplate(captains, handlers, adapter.resolveMessage);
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
      apply(currentCaptains);
    });

    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: SET_CAPTAIN_QUICK_ACTIONS_CHANNEL,
        payload: CaptainQuickActionsPayload,
        result: Schema.Void,
        handler: (captains) =>
          Effect.sync(() => {
            currentCaptains = captains;
            apply(captains);
          }),
      }),
    );

    yield* app.on("before-quit", clearMacDockMenu);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unsubscribeLocale();
        clearMacDockMenu();
      }),
    );
  },
);
