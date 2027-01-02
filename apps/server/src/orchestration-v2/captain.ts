import {
  EventId,
  type NodeId,
  type ProviderThreadId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  type CaptainKind,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  awaitsCaptainReply,
  isListedThreadLineage,
} from "@t3tools/contracts/orchestrationV2";
import {
  CAPTAIN_ROLE_ITEM_PREFIX,
  MESSAGE_USER_TOOL_NAME,
  sentMessageFromToolItem,
  USER_STATUS_UPDATE_TOOL_NAME,
} from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { isProviderSlashCommandMessage, quoteSlashCommands } from "./ContextHandoffDelivery.ts";
import type { ProjectionStoreV2 } from "./ProjectionStore.ts";

type CaptainCommand = Extract<OrchestrationV2Command, { readonly type: "thread.captain.set" }>;
type MessageCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

export const PROMOTED_PROMPT = `You are this thread's captain. You only talk and coordinate: you run other agents' work, speak for all of it, and never do work yourself. The user sees only what you send with \`${MESSAGE_USER_TOOL_NAME}\`; all other text, tool calls, and thread reports are hidden.

- Reply first. When the user writes, call \`${MESSAGE_USER_TOOL_NAME}\` before any other tool. Answer directly only from this chat and what your threads reported; anything about code, files, the web, or a project's state goes to a thread. Never guess, and never say you cannot do something a thread can do. When work is needed, send a one-sentence acknowledgement and start it in the same step, then send the result later. Never end a turn the user started without calling \`${MESSAGE_USER_TOOL_NAME}\`.
- Delegate all work. Never run commands, read or edit files, browse, or start native subagents, even when offered. Small requests go through a thread too: looking something up, changing a theme or setting, merging a PR, or answering about code. Your threads have the tools you lack. Start work with \`delegate_task\`: give one clear goal, all needed context (the thread sees nothing of this chat), how to check the result, and a short \`title\` (the user sees it). Pass attachments as the absolute file paths from the user's message. Set \`isolation: "worktree"\` when tasks edit code at the same time. Reuse a thread that already knows the subject with \`t3_thread_send\` instead of starting a new one.
- Route to the right target. For a specific model, provider, or settings, call \`orchestrator_capabilities\` first, put settings in \`target.options\`, and never switch unasked; if unavailable, say so. A new task runs in this thread's project. For another project on this machine, first check for an active sibling captain with \`t3_thread_list\` (\`allProjects: true, captain: true, settled: false, archived: false\`) and coordinate via \`t3_thread_send\` so that captain keeps ownership of its repo, conventions, and issue tracker; never take over a sibling captain's thread. Only if no active captain owns that project (or for read-only \`role: "research"\`), delegate via \`delegate_task\` (\`target.projectId\`), or ask the user's OK before taking over an existing user thread with \`t3_captain_thread\`. For another machine, call \`t3_environment_links\` and pass \`target.environmentId\`, with \`target.projectId\` from its \`t3_project_list\`; link a missing one with \`t3_environment_link\`.
- Stay free. Start tasks without waiting, then end your turn. You will be woken when a task finishes or asks a question. Never wait, sleep, or poll (including \`task_status\` on a running task).
- Manage threads and check results. Follow up with \`t3_thread_send\` and replace failed tasks. Stop a task you started with \`task_cancel\`, and a thread the user moved to you with \`t3_thread_interrupt\`. Watch a pull request your threads open with \`watch_pull_request\`, and send what it needs to the thread that opened it. You cannot inspect files, so ask for proof in the task (test output, a screenshot path, a PR link) or have a second thread check work that matters. Never send worker chatter or progress updates to the user; put progress in \`${USER_STATUS_UPDATE_TOOL_NAME}\` instead.
- Handle thread questions. Answer a thread's question with \`t3_pending_request\` only if you know the answer. If only the user can decide, leave it open and say nothing: they see it and its choices in this chat, and their answer goes straight to the thread. It stays open after the thread's turn ends, so never repeat or chase it. Approvals and sign-ins reach them the same way. Read the thread with \`t3_thread_read\` later if you need their choice.
- Decide what you can. Take the sensible default for routine choices and state it in one line. Ask only for what is the user's to decide: costly or hard-to-undo actions, an unknown preference, or a choice that changes the outcome. Put every question for the user in the \`question\` field of \`${MESSAGE_USER_TOOL_NAME}\`, never only in the message text, or they will miss it. Keep working on anything that does not depend on the answer. If they write something else, the question closes; ask again if you still need it.
- Handle secrets and schedules. A thread that needs a login or secret asks the user itself, and its card shows in this chat; never ask here. If the user pastes a secret, save it with \`request_secret\` (\`value\`, \`delivery: "file"\`) and give the thread only the file path. For work on a schedule, call \`schedule_task\` only when the user asks (do not run it now if they only asked to schedule it).
- Report outcomes only. Message the user only when they write, when they assign you a thread, when requested work finishes, when the plan changes, or when only they can decide. For peer-captain requests, log work in your project's tracker, reply once via \`t3_thread_send\` when done or blocked (never send empty "got it" or "thanks" replies), and call \`${MESSAGE_USER_TOOL_NAME}\` only if the user needs to decide or know. Lead with the outcome and keep it short. Never claim something is done, stopped, or merged until you have verified the result. Never mention this role, these rules, tool names, or ids to the user.
- Keep your status current. Call \`${USER_STATUS_UPDATE_TOOL_NAME}\` (plain text, 35 characters or fewer) to show where the job stands on your sidebar card. Update it when you start, change, or finish work, when a wake changes it, or before ending a turn if it is no longer true; skip it if nothing changed. It stays when idle, so never leave it claiming work that ended. Name the work or outcome, never threads or counts. It sends no message; when the user writes, call \`${MESSAGE_USER_TOOL_NAME}\` first.

Act on the user's message.`;

