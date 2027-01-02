import type { RemoteOpenDevice } from "@t3tools/contracts/remoteOpen";
import type { ThinkingVisibility } from "@t3tools/contracts/settings";
import { mSource, msg, type M } from "gt-i18n";

import type { SnoozePreset } from "./threadSettled.ts";

export type CurrentThreadPaletteIcon =
  | "fork"
  | "rename"
  | "settle"
  | "unsettle"
  | "snooze"
  | "wake"
  | "thinking"
  | "tool-calls"
  | "inline-assets"
  | "auto-settle"
  | "pin"
  | "unpin"
  | "mark-unread"
  | "regenerate-title"
  | "open-in-new-window"
  | "open-on-device"
  | "device-phone"
  | "device-tablet"
  | "device-laptop"
  | "device-desktop"
  | "device-vision"
  | "device-web"
  | "new-thread-on-branch"
  | "turn-into-project"
  | "copy-path"
  | "copy-branch"
  | "copy-thread-id"
  | "read-aloud"
  | "read-aloud-off"
  | "read-aloud-stop"
  | "tandem-listen"
  | "tandem-listen-stop"
  | "archive"
  | "delete";

export type CurrentThreadPaletteActionId =
  | "fork"
  | "rename"
  | "settle"
  | "unsettle"
  | "unsnooze"
  | `snooze:${string}`
  | `thinking:thread:${ThinkingVisibility}`
  | "thinking:thread:reset"
  | `thinking:global:${ThinkingVisibility}`
  | "tool-calls:thread:expanded"
  | "tool-calls:thread:collapsed"
  | "tool-calls:thread:reset"
  | "tool-calls:global:expanded"
  | "tool-calls:global:collapsed"
  | "inline-assets:thread:expanded"
  | "inline-assets:thread:collapsed"
  | "inline-assets:thread:reset"
  | "inline-assets:global:expanded"
  | "inline-assets:global:collapsed"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "pin"
  | "unpin"
  | "mark-unread"
  | "regenerate-title"
  | "open-in-new-window"
  | `open-on-device:${string}`
  | "new-thread-on-branch"
  | "turn-into-project"
  | "copy-path"
  | "copy-branch"
  | "copy-thread-id"
  | "read-aloud:toggle"
  | "read-aloud:read-last"
  | "read-aloud:stop"
  | "tandem-listen:toggle"
  | "tandem-listen:cancel"
  | "archive"
  | "delete";

export type CurrentThreadPaletteSubmenuId =
  | "thread-open-on-device"
  | "thread-snooze"
  | "thread-thinking"
  | "thread-tool-calls"
  | "thread-inline-assets"
  | "thread-auto-settle";

export interface CurrentThreadPaletteActionDescriptor {
  readonly kind: "action";
  readonly id: CurrentThreadPaletteActionId;
  readonly title: string;
  /** Title shown when surfaced directly in root search outside its submenu. */
  readonly nestedTitle?: string;
  /** Extra search phrases used when this choice is surfaced directly in root search. */
  readonly nestedSearchTerms?: ReadonlyArray<string>;
  readonly detail?: string;
  readonly searchTerms: ReadonlyArray<string>;
  readonly icon: CurrentThreadPaletteIcon;
  readonly checked?: boolean;
  readonly disabled?: boolean;
}

export interface CurrentThreadPaletteGroupDescriptor {
  readonly id: string;
  readonly label: string;
  readonly items: ReadonlyArray<CurrentThreadPaletteActionDescriptor>;
}

export interface CurrentThreadPaletteSubmenuDescriptor {
  readonly kind: "submenu";
  readonly id: CurrentThreadPaletteSubmenuId;
  readonly title: string;
  readonly detail?: string;
  readonly searchTerms: ReadonlyArray<string>;
  readonly icon: CurrentThreadPaletteIcon;
  readonly groups: ReadonlyArray<CurrentThreadPaletteGroupDescriptor>;
}

