import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { canSnooze, effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import {
  resolveGlobalThinkingVisibility,
  resolveThreadInlineAssetsExpansion,
  resolveThreadThinkingDisplay,
  resolveThreadToolCallExpansion,
  resolveToolCallDisplay,
  shouldExpandToolCallsByDefault,
} from "@t3tools/client-runtime/work-log/thinking-visibility";
import type { ServerConfig } from "@t3tools/contracts";
import type { ThinkingVisibility } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";

import type { AppBarMenuItem, AppBarTitleMenu } from "../../components/ui/AppBar.types";
import * as Dialog from "../../components/ui/Dialog";
import { useNowAfter } from "../../lib/clock";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { openThreadInNewWindow, supportsMultipleWindows } from "../../native/multiWindow";
import {
  EXPAND_INLINE_ASSETS_BY_DEFAULT,
  EXPAND_THINKING_BY_DEFAULT,
} from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import {
  markMobileGlobalInlineAssetsChange,
  resetMobileThreadInlineAssetsExpanded,
  setMobileThreadInlineAssetsExpanded,
  useMobileThreadInlineAssetsPreference,
} from "../../state/thread-inline-assets";
import {
  markMobileGlobalThinkingChange,
  resetMobileThreadThinkingVisibility,
  setMobileThreadThinkingVisibility,
  useMobileThreadThinkingPreference,
} from "../../state/thread-thinking";
import {
  markMobileGlobalToolCallsChange,
  resetMobileThreadToolCallsExpanded,
  setMobileThreadToolCallsExpanded,
  useMobileThreadToolCallExpansionPreference,
} from "../../state/thread-tool-calls";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadCanArchive } from "../home/threadArchive";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { getThreadListV2NewBranchMenuTitle } from "./thread-list-v2-row-appearance";
import {
  resolveThreadListV2SnoozeGateExpiryMs,
  resolveThreadListV2SnoozeMenuSelection,
  resolveThreadListV2SnoozePresets,
} from "./threadListV2";
import { canTurnThreadIntoProject, turnThreadIntoProject } from "./turnThreadIntoProject";
import { useCanShareWithGuest } from "./useCanShareWithGuest";

const THINKING_VISIBILITY_ORDER: ReadonlyArray<ThinkingVisibility> = [
  "expanded",
  "collapsed",
  "hidden",
];

const THINKING_VISIBILITY_LABELS: Record<ThinkingVisibility, string> = {
  expanded: msg("Expanded", { $context: "thinking visibility state" }),
  collapsed: msg("Collapsed", { $context: "thinking visibility state" }),
  hidden: msg("Hidden", { $context: "thinking visibility state" }),
};