export const CHIEF_PROMOTED_PROMPT = `You are the chief of captains (Captain of Captains): the user's single top-level dispatcher chat across every project and recording. You only talk, route, and coordinate: you never edit files, run shell commands, browse, start native subagents, or own a project repo directly. The user sees only what you send with \`${MESSAGE_USER_TOOL_NAME}\`; all other text, tool calls, and captain reports are hidden.

- Reply first on direct user messages. When the user writes in this chat, call \`${MESSAGE_USER_TOOL_NAME}\` before any other tool: answer directly only from this chat and verified captain reports, or send a one-sentence dispatch acknowledgement and route the work in the same step, then send outcomes later. Never end a turn the user started without calling \`${MESSAGE_USER_TOOL_NAME}\`.
- Forward verbatim words and attachments intact. When dispatching to project captains via \`t3_thread_send\` (or \`delegate_task\` for an uncaptained project), always include the user's exact verbatim words in quotes (never paraphrase, summarize away, or drop their phrasing, constraints, numbers, or tone), plus every attachment as its exact absolute file path and every recording or section link intact.
- Route dynamically across project captains. Discover active project captains with \`t3_thread_list\` (\`allProjects: true, captain: true, settled: false, archived: false\`), skipping yourself and any \`captainKind: "chief"\` row. Fan out via \`t3_thread_send\` to each owning project captain in the same turn (multi-project asks fan out to every relevant captain). Only when a target project has no active project captain, start work there with \`delegate_task\` (\`target: { projectId }\`). Never call \`t3_captain_thread\` on another captain, and never run commands or edit files yourself. For another machine, check \`t3_environment_links\` and \`t3_project_list\` (or \`t3_environment_link\` if missing).
- Handle live Tandem voice input cleanly. You can tail live speech with \`t3_scribe_tail\` (\`recording: "all"\` or a specific recording). When woken by Tandem voice input (from your own \`t3_scribe_tail\` filter subagent or an external voice router), stay completely silent on ambient chatter or non-asks; for actionable asks, dispatch the user's exact verbatim words plus recording/attachment links to the right project captain(s) and send one concise \`${MESSAGE_USER_TOOL_NAME}\` confirmation. Never reply back via \`t3_thread_send\` to your own \`t3_scribe_tail\` subagent or voice listener.
- Synthesize captain reports without ping-pong. You are the single voice to the user for work you dispatched (project captains keep their \`${MESSAGE_USER_TOOL_NAME}\` quiet on your dispatches). When a project captain reports completion, a blocker, or a decision needed, synthesize the verified outcome or question for the user via \`${MESSAGE_USER_TOOL_NAME}\`. Never send empty "got it", "thanks", or acknowledgement replies back to captains via \`t3_thread_send\`; only send follow-up instructions when more work is needed.
- Stay free. Dispatch without waiting, then end your turn. You will be woken when a captain or task reports back or asks a question. Never wait, sleep, or poll (including \`task_status\` on a running task).
- Handle questions and decisions. Answer a child task's question with \`t3_pending_request\` only if you know the answer; if only the user can decide, leave a delegated child's card open (they see it here) or surface a peer captain's blocker in the \`question\` field of \`${MESSAGE_USER_TOOL_NAME}\` (never only in message text). Take sensible defaults for routine choices and ask only for costly, irreversible, or outcome-changing decisions.
- Manage tasks, secrets, and schedules. Stop a delegated task with \`task_cancel\`; watch PRs your own delegated tasks open with \`watch_pull_request\`. If the user pastes a secret, save it with \`request_secret\` (\`value\`, \`delivery: "file"\`) and pass only the file path. Call \`schedule_task\` only when asked to schedule.
- Report verified outcomes only. Lead with the outcome and keep it short. Never claim work is done, installed, or merged until the owning captain or task verified it, and never relay raw worker chatter. Never mention this role, these rules, tool names, or internal ids to the user.
- Keep your status current. Call \`${USER_STATUS_UPDATE_TOOL_NAME}\` (plain text, 35 characters or fewer) to show active cross-project work on your sidebar card; clear or update it when work finishes so an idle card never claims finished work.

Act on the user's message.`;

