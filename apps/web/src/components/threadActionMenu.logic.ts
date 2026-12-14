import type { ContextMenuItem } from "@t3tools/contracts";
import type { ThinkingVisibility } from "@t3tools/contracts/settings";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../i18n/messages";

export type ThreadActionMenuId =
  | "find"
  | "artifacts"
  | "open-in-new-window"
  | "select"
  | "new-thread-on-branch"
  | "filter-by-project"
  | "turn-into-project"
  | "project-settings"
  | "pin"
  | "unpin"
  | "settle"
  | "unsettle"
  | "auto-settle"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "thinking"
  | "thinking:thread"
  | `thinking:thread:${ThinkingVisibility}`
  | "thinking:thread:reset"
  | "thinking:global"
  | `thinking:global:${ThinkingVisibility}`
  | "tool-calls"
  | "tool-calls:thread"
  | "tool-calls:thread:expanded"
  | "tool-calls:thread:collapsed"
  | "tool-calls:thread:reset"
  | "tool-calls:global"
  | "tool-calls:global:expanded"
  | "tool-calls:global:collapsed"
  | "inline-assets"
  | "inline-assets:thread"
  | "inline-assets:thread:expanded"
  | "inline-assets:thread:collapsed"
  | "inline-assets:thread:reset"
  | "inline-assets:global"
  | "inline-assets:global:expanded"
  | "inline-assets:global:collapsed"
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | "rename"
  | "regenerate-title"
  | "mark-unread"
  | "share-link"
  | "share-guest"
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "copy-thread"
  | "copy-thread-id"
  | "archive"
  | "delete";

export type DraftActionMenuId =
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "project-settings"
  | "discard";