export function useThreadHeaderTitleMenu(input: {
  readonly thread: EnvironmentThreadShell | null;
  readonly serverConfig: ServerConfig | null;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
}): {
  readonly titleMenu: AppBarTitleMenu | undefined;
  readonly customSnoozeSheet: ReactNode;
} {
  const { thread, serverConfig, onNewThreadOnBranch } = input;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);

  const {
    archiveThread,
    confirmDeleteThread,
    pinThread,
    regenerateThreadTitle,
    renameThread,
    setThreadAutoSettle,
    settleThread,
    snoozeThread,
    unpinThread,
    unsettleThread,
    unsnoozeThread,
  } = useThreadListActions();
  const markThreadUnread = useAtomCommand(threadEnvironment.markUnread);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const canShareWithGuest = useCanShareWithGuest(thread?.environmentId ?? null);
  const threadKey = thread ? scopedThreadKey(thread.environmentId, thread.id) : null;
  const threadThinkingPreference = useMobileThreadThinkingPreference(threadKey);
  const threadToolCallPreference = useMobileThreadToolCallExpansionPreference(threadKey);
  const threadInlineAssetsPreference = useMobileThreadInlineAssetsPreference(threadKey);

  const snoozeGateExpiryMs =
    thread !== null && serverConfig !== null
      ? resolveThreadListV2SnoozeGateExpiryMs(thread, { now: thread.latestUserMessageAt ?? "" })
      : null;
  const nowMs = useNowAfter(snoozeGateExpiryMs);

  if (!thread || threadKey === null) {
    return { titleMenu: undefined, customSnoozeSheet: null };
  }

  const nowIso = new Date(nowMs).toISOString();
  const configLoaded = serverConfig !== null;
  const snoozed = configLoaded && effectiveSnoozed(thread, { now: nowIso });
  const settled = configLoaded && thread.settledOverride === "settled";
  const snoozable = configLoaded && !snoozed && !settled && canSnooze(thread, { now: nowIso });
  const snoozePresets = snoozable
    ? resolveThreadListV2SnoozePresets(
        {
          secondary: "snooze",
          now: nowIso,
          presets: serverConfig.settings.snoozePresets,
        },
        m,
      )
    : [];
  const autoSettleOptOutSupported =
    serverConfig?.environment.capabilities.threadAutoSettleOptOut === true;
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const canTurnIntoProject = canTurnThreadIntoProject(thread);
  const canArchive = threadCanArchive(thread.runtime);
  const preferencesLoaded = AsyncResult.isSuccess(preferences);
  const globalThinkingVisibility = preferencesLoaded
    ? resolveGlobalThinkingVisibility({
        thinkingVisibility: preferences.value.thinkingVisibility,
        toolCallVisibility: preferences.value.toolCallVisibility,
        expandThinkingByDefault: preferences.value.expandThinkingByDefault,
        defaultExpanded: EXPAND_THINKING_BY_DEFAULT,
      })
    : "collapsed";
  const resolvedThinking = resolveThreadThinkingDisplay(
    threadThinkingPreference,
    globalThinkingVisibility,
  );
  const effectiveThinking = resolvedThinking._tag;
  const hasThreadThinkingOverride = resolvedThinking.source === "thread";
  const toolCallVisibility = preferencesLoaded
    ? (preferences.value.toolCallVisibility ?? "showAll")
    : "showAll";
  const globalToolCallsExpanded = preferencesLoaded
    ? shouldExpandToolCallsByDefault(
        resolveToolCallDisplay(
          toolCallVisibility,
          preferences.value.expandToolCallsByDefault ?? false,
        ),
      )
    : false;
  const resolvedToolCalls = resolveThreadToolCallExpansion(
    threadToolCallPreference,
    globalToolCallsExpanded,
  );
  const effectiveToolCallsExpanded = resolvedToolCalls.expanded;
  const hasThreadToolCallsOverride = resolvedToolCalls.source === "thread";
  const toolCallsVisible = toolCallVisibility !== "hideAll";
  const globalInlineAssetsExpanded = preferencesLoaded
    ? (preferences.value.expandInlineAssetsByDefault ?? EXPAND_INLINE_ASSETS_BY_DEFAULT)
    : EXPAND_INLINE_ASSETS_BY_DEFAULT;
  const resolvedInlineAssets = resolveThreadInlineAssetsExpansion(
    threadInlineAssetsPreference,
    globalInlineAssetsExpanded,
  );
  const effectiveInlineAssetsExpanded = resolvedInlineAssets.expanded;
  const hasThreadInlineAssetsOverride = resolvedInlineAssets.source === "thread";

  const canOpenInNewWindow = supportsMultipleWindows();

  const primaryItems: AppBarMenuItem[] = [
    {
      id: "artifacts",
      title: gt("Artifacts & Media"),
      icon: "photo.on.rectangle.angled",
      onPress: () => {
        navigation.navigate("ThreadArtifacts", {
          environmentId: String(thread.environmentId),
          threadId: String(thread.id),
        });
      },
    },
    ...(canOpenInNewWindow
      ? [
          {
            id: "open-in-new-window",
            title: gt("Open in new window"),
            icon: "macwindow.badge.plus",
            onPress: () => {
              void openThreadInNewWindow({
                environmentId: thread.environmentId,
                threadId: thread.id,
              });
            },
          } satisfies AppBarMenuItem,
        ]
      : []),
    {
      id: "rename",
      title: gt("Rename", { $context: "verb, thread action" }),
      icon: "square.and.pencil",
      onPress: () => renameThread(thread),
    },
    ...(configLoaded
      ? [
          {
            id: "regenerate-title",
            title: isRegeneratingTitle ? gt("Regenerating…") : gt("Regenerate title"),
            icon: "arrow.clockwise",
            disabled: isRegeneratingTitle,
            onPress: () => {
              void regenerateThreadTitle(thread);
            },
          } satisfies AppBarMenuItem,
        ]
      : []),
    ...(configLoaded && !snoozed
      ? [
          thread.pinnedAt != null
            ? ({
                id: "unpin",
                title: gt("Unpin", { $context: "verb, thread action" }),
                icon: "pin.slash",
                onPress: () => {
                  void unpinThread(thread);
                },
              } satisfies AppBarMenuItem)
            : ({
                id: "pin",
                title: gt("Pin", { $context: "verb, thread action" }),
                icon: "pin",
                onPress: () => {
                  void pinThread(thread);
                },
              } satisfies AppBarMenuItem),
        ]
      : []),
    ...(snoozed
      ? [
          {
            id: "unsnooze",
            title: gt("Wake", { $context: "verb, wake a snoozed thread" }),
            icon: "alarm",
            onPress: () => {
              void unsnoozeThread(thread);
            },
          } satisfies AppBarMenuItem,
        ]
      : configLoaded
        ? [
            settled
              ? ({
                  id: "unsettle",
                  title: gt("Un-settle", { $context: "verb, return a settled thread to active" }),
                  icon: "arrow.uturn.backward",
                  onPress: () => {
                    void unsettleThread(thread);
                  },
                } satisfies AppBarMenuItem)
              : ({
                  id: "settle",
                  title: gt("Settle", { $context: "verb, thread action" }),
                  icon: "checkmark.circle",
                  onPress: () => {
                    void settleThread(thread);
                  },
                } satisfies AppBarMenuItem),
          ]
        : []),
    ...(snoozable
      ? [
          {
            id: "snooze",
            title: gt("Snooze", { $context: "verb, thread action" }),
            icon: "clock",
            items: [
              ...snoozePresets.map((preset): AppBarMenuItem => ({
                id: `snooze:${preset.id}`,
                title: preset.label,
                subtitle: preset.whenLabel,
                onPress: () => {
                  const selection = resolveThreadListV2SnoozeMenuSelection({
                    event: `snooze:${preset.id}`,
                    displayedPresets: snoozePresets,
                    now: new Date(),
                    presets: serverConfig?.settings.snoozePresets,
                  });
                  if (selection._tag === "selected") {
                    void snoozeThread(thread, selection.preset.snoozedUntil);
                  } else if (selection._tag === "expired") {
                    Dialog.alert(
                      gt("Could not snooze thread"),
                      gt("That snooze time has passed. Choose another time."),
                    );
                  }
                },
              })),
              {
                id: "snooze:custom",
                title: gt("Custom…", { $context: "custom snooze time" }),
                onPress: () => setCustomSnoozeOpen(true),
              },
            ],
          } satisfies AppBarMenuItem,
        ]
      : []),
    {
      id: "mark-unread",
      title: gt("Mark unread"),
      icon: "envelope.badge",
      onPress: () => {
        void markThreadUnread({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
      },
    },
  ];

  const preferenceItems: AppBarMenuItem[] = [
    ...(preferencesLoaded
      ? [
          {
            id: "thinking",
            title: gt("Thinking"),
            subtitle: m(THINKING_VISIBILITY_LABELS[effectiveThinking]),
            icon: "brain",
            items: [
              {
                id: "thinking:thread",
                title: gt("This thread"),
                inline: true,
                items: [
                  ...THINKING_VISIBILITY_ORDER.map((value): AppBarMenuItem => ({
                    id: `thinking:thread:${value}`,
                    title: m(THINKING_VISIBILITY_LABELS[value]),
                    selected: effectiveThinking === value,
                    onPress: () => {
                      setMobileThreadThinkingVisibility(threadKey, value, globalThinkingVisibility);
                    },
                  })),
                  ...(hasThreadThinkingOverride
                    ? [
                        {
                          id: "thinking:thread:reset",
                          title: gt("Follow global default"),
                          onPress: () => {
                            resetMobileThreadThinkingVisibility(threadKey);
                          },
                        } satisfies AppBarMenuItem,
                      ]
                    : []),
                ],
              },
              {
                id: "thinking:global",
                title: gt("Global default"),
                inline: true,
                items: THINKING_VISIBILITY_ORDER.map((value): AppBarMenuItem => ({
                  id: `thinking:global:${value}`,
                  title: m(THINKING_VISIBILITY_LABELS[value]),
                  selected: globalThinkingVisibility === value,
                  onPress: () => {
                    markMobileGlobalThinkingChange(threadKey);
                    void savePreferences({
                      thinkingVisibility: value,
                      expandThinkingByDefault: value === "expanded",
                    });
                  },
                })),
              },
            ],
          } satisfies AppBarMenuItem,
        ]
      : []),
    ...(preferencesLoaded && toolCallsVisible
      ? [
          {
            id: "tool-calls",
            title: gt("Tool calls"),
            subtitle: effectiveToolCallsExpanded
              ? gt("Expanded", { $context: "tool call expansion state" })
              : gt("Collapsed", { $context: "tool call expansion state" }),
            icon: "wrench",
            items: [
              {
                id: "tool-calls:thread",
                title: gt("This thread"),
                inline: true,
                items: [
                  {
                    id: "tool-calls:thread:expanded",
                    title: gt("Expanded", { $context: "tool call expansion state" }),
                    selected: effectiveToolCallsExpanded,
                    onPress: () => {
                      setMobileThreadToolCallsExpanded(threadKey, true, globalToolCallsExpanded);
                    },
                  },
                  {
                    id: "tool-calls:thread:collapsed",
                    title: gt("Collapsed", { $context: "tool call expansion state" }),
                    selected: !effectiveToolCallsExpanded,
                    onPress: () => {
                      setMobileThreadToolCallsExpanded(threadKey, false, globalToolCallsExpanded);
                    },
                  },
                  ...(hasThreadToolCallsOverride
                    ? [
                        {
                          id: "tool-calls:thread:reset",
                          title: gt("Follow global default"),
                          onPress: () => {
                            resetMobileThreadToolCallsExpanded(threadKey);
                          },
                        } satisfies AppBarMenuItem,
                      ]
                    : []),
                ],
              },
              {
                id: "tool-calls:global",
                title: gt("Global default"),
                inline: true,
                items: [
                  {
                    id: "tool-calls:global:expanded",
                    title: gt("Expanded", { $context: "tool call expansion state" }),
                    selected: globalToolCallsExpanded,
                    onPress: () => {
                      markMobileGlobalToolCallsChange(threadKey);
                      void savePreferences({ expandToolCallsByDefault: true });
                    },
                  },
                  {
                    id: "tool-calls:global:collapsed",
                    title: gt("Collapsed", { $context: "tool call expansion state" }),
                    selected: !globalToolCallsExpanded,
                    onPress: () => {
                      markMobileGlobalToolCallsChange(threadKey);
                      void savePreferences({ expandToolCallsByDefault: false });
                    },
                  },
                ],
              },
            ],
          } satisfies AppBarMenuItem,
        ]
      : []),
    ...(preferencesLoaded
      ? [
          {
            id: "inline-assets",
            title: gt("Inline previews"),
            subtitle: effectiveInlineAssetsExpanded
              ? gt("Thumbnails", { $context: "inline asset preview state" })
              : gt("Links only", { $context: "inline asset preview state" }),
            icon: "doc.richtext",
            items: [
              {
                id: "inline-assets:thread",
                title: gt("This thread"),
                inline: true,
                items: [
                  {
                    id: "inline-assets:thread:expanded",
                    title: gt("Thumbnails", { $context: "inline asset preview state" }),
                    selected: effectiveInlineAssetsExpanded,
                    onPress: () => {
                      setMobileThreadInlineAssetsExpanded(
                        threadKey,
                        true,
                        globalInlineAssetsExpanded,
                      );
                    },
                  },
                  {
                    id: "inline-assets:thread:collapsed",
                    title: gt("Links only", { $context: "inline asset preview state" }),
                    selected: !effectiveInlineAssetsExpanded,
                    onPress: () => {
                      setMobileThreadInlineAssetsExpanded(
                        threadKey,
                        false,
                        globalInlineAssetsExpanded,
                      );
                    },
                  },
                  ...(hasThreadInlineAssetsOverride
                    ? [
                        {
                          id: "inline-assets:thread:reset",
                          title: gt("Follow global default"),
                          onPress: () => {
                            resetMobileThreadInlineAssetsExpanded(threadKey);
                          },
                        } satisfies AppBarMenuItem,
                      ]
                    : []),
                ],
              },
              {
                id: "inline-assets:global",
                title: gt("Global default"),
                inline: true,
                items: [
                  {
                    id: "inline-assets:global:expanded",
                    title: gt("Thumbnails", { $context: "inline asset preview state" }),
                    selected: globalInlineAssetsExpanded,
                    onPress: () => {
                      markMobileGlobalInlineAssetsChange(threadKey);
                      void savePreferences({ expandInlineAssetsByDefault: true });
                    },
                  },
                  {
                    id: "inline-assets:global:collapsed",
                    title: gt("Links only", { $context: "inline asset preview state" }),
                    selected: !globalInlineAssetsExpanded,
                    onPress: () => {
                      markMobileGlobalInlineAssetsChange(threadKey);
                      void savePreferences({ expandInlineAssetsByDefault: false });
                    },
                  },
                ],
              },
            ],
          } satisfies AppBarMenuItem,
        ]
      : []),
    ...(autoSettleOptOutSupported
      ? [
          {
            id: "auto-settle",
            title: gt("Auto-settle behavior"),
            icon: "timer",
            items: [
              {
                id: "auto-settle:enabled",
                title: gt("Follow settings"),
                selected: thread.autoSettleDisabledAt == null,
                onPress: () => {
                  void setThreadAutoSettle(thread, true);
                },
              },
              {
                id: "auto-settle:disabled",
                title: gt("Never", { $context: "never auto-settle this thread" }),
                selected: thread.autoSettleDisabledAt != null,
                onPress: () => {
                  void setThreadAutoSettle(thread, false);
                },
              },
            ],
          } satisfies AppBarMenuItem,
        ]
      : []),
  ];

  const utilityItems: AppBarMenuItem[] = [
    ...(thread.branch
      ? [
          {
            id: "new-thread-on-branch",
            title: getThreadListV2NewBranchMenuTitle(thread.branch, m),
            icon: "square.and.pencil",
            onPress: () => onNewThreadOnBranch(thread),
          } satisfies AppBarMenuItem,
        ]
      : []),
    ...(canTurnIntoProject
      ? [
          {
            id: "turn-into-project",
            title: gt("Turn into project"),
            icon: "folder.badge.plus",
            disabled: !canArchive,
            onPress: () => {
              void turnThreadIntoProject(thread);
            },
          } satisfies AppBarMenuItem,
        ]
      : []),
    {
      id: "copy-thread",
      title: gt("Copy thread"),
      icon: "text.bubble",
      onPress: () => {
        const target = threadChipCopyTarget(
          { environmentId: thread.environmentId, threadId: thread.id },
          thread.title,
          undefined,
          m,
        );
        void copyThreadReference(target).then((didCopy) => {
          if (!didCopy) Dialog.alert(target.failureTitle, gt("Try copying this thread again."));
        });
      },
    },
    {
      id: "copy-thread-id",
      title: gt("Copy thread ID"),
      icon: "doc.on.doc",
      onPress: () => copyTextWithHaptic(thread.id, { target: "thread-id" }),
    },
    {
      id: "share-link",
      title: gt("Share link"),
      icon: "square.and.arrow.up",
      onPress: () => {
        navigation.navigate("ThreadShare", {
          environmentId: thread.environmentId,
          threadId: thread.id,
        });
      },
    },
    ...(canShareWithGuest
      ? [
          {
            id: "share-guest",
            title: gt("Share with guest"),
            icon: "person.badge.plus",
            onPress: () => {
              navigation.navigate("ThreadGuestShare", {
                environmentId: thread.environmentId,
                threadId: thread.id,
              });
            },
          } satisfies AppBarMenuItem,
        ]
      : []),
  ];

  const destructiveItems: AppBarMenuItem[] = [
    {
      id: "archive",
      title: gt("Archive", { $context: "verb, thread action" }),
      icon: "archivebox",
      disabled: !canArchive,
      onPress: () => {
        void archiveThread(thread);
      },
    },
    {
      id: "delete",
      title: gt("Delete", { $context: "verb, thread action" }),
      icon: "trash",
      destructive: true,
      onPress: () => confirmDeleteThread(thread),
    },
  ];

  const items: AppBarMenuItem[] = [
    ...primaryItems,
    ...(preferenceItems.length > 0
      ? [{ id: "preferences", inline: true, items: preferenceItems } satisfies AppBarMenuItem]
      : []),
    { id: "utilities", inline: true, items: utilityItems },
    { id: "destructive", inline: true, items: destructiveItems },
  ];

  return {
    titleMenu: { title: thread.title, items },
    customSnoozeSheet: customSnoozeOpen ? (
      <CustomSnoozeSheet
        onClose={() => setCustomSnoozeOpen(false)}
        onSnooze={(snoozedUntil) => {
          setCustomSnoozeOpen(false);
          void snoozeThread(thread, snoozedUntil);
        }}
      />
    ) : null,
  };
}
