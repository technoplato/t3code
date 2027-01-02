import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  awaitsCaptainReply,
  type CaptainKind,
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadShell,
  type ThreadCaptain,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { isShownByCaptain } from "@t3tools/shared/captainConversation";
import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, part, plural, type M } from "gt-i18n";

import { deadlineStore } from "../clock.ts";
import type { LinkRequestItem } from "../linkRequest.ts";
import type { SecretRequestItem } from "../secretRequest.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import {
  type EnvironmentThreadShell,
  type EnvironmentThreadStructure,
  resolveThreadWorkingStartedAt,
  type ThreadStructureVisibleTurnItem,
} from "./models.ts";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "./threadRequests.ts";
import { formatSubagentDisplayTitle, resolveSubagentMetadata } from "./subagentDisplay.ts";
import { threadGroupCollapsed, toggleThreadGroupCollapse } from "./threadGroups.ts";
import { isAnsweringChildQuestion } from "./threadShell.ts";
import type { ThreadListStatus } from "./threadStatus.ts";
import type { ThreadSubagentOverviewRow } from "./threadSubagents.ts";

/**
 * What a thread's menus offer: true to end the role, false to take it, undefined for neither. A
 * captain can always go back, also after Labs turns the feature off.
 */
export const captainMenuState = (
  thread: Pick<EnvironmentThreadShell, "captain" | "lineage" | "delegatedFrom">,
  captainModeEnabled: boolean,
): boolean | undefined =>
  thread.captain
    ? true
    : captainModeEnabled && isListedThreadLineage(thread.lineage) && thread.delegatedFrom == null
      ? false
      : undefined;

export type ListedCaptain = Pick<EnvironmentThreadShell, "environmentId" | "id" | "title"> & {
  readonly captainKind?: CaptainKind | undefined;
};

type MovableThread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "captain"
  | "lineage"
  | "delegatedFrom"
  | "workflowRun"
  | "handoff"
  | "archivedAt"
>;

/**
 * The captains that can take over all of these threads. The server checks the same rules. Captains
 * among the threads stay where they are: the open thread joins a selection, and it can be one.
 */
export function captainsFor(
  threads: ReadonlyArray<MovableThread>,
  captains: ReadonlyArray<ListedCaptain>,
): ReadonlyArray<ListedCaptain> {
  const moving = threads.filter((thread) => thread.captain == null);
  const [first] = moving;
  const movable = moving.every(
    (thread) =>
      thread.environmentId === first?.environmentId &&
      isListedThreadLineage(thread.lineage) &&
      thread.delegatedFrom == null &&
      thread.workflowRun == null &&
      thread.handoff == null &&
      thread.archivedAt === null,
  );
  return first !== undefined && movable
    ? captains.filter(
        (captain) =>
          captain.environmentId === first.environmentId && captain.captainKind !== "chief",
      )
    : [];
}

/**
 * The menu entry that moves threads to a captain, null with none to move to. With one captain the
 * entry names it and is the move.
 */
export function captainMoveMenu(captains: ReadonlyArray<ListedCaptain>, resolve: M) {
  const choices = captains.map(({ id, title }) => ({ id: `captain:${id}` as const, title }));
  const [first] = choices;
  if (first === undefined) return null;
  const single = choices.length === 1;
  return {
    id: single ? first.id : ("captains" as const),
    title: single
      ? resolve(msg`Move to ${{ captain: captains[0]!.title }}`)
      : resolve(msg("Move to captain")),
    choices: single ? [] : choices,
  };
}

/** The captain a menu entry of `captainMoveMenu` names. It can be gone since the menu opened. */
export const captainOfMenu = (action: string, captains: ReadonlyArray<ListedCaptain>) =>
  captains.find(({ id }) => action === `captain:${id}`);

/** Whether this captain can give the thread back: one it runs itself, not one of a thread it runs. */
export const canRemoveFromCaptain = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage" | "creationSource">,
  captainThreadId: ThreadId,
): boolean =>
  thread.lineage.relationshipToParent === "subagent" &&
  thread.lineage.parentThreadId === captainThreadId &&
  thread.lineage.workflowStep !== true &&
  !isProviderNativeSubagentThread(thread);

type Row = OrchestrationV2ProjectedTurnItem;

// Feeds reuse their last build while they get the same array, so the same rows give the same one.
const selected = new WeakMap<
  ReadonlyArray<ThreadStructureVisibleTurnItem>,
  { readonly promotedAt: string; readonly shown: ReadonlyArray<ThreadStructureVisibleTurnItem> }
>();

/**
 * The conversation a captain's user sees: everything from before the promotion, then only what the
 * user wrote and what the captain sent with `message_user`.
 */
export function selectCaptainConversation<R extends ThreadStructureVisibleTurnItem>(
  rows: ReadonlyArray<R>,
  captain: ThreadCaptain | null | undefined,
): ReadonlyArray<R> {
  if (captain == null) return rows;
  const previous = selected.get(rows);
  // Filled below from these same rows, so what it holds are `R`s.
  if (previous?.promotedAt === captain.promotedAt) return previous.shown as ReadonlyArray<R>;
  const promotedAtMs = Date.parse(captain.promotedAt);
  const shown = rows.filter(({ item }) => isShownByCaptain(item, promotedAtMs));
  selected.set(rows, { promotedAt: captain.promotedAt, shown });
  return shown;
}