export function buildDraftActionMenuItems(
  options: {
    readonly hasPath: boolean;
    readonly hasBranch: boolean;
    readonly hasProject: boolean;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<ContextMenuItem<DraftActionMenuId>> {
  return [
    {
      id: "copy",
      label: resolve(msg("Copy", { $context: "submenu of things to copy" })),
      icon: "copy",
      disabled: !options.hasPath && !options.hasBranch,
      children: [
        ...(options.hasPath
          ? [
              {
                id: "copy-path" as const,
                label: resolve(msg("Path", { $context: "copy the file path" })),
                icon: "folder",
              },
            ]
          : []),
        ...(options.hasBranch
          ? [
              {
                id: "copy-branch" as const,
                label: resolve(msg("Branch", { $context: "copy the git branch name" })),
                icon: "git-branch",
              },
            ]
          : []),
      ],
    },
    ...(options.hasProject
      ? [
          {
            id: "project-settings" as const,
            label: resolve(msg("Project settings")),
            icon: "settings",
          },
        ]
      : []),
    {
      id: "discard",
      label: resolve(msg("Discard draft")),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  ];
}

export interface ThreadActionMenuState {
  readonly canOperate: boolean;
  readonly canFind?: boolean;
  readonly canOpenInNewWindow?: boolean;
  /** True when the list supports entering multi-select mode from this thread's menu. */
  readonly canSelect?: boolean;
  /** False where no inline title editor is rendered, such as sidebar search results. */
  readonly canRename?: boolean;
  readonly branch: string | null;
  readonly projectFilter: {
    readonly label: string;
    readonly isActive: boolean;
  } | null;
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  readonly autoSettleEnabled: boolean;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  /** Archive rejects attached providers, so disable it while running. */
  readonly isRunning: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** Guest links need their own grant, so the caller checks it instead of `canOperate`. */
  readonly canShareWithGuest?: boolean;
  /** A No project thread with its own folder, on a server that can promote it. */
  readonly canTurnIntoProject?: boolean;
  readonly thinkingMenu?: {
    readonly effective: ThinkingVisibility;
    readonly global: ThinkingVisibility;
    readonly hasOverride: boolean;
  };
  readonly toolCallsMenu?: {
    readonly effectiveExpanded: boolean;
    readonly globalExpanded: boolean;
    readonly hasOverride: boolean;
  };
  readonly inlineAssetsMenu?: {
    readonly effectiveExpanded: boolean;
    readonly globalExpanded: boolean;
    readonly hasOverride: boolean;
  };
}

/** Local navigation, read markers, display preferences, and copying remain available to read-only clients. */
export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {
  if (
    action.startsWith("thinking:") ||
    action.startsWith("tool-calls:") ||
    action.startsWith("inline-assets:")
  ) {
    return false;
  }
  return ![
    "find",
    "artifacts",
    "open-in-new-window",
    "select",
    "new-thread-on-branch",
    "project-settings",
    "mark-unread",
    "share-link",
    "share-guest",
    "thinking",
    "tool-calls",
    "inline-assets",
    "copy",
    "copy-path",
    "copy-branch",
    "copy-thread",
    "copy-thread-id",
  ].includes(action);
}

export function buildThreadActionMenuItems(
  state: ThreadActionMenuState,
  resolve: MessageResolver = m,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.canFind
      ? [{ id: "find" as const, label: resolve(msg("Find in thread")), icon: "text-search" }]
      : []),
    { id: "artifacts" as const, label: resolve(msg("Artifacts & Media")), icon: "layers" },
    ...(state.canOpenInNewWindow
      ? [
          {
            id: "open-in-new-window" as const,
            label: resolve(msg("Open in new window")),
            icon: "external-link",
          },
        ]
      : []),
    ...(state.branch
      ? [
          {
            id: "new-thread-on-branch" as const,
            label: resolve(msg("New thread on {branch}", { branch: state.branch })),
            icon: "message-square-plus",
          },
        ]
      : []),
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? { id: "unpin" as const, label: resolve(msg("Unpin thread")), icon: "pin-off" }
            : { id: "pin" as const, label: resolve(msg("Pin thread")), icon: "pin" },
        ]
      : []),
    ...(state.supports.settlement
      ? [
          state.isSettled
            ? {
                id: "unsettle" as const,
                label: resolve(msg("Un-settle thread")),
                icon: "circle-check",
              }
            : { id: "settle" as const, label: resolve(msg("Settle thread")), icon: "circle-check" },
        ]
      : []),
    ...(state.supports.snooze
      ? [
          state.isSnoozed
            ? { id: "unsnooze" as const, label: resolve(msg("Wake thread")), icon: "clock" }
            : {
                id: "snooze" as const,
                label: resolve(msg("Snooze", { $context: "verb, snooze the thread" })),
                icon: "clock",
                disabled: !state.canSnoozeNow,
                children: [
                  ...state.snoozePresets.map((preset) => ({
                    id: `snooze:${preset.id}` as const,
                    label: preset.label,
                    detail: preset.whenLabel,
                  })),
                  {
                    id: "snooze:custom" as const,
                    label: resolve(msg("Custom…")),
                    separatorBefore: state.snoozePresets.length > 0,
                  },
                ],
              },
        ]
      : []),
    ...(state.canSelect
      ? [
          {
            id: "select" as const,
            label: resolve(msg("Select", { $context: "verb, start selecting multiple threads" })),
            icon: "square-check",
          },
        ]
      : []),
    {
      id: "rename",
      label: resolve(msg("Rename thread")),
      icon: "pencil",
      disabled: state.canRename === false,
      separatorBefore: true,
    },
    ...(state.supports.titleRegeneration
      ? [
          {
            id: "regenerate-title" as const,
            label: state.isRegeneratingTitle
              ? resolve(msg("Regenerating…"))
              : resolve(msg("Regenerate title")),
            icon: "refresh-cw",
            disabled: state.isRegeneratingTitle,
          },
        ]
      : []),
    { id: "mark-unread", label: resolve(msg("Mark unread")), icon: "mail-open" },
    { id: "share-link", label: resolve(msg("Share link")), icon: "external-link" },
    ...(state.canShareWithGuest
      ? [{ id: "share-guest" as const, label: resolve(msg("Share with guest")), icon: "user-plus" }]
      : []),
    ...(state.projectFilter
      ? [
          {
            id: "filter-by-project" as const,
            label: state.projectFilter.isActive
              ? resolve(msg("Show all projects"))
              : resolve(msg("Filter by {project}", { project: state.projectFilter.label })),
            icon: "folder-tree",
          },
        ]
      : []),
    ...(state.canTurnIntoProject
      ? [
          {
            id: "turn-into-project" as const,
            label: resolve(msg("Turn into project")),
            icon: "folder-plus",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.thinkingMenu
      ? (() => {
          const thinking = state.thinkingMenu;
          const labelFor = (value: ThinkingVisibility) =>
            value === "expanded"
              ? resolve(msg("Expanded", { $context: "thinking visibility state" }))
              : value === "collapsed"
                ? resolve(msg("Collapsed", { $context: "thinking visibility state" }))
                : resolve(msg("Hidden", { $context: "thinking visibility state" }));
          const order: ReadonlyArray<ThinkingVisibility> = ["expanded", "collapsed", "hidden"];
          return [
            {
              id: "thinking" as const,
              label: resolve(msg("Thinking")),
              detail: labelFor(thinking.effective),
              icon: "brain",
              separatorBefore: true,
              children: [
                {
                  id: "thinking:thread" as const,
                  label: resolve(msg("This thread")),
                  detail: labelFor(thinking.effective),
                  children: [
                    ...order.map((value) => ({
                      id: `thinking:thread:${value}` as const,
                      label: labelFor(value),
                      checked: thinking.effective === value,
                    })),
                    ...(thinking.hasOverride
                      ? [
                          {
                            id: "thinking:thread:reset" as const,
                            label: resolve(msg("Follow global default")),
                            separatorBefore: true,
                          },
                        ]
                      : []),
                  ],
                },
                {
                  id: "thinking:global" as const,
                  label: resolve(msg("Global default")),
                  detail: labelFor(thinking.global),
                  children: order.map((value) => ({
                    id: `thinking:global:${value}` as const,
                    label: labelFor(value),
                    checked: thinking.global === value,
                  })),
                },
              ],
            },
          ];
        })()
      : []),
    ...(state.toolCallsMenu
      ? (() => {
          const toolCalls = state.toolCallsMenu;
          const expandedLabel = resolve(msg("Expanded", { $context: "tool call expansion state" }));
          const collapsedLabel = resolve(
            msg("Collapsed", { $context: "tool call expansion state" }),
          );
          const labelFor = (expanded: boolean) => (expanded ? expandedLabel : collapsedLabel);
          return [
            {
              id: "tool-calls" as const,
              label: resolve(msg("Tool calls")),
              detail: labelFor(toolCalls.effectiveExpanded),
              icon: "wrench",
              ...(!state.thinkingMenu ? { separatorBefore: true } : {}),
              children: [
                {
                  id: "tool-calls:thread" as const,
                  label: resolve(msg("This thread")),
                  detail: labelFor(toolCalls.effectiveExpanded),
                  children: [
                    {
                      id: "tool-calls:thread:expanded" as const,
                      label: expandedLabel,
                      checked: toolCalls.effectiveExpanded,
                    },
                    {
                      id: "tool-calls:thread:collapsed" as const,
                      label: collapsedLabel,
                      checked: !toolCalls.effectiveExpanded,
                    },
                    ...(toolCalls.hasOverride
                      ? [
                          {
                            id: "tool-calls:thread:reset" as const,
                            label: resolve(msg("Follow global default")),
                            separatorBefore: true,
                          },
                        ]
                      : []),
                  ],
                },
                {
                  id: "tool-calls:global" as const,
                  label: resolve(msg("Global default")),
                  detail: labelFor(toolCalls.globalExpanded),
                  children: [
                    {
                      id: "tool-calls:global:expanded" as const,
                      label: expandedLabel,
                      checked: toolCalls.globalExpanded,
                    },
                    {
                      id: "tool-calls:global:collapsed" as const,
                      label: collapsedLabel,
                      checked: !toolCalls.globalExpanded,
                    },
                  ],
                },
              ],
            },
          ];
        })()
      : []),
    ...(state.inlineAssetsMenu
      ? (() => {
          const inlineAssets = state.inlineAssetsMenu;
          const expandedLabel = resolve(
            msg("Thumbnails", { $context: "inline asset preview state" }),
          );
          const collapsedLabel = resolve(
            msg("Links only", { $context: "inline asset preview state" }),
          );
          const labelFor = (expanded: boolean) => (expanded ? expandedLabel : collapsedLabel);
          return [
            {
              id: "inline-assets" as const,
              label: resolve(msg("Inline previews")),
              detail: labelFor(inlineAssets.effectiveExpanded),
              icon: "file-text",
              ...(!state.thinkingMenu && !state.toolCallsMenu ? { separatorBefore: true } : {}),
              children: [
                {
                  id: "inline-assets:thread" as const,
                  label: resolve(msg("This thread")),
                  detail: labelFor(inlineAssets.effectiveExpanded),
                  children: [
                    {
                      id: "inline-assets:thread:expanded" as const,
                      label: expandedLabel,
                      checked: inlineAssets.effectiveExpanded,
                    },
                    {
                      id: "inline-assets:thread:collapsed" as const,
                      label: collapsedLabel,
                      checked: !inlineAssets.effectiveExpanded,
                    },
                    ...(inlineAssets.hasOverride
                      ? [
                          {
                            id: "inline-assets:thread:reset" as const,
                            label: resolve(msg("Follow global default")),
                            separatorBefore: true,
                          },
                        ]
                      : []),
                  ],
                },
                {
                  id: "inline-assets:global" as const,
                  label: resolve(msg("Global default")),
                  detail: labelFor(inlineAssets.globalExpanded),
                  children: [
                    {
                      id: "inline-assets:global:expanded" as const,
                      label: expandedLabel,
                      checked: inlineAssets.globalExpanded,
                    },
                    {
                      id: "inline-assets:global:collapsed" as const,
                      label: collapsedLabel,
                      checked: !inlineAssets.globalExpanded,
                    },
                  ],
                },
              ],
            },
          ];
        })()
      : []),
    ...(state.supports.autoSettleOptOut
      ? [
          {
            id: "auto-settle" as const,
            label: resolve(msg("Auto-settle behavior")),
            icon: "timer",
            children: [
              {
                id: "auto-settle:enabled" as const,
                label: resolve(msg("Follow settings")),
                checked: state.autoSettleEnabled,
              },
              {
                id: "auto-settle:disabled" as const,
                label: resolve(msg("Never", { $context: "auto-settle never" })),
                checked: !state.autoSettleEnabled,
              },
            ],
          },
        ]
      : []),
    {
      id: "copy",
      label: resolve(msg("Copy", { $context: "submenu of things to copy" })),
      icon: "copy",
      separatorBefore: true,
      children: [
        {
          id: "copy-path",
          label: resolve(msg("Path", { $context: "copy the file path" })),
          icon: "folder",
        },
        ...(state.branch
          ? [
              {
                id: "copy-branch" as const,
                label: resolve(msg("Branch", { $context: "copy the git branch name" })),
                icon: "git-branch",
              },
            ]
          : []),
        {
          id: "copy-thread",
          label: resolve(msg("Thread", { $context: "copy the thread contents" })),
          icon: "message-square",
        },
        { id: "copy-thread-id", label: resolve(msg("Thread ID")), icon: "hash" },
      ],
    },
    { id: "project-settings", label: resolve(msg("Project settings")), icon: "settings" },
    {
      id: "archive",
      label: resolve(msg("Archive thread")),
      icon: "archive",
      disabled: state.isRunning,
      separatorBefore: true,
    },
    {
      id: "delete",
      label: resolve(msg("Delete", { $context: "verb, delete the thread" })),
      destructive: true,
      icon: "trash",
    },
  ];
  return state.canOperate
    ? items
    : items.map((item) =>
        threadActionRequiresOperate(item.id)
          ? {
              ...item,
              disabled: true,
              ...(item.children
                ? { children: item.children.map((child) => ({ ...child, disabled: true })) }
                : {}),
            }
          : item,
      );
}
