import type { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";

import { selectCaptainConversation } from "./state/captain.ts";
import type { ThreadStructure } from "./state/models.ts";

export interface SpeakableReply {
  /** What the reply's read-aloud button adds to the thread key: a message id or a sent message's item id. */
  readonly id: string;
  readonly text: string;
}

export interface SpeakableReplies {
  /** What "Read last reply aloud" reads: the newest reply the user sees as an answer. */
  readonly latest: SpeakableReply | null;
  /** The final reply of the newest finished run that has one, the only one auto-read may speak. */
  readonly latestFinished: (SpeakableReply & { readonly runId: string }) | null;
  /** Every finished run whose reply has arrived, so history is known without its text. */
  readonly finishedRunIds: ReadonlyArray<string>;
}

const NO_REPLIES: SpeakableReplies = { latest: null, latestFinished: null, finishedRunIds: [] };

const ENDED: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
]);

/**
 * The replies read aloud can speak. Auto-read and "Read last reply aloud" both use this, on every
 * client. A captain's own turns are never among them, even while its activity is shown: only what
 * it sent the user is.
 */
export function selectSpeakableReplies(
  structure: Pick<ThreadStructure, "thread" | "runs" | "messages" | "visibleTurnItems"> | null,
): SpeakableReplies {
  if (structure === null) return NO_REPLIES;
  const rows = selectCaptainConversation(structure.visibleTurnItems, structure.thread.captain);
  const runStatus = new Map(structure.runs.map((run) => [run.id as string, run.status]));
  const messages = new Map(structure.messages.map((message) => [message.id as string, message]));
  const arrivingRunIds = new Set<string>();
  let latest: SpeakableReply | null = null;
  let latestFinished: SpeakableReplies["latestFinished"] = null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { item } = rows[index]!;
    const status = item.runId === null ? undefined : runStatus.get(item.runId);
    if (status === "rolled_back") continue;
    let reply: SpeakableReply;
    let answered: boolean;
    if (item.type === "assistant_message") {
      if (item.delivery === "async") continue;
      const message = messages.get(item.messageId);
      if (item.streaming || message === undefined || message.streaming) {
        if (item.runId !== null) arrivingRunIds.add(item.runId);
        continue;
      }
      reply = { id: item.messageId, text: message.text };
      // Replies of an imported thread have no run, and a fork's belong to runs of its source.
      answered = status === undefined || ENDED.has(status);
    } else if (item.type === "dynamic_tool" && item.status === "completed") {
      const text = sentMessageFromToolItem(item);
      if (text === undefined) continue;
      reply = { id: item.id, text };
      answered = true;
    } else {
      continue;
    }
    if (reply.text.trim() === "") continue;
    if (answered) latest ??= reply;
    if (status === "completed" && item.runId !== null && !arrivingRunIds.has(item.runId)) {
      latestFinished ??= { ...reply, runId: item.runId };
    }
  }
  const finishedRunIds = structure.runs.flatMap((run) =>
    run.status === "completed" && !arrivingRunIds.has(run.id) ? [run.id] : [],
  );
  return { latest, latestFinished, finishedRunIds };
}

export interface AutoReadReplyInput {
  readonly threadKey: string | null;
  /** The thread's detail is live, not cached or still catching up. */
  readonly hydrated: boolean;
  /** The user is looking at this thread. */
  readonly active: boolean;
  readonly settings: ReadAloudSettings;
  readonly isDictating: boolean;
  readonly replies: SpeakableReplies;
}

export type AutoReadReplyDecision =
  | { readonly action: "none" }
  | { readonly action: "stop" }
  | { readonly action: "speak"; readonly id: string; readonly text: string };

const NONE: AutoReadReplyDecision = { action: "none" };

/**
 * Decides when `autoReadReplies` speaks a reply, and when a reading has to stop: on a thread
 * switch, when dictation starts, or when read aloud is turned off.
 *
 * A reply is spoken only when its run finishes while the thread is live and in view. Every run
 * that finished at any other time counts as heard, so none is read late. Runs are tracked, not
 * replies, so a rollback or showing what a captain hid brings up nothing new to read.
 */
export function createAutoReadRepliesTracker() {
  let threadKey: string | null = null;
  let listening = false;
  let wasDictating = false;
  let wasOff = false;
  const heard = new Set<string>();

  return (input: AutoReadReplyInput): AutoReadReplyDecision => {
    const switched = input.threadKey !== threadKey;
    const leftThread = switched && threadKey !== null;
    if (switched) {
      threadKey = input.threadKey;
      listening = false;
      heard.clear();
    }
    const off = input.settings.provider === "off";
    const silenced = (off && !wasOff) || (input.isDictating && !wasDictating);
    wasOff = off;
    wasDictating = input.isDictating;

    const wasListening = listening;
    listening =
      input.threadKey !== null &&
      input.hydrated &&
      input.active &&
      !input.isDictating &&
      !off &&
      input.settings.autoReadReplies;
    const reply = input.replies.latestFinished;
    const isNew = reply !== null && !heard.has(reply.runId);
    for (const runId of input.replies.finishedRunIds) heard.add(runId);

    if (silenced || leftThread) return { action: "stop" };
    return listening && wasListening && isNew
      ? { action: "speak", id: `${input.threadKey}:${reply.id}`, text: reply.text }
      : NONE;
  };
}