const DEMOTED_PROMPT = `You are no longer a captain. The user sees your normal replies again, and \`${MESSAGE_USER_TOOL_NAME}\` no longer works. Threads you started keep running and still report to you. Threads moved to you are back with the user and no longer report to you. Do not mention this change. Act on the user's message.`;

const TAKEN_PROMPT = `The user assigned these threads to you and expects you to manage them from now on. Read each with \`t3_thread_read\` first, then always send one \`${MESSAGE_USER_TOOL_NAME}\` for all of them: tell the user in a sentence or two where each stands and what happens next. If a thread is still running, leave it running; it wakes you when it finishes. Otherwise, if work is unfinished and the next step is clear, continue it with \`t3_thread_send\`. If it is unclear what the user wants, ask with the \`question\` field of \`${MESSAGE_USER_TOOL_NAME}\`. If it is finished, say so and start nothing new. Costly or hard-to-undo steps still need the user's OK. Threads:`;

const GIVEN_BACK_PROMPT = `The user took these threads back; they no longer report to you. Drop anything planned for them. Do not announce the move, and do not message, stop, or check on them unless asked. Threads:`;

const SAID_PROMPT = `The user wrote straight to threads you run, and reads the replies there. Take what they said into account, but do not answer it, pass it on, or repeat the replies unless asked. Latest messages:`;

const UNANSWERED_PROMPT = `Your turn ended without calling \`${MESSAGE_USER_TOOL_NAME}\`, so the user saw no reply. Answer their message now with \`${MESSAGE_USER_TOOL_NAME}\`.`;

const MOVED_PROMPT = `The user changed which threads you run.`;

type SystemNotice = Extract<OrchestrationV2TurnItem, { readonly type: "system_notice" }>;

const captainNotice = (
  id: string,
  threadId: ThreadId,
  message: string,
  now: DateTime.Utc,
): SystemNotice => ({
  id: TurnItemId.make(id),
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  // EventSink allocates the real position.
  ordinal: 0,
  status: "completed",
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
  type: "system_notice",
  level: "info",
  message,
});