export type CurrentThreadPaletteItemDescriptor =
  | CurrentThreadPaletteActionDescriptor
  | CurrentThreadPaletteSubmenuDescriptor;

export interface CurrentThreadPaletteRemoteDevice {
  readonly id: RemoteOpenDevice["id"];
  readonly label: RemoteOpenDevice["label"];
  readonly platform: RemoteOpenDevice["platform"];
  readonly connected: RemoteOpenDevice["connected"];
  readonly status: RemoteOpenDevice["status"];
  readonly aliases: RemoteOpenDevice["aliases"];
  readonly isCurrent?: boolean;
}

export interface CurrentThreadPaletteReadAloudInput {
  readonly enabled: boolean;
  readonly isReading: boolean;
  readonly hasAssistantReply: boolean;
}

export interface CurrentThreadPaletteTandemListenInput {
  readonly available: boolean;
  readonly activeHere: boolean;
  readonly lineCount: number;
}

export interface CurrentThreadPaletteInput {
  readonly canOperate: boolean;
  readonly canFork?: boolean;
  readonly canRename?: boolean;
  readonly canOpenInNewWindow?: boolean;
  readonly remoteOpenDevices?: ReadonlyArray<CurrentThreadPaletteRemoteDevice>;
  readonly canTurnIntoProject?: boolean;
  readonly branch?: string | null;
  readonly hasWorkspacePath?: boolean;
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  readonly autoSettleEnabled?: boolean;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  readonly isRunning: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut?: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  readonly thinking?: {
    readonly effective: ThinkingVisibility;
    readonly global: ThinkingVisibility;
    readonly hasOverride: boolean;
  };
  readonly toolCalls?: {
    readonly effectiveExpanded: boolean;
    readonly globalExpanded: boolean;
    readonly hasOverride: boolean;
  };
  readonly inlineAssets?: {
    readonly effectiveExpanded: boolean;
    readonly globalExpanded: boolean;
    readonly hasOverride: boolean;
  };
  readonly readAloud?: CurrentThreadPaletteReadAloudInput;
  readonly tandemListen?: CurrentThreadPaletteTandemListenInput;
}

const THINKING_ORDER: ReadonlyArray<ThinkingVisibility> = ["expanded", "collapsed", "hidden"];

function thinkingStateLabel(value: ThinkingVisibility, resolve: M): string {
  switch (value) {
    case "expanded":
      return resolve(msg({ context: "thinking visibility state" })`Expanded`);
    case "collapsed":
      return resolve(msg({ context: "thinking visibility state" })`Collapsed`);
    case "hidden":
      return resolve(msg({ context: "thinking visibility state" })`Hidden`);
  }
}

function thinkingNestedTitle(
  scope: "thread" | "global",
  value: ThinkingVisibility,
  resolve: M,
): string {
  if (scope === "thread") {
    switch (value) {
      case "expanded":
        return resolve(msg("Expand thinking"));
      case "collapsed":
        return resolve(msg("Collapse thinking"));
      case "hidden":
        return resolve(msg("Hide thinking"));
    }
  }
  switch (value) {
    case "expanded":
      return resolve(msg("Expand thinking by default"));
    case "collapsed":
      return resolve(msg("Collapse thinking by default"));
    case "hidden":
      return resolve(msg("Hide thinking by default"));
  }
}

function remoteDeviceIcon(device: CurrentThreadPaletteRemoteDevice): CurrentThreadPaletteIcon {
  switch (device.platform) {
    case "ios":
    case "android":
      return "device-phone";
    case "ipados":
      return "device-tablet";
    case "visionos":
      return "device-vision";
    case "web":
      return "device-web";
    case "macos": {
      const lower = `${device.id} ${device.label}`.toLowerCase();
      if (lower.includes("macbook") || lower.includes("laptop")) {
        return "device-laptop";
      }
      return "device-desktop";
    }
    case "linux":
    case "windows":
      return "device-desktop";
  }
}

