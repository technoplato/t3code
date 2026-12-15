import { type M, mSource, msg } from "gt-react";
import type { RunId } from "@t3tools/contracts";
import type { MarkdownExtensions } from "~/markdown/wordsHast";
import {
  resolveWorkEntryToolPresentation,
  toolGroupAction,
} from "@t3tools/client-runtime/work-log/presentation";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { isJavaScriptReplTool } from "@t3tools/shared/toolActivity";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import type { MessageResolver } from "../../i18n/messages";
import type { TimelineEntry } from "../../session-logic";
import { workGroupId } from "./MessagesTimeline.logic";
import {
  type TimelineWorkEntry,
  type TimelineRow,
  type WorkGroupViewState,
} from "./timelineRowContext";
import { type WorkEntryIconName } from "./TimelineToolActivityIcon";

type DisclosureViewState = Pick<WorkGroupViewState, "expandedEntries" | "collapsedEntries">;

/** What the person last chose for a disclosure; null leaves it to the setting. */
export function readDisclosureOverride(state: DisclosureViewState, id: string): boolean | null {
  if (state.expandedEntries.has(id)) return true;
  if (state.collapsedEntries.has(id)) return false;
  return null;
}

/** A collapse is remembered too, so a row the setting opens stays closed after it remounts. */
export function writeDisclosureOverride(
  state: DisclosureViewState,
  id: string,
  open: boolean,
): void {
  const [chosen, other] = open
    ? [state.expandedEntries, state.collapsedEntries]
    : [state.collapsedEntries, state.expandedEntries];
  chosen.add(id);
  other.delete(id);
}

/**
 * Reconciles manual reasoning disclosures after the thread or global thinking default changes.
 * Non-reasoning tool call disclosures stay untouched; manually opened mixed groups stay open
 * while their nested reasoning traces collapse when thinking is turned off.
 */
export function resetReasoningDisclosures(input: {
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly workGroupViewState: DisclosureViewState;
  readonly expandedWorkGroupIds: ReadonlySet<string>;
  readonly collapsedWorkGroupIds: ReadonlySet<string>;
  readonly expandedWorkEntryIds: ReadonlySet<string>;
  readonly collapsedRunIds: ReadonlySet<RunId>;
  readonly expandThinkingByDefault: boolean;
}): {
  readonly expandedWorkGroupIds: Set<string>;
  readonly collapsedWorkGroupIds: Set<string>;
  readonly expandedWorkEntryIds: Set<string>;
  readonly collapsedRunIds: Set<RunId>;
} {
  const nextExpandedWorkGroupIds = new Set(input.expandedWorkGroupIds);
  const nextCollapsedWorkGroupIds = new Set(input.collapsedWorkGroupIds);
  const nextExpandedWorkEntryIds = new Set(input.expandedWorkEntryIds);
  const nextCollapsedRunIds = new Set(input.collapsedRunIds);
  const keepCollapsedInOpenMixedGroups = new Set<string>();
  const reasoningEntryIds = new Set<string>();
  const reasoningRunIds = new Set<RunId>();

  let index = 0;
  while (index < input.timelineEntries.length) {
    const entry = input.timelineEntries[index]!;
    if (entry.kind !== "work") {
      index += 1;
      continue;
    }
    const runId = entry.entry.runId;
    const attemptId = entry.attempt?.id;
    const stretch: Array<Extract<TimelineEntry, { kind: "work" }>> = [];
    while (index < input.timelineEntries.length) {
      const candidate = input.timelineEntries[index]!;
      if (
        candidate.kind !== "work" ||
        candidate.entry.runId !== runId ||
        candidate.attempt?.id !== attemptId
      ) {
        break;
      }
      stretch.push(candidate);
      index += 1;
    }

    let hasReasoningWithDetail = false;
    let allReasoning = true;
    for (const item of stretch) {
      if (item.entry.itemType === "reasoning") {
        reasoningEntryIds.add(item.id);
        if ((item.entry.detail?.trim() ?? "") !== "") {
          hasReasoningWithDetail = true;
          if (item.entry.runId != null) reasoningRunIds.add(item.entry.runId);
        }
      } else {
        allReasoning = false;
      }
    }

    if (allReasoning) {
      for (const item of stretch) {
        const gid = workGroupId(item.id);
        nextExpandedWorkGroupIds.delete(gid);
        nextCollapsedWorkGroupIds.delete(gid);
      }
    } else if (hasReasoningWithDetail) {
      let hasManuallyExpandedMixedGroup = false;
      for (const item of stretch) {
        const gid = workGroupId(item.id);
        if (input.expandThinkingByDefault) {
          nextCollapsedWorkGroupIds.delete(gid);
        } else if (nextExpandedWorkGroupIds.has(gid)) {
          hasManuallyExpandedMixedGroup = true;
        }
      }
      if (!input.expandThinkingByDefault && hasManuallyExpandedMixedGroup) {
        for (const item of stretch) {
          if (item.entry.itemType === "reasoning") {
            keepCollapsedInOpenMixedGroups.add(item.id);
          }
        }
      }
    }
  }

  for (const id of reasoningEntryIds) {
    input.workGroupViewState.expandedEntries.delete(id);
    nextExpandedWorkEntryIds.delete(id);
    if (keepCollapsedInOpenMixedGroups.has(id)) {
      input.workGroupViewState.collapsedEntries.add(id);
    } else {
      input.workGroupViewState.collapsedEntries.delete(id);
    }
  }

  if (input.expandThinkingByDefault) {
    for (const runId of reasoningRunIds) {
      nextCollapsedRunIds.delete(runId);
    }
  }

  return {
    expandedWorkGroupIds: nextExpandedWorkGroupIds,
    collapsedWorkGroupIds: nextCollapsedWorkGroupIds,
    expandedWorkEntryIds: nextExpandedWorkEntryIds,
    collapsedRunIds: nextCollapsedRunIds,
  };
}