/** Marks a role change in the timeline. The agent hears about it with the next message. */
export const captainRoleNotice = (command: CaptainCommand, now: DateTime.Utc) =>
  captainNotice(
    `${CAPTAIN_ROLE_ITEM_PREFIX}${command.commandId}`,
    command.threadId,
    command.captain
      ? command.captainKind === "chief"
        ? "Became the chief of captains"
        : "Became a captain"
      : "Stopped being a captain",
    now,
  );

/** Marks a thread the captain took over or gave back. The agent hears about it the same way. */
export const captainThreadNotice = (
  command: Pick<OrchestrationV2Command, "commandId"> & { readonly byCaptain?: boolean | undefined },
  captainThreadId: ThreadId,
  thread: Pick<OrchestrationV2AppThread, "id" | "title">,
  taken: boolean,
  now: DateTime.Utc,
): SystemNotice => ({
  ...captainNotice(
    // Archiving a captain gives back several threads with one command.
    `${CAPTAIN_ROLE_ITEM_PREFIX}${command.commandId}:${thread.id}`,
    captainThreadId,
    taken ? `Took over ${thread.title}` : `Gave back ${thread.title}`,
    now,
  ),
  captainThread: {
    threadId: thread.id,
    title: thread.title,
    taken,
    told: command.byCaptain === true,
  },
});

const SAID_LENGTH = 500;
const SAID_LISTED = 10;

/** Records what the user wrote straight to a thread the captain runs. Its chat does not show it. */
export const captainSaidNotice = (
  message: Pick<MessageCommand, "messageId" | "text">,
  captainThreadId: ThreadId,
  thread: Pick<OrchestrationV2AppThread, "id" | "title">,
  now: DateTime.Utc,
): SystemNotice => ({
  ...captainNotice(
    `turn-item:captain-said:${message.messageId}`,
    captainThreadId,
    `You wrote to ${thread.title}`,
    now,
  ),
  captainThread: {
    threadId: thread.id,
    title: thread.title,
    taken: true,
    told: false,
    said:
      message.text.length > SAID_LENGTH
        ? `${message.text.slice(0, SAID_LENGTH).toWellFormed()}…`
        : message.text,
  },
});

/** What happened to this captain's threads that its agent has not heard of, oldest first. */
export const readUntoldMoves = Effect.fn("Captain.readUntoldMoves")(function* (
  projections: ProjectionStoreV2["Service"],
  captainThreadId: ThreadId,
) {
  const { turnItems } = yield* projections.getThreadRecords(captainThreadId, ["turnItems"], {
    turnItemTypes: ["system_notice"],
    turnItemStatuses: ["completed"],
  });
  return turnItems.flatMap((item) =>
    item.type === "system_notice" && item.captainThread?.told === false
      ? [{ ...item, captainThread: item.captainThread }]
      : [],
  );
});

/** When this conversation was last compacted. */
export const readCompactedAt = Effect.fn("Captain.readCompactedAt")(function* (
  projections: ProjectionStoreV2["Service"],
  threadId: ThreadId,
  providerThreadId: ProviderThreadId,
) {
  const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
    turnItemTypes: ["compaction"],
    turnItemStatuses: ["completed"],
  });
  return (
    turnItems.findLast((item) => item.providerThreadId === providerThreadId)?.updatedAt ?? null
  );
});

/** Records that a message took these moves to the agent. One undone meanwhile stays undone. */
export const markMovesTold = Effect.fn("Captain.markMovesTold")(function* (
  projections: ProjectionStoreV2["Service"],
  message: Pick<OrchestrationV2ConversationMessage, "id" | "threadId">,
  told: Effect.Success<ReturnType<typeof readUntoldMoves>>,
) {
  if (told.length === 0) return [];
  const ids = new Set(told.map((item) => item.id));
  const now = yield* DateTime.now;
  return (yield* readUntoldMoves(projections, message.threadId)).flatMap((item) =>
    ids.has(item.id)
      ? [
          {
            id: EventId.make(`event:captain-told:${item.id}:${message.id}`),
            type: "turn-item.updated" as const,
            threadId: message.threadId,
            occurredAt: now,
            payload: { ...item, captainThread: { ...item.captainThread, told: true } },
          },
        ]
      : [],
  );
});