/**
 * Whether the user's last message still has no answer below it. One from before the promotion
 * was not the captain's to answer, so the marker of a role change ends the search too. Schedules
 * and commands such as /compact want no answer.
 */
function awaitsReply(shown: ReadonlyArray<Row>): boolean {
  const last = shown.findLast(
    ({ item }) =>
      (item.type === "user_message" && awaitsCaptainReply(item)) ||
      item.type === "dynamic_tool" ||
      (item.type === "system_notice" && item.captainThread === undefined),
  );
  return last?.item.type === "user_message";
}

/** What the captain is doing to its threads: its last step since anyone spoke. Null for other work. */
function captainActivity(rows: ReadonlyArray<Row>, resolve: M): string | null {
  // Markers of what happened to its threads belong to no turn and can land in the middle of one.
  const runId = rows.findLast(({ item }) => item.type !== "system_notice")?.item.runId;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { item } = rows[index]!;
    if (item.type === "system_notice") continue;
    if (item.runId !== runId) return null;
    switch (item.type) {
      case "user_message":
      case "notification":
        return null;
      case "command_execution":
      case "file_change":
      case "file_search":
      case "web_search":
        return null;
      case "dynamic_tool":
        if (sentMessageFromToolItem(item) !== undefined) return null;
        switch (resolveT3McpToolDefinition(item.toolName, item.input)?.summaryAction) {
          case "delegate":
            return resolve(msg("Starting a thread"));
          case "thread-send":
            return resolve(msg("Messaging a thread"));
          case "task-status":
          case "thread-read":
          case "thread-wait":
            return resolve(msg("Checking on a thread"));
          case "task-cancel":
          case "thread-interrupt":
            return resolve(msg("Stopping a thread"));
          default:
            return null;
        }
    }
  }
  return null;
}

export type CaptainStatus =
  /** In a turn. No label while it only writes its reply. */
  | { readonly kind: "working"; readonly label: string | null }
  /** Its turn is over, but threads it started are at work or need the user. */
  | { readonly kind: "threads"; readonly label: string; readonly needsYou: boolean }
  /** Its turn ended without an answer to the user. */
  | { readonly kind: "unanswered" };

/**
 * What stands below a captain's conversation. Its work is hidden, so this is all that says it is
 * still busy, from the user's message until the last thread is done.
 */
export function captainStatus(
  input: {
    readonly rows: ReadonlyArray<Row>;
    readonly shown: ReadonlyArray<Row>;
    /** The user's message is on its way and not in `rows` yet. */
    readonly sending: boolean;
    readonly working: boolean;
    readonly counts: CaptainCounts;
  },
  resolve: M,
): CaptainStatus | null {
  const awaiting = input.sending || awaitsReply(input.shown);
  if (input.working) {
    const activity = input.sending ? null : captainActivity(input.rows, resolve);
    return { kind: "working", label: activity ?? (awaiting ? null : resolve(msg("Working"))) };
  }
  if (awaiting) return { kind: "unanswered" };
  const label = captainCountsText(input.counts, resolve);
  return label === null
    ? null
    : { kind: "threads", label, needsYou: input.counts.asks || input.counts.needsYou > 0 };
}

/** The status in words, for clients that show a line of text and for screen readers. */
export function captainStatusText(status: CaptainStatus, resolve: M): string {
  if (status.kind === "unanswered") {
    return resolve(msg("The captain stopped without answering."));
  }
  return status.label ?? resolve(msg("Writing a reply"));
}

/** How long a captain may take to settle its thread's question before the user is asked. */
const CAPTAIN_ANSWER_MS = 30_000;

type RequestOf<Kind extends string, Detail> = {
  readonly kind: Kind;
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
} & Detail;

/** Something only the user can settle, asked by a thread the captain runs. */
export type CaptainRequest =
  | RequestOf<"approval", { readonly approval: ThreadPendingApproval }>
  | RequestOf<"question", { readonly question: ThreadPendingUserInput }>
  | RequestOf<"secret", { readonly item: SecretRequestItem }>
  | RequestOf<"link", { readonly item: LinkRequestItem }>
  /** The thread waits for the user to do something elsewhere, such as finish a sign-in. */
  | RequestOf<"action", { readonly text: string | null }>;

/** A question the captain asked without waiting has its card among its threads' requests. */
const isOwnQuestion = (question: ThreadPendingUserInput) => question.responseMode === "message";

/** The questions of a captain that take its composer's place: those its turn waits for. */
export const composerQuestions = <Question extends ThreadPendingUserInput>(
  questions: ReadonlyArray<Question>,
): Question[] => questions.filter((question) => !isOwnQuestion(question));

/** Whether the captain itself, not one of its threads, asks this. */
export const isCaptainsOwn = (request: CaptainRequest, captain: ScopedThreadRef) =>
  request.thread.id === captain.threadId && request.thread.environmentId === captain.environmentId;

const isSameThread = (left: EnvironmentThreadShell, right: EnvironmentThreadShell) =>
  left.id === right.id && left.environmentId === right.environmentId;

const sameItems = <T>(left: ReadonlyArray<T>, right: ReadonlyArray<T>) =>
  left.length === right.length && left.every((item, index) => item === right[index]);

/**
 * What a captain's threads need from the user, for its chat, its list and its sidebar card alike.
 * The captain gets the first go at a thread's question. A thread that reached the user stays with
 * them until it needs nothing, so a card never leaves while they answer it.
 */