/**
 * Reconciles manual non-reasoning tool-call and subagent disclosures after the thread or global
 * tool-call expansion default changes, leaving pure-reasoning disclosures untouched.
 */
export function resetToolCallDisclosures(input: {
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly workGroupViewState: DisclosureViewState;
  readonly expandedWorkGroupIds: ReadonlySet<string>;
  readonly collapsedWorkGroupIds: ReadonlySet<string>;
  readonly expandedWorkEntryIds: ReadonlySet<string>;
  readonly collapsedRunIds: ReadonlySet<RunId>;
  readonly expandToolCallsByDefault: boolean;
}): {
  readonly expandedWorkGroupIds: Set<string>;
  readonly collapsedWorkGroupIds: Set<string>;
  readonly expandedWorkEntryIds: Set<string>;
  readonly collapsedRunIds: Set<RunId>;
} {
  const nextExpandedWorkGroupIds = new Set(input.expandedWorkGroupIds);
  const nextCollapsedWorkGroupIds = new Set(input.collapsedWorkGroupIds);
  const nextExpandedWorkEntryIds = new Set(input.expandedWorkEntryIds);
  const nextCollapsedRunIds = new Set(input.collapsedRunIds);
  const toolEntryIds = new Set<string>();
  const toolRunIds = new Set<RunId>();

  let index = 0;
  while (index < input.timelineEntries.length) {
    const entry = input.timelineEntries[index]!;
    if (entry.kind !== "work") {
      index += 1;
      continue;
    }
    const runId = entry.entry.runId;
    const attemptId = entry.attempt?.id;
    const stretch: Array<Extract<TimelineEntry, { kind: "work" }>> = [];
    while (index < input.timelineEntries.length) {
      const candidate = input.timelineEntries[index]!;
      if (
        candidate.kind !== "work" ||
        candidate.entry.runId !== runId ||
        candidate.attempt?.id !== attemptId
      ) {
        break;
      }
      stretch.push(candidate);
      index += 1;
    }

    let hasNonReasoning = false;
    for (const item of stretch) {
      if (item.entry.itemType !== "reasoning") {
        hasNonReasoning = true;
        toolEntryIds.add(item.id);
        if (item.entry.runId != null) toolRunIds.add(item.entry.runId);
      }
    }

    if (hasNonReasoning) {
      for (const item of stretch) {
        const gid = workGroupId(item.id);
        nextExpandedWorkGroupIds.delete(gid);
        nextCollapsedWorkGroupIds.delete(gid);
      }
    }
  }

  for (const id of toolEntryIds) {
    input.workGroupViewState.expandedEntries.delete(id);
    input.workGroupViewState.collapsedEntries.delete(id);
    nextExpandedWorkEntryIds.delete(id);
  }
  for (const id of input.workGroupViewState.expandedEntries) {
    if (id.startsWith("subagent-group:")) {
      input.workGroupViewState.expandedEntries.delete(id);
    }
  }
  for (const id of input.workGroupViewState.collapsedEntries) {
    if (id.startsWith("subagent-group:")) {
      input.workGroupViewState.collapsedEntries.delete(id);
    }
  }

  if (input.expandToolCallsByDefault) {
    for (const runId of toolRunIds) {
      nextCollapsedRunIds.delete(runId);
    }
  }

  return {
    expandedWorkGroupIds: nextExpandedWorkGroupIds,
    collapsedWorkGroupIds: nextCollapsedWorkGroupIds,
    expandedWorkEntryIds: nextExpandedWorkEntryIds,
    collapsedRunIds: nextCollapsedRunIds,
  };
}