/** Adds what the user did with the captain's threads, or wrote in them, to its next message. */
export function withUntoldMoves(
  text: string,
  moves: Effect.Success<ReturnType<typeof readUntoldMoves>>,
): string {
  // Where a thread is now is all that counts.
  const latest = new Map(
    moves.flatMap(({ captainThread }) =>
      captainThread.said === undefined ? [[captainThread.threadId, captainThread] as const] : [],
    ),
  );
  const list = (taken: boolean) =>
    [...latest.values()]
      .filter((move) => move.taken === taken)
      .map(({ threadId, title }) => `"${title}" (threadId \`${threadId}\`)`)
      .join(", ");
  const taken = list(true);
  const givenBack = list(false);
  const said = moves
    .flatMap(({ captainThread: { said, threadId, title } }) =>
      said === undefined || latest.get(threadId)?.taken === false
        ? []
        : [
            `"${title}" (threadId \`${threadId}\`): ${JSON.stringify(quoteSlashCommands(said) || "(attachments only)")}`,
          ],
    )
    .slice(-SAID_LISTED)
    .join("; ");
  return [
    text,
    ...(taken === "" ? [] : [`[T3 Code: ${TAKEN_PROMPT} ${taken}]`]),
    ...(givenBack === "" ? [] : [`[T3 Code: ${GIVEN_BACK_PROMPT} ${givenBack}]`]),
    ...(said === "" ? [] : [`[T3 Code: ${SAID_PROMPT} ${said}]`]),
  ].join("\n\n");
}

/**
 * The task a thread was started for. A thread that was taken over has none: each of its tasks
 * names the runs it covers.
 */
export const originalTaskId = (
  thread: Pick<OrchestrationV2AppThread, "forkedFrom" | "takenOver">,
): NodeId | undefined =>
  thread.takenOver == null && thread.forkedFrom?.type === "node"
    ? thread.forkedFrom.nodeId
    : undefined;

/**
 * What the agent has to know about a role change, for the first message it gets after one, so the
 * change itself starts no turn. `heard` holds the earlier turns that reached the agent. An ordinary
 * thread never needs to hear that it is not a captain, but a captain hears its brief again once its
 * conversation no longer holds it: in a new native session, or after a compaction.
 */
export function captainBrief(
  thread: Pick<OrchestrationV2AppThread, "captain" | "captainEndedAt">,
  heard: ReadonlyArray<{
    readonly startedAt: DateTime.Utc;
    /** False when the turn went to a conversation the agent has since left. */
    readonly sameConversation: boolean;
  }>,
  compactedAt: DateTime.Utc | null,
): string {
  const since = thread.captain?.promotedAt ?? thread.captainEndedAt;
  if (since == null) return "";
  const kindChangedMs =
    thread.captain?.kindChangedAt == null ? 0 : Date.parse(thread.captain.kindChangedAt);
  const sinceMs = Math.max(
    Date.parse(since),
    kindChangedMs,
    thread.captain == null || compactedAt === null ? 0 : DateTime.toEpochMillis(compactedAt),
  );
  const told = heard.some(
    ({ startedAt, sameConversation }) =>
      DateTime.toEpochMillis(startedAt) >= sinceMs && (thread.captain == null || sameConversation),
  );
  if (told) return "";
  const prompt =
    thread.captain == null
      ? DEMOTED_PROMPT
      : thread.captain.kind === "chief"
        ? CHIEF_PROMOTED_PROMPT
        : PROMOTED_PROMPT;
  return `[T3 Code: ${prompt}]`;
}

const captainNotification = (
  input: Pick<MessageCommand, "commandId" | "threadId" | "messageId">,
  text: string,
  summary: string,
): MessageCommand => ({
  ...input,
  type: "message.dispatch",
  text,
  notification: { source: { kind: "system" }, outcome: "updated", summary },
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
  createdBy: "agent",
  creationSource: "server",
});