export function createCaptainRequestAtoms(input: {
  readonly captainThreadInputsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly pendingRequestsAtom: (ref: ScopedThreadRef) => Atom.Atom<PendingThreadRequests | null>;
  readonly quietThreadAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadStructure | null>;
  readonly assistantMessageTextAtom: (
    ref: ScopedThreadRef,
    itemId: string,
  ) => Atom.Atom<string | null>;
}) {
  const threadsFamily = Atom.family((key: string) => {
    let previous: ReadonlyArray<EnvironmentThreadShell> = [];
    return Atom.make((get) => {
      let nextChangeMs = Number.POSITIVE_INFINITY;
      const asking = get(input.captainThreadInputsAtom(parseThreadKey(key))).filter((child) => {
        const { environmentId, delegatedFrom } = child;
        const request = child.source.pendingRuntimeRequest;
        if (request === null || request.kind !== "user_input" || request.userOnly === true) {
          return true;
        }
        // Its summary names one request. A newer one must not hide what the user already sees.
        if (previous.some((old) => isSameThread(old, child))) return true;
        const threadId = child.lineage.parentThreadId;
        const parentRef = delegatedFrom ?? (threadId === null ? null : { environmentId, threadId });
        const parent = parentRef === null ? null : get(input.threadShellAtom(parentRef));
        const askAtMs = DateTime.toEpochMillis(request.createdAt) + CAPTAIN_ANSWER_MS;
        if (
          // oxlint-disable-next-line effecttsgo/global-date -- atom read functions are synchronous
          askAtMs > Date.now() &&
          parent !== null &&
          isAnsweringChildQuestion(parent.source, request.createdAt)
        ) {
          nextChangeMs = Math.min(nextChangeMs, askAtMs);
          return false;
        }
        return true;
      });
      // One that joins goes last, so the card the user looks at stays in front.
      const known = previous.flatMap(
        (old) => asking.find((thread) => isSameThread(thread, old)) ?? [],
      );
      const next = [...known, ...asking.filter((thread) => !known.includes(thread))];
      if (Number.isFinite(nextChangeMs)) {
        get.addFinalizer(deadlineStore(nextChangeMs).subscribe(() => get.refreshSelf()));
      }
      if (sameItems(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`captain-request-threads:${key}`));
  });

  const requestsFamily = Atom.family((key: string) => {
    let previous: ReadonlyArray<CaptainRequest> = [];
    return Atom.make((get) => {
      const captainRef = parseThreadKey(key);
      const captain = get(input.threadShellAtom(captainRef));
      const captainRequests = get(input.pendingRequestsAtom(captainRef));
      const own =
        captain === null
          ? []
          : captainRequests === null
            ? previous.filter((request) => isCaptainsOwn(request, captainRef))
            : captainRequests.userInputs.filter(isOwnQuestion).map((question) => ({
                kind: "question" as const,
                key: `${key}:${question.requestId}`,
                thread: captain,
                question,
              }));
      // Only threads that ask for something need a detail subscription.
      const asked = get(threadsFamily(key)).flatMap((thread): ReadonlyArray<CaptainRequest> => {
        const ref = { environmentId: thread.environmentId, threadId: thread.id };
        const of = (id: string) => ({ key: `${threadKey(ref)}:${id}`, thread });
        const pending = get(input.pendingRequestsAtom(ref));
        const structure = get(input.quietThreadAtom(ref))?.projection;
        const requests: ReadonlyArray<CaptainRequest> = [
          ...(pending?.approvals ?? []).map((approval) => ({
            kind: "approval" as const,
            ...of(approval.requestId),
            approval,
          })),
          ...(pending?.userInputs ?? []).map((question) => ({
            kind: "question" as const,
            ...of(question.requestId),
            question,
          })),
          ...(thread.source.pendingRuntimeRequest?.userOnly !== true
            ? []
            : (structure?.turnItems ?? []).flatMap((item): ReadonlyArray<CaptainRequest> =>
                item.status !== "waiting"
                  ? []
                  : item.type === "secret_request"
                    ? [{ kind: "secret", ...of(item.id), item }]
                    : item.type === "link_request"
                      ? [{ kind: "link", ...of(item.id), item }]
                      : [],
              )),
        ];
        // A detail that reloads must not take the card away.
        if (pending === null) return previous.filter((request) => request.thread.id === thread.id);
        const wait = thread.source.pendingBackgroundTasks?.find((task) => task.needsUserAction);
        if (requests.length > 0 || wait === undefined) return requests;
        // The agent's last words say what it waits for; its shell leaves them out.
        const said = structure?.turnItems.findLast((item) => item.type === "assistant_message");
        const text = said === undefined ? null : get(input.assistantMessageTextAtom(ref, said.id));
        return [
          { kind: "action", ...of("action"), text: text?.trim() || (wait.description ?? null) },
        ];
      });
      // A request keeps its place, so one that loads or arrives later cannot replace the card
      // somebody is answering.
      const byKey = new Map([...own, ...asked].map((request) => [request.key, request] as const));
      const reused = previous.flatMap((old) => {
        const request = byKey.get(old.key);
        byKey.delete(old.key);
        return request === undefined ? [] : [sameRequest(old, request) ? old : request];
      });
      reused.push(...byKey.values());
      if (sameItems(previous, reused)) return previous;
      previous = reused;
      return reused;
    }).pipe(Atom.withLabel(`captain-requests:${key}`));
  });

  const shownFamily = Atom.family((key: string) => {
    let applied: PickedCaptainRequest | undefined;
    let shown: ShownCaptainRequest = { index: 0, request: undefined, folded: false };
    return Atom.make((get) => {
      const requests = get(requestsFamily(key));
      const picked = get(pickedCaptainRequestsAtom)[key];
      let requestKey = shown.request?.key;
      let { folded } = shown;
      if (picked !== undefined && picked !== applied) {
        const target = requests.find(
          (request) => request.key === picked.key || requestThreadKey(request) === picked.key,
        );
        // A pick holds for one request. It waits only while its thread's detail loads.
        const loads = get(threadsFamily(key)).some(
          ({ environmentId, id }) => threadKey({ environmentId, threadId: id }) === picked.key,
        );
        if (target !== undefined || !loads) applied = picked;
        if (target !== undefined) {
          requestKey = target.key;
          folded = picked.folded;
        }
      }
      let index = requests.findIndex((request) => request.key === requestKey);
      if (index === -1) {
        index = Math.max(0, Math.min(shown.index, requests.length - 1));
        folded = false;
      }
      const request = requests[index];
      if (shown.index !== index || shown.request !== request || shown.folded !== folded) {
        shown = { index, request, folded };
      }
      return shown;
    }).pipe(Atom.withLabel(`captain-shown-request:${key}`));
  });

  return {
    /** The request the card shows. It stays until it is settled or the user picks another. */
    shownCaptainRequestAtom: (ref: ScopedThreadRef) => shownFamily(threadKey(ref)),
    /** The threads that need the user now. Reads only their summaries. */
    captainRequestThreadsAtom: (ref: ScopedThreadRef) => threadsFamily(threadKey(ref)),
    /** Everything those threads ask, in full. */
    captainRequestsAtom: (ref: ScopedThreadRef) => requestsFamily(threadKey(ref)),
  };
}

interface PickedCaptainRequest {
  readonly key: string;
  readonly folded: boolean;
}

interface ShownCaptainRequest {
  readonly index: number;
  readonly request: CaptainRequest | undefined;
  readonly folded: boolean;
}

const requestThreadKey = ({ thread }: CaptainRequest) =>
  threadKey({ environmentId: thread.environmentId, threadId: thread.id });

/** What the user last did with each captain's card: its first request shows until they pick one. */
const pickedCaptainRequestsAtom = Atom.make<Readonly<Record<string, PickedCaptainRequest>>>(
  {},
).pipe(Atom.keepAlive, Atom.withLabel("captain-picked-requests"));

export const pickCaptainRequest = (
  registry: Pick<AtomRegistry.AtomRegistry, "update">,
  captain: ScopedThreadRef,
  /** The key of a request, or of a thread for the first thing it asks. */
  key: string,
  folded = false,
) =>
  registry.update(pickedCaptainRequestsAtom, (picked) => ({
    ...picked,
    [threadKey(captain)]: { key, folded },
  }));

/** A secret or link request as the timeline item its card is drawn from. */
export const captainRequestRow = (
  request: Extract<CaptainRequest, { readonly kind: "secret" | "link" }>,
): Row => ({
  position: 0,
  visibility: "local",
  sourceThreadId: request.thread.id,
  sourceItemId: request.item.id,
  item: request.item,
});

/** The captain that runs a thread, directly or through one of its threads. Null for other threads. */
export function createRunningCaptainAtom(input: {
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
}) {
  const family = Atom.family((key: string) =>
    Atom.make((get) => {
      const seen = new Set<string>();
      let ref = parseThreadKey(key);
      while (!seen.has(threadKey(ref))) {
        seen.add(threadKey(ref));
        const thread = get(input.threadShellAtom(ref));
        if (thread === null) return null;
        const { lineage, delegatedFrom, environmentId } = thread;
        const threadId = lineage.parentThreadId;
        const parent =
          delegatedFrom ??
          (lineage.relationshipToParent === "subagent" && threadId !== null
            ? { environmentId, threadId }
            : null);
        if (parent === null) return null;
        // The top of the tree still answers when a thread between it and this one is gone.
        for (const up of [parent, { environmentId, threadId: lineage.rootThreadId }]) {
          const shell = get(input.threadShellAtom(up));
          if (shell?.captain) return shell;
        }
        ref = parent;
      }
      return null;
    }).pipe(Atom.withLabel(`running-captain:${key}`)),
  );
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

/** The request a thread's row stands for: the first one it has. */
export function captainRequestsByThread(
  requests: ReadonlyArray<CaptainRequest>,
): ReadonlyMap<string, CaptainRequest> {
  const byThread = new Map<string, CaptainRequest>();
  for (const request of requests) {
    const key = requestThreadKey(request);
    if (!byThread.has(key)) byThread.set(key, request);
  }
  return byThread;
}

/** The key of the thread a row stands for, which may run in a linked environment. */
export function captainRowThreadKey(
  row: Pick<ThreadSubagentOverviewRow, "childThreadId" | "subagent" | "rawSubagent">,
  environmentId: EnvironmentId,
): string | null {
  if (row.childThreadId !== null) {
    return threadKey({ environmentId, threadId: row.childThreadId });
  }
  const remote = (row.rawSubagent ?? row.subagent)?.remoteChild;
  return remote === undefined
    ? null
    : threadKey({ environmentId: remote.environmentId, threadId: remote.threadId });
}

/** What a request asks, for the one line its thread has in the captain's list. */
export function captainRequestText(request: CaptainRequest, resolve: M): string {
  switch (request.kind) {
    case "approval":
      return request.approval.detail || request.approval.reason || request.approval.requestKind;
    case "question":
      return request.question.questions[0]?.question ?? "";
    case "action":
      return (
        request.text ??
        resolve(msg("It waits for something you do outside T3 Code. Open the thread for details."))
      );
    case "secret":
      return request.item.label;
    case "link":
      return request.item.reason;
  }
}

function sameRequest(left: CaptainRequest, right: CaptainRequest): boolean {
  if (
    left.key !== right.key ||
    left.thread.title !== right.thread.title ||
    // An answer names the provider only when it differs from the thread's.
    left.thread.modelSelection.instanceId !== right.thread.modelSelection.instanceId
  ) {
    return false;
  }
  switch (left.kind) {
    case "approval":
      return right.kind === "approval" && left.approval === right.approval;
    case "question":
      return right.kind === "question" && left.question === right.question;
    case "action":
      return right.kind === "action" && left.text === right.text;
    default:
      return right.kind === left.kind && left.item === right.item;
  }
}

export interface CaptainCounts {
  /** The captain itself asks something. */
  readonly asks: boolean;
  /** Threads that need the user. */
  readonly needsYou: number;
  readonly working: number;
}

/** A thread that waits for the user is still running, so it is taken out of the working ones. */
export function captainCounts(
  captain: Pick<EnvironmentThreadShell, "id" | "runningSubagentCount" | "hasPendingUserInput">,
  needsYou: ReadonlyArray<EnvironmentThreadShell>,
): CaptainCounts {
  const held = needsYou.filter(
    (thread) =>
      (thread.lineage.parentThreadId === captain.id ||
        thread.delegatedFrom?.threadId === captain.id) &&
      thread.source.activityRunStatus != null,
  ).length;
  return {
    asks: captain.hasPendingUserInput,
    needsYou: needsYou.length,
    working: Math.max(0, (captain.runningSubagentCount ?? 0) - held),
  };
}

/** The same words in the sidebar and the chat: "Needs your answer · 1 thread needs you · 2 working". */
export function captainCountsText(counts: CaptainCounts, resolve: M): string | null {
  const needs: string[] = [];
  if (counts.asks) needs.push(resolve(msg("Needs your answer")));
  if (counts.needsYou > 0) {
    needs.push(
      resolve(
        msg`${plural(
          { count: counts.needsYou },
          {
            one: part`${{ count: counts.needsYou }} thread needs you`,
            other: part`${{ count: counts.needsYou }} threads need you`,
          },
        )}`,
      ),
    );
  }
  if (counts.working === 0) return needs.length === 0 ? null : needs.join(" · ");
  if (counts.needsYou > 0) {
    needs.push(
      resolve(
        msg({ context: "a number of threads" })`${{ count: String(counts.working) }} working`,
      ),
    );
  } else {
    needs.push(
      resolve(
        msg`${plural(
          { count: counts.working },
          {
            one: part`${{ count: counts.working }} thread working`,
            other: part`${{ count: counts.working }} threads working`,
          },
        )}`,
      ),
    );
  }
  return needs.join(" · ");
}

/** A thread a captain has at work. */
export interface CaptainWorker extends ScopedThreadRef {
  readonly since: string | null;
}

export interface CaptainWork {
  /** When the oldest of its threads at work started. */
  readonly since: string | null;
  readonly any: boolean;
}

/** What a captain's row says of its threads at work. One that waits for the user is not. */
export function captainWork(
  workers: ReadonlyArray<CaptainWorker>,
  needsYou: ReadonlyArray<EnvironmentThreadShell>,
): CaptainWork {
  const waiting = threadKeys(needsYou);
  const working = workers.filter((worker) => !waiting.has(threadKey(worker)));
  const starts = working.flatMap(({ since }) => (since === null ? [] : [since])).sort();
  return { since: starts[0] ?? null, any: working.length > 0 };
}

/**
 * A captain between turns still works through its threads, so its row reads Working. Its next turn
 * counts from the user's request, so the time between turns does too.
 */
export function captainRowStatus(
  status: ThreadListStatus,
  captain: Pick<EnvironmentThreadShell, "latestRun" | "latestUserMessageAt" | "runtime">,
  work: CaptainWork,
): { readonly status: ThreadListStatus; readonly workingSince: string | null } {
  const own = status === "working" || status === "preparing";
  if (!own && !(work.any && (status === "waiting" || status === "ready"))) {
    return { status, workingSince: null };
  }
  const turnEnd = captain.latestRun?.completedAt;
  // Work that began after the captain's last turn is not from that request.
  const requested =
    turnEnd != null && work.since !== null && work.since <= turnEnd
      ? captain.latestUserMessageAt
      : null;
  const starts = [own ? resolveThreadWorkingStartedAt(captain) : requested, work.since];
  const [workingSince = null] = starts.filter((start) => start !== null).sort();
  return { status: own ? status : "working", workingSince };
}

/** The line under a captain's title on a phone: its own words, else what its threads are doing. */
export function captainRowLine(
  captain: Parameters<typeof captainCounts>[0] & Pick<EnvironmentThreadShell, "captain">,
  needsYou: ReadonlyArray<EnvironmentThreadShell>,
  resolve: M,
): { readonly text: string; readonly working: number } | null {
  if (!captain.captain) return null;
  const counts = captainCounts(captain, needsYou);
  const { status } = captain.captain;
  if (status !== undefined) return { text: status, working: counts.working };
  const text = captainCountsText(counts, resolve);
  return text === null ? null : { text, working: 0 };
}

export const CAPTAIN_THREAD_GROUPS = [
  "needsYou",
  "working",
  "waiting",
  "failed",
  "done",
  "stopped",
] as const;
export type CaptainThreadGroup = (typeof CAPTAIN_THREAD_GROUPS)[number];

const threadKeys = (threads: ReadonlyArray<EnvironmentThreadShell>): ReadonlySet<string> =>
  new Set(threads.map(({ environmentId, id }) => threadKey({ environmentId, threadId: id })));

function captainThreadGroup(
  row: ThreadSubagentOverviewRow,
  needsYou: ReadonlySet<string>,
  environmentId: EnvironmentId,
): CaptainThreadGroup {
  const key = captainRowThreadKey(row, environmentId);
  if (key !== null && needsYou.has(key)) return "needsYou";
  // The captain recovers from a failure, so it is not the user's to settle.
  if (row.status === "failed") return "failed";
  if (row.status === "pending" || row.status === "waiting") return "waiting";
  if (row.active) return "working";
  return row.status === "completed" ? "done" : "stopped";
}

/** Sorts a captain's threads by what the user should know about them first. */
export function groupCaptainThreads(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
  requestThreads: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId,
): ReadonlyMap<CaptainThreadGroup, ReadonlyArray<ThreadSubagentOverviewRow>> {
  const needsYou = threadKeys(requestThreads);
  const groups = new Map<CaptainThreadGroup, ThreadSubagentOverviewRow[]>();
  for (const group of CAPTAIN_THREAD_GROUPS) groups.set(group, []);
  for (const row of rows) groups.get(captainThreadGroup(row, needsYou, environmentId))!.push(row);
  // The order their cards have.
  const order = [...needsYou];
  const place = (row: ThreadSubagentOverviewRow) =>
    order.indexOf(captainRowThreadKey(row, environmentId)!);
  groups.get("needsYou")!.sort((a, b) => place(a) - place(b));
  return groups;
}

/** The same rows in the order of the groups, each still above the rows of its own threads. */
export function orderCaptainRows(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
  requestThreads: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId,
): ReadonlyArray<ThreadSubagentOverviewRow> {
  const needsYou = threadKeys(requestThreads);
  const trees: { readonly rows: ThreadSubagentOverviewRow[]; rank: number }[] = [];
  for (const row of rows) {
    const rank = CAPTAIN_THREAD_GROUPS.indexOf(captainThreadGroup(row, needsYou, environmentId));
    const tree = trees.at(-1);
    if (row.depth === 0 || tree === undefined) {
      trees.push({ rows: [row], rank });
      continue;
    }
    tree.rows.push(row);
    tree.rank = Math.min(tree.rank, rank);
  }
  return trees.sort((a, b) => a.rank - b.rank).flatMap((tree) => tree.rows);
}

export interface CaptainThreadModel {
  readonly label: string;
  /** Undefined while its machine's providers are unknown. */
  readonly provider: ServerProvider | undefined;
}

/** The model a captain's thread runs on, by the name its picker has. */
export function captainThreadModel(
  row: Pick<ThreadSubagentOverviewRow, "childShell" | "subagent" | "rawSubagent">,
  providersOf: (
    remoteEnvironmentId: EnvironmentId | undefined,
  ) => ReadonlyArray<ServerProvider> | undefined,
  resolve: M,
): CaptainThreadModel | null {
  const { childShell, subagent } = row;
  const selection = childShell?.modelSelection ?? subagent?.modelSelection;
  const instanceId = selection?.instanceId ?? subagent?.providerInstanceId;
  const provider = providersOf((row.rawSubagent ?? subagent)?.remoteChild?.environmentId)?.find(
    (candidate) => candidate.instanceId === instanceId,
  );
  const { modelLabel, modelSlug } = resolveSubagentMetadata(
    { model: selection?.model ?? subagent?.model ?? null, provider },
    resolve,
  );
  return modelSlug === null ? null : { label: modelLabel, provider };
}

/** The model all of a captain's threads run on, to name once instead of on every row. */
export function sharedCaptainModel(
  models: ReadonlyArray<CaptainThreadModel | null>,
): CaptainThreadModel | null {
  const [first = null] = models;
  if (first === null) return null;
  return models.every(
    (model) => model?.label === first.label && model.provider?.driver === first.provider?.driver,
  )
    ? first
    : null;
}

/**
 * A captain as its row should be read: what its threads need from the user outranks its own work,
 * also after it went back to work.
 */
export function withCaptainRequests<
  Thread extends Pick<EnvironmentThreadShell, "pendingSubagentRequest">,
>(captain: Thread, requestThreads: ReadonlyArray<EnvironmentThreadShell>): Thread {
  if (requestThreads.length === 0 || captain.pendingSubagentRequest != null) return captain;
  const approval = requestThreads.some((thread) => thread.hasPendingApprovals);
  return { ...captain, pendingSubagentRequest: approval ? "approval" : "user_input" };
}

/**
 * Label rendered on the horizontal read/unread boundary above the first unread captain message.
 * Marked in client-runtime so Web, Desktop, apps/mobile, and apps/mobile-nitro share one key.
 */
export const CAPTAIN_UNREAD_DIVIDER_LABEL = msg({ context: "unread messages divider" })`New`;

export type CaptainMessageSeparatorKind = "consecutive" | "unread";

export type CaptainSeparatorRowInput =
  | {
      readonly id: string;
      readonly type: string;
      readonly createdAt?: string | null | undefined;
    }
  | {
      readonly id: string;
      readonly kind: string;
      readonly createdAt?: string | null | undefined;
    };

export interface DeriveCaptainMessageSeparatorsInput {
  readonly isCaptain: boolean;
  readonly rows: ReadonlyArray<CaptainSeparatorRowInput>;
  /** Pre-visit or mid-session read watermark (epoch ms) from `ThreadTraversalState`. */
  readonly unreadWatermarkMs: number | null | undefined;
}

const EMPTY_CAPTAIN_MESSAGE_SEPARATORS: ReadonlyMap<string, CaptainMessageSeparatorKind> =
  new Map();

function parseSeparatorTimestampMs(value: string | null | undefined): number | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Hairline & "New" dividers above captain messages (R655 #3380-#3384: "maybe a thin gray divider
 * between messages... hard to see which one have I read and which not", https://og.pisspoursoftware.xyz/recording/d92e9aac-701b-430f-9545-051d0a7d10aa/section/01a2d539-7875-790b-a855-4459cf531f32?t=28771.646).
 */
export function deriveCaptainMessageSeparators(
  input: DeriveCaptainMessageSeparatorsInput,
): ReadonlyMap<string, CaptainMessageSeparatorKind> {
  if (!input.isCaptain || input.rows.length === 0) {
    return EMPTY_CAPTAIN_MESSAGE_SEPARATORS;
  }

  const watermarkMs =
    typeof input.unreadWatermarkMs === "number" && Number.isFinite(input.unreadWatermarkMs)
      ? input.unreadWatermarkMs
      : null;

  let separators: Map<string, CaptainMessageSeparatorKind> | null = null;
  let previousWasCaptainMessage = false;
  let unreadBoundaryPlaced = false;

  for (const row of input.rows) {
    const discriminator = "kind" in row ? row.kind : row.type;
    if (discriminator !== "sent-message") {
      previousWasCaptainMessage = false;
      continue;
    }

    const createdAtMs = parseSeparatorTimestampMs(row.createdAt);
    const isUnread = watermarkMs !== null && createdAtMs !== null && createdAtMs > watermarkMs;

    if (isUnread && !unreadBoundaryPlaced) {
      separators ??= new Map();
      separators.set(row.id, "unread");
      unreadBoundaryPlaced = true;
    } else if (previousWasCaptainMessage) {
      separators ??= new Map();
      separators.set(row.id, "consecutive");
    }

    previousWasCaptainMessage = true;
  }

  return separators ?? EMPTY_CAPTAIN_MESSAGE_SEPARATORS;
}

/** A thread under a captain, as little of it as the captain's card draws. */
export interface CaptainThread extends ScopedThreadRef {
  readonly title: string;
  readonly state: "working" | "waiting" | "failed" | "idle";
  /** Its own, one of a thread it runs, or a side chat, which its thread count leaves out. */
  readonly place: "own" | "nested" | "side";
}

export interface CaptainPreviewLine extends Omit<CaptainThread, "state" | "place"> {
  readonly state: "needs-you" | "working" | "waiting" | "failed";
  /** What a thread that needs the user asks for. */
  readonly requestKind?: "approval" | "question" | "action";
}

export interface CaptainPreview {
  readonly lines: ReadonlyArray<CaptainPreviewLine>;
  /** Threads that would have a line too, were there room. */
  readonly more: number;
  /** All its threads, idle ones included. Side chats are left out, so a line can stand at zero. */
  readonly total: number;
  readonly failed: number;
}

/** Whether a captain's card has anything to fold or to open a list of. */
export const captainHasThreads = (preview: CaptainPreview): boolean =>
  preview.total > 0 || preview.lines.length > 0;

function captainRequestKind(
  thread: EnvironmentThreadShell,
): NonNullable<CaptainPreviewLine["requestKind"]> {
  const request = thread.source.pendingRuntimeRequest;
  // A secret, a sign-in or a wait the user has to end is no question to answer.
  if (!request || request.kind === "auth_refresh" || request.userOnly === true) return "action";
  return request.kind === "user_input" ? "question" : "approval";
}

/**
 * The threads a captain's card names: those that need the user first, from anywhere below it, then
 * its own by how much they matter now, to agree with the number it says are working.
 */
export function captainRowPreview(
  threads: ReadonlyArray<CaptainThread>,
  needsYou: ReadonlyArray<EnvironmentThreadShell>,
  limit = 3,
): CaptainPreview {
  // The card's count of threads that need the user reads the same list, hidden ones included.
  const waiting = threadKeys(needsYou);
  const asking = needsYou.map((thread): CaptainPreviewLine => ({
    environmentId: thread.environmentId,
    threadId: thread.id,
    title: formatSubagentDisplayTitle(thread.title),
    state: "needs-you",
    requestKind: captainRequestKind(thread),
  }));
  const ranked: Record<"working" | "waiting" | "failed", CaptainPreviewLine[]> = {
    working: [],
    waiting: [],
    failed: [],
  };
  let total = 0;
  for (const { place, state, ...thread } of threads) {
    if (place !== "side") total += 1;
    if (place === "own" && state !== "idle" && !waiting.has(threadKey(thread))) {
      ranked[state].push({ ...thread, state });
    }
  }
  const live = [...asking, ...ranked.working, ...ranked.waiting, ...ranked.failed];
  return {
    lines: live.slice(0, limit),
    more: Math.max(0, live.length - limit),
    total,
    failed: ranked.failed.length,
  };
}

export function captainPreviewLineLabel(line: CaptainPreviewLine, resolve: M): string {
  switch (line.state) {
    case "needs-you":
      return line.requestKind === "approval"
        ? resolve(msg("Needs approval"))
        : line.requestKind === "question"
          ? resolve(msg("Has a question"))
          : resolve(msg("Needs you"));
    case "working":
      return resolve(msg("Working"));
    case "waiting":
      return resolve(msg("Waiting"));
    case "failed":
      return resolve(msg("Failed"));
  }
}

export const captainMoreText = (more: number, resolve: M): string =>
  resolve(msg`+${{ count: more }} more`);

export const captainThreadsText = (total: number, resolve: M): string =>
  resolve(
    msg`${plural(
      { count: total },
      {
        one: part`${{ count: total }} thread`,
        other: part`${{ count: total }} threads`,
      },
    )}`,
  );

export const captainFailedText = (failed: number, resolve: M): string =>
  resolve(msg`${{ count: failed }} failed`);

/** What a screen reader says of a captain's threads, after the captain's status. */
export function captainPreviewText(preview: CaptainPreview, folded: boolean, resolve: M): string {
  const parts = folded
    ? []
    : preview.lines.map((line) => `${line.title}: ${captainPreviewLineLabel(line, resolve)}`);
  if (!folded && preview.more > 0) parts.push(captainMoreText(preview.more, resolve));
  if (folded && preview.failed > 0) parts.push(captainFailedText(preview.failed, resolve));
  if (preview.total > 0) parts.push(captainThreadsText(preview.total, resolve));
  return parts.join(", ");
}

// A card starts open while threads are live and closed once only failures are left. Each of the two
// has its own saved toggle, or a card folded while busy would spring open when the work ends.
const captainFoldSection = (preview: CaptainPreview) =>
  preview.lines[0] === undefined || preview.lines[0].state === "failed" ? "settled" : "active";

const captainFoldId = (captain: ScopedThreadRef) => `captain:${threadKey(captain)}`;

export const captainFolded = (
  captain: ScopedThreadRef,
  preview: CaptainPreview,
  toggled: ReadonlySet<string> | undefined,
): boolean =>
  preview.lines.length === 0 ||
  threadGroupCollapsed(captainFoldSection(preview), captainFoldId(captain), toggled);

export const toggleCaptainFold = (
  toggled: readonly string[],
  captain: ScopedThreadRef,
  preview: CaptainPreview,
): string[] =>
  toggleThreadGroupCollapse(toggled, captainFoldSection(preview), captainFoldId(captain));

export function captainFoldText(preview: CaptainPreview, folded: boolean, resolve: M): string {
  if (captainFoldSection(preview) === "settled") {
    return folded ? resolve(msg("Show failed threads")) : resolve(msg("Hide failed threads"));
  }
  return folded ? resolve(msg("Show live threads")) : resolve(msg("Hide live threads"));
}

/** A captain whose card has threads to fold. */
export interface FoldableCaptain {
  readonly ref: ScopedThreadRef;
  readonly preview: CaptainPreview;
}

/** For a screen with no thread open. */
export const NO_FOLDABLE_CAPTAIN_ATOM = Atom.make<FoldableCaptain | null>(null);

/**
 * The captain a thread belongs to, itself or the one that runs it, with what its card can fold.
 * Null with nothing to fold, so a shortcut for it stays free.
 */
export function createFoldableCaptainAtom(input: {
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly runningCaptainAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly captainThreadsAtom: (ref: ScopedThreadRef) => Atom.Atom<ReadonlyArray<CaptainThread>>;
  readonly captainRequestThreadsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
}) {
  const family = Atom.family((key: string) =>
    Atom.make((get): FoldableCaptain | null => {
      const ref = parseThreadKey(key);
      const open = get(input.threadShellAtom(ref));
      const captain = open?.captain ? open : get(input.runningCaptainAtom(ref));
      // Only a card lists threads, and a settled or archived captain has none.
      if (
        captain === null ||
        captain.archivedAt !== null ||
        captain.settledOverride === "settled"
      ) {
        return null;
      }
      const captainRef = { environmentId: captain.environmentId, threadId: captain.id };
      const preview = captainRowPreview(
        get(input.captainThreadsAtom(captainRef)),
        get(input.captainRequestThreadsAtom(captainRef)),
      );
      return preview.lines.length === 0 ? null : { ref: captainRef, preview };
    }).pipe(Atom.withLabel(`foldable-captain:${key}`)),
  );
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}