/** Whether a tool row opens without a click. Notices and notifications carry a link or a sign-in, never details. */
export function toolRowExpandsByDefault(input: {
  readonly expandToolCallsByDefault: boolean;
  readonly canExpand: boolean;
  readonly isSystemNotice: boolean;
  readonly isNotification: boolean;
}): boolean {
  return (
    input.expandToolCallsByDefault &&
    input.canExpand &&
    !input.isSystemNotice &&
    !input.isNotification
  );
}

export function toolGroupSummaryIconName(
  kind: Extract<TimelineRow, { kind: "work-toggle" }>["summaryKind"],
): WorkEntryIconName {
  switch (kind) {
    case "pull-request":
    case "link-pr":
    case "unlink-pr":
    case "list-prs":
    case "watch-pr":
    case "unwatch-pr":
      return "pull-request";
    case "read":
      return "eye";
    case "edit":
      return "square-pen";
    case "command":
      return "terminal";
    case "thread-create":
      return "t3-code";
    case "browser":
      return "browser";
    case "device":
      return "device";
    case "search":
      return "globe";
    case "file-search":
    case "code-search":
      return "search";
    case "other":
      return "wrench";
    case "dynamic-tool":
      return "hammer";
    case "reasoning":
      return "brain";
    case "agent-tool":
      return "bot";
    case "tone-tool":
      return "zap";
    case "update":
    case "mixed":
      return "hammer";
  }
}

export function workToneIcon(tone: TimelineWorkEntry["tone"]): {
  iconName: WorkEntryIconName;
  className: string;
} {
  if (tone === "error") {
    return {
      iconName: "circle-alert",
      className: "text-foreground/92",
    };
  }
  if (tone === "thinking") {
    return {
      iconName: "brain",
      className: "text-icon-muted",
    };
  }
  if (tone === "info") {
    return {
      iconName: "check",
      className: "text-muted-foreground",
    };
  }
  return {
    iconName: "zap",
    className: "text-foreground/92",
  };
}

export function workEntryRawCommand(
  workEntry: Pick<TimelineWorkEntry, "command" | "rawCommand">,
): string | null {
  const rawCommand = workEntry.rawCommand?.trim();
  if (!rawCommand || !workEntry.command) {
    return null;
  }
  return rawCommand === workEntry.command.trim() ? null : rawCommand;
}