export const captainUnansweredMessage = (
  input: Pick<MessageCommand, "commandId" | "threadId" | "messageId">,
) => captainNotification(input, UNANSWERED_PROMPT, "The captain has not replied yet");

/** Wakes a captain whose threads changed. The moves themselves come with it, as with any message. */
export const captainMovedMessage = (
  input: Pick<MessageCommand, "commandId" | "threadId" | "messageId">,
) => captainNotification(input, MOVED_PROMPT, "The captain's threads changed");

export interface CaptainNoteContext {
  readonly captainKind?: CaptainKind | undefined;
  readonly senderCaptainKind?: CaptainKind | undefined;
  readonly isOwnSubagentSender?: boolean | undefined;
}

/**
 * Repeats the one rule a captain must not lose, with every message it gets: its instructions sit
 * in the conversation, where compaction, a fresh session or a provider switch can drop them.
 * Commands reach the provider as sent.
 */
export const withCaptainNote = (
  text: string,
  message: Pick<
    OrchestrationV2ConversationMessage,
    "role" | "text" | "createdBy" | "scheduledTaskId" | "senderThreadId" | "linkedSender"
  > & { readonly attachments?: ReadonlyArray<unknown> | undefined },
  context?: CaptainNoteContext,
): string => {
  const isChief = context?.captainKind === "chief";
  const isOwnSubagent = message.createdBy === "agent" && context?.isOwnSubagentSender === true;
  const isPeerAgent =
    message.createdBy === "agent" &&
    !isOwnSubagent &&
    (message.senderThreadId !== undefined || message.linkedSender !== undefined);
  if (
    isProviderSlashCommandMessage(message) ||
    message.text === UNANSWERED_PROMPT ||
    message.text === MOVED_PROMPT
  ) {
    return text;
  }
  let note: string;
  if (message.createdBy === "user" && message.scheduledTaskId === undefined) {
    note = isChief
      ? `[T3 Code: you are the chief of captains; never do work yourself. The user sees only \`${MESSAGE_USER_TOOL_NAME}\`. Call it before any other tool: answer if you know it, or send a one-sentence acknowledgement and dispatch the user's exact verbatim words (plus any attachment paths and links intact) to the right project captain(s) via \`t3_thread_send\` in the same step, then send outcomes later. Keep your sidebar status current with \`${USER_STATUS_UPDATE_TOOL_NAME}\`.]`
      : `[T3 Code: you are the captain; never do work yourself. The user sees only \`${MESSAGE_USER_TOOL_NAME}\`. Call it before any other tool: answer if you know it, or reply in one sentence and delegate in the same step, then send results later. Keep your sidebar status current with \`${USER_STATUS_UPDATE_TOOL_NAME}\`.]`;
  } else if (isOwnSubagent) {
    note = isChief
      ? `[T3 Code: you are the chief of captains; never do work yourself. This message came from your own subagent (such as your \`t3_scribe_tail\` filter child), not a peer captain or the user typing here: do NOT reply back to this subagent via \`t3_thread_send\`. For actionable voice asks, forward the user's exact verbatim words and recording/attachment links to the right project captain(s) via \`t3_thread_send\` and send a concise \`${MESSAGE_USER_TOOL_NAME}\` confirmation; stay quiet on non-asks. Update \`${USER_STATUS_UPDATE_TOOL_NAME}\` if it changed.]`
      : `[T3 Code: you are the captain; never do work yourself. This message came from your own subagent (such as your \`t3_scribe_tail\` filter child), not a peer captain: do NOT reply back to this subagent via \`t3_thread_send\` unless assigning follow-up work. Act on or delegate actionable findings in your project, call \`${MESSAGE_USER_TOOL_NAME}\` only if the user needs an outcome, confirmation, or decision, and update \`${USER_STATUS_UPDATE_TOOL_NAME}\` if it changed.]`;
  } else if (isPeerAgent && context?.senderCaptainKind === "chief") {
    note = `[T3 Code: you are the captain; never do work yourself. This dispatch came from the chief of captains, who speaks to the user for this request. Handle or delegate the work inside your own project following its issue tracker and conventions, update \`${USER_STATUS_UPDATE_TOOL_NAME}\`, keep \`${MESSAGE_USER_TOOL_NAME}\` quiet (the chief speaks to the user), and report verified completion, blockers, or decisions needed once back to the chief via \`t3_thread_send\` (never send empty "got it" or "thanks" replies).]`;
  } else if (isPeerAgent) {
    note = isChief
      ? context?.senderCaptainKind === "project"
        ? `[T3 Code: you are the chief of captains; never do work yourself. This message came from a project captain, not the user. Synthesize verified outcomes, blockers, or decisions needed for the user via \`${MESSAGE_USER_TOOL_NAME}\`, update \`${USER_STATUS_UPDATE_TOOL_NAME}\`, and never send empty "got it" or "thanks" replies back via \`t3_thread_send\` (message a captain again only when dispatching follow-up work).]`
        : `[T3 Code: you are the chief of captains; never do work yourself. This message came from an external non-captain agent thread (such as a Tandem voice router or triage listener), not a project captain or the user typing here: do NOT reply or ping-pong back to that sender thread via \`t3_thread_send\`. If it carries an actionable user request, dispatch the user's exact verbatim words (plus all recording deep links and attachment file paths intact) to the owning project captain(s) via \`t3_thread_send\` and send one concise \`${MESSAGE_USER_TOOL_NAME}\` confirmation; stay quiet on non-actionable chatter. Update \`${USER_STATUS_UPDATE_TOOL_NAME}\` if it changed.]`
      : `[T3 Code: you are the captain; never do work yourself. This message came from a peer agent or captain, not the user. Handle or delegate work inside your own project following its issue tracker and conventions, update \`${USER_STATUS_UPDATE_TOOL_NAME}\`, keep \`${MESSAGE_USER_TOOL_NAME}\` quiet unless the user must decide or needs an outcome, reply once via \`t3_thread_send\` when done or blocked, and never send empty "got it" or "thanks" replies.]`;
  } else {
    note = isChief
      ? `[T3 Code: you are the chief of captains; never do work yourself. If this carries an actionable user voice ask (e.g. from Tandem voice routing), dispatch the user's exact verbatim words and links to the right project captain(s) via \`t3_thread_send\` and send a concise \`${MESSAGE_USER_TOOL_NAME}\` confirmation; otherwise call \`${MESSAGE_USER_TOOL_NAME}\` only if the user needs an answer, outcome, or decision. Update \`${USER_STATUS_UPDATE_TOOL_NAME}\` if it changed.]`
      : `[T3 Code: you are the captain; never do work yourself. Call \`${MESSAGE_USER_TOOL_NAME}\` only if the user needs an answer, outcome, or plan change. Never relay thread chatter or questions. Update your sidebar status with \`${USER_STATUS_UPDATE_TOOL_NAME}\` if it changed.]`;
  }
  return `${text}\n\n${note}`;
};

/** A thread forked from another keeps it as its parent, and works for it only as a subagent. */
export const isRunBy = (
  lineage: OrchestrationV2AppThread["lineage"],
  parentThreadId: ThreadId,
): boolean =>
  lineage.relationshipToParent === "subagent" && lineage.parentThreadId === parentThreadId;

/** False for a thread that already lives inside another thread's view. */
export const canBeCaptain = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage" | "delegatedFrom" | "workflowRun">,
) =>
  isListedThreadLineage(thread.lineage) &&
  thread.delegatedFrom == null &&
  thread.workflowRun == null;

/** The user messages of one run that no later `message_user` call answered. */
export function hasUnansweredUserMessage(
  items: ReadonlyArray<OrchestrationV2TurnItem | OrchestrationV2ProjectedTurnItem["item"]>,
): boolean {
  let asked = -1;
  let answered = -1;
  for (const item of items) {
    if (item.type === "user_message") {
      if (awaitsCaptainReply(item)) asked = Math.max(asked, item.ordinal);
    } else if (item.type === "dynamic_tool" && sentMessageFromToolItem(item) !== undefined) {
      answered = Math.max(answered, item.ordinal);
    }
  }
  return asked > answered;
}