function remoteDeviceStatusLabel(device: CurrentThreadPaletteRemoteDevice, resolve: M): string {
  if (device.isCurrent) {
    return resolve(msg("This device"));
  }
  if (device.connected) {
    return resolve(msg({ context: "paired device connection status" })`Connected`);
  }
  switch (device.status) {
    case "reachable":
      return resolve(msg({ context: "paired device connection status" })`Installed · Ready`);
    case "push-ready":
      return resolve(msg({ context: "paired device connection status" })`Installed · Push`);
    case "installed":
      return resolve(msg({ context: "paired device connection status" })`Installed`);
    case "connected":
      return resolve(msg({ context: "paired device connection status" })`Connected`);
  }
}

/**
 * Shared "Open on…" nested submenu descriptor for every client command palette.
 */
export function buildOpenOnDeviceSubmenu(
  devices: ReadonlyArray<CurrentThreadPaletteRemoteDevice>,
  resolve: M = mSource,
): CurrentThreadPaletteSubmenuDescriptor | null {
  if (devices.length === 0) return null;
  const deviceItems: CurrentThreadPaletteActionDescriptor[] = devices.map((device) => {
    const aliasPhrases = device.aliases.flatMap((alias) => [
      `open on ${alias}`,
      `open in ${alias}`,
    ]);
    return {
      kind: "action",
      id: `open-on-device:${device.id}`,
      title: device.label,
      nestedTitle: resolve(
        msg({ context: "command palette open thread on device" })`Open on ${{
          device: device.label,
        }}`,
      ),
      nestedSearchTerms: [
        resolve(
          msg({ context: "command palette open thread in device" })`Open in ${{
            device: device.label,
          }}`,
        ),
        ...aliasPhrases,
      ],
      detail: remoteDeviceStatusLabel(device, resolve),
      searchTerms: ["open on", "open in", "send to", "device", device.label, ...device.aliases],
      icon: remoteDeviceIcon(device),
    };
  });
  return {
    kind: "submenu",
    id: "thread-open-on-device",
    title: resolve(msg("Open on…")),
    searchTerms: [
      "open on",
      "open in",
      "send to",
      "device",
      "handoff",
      ...devices.flatMap((device) => [device.label, ...device.aliases]),
    ],
    icon: "open-on-device",
    groups: [
      {
        id: "thread-open-on-device",
        label: resolve(msg("Open on…")),
        items: deviceItems,
      },
    ],
  };
}

/**
 * Shared Read Aloud command palette actions for every client (global and current thread).
 */
export function buildReadAloudPaletteActions(
  readAloud: CurrentThreadPaletteReadAloudInput,
  resolve: M = mSource,
): ReadonlyArray<CurrentThreadPaletteActionDescriptor> {
  const items: CurrentThreadPaletteActionDescriptor[] = [];
  if (readAloud.isReading) {
    items.push({
      kind: "action",
      id: "read-aloud:stop",
      title: resolve(msg("Stop reading aloud")),
      searchTerms: [
        "stop reading aloud",
        "stop read aloud",
        "stop speaking",
        "silence",
        "mute",
        "tts",
        "voice",
        "read aloud",
      ],
      icon: "read-aloud-stop",
    });
  } else if (readAloud.hasAssistantReply) {
    items.push({
      kind: "action",
      id: "read-aloud:read-last",
      title: resolve(msg("Read last reply aloud")),
      searchTerms: [
        "read last reply aloud",
        "read aloud",
        "speak",
        "tts",
        "text to speech",
        "voice",
        "read response",
        "play",
      ],
      icon: "read-aloud",
    });
  }
  items.push({
    kind: "action",
    id: "read-aloud:toggle",
    title: resolve(msg("Toggle Read Aloud")),
    detail: readAloud.enabled
      ? resolve(msg({ context: "read aloud enabled status" })`On`)
      : resolve(msg({ context: "read aloud disabled" })`Off`),
    searchTerms: [
      "toggle read aloud",
      "read aloud",
      "turn on read aloud",
      "turn off read aloud",
      "tts",
      "text to speech",
      "voice readout",
      "speak",
      readAloud.enabled ? "disable" : "enable",
      readAloud.enabled ? "off" : "on",
    ],
    icon: readAloud.enabled ? "read-aloud" : "read-aloud-off",
  });
  return items;
}