export function buildToolCallExpandedBody(
  workEntry: TimelineWorkEntry,
  workspaceRoot: string | undefined,
  visibleLabel: string,
  viewedImagePath: string | null,
  resolve: MessageResolver = mSource,
): string | null {
  const blocks: string[] = [];
  const seen = new Set<string>([visibleLabel.trim()]);
  const addBlock = (value: string | null | undefined) => {
    const text = value?.trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    blocks.push(text);
  };
  if (workEntry.itemType === "dynamic_tool" && workEntry.toolData !== undefined) {
    const input =
      workEntry.structuredPayload?.type === "dynamic_tool"
        ? workEntry.structuredPayload.input
        : workEntry.toolData !== null &&
            typeof workEntry.toolData === "object" &&
            "input" in workEntry.toolData
          ? workEntry.toolData.input
          : undefined;
    if (input !== undefined) {
      addBlock(
        resolve(msg`Tool input
${{ input: JSON.stringify(input, null, 2) }}`),
      );
    }
  }
  const command = workEntry.command?.trim();
  const raw = workEntryRawCommand(workEntry);
  if (command === visibleLabel.trim()) {
    seen.add(command);
  } else {
    addBlock(raw ?? command);
  }
  const detail = workEntry.detail?.trim();
  if (detail !== viewedImagePath?.trim()) {
    addBlock(detail);
  }
  const viewedImagePaths = new Set(
    viewedImagePath
      ? [viewedImagePath.trim(), formatWorkspaceRelativePath(viewedImagePath, workspaceRoot)]
      : [],
  );
  const changedFiles = (workEntry.changedFiles ?? []).flatMap((filePath) => {
    const formattedPath = formatWorkspaceRelativePath(filePath, workspaceRoot);
    return viewedImagePaths.has(filePath) ||
      viewedImagePaths.has(formattedPath) ||
      filePath.trim() === detail ||
      formattedPath === detail
      ? []
      : [formattedPath];
  });
  if (changedFiles.length > 0) {
    addBlock([...new Set(changedFiles)].join("\n"));
  }
  return blocks.length > 0 ? blocks.join("\n\n") : null;
}

export function workEntryIconName(workEntry: TimelineWorkEntry, m: M): WorkEntryIconName {
  if (workEntry.structuredPayload?.type === "notification") {
    if (workEntry.structuredPayload.outcome === "failed") return "circle-alert";
    const source = workEntry.structuredPayload.source;
    switch (source.kind) {
      case "subagent":
      case "delegated_task":
        return "bot";
      case "command":
        return "terminal";
      case "monitor":
        return "eye";
      case "background_task":
        return "zap";
      case "system":
        return "t3-code";
      default:
        source satisfies never;
        return "zap";
    }
  }
  if (workEntry.itemType === "system_notice") {
    return workEntry.structuredPayload?.type === "system_notice" &&
      workEntry.structuredPayload.level === "info"
      ? "zap"
      : "circle-alert";
  }
  if (workEntry.itemType === "user_input_request" || workEntry.itemType === "approval_request") {
    return "message-circle";
  }
  if (workEntry.itemType === "todo_list") return "list-todo";
  if (workEntry.toolSurface) return workEntry.toolSurface;
  if (
    workEntry.structuredPayload?.type === "dynamic_tool" &&
    isJavaScriptReplTool(workEntry.structuredPayload.toolName)
  )
    return "code";
  const toolPresentation = resolveWorkEntryToolPresentation(workEntry, undefined, m);
  if (toolPresentation) return toolPresentation.icon;
  const action = toolGroupAction(workEntry);
  if (action !== "other") return toolGroupSummaryIconName(action);

  switch (workEntry.itemType) {
    case "dynamic_tool":
      return "wrench";
    case "subagent":
      return "bot";
  }

  return workToneIcon(workEntry.tone).iconName;
}

// Look past the visible label so long destinations and inline delimiters can close.
// This is bounded lookahead, not document-wide Markdown parity: a closing delimiter
// or reference definition beyond this prefix remains unresolved by the parser.
export const THOUGHT_PREVIEW_SOURCE_MAX_LENGTH = 8_192;
const THOUGHT_PREVIEW_MAX_LENGTH = 2_048;

export function sliceThoughtPreviewSource(text: string): string {
  return text.slice(
    0,
    splitsSurrogatePair(text, THOUGHT_PREVIEW_SOURCE_MAX_LENGTH)
      ? THOUGHT_PREVIEW_SOURCE_MAX_LENGTH - 1
      : THOUGHT_PREVIEW_SOURCE_MAX_LENGTH,
  );
}

const thoughtPreviews = new Map<string, MarkdownExtensions>();

/**
 * Compact reasoning keeps formulas while flattening other Markdown into label text.
 * Already-flattened text passes "text", so a `<Button>` from its code spans still shows.
 */
export function thoughtPreviewMarkdown(fallback: string, html?: "text"): MarkdownExtensions {
  const key = `${html ?? ""}:${fallback}`;
  let extensions = thoughtPreviews.get(key);
  if (!extensions) {
    extensions = {
      preview: { fallback, maxLength: THOUGHT_PREVIEW_MAX_LENGTH, ...(html && { html }) },
    };
    thoughtPreviews.set(key, extensions);
  }
  return extensions;
}