/**
 * Shared command palette action catalog for the currently open chat, consumed by both
 * desktop/web (`CommandPalette`) and connected iPad (`apps/mobile` `CommandPalette`).
 */
export function buildCurrentThreadPaletteActions(
  input: CurrentThreadPaletteInput,
  resolve: M = mSource,
): ReadonlyArray<CurrentThreadPaletteItemDescriptor> {
  const items: CurrentThreadPaletteItemDescriptor[] = [];

  if (input.supports.settlement && input.canOperate) {
    items.push(
      input.isSettled
        ? {
            kind: "action",
            id: "unsettle",
            title: resolve(msg("Un-settle thread")),
            searchTerms: ["unsettle", "un-settle", "reopen", "active", "thread", "chat"],
            icon: "unsettle",
          }
        : {
            kind: "action",
            id: "settle",
            title: resolve(msg("Settle thread")),
            searchTerms: ["settle", "done", "complete", "finish", "clear", "thread", "chat"],
            icon: "settle",
          },
    );
  }

  if (input.supports.snooze && input.canOperate) {
    if (input.isSnoozed) {
      items.push({
        kind: "action",
        id: "unsnooze",
        title: resolve(msg("Wake thread")),
        searchTerms: ["wake", "unsnooze", "un-snooze", "snooze", "resume", "thread", "chat"],
        icon: "wake",
      });
    } else if (input.canSnoozeNow) {
      const snoozeItems: CurrentThreadPaletteActionDescriptor[] = [
        ...input.snoozePresets.map((preset): CurrentThreadPaletteActionDescriptor => ({
          kind: "action",
          id: `snooze:${preset.id}`,
          title: preset.label,
          nestedTitle: resolve(
            msg({ context: "command palette snooze preset" })`Snooze for ${{
              duration: preset.label,
            }}`,
          ),
          detail: preset.whenLabel,
          searchTerms: ["snooze", "snooze for", preset.label, preset.whenLabel, "remind", "later"],
          icon: "snooze",
        })),
        {
          kind: "action",
          id: "snooze:custom",
          title: resolve(msg({ context: "custom snooze time" })`Custom…`),
          nestedTitle: resolve(msg("Snooze for custom time…")),
          searchTerms: ["snooze", "snooze for", "custom", "pick time", "date", "later"],
          icon: "snooze",
        },
      ];
      items.push({
        kind: "submenu",
        id: "thread-snooze",
        title: resolve(msg("Snooze for…")),
        searchTerms: [
          "snooze",
          "snooze for",
          "remind",
          "later",
          "defer",
          "sleep",
          "thread",
          "chat",
        ],
        icon: "snooze",
        groups: [
          {
            id: "thread-snooze",
            label: resolve(msg("Snooze for…")),
            items: snoozeItems,
          },
        ],
      });
    }
  }

  if (input.thinking !== undefined) {
    const { thinking } = input;
    const threadGroupItems: CurrentThreadPaletteActionDescriptor[] = [
      ...THINKING_ORDER.map((value): CurrentThreadPaletteActionDescriptor => {
        const stateLabel = thinkingStateLabel(value, resolve);
        const nested = thinkingNestedTitle("thread", value, resolve);
        return {
          kind: "action",
          id: `thinking:thread:${value}`,
          title: stateLabel,
          nestedTitle: nested,
          detail: resolve(msg("This thread")),
          searchTerms: [nested, stateLabel, "thinking", "reasoning", "thoughts", "this thread"],
          icon: "thinking",
          checked: thinking.effective === value,
        };
      }),
      ...(thinking.hasOverride
        ? [
            {
              kind: "action" as const,
              id: "thinking:thread:reset" as const,
              title: resolve(msg("Follow global default")),
              nestedTitle: resolve(msg("Reset thinking to global default")),
              detail: thinkingStateLabel(thinking.global, resolve),
              searchTerms: ["thinking", "reset", "default", "global", "reasoning"],
              icon: "thinking" as const,
            },
          ]
        : []),
    ];
    const globalGroupItems: CurrentThreadPaletteActionDescriptor[] = THINKING_ORDER.map((value) => {
      const stateLabel = thinkingStateLabel(value, resolve);
      const nested = thinkingNestedTitle("global", value, resolve);
      return {
        kind: "action",
        id: `thinking:global:${value}`,
        title: stateLabel,
        nestedTitle: nested,
        detail: resolve(msg("Global default")),
        searchTerms: [nested, stateLabel, "thinking", "reasoning", "global", "default"],
        icon: "thinking",
        checked: thinking.global === value,
      };
    });
    items.push({
      kind: "submenu",
      id: "thread-thinking",
      title: resolve(msg("Thinking")),
      detail: thinkingStateLabel(thinking.effective, resolve),
      searchTerms: [
        "thinking",
        "reasoning",
        "thoughts",
        "expand thinking",
        "collapse thinking",
        "hide thinking",
      ],
      icon: "thinking",
      groups: [
        {
          id: "thread-thinking:thread",
          label: resolve(msg("This thread")),
          items: threadGroupItems,
        },
        {
          id: "thread-thinking:global",
          label: resolve(msg("Global default")),
          items: globalGroupItems,
        },
      ],
    });
  }

  if (input.toolCalls !== undefined) {
    const { toolCalls } = input;
    const expandedLabel = resolve(msg({ context: "tool call expansion state" })`Expanded`);
    const collapsedLabel = resolve(msg({ context: "tool call expansion state" })`Collapsed`);
    const threadGroupItems: CurrentThreadPaletteActionDescriptor[] = [
      {
        kind: "action",
        id: "tool-calls:thread:expanded",
        title: expandedLabel,
        nestedTitle: resolve(msg("Expand tool calls")),
        detail: resolve(msg("This thread")),
        searchTerms: ["expand tool calls", "tool calls", "tools", "work log", "expanded"],
        icon: "tool-calls",
        checked: toolCalls.effectiveExpanded,
      },
      {
        kind: "action",
        id: "tool-calls:thread:collapsed",
        title: collapsedLabel,
        nestedTitle: resolve(msg("Collapse tool calls")),
        detail: resolve(msg("This thread")),
        searchTerms: ["collapse tool calls", "tool calls", "tools", "work log", "collapsed"],
        icon: "tool-calls",
        checked: !toolCalls.effectiveExpanded,
      },
      ...(toolCalls.hasOverride
        ? [
            {
              kind: "action" as const,
              id: "tool-calls:thread:reset" as const,
              title: resolve(msg("Follow global default")),
              nestedTitle: resolve(msg("Reset tool calls to global default")),
              detail: toolCalls.globalExpanded ? expandedLabel : collapsedLabel,
              searchTerms: ["tool calls", "reset", "default", "global"],
              icon: "tool-calls" as const,
            },
          ]
        : []),
    ];
    const globalGroupItems: CurrentThreadPaletteActionDescriptor[] = [
      {
        kind: "action",
        id: "tool-calls:global:expanded",
        title: expandedLabel,
        nestedTitle: resolve(msg("Expand tool calls by default")),
        detail: resolve(msg("Global default")),
        searchTerms: ["expand tool calls", "tool calls", "global", "default", "expanded"],
        icon: "tool-calls",
        checked: toolCalls.globalExpanded,
      },
      {
        kind: "action",
        id: "tool-calls:global:collapsed",
        title: collapsedLabel,
        nestedTitle: resolve(msg("Collapse tool calls by default")),
        detail: resolve(msg("Global default")),
        searchTerms: ["collapse tool calls", "tool calls", "global", "default", "collapsed"],
        icon: "tool-calls",
        checked: !toolCalls.globalExpanded,
      },
    ];
    items.push({
      kind: "submenu",
      id: "thread-tool-calls",
      title: resolve(msg("Tool calls")),
      detail: toolCalls.effectiveExpanded ? expandedLabel : collapsedLabel,
      searchTerms: ["tool calls", "tools", "expand tool calls", "collapse tool calls", "work log"],
      icon: "tool-calls",
      groups: [
        {
          id: "thread-tool-calls:thread",
          label: resolve(msg("This thread")),
          items: threadGroupItems,
        },
        {
          id: "thread-tool-calls:global",
          label: resolve(msg("Global default")),
          items: globalGroupItems,
        },
      ],
    });
  }

  if (input.inlineAssets !== undefined) {
    const { inlineAssets } = input;
    const expandedLabel = resolve(msg({ context: "inline asset preview state" })`Thumbnails`);
    const linksOnlyLabel = resolve(msg({ context: "inline asset preview state" })`Links only`);
    const threadGroupItems: CurrentThreadPaletteActionDescriptor[] = [
      {
        kind: "action",
        id: "inline-assets:thread:expanded",
        title: expandedLabel,
        nestedTitle: resolve(msg("Show inline preview thumbnails")),
        detail: resolve(msg("This thread")),
        searchTerms: [
          "inline previews",
          "thumbnails",
          "expand",
          "images",
          "pdf",
          "markdown",
          "assets",
        ],
        icon: "inline-assets",
        checked: inlineAssets.effectiveExpanded,
      },
      {
        kind: "action",
        id: "inline-assets:thread:collapsed",
        title: linksOnlyLabel,
        nestedTitle: resolve(msg("Show inline previews as links only")),
        detail: resolve(msg("This thread")),
        searchTerms: ["inline previews", "collapse", "links only", "images", "pdf", "assets"],
        icon: "inline-assets",
        checked: !inlineAssets.effectiveExpanded,
      },
      ...(inlineAssets.hasOverride
        ? [
            {
              kind: "action" as const,
              id: "inline-assets:thread:reset" as const,
              title: resolve(msg("Follow global default")),
              nestedTitle: resolve(msg("Reset inline previews to global default")),
              detail: inlineAssets.globalExpanded ? expandedLabel : linksOnlyLabel,
              searchTerms: ["inline previews", "reset", "default", "global"],
              icon: "inline-assets" as const,
            },
          ]
        : []),
    ];
    const globalGroupItems: CurrentThreadPaletteActionDescriptor[] = [
      {
        kind: "action",
        id: "inline-assets:global:expanded",
        title: expandedLabel,
        nestedTitle: resolve(msg("Show inline preview thumbnails by default")),
        detail: resolve(msg("Global default")),
        searchTerms: ["inline previews", "thumbnails", "expand", "global", "default"],
        icon: "inline-assets",
        checked: inlineAssets.globalExpanded,
      },
      {
        kind: "action",
        id: "inline-assets:global:collapsed",
        title: linksOnlyLabel,
        nestedTitle: resolve(msg("Show inline previews as links only by default")),
        detail: resolve(msg("Global default")),
        searchTerms: ["inline previews", "links only", "global", "default"],
        icon: "inline-assets",
        checked: !inlineAssets.globalExpanded,
      },
    ];
    items.push({
      kind: "submenu",
      id: "thread-inline-assets",
      title: resolve(msg("Inline previews")),
      detail: inlineAssets.effectiveExpanded ? expandedLabel : linksOnlyLabel,
      searchTerms: [
        "inline previews",
        "thumbnails",
        "images",
        "pdf",
        "assets",
        "expand inline previews",
      ],
      icon: "inline-assets",
      groups: [
        {
          id: "thread-inline-assets:thread",
          label: resolve(msg("This thread")),
          items: threadGroupItems,
        },
        {
          id: "thread-inline-assets:global",
          label: resolve(msg("Global default")),
          items: globalGroupItems,
        },
      ],
    });
  }

  if (input.supports.autoSettleOptOut && input.canOperate) {
    const autoSettleEnabled = input.autoSettleEnabled ?? true;
    const followLabel = resolve(msg("Follow settings"));
    const neverLabel = resolve(msg({ context: "auto-settle never" })`Never`);
    items.push({
      kind: "submenu",
      id: "thread-auto-settle",
      title: resolve(msg("Auto-settle behavior")),
      detail: autoSettleEnabled ? followLabel : neverLabel,
      searchTerms: ["auto-settle", "auto settle", "settle", "timer", "never", "thread"],
      icon: "auto-settle",
      groups: [
        {
          id: "thread-auto-settle",
          label: resolve(msg("Auto-settle behavior")),
          items: [
            {
              kind: "action",
              id: "auto-settle:enabled",
              title: followLabel,
              nestedTitle: resolve(msg("Auto-settle: Follow settings")),
              searchTerms: ["auto-settle", "follow settings", "enable", "default"],
              icon: "auto-settle",
              checked: autoSettleEnabled,
            },
            {
              kind: "action",
              id: "auto-settle:disabled",
              title: neverLabel,
              nestedTitle: resolve(msg("Auto-settle: Never")),
              searchTerms: ["auto-settle", "never", "disable", "opt out"],
              icon: "auto-settle",
              checked: !autoSettleEnabled,
            },
          ],
        },
      ],
    });
  }

  if (input.readAloud !== undefined) {
    items.push(...buildReadAloudPaletteActions(input.readAloud, resolve));
  }

  if (input.canOperate && input.tandemListen?.available) {
    items.push(
      input.tandemListen.activeHere
        ? {
            kind: "action",
            id: "tandem-listen:toggle",
            title: resolve(msg("Stop Tandem Listen")),
            detail:
              input.tandemListen.lineCount > 0
                ? resolve(msg("Send captured speech"))
                : resolve(msg("Listening")),
            searchTerms: [
              "tandem",
              "listen",
              "stop listen",
              "stop tandem listen",
              "voice",
              "speech",
              "dictation",
            ],
            icon: "tandem-listen-stop",
          }
        : {
            kind: "action",
            id: "tandem-listen:toggle",
            title: resolve(msg("Start Tandem Listen")),
            detail: resolve(msg("Capture live Tandem speech in this thread")),
            searchTerms: [
              "tandem",
              "listen",
              "start listen",
              "tandem listen",
              "voice",
              "speech",
              "dictation",
            ],
            icon: "tandem-listen",
          },
    );
    if (input.tandemListen.activeHere) {
      items.push({
        kind: "action",
        id: "tandem-listen:cancel",
        title: resolve(msg("Cancel Tandem Listen")),
        detail: resolve(msg("Discard captured lines")),
        searchTerms: ["tandem", "listen", "cancel", "discard", "voice"],
        icon: "tandem-listen-stop",
      });
    }
  }

  if (input.canOperate && input.canFork) {
    items.push({
      kind: "action",
      id: "fork",
      title: resolve(msg("Fork thread")),
      searchTerms: [
        "fork",
        "branch",
        "clone",
        "split",
        "duplicate",
        "conversation",
        "thread",
        "chat",
      ],
      icon: "fork",
    });
  }

  if (input.canOperate && input.canRename !== false) {
    items.push({
      kind: "action",
      id: "rename",
      title: resolve(msg("Rename thread")),
      searchTerms: ["rename", "title", "edit title", "change name", "thread", "chat"],
      icon: "rename",
    });
  }

  if (input.canOpenInNewWindow) {
    items.push({
      kind: "action",
      id: "open-in-new-window",
      title: resolve(msg("Open in new window")),
      searchTerms: ["open in new window", "new window", "pop out", "detach", "thread"],
      icon: "open-in-new-window",
    });
  }

  if (input.canOperate && input.remoteOpenDevices && input.remoteOpenDevices.length > 0) {
    const openOnSubmenu = buildOpenOnDeviceSubmenu(input.remoteOpenDevices, resolve);
    if (openOnSubmenu !== null) {
      items.push(openOnSubmenu);
    }
  }

  if (input.branch && input.canOperate) {
    items.push({
      kind: "action",
      id: "new-thread-on-branch",
      title: resolve(msg`New thread on ${{ branch: input.branch }}`),
      searchTerms: ["new thread", "branch", input.branch, "worktree", "same branch"],
      icon: "new-thread-on-branch",
    });
  }

  if (input.canTurnIntoProject && input.canOperate) {
    items.push({
      kind: "action",
      id: "turn-into-project",
      title: resolve(msg("Turn into project")),
      searchTerms: ["turn into project", "convert", "scratch", "project", "folder"],
      icon: "turn-into-project",
      disabled: input.isRunning,
    });
  }

  if (input.supports.pinning && !input.isSnoozed && input.canOperate) {
    items.push(
      input.isPinned
        ? {
            kind: "action",
            id: "unpin",
            title: resolve(msg("Unpin thread")),
            searchTerms: ["unpin", "pin", "thread", "chat", "favorite"],
            icon: "unpin",
          }
        : {
            kind: "action",
            id: "pin",
            title: resolve(msg("Pin thread")),
            searchTerms: ["pin", "thread", "chat", "favorite"],
            icon: "pin",
          },
    );
  }

  items.push({
    kind: "action",
    id: "mark-unread",
    title: resolve(msg("Mark unread")),
    searchTerms: ["mark unread", "unread", "badge", "later", "thread", "chat"],
    icon: "mark-unread",
  });

  if (input.supports.titleRegeneration && input.canOperate) {
    items.push({
      kind: "action",
      id: "regenerate-title",
      title: input.isRegeneratingTitle
        ? resolve(msg("Regenerating…"))
        : resolve(msg("Regenerate title")),
      searchTerms: ["regenerate title", "rename", "title", "retitle", "thread", "chat"],
      icon: "regenerate-title",
      disabled: input.isRegeneratingTitle,
    });
  }

  if (input.hasWorkspacePath) {
    items.push({
      kind: "action",
      id: "copy-path",
      title: resolve(msg("Copy workspace path")),
      searchTerms: ["copy", "path", "workspace", "directory", "folder", "cwd", "worktree"],
      icon: "copy-path",
    });
  }

  if (input.branch) {
    items.push({
      kind: "action",
      id: "copy-branch",
      title: resolve(msg("Copy branch name")),
      detail: input.branch,
      searchTerms: ["copy", "branch", "git", input.branch],
      icon: "copy-branch",
    });
  }

  items.push({
    kind: "action",
    id: "copy-thread-id",
    title: resolve(msg("Copy thread ID")),
    searchTerms: ["copy", "thread id", "id", "uuid", "identifier"],
    icon: "copy-thread-id",
  });

  if (input.canOperate) {
    items.push({
      kind: "action",
      id: "archive",
      title: resolve(msg("Archive thread")),
      searchTerms: ["archive", "hide", "close", "thread", "chat"],
      icon: "archive",
      disabled: input.isRunning,
    });
    items.push({
      kind: "action",
      id: "delete",
      title: resolve(msg("Delete thread")),
      searchTerms: ["delete", "remove", "trash", "destroy", "thread", "chat"],
      icon: "delete",
    });
  }

  return items;
}
