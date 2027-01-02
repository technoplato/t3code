import {
  type ClientActivityReportInput,
  FocusedThreadSnapshot,
  type FocusedThreadTandemListen,
} from "@t3tools/contracts/background";
import {
  type AuthSessionId,
  type EnvironmentId,
  MessageId,
  type ProjectId,
  type RpcClientId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { threadLinkHref } from "@t3tools/shared/threadLinks";
import * as NodeOS from "node:os";

import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import { resolveLeaseTtlMs } from "./BackgroundPolicy.ts";
import {
  type ClientViewSnapshot,
  ClientViewSnapshot as ClientViewSnapshotSchema,
  type ClientViewThreadData,
  describeViewClient,
  hydrateActiveClientView,
  type ViewSessionClient,
} from "./clientViewHydration.ts";
import {
  type ClientViewRegistry,
  nextClientViewExpiryMs,
  pruneExpiredClientViews,
  rankedClientViews,
  removeRpcClientViews,
  type TrackedClientView,
  upsertClientView,
  winningClientView,
} from "./clientViewRegistry.ts";
import {
  buildFocusedThreadSnapshot,
  emptyFocusedThreadSnapshot,
  FOCUSED_THREAD_FILE_NAME,
  focusedThreadFileKey,
  focusedThreadSemanticKey,
  type FocusedThreadSummary,
} from "./focusedThreadProjection.ts";

export const CLIENT_VIEW_FILE_NAME = "client-view.json";
export { FOCUSED_THREAD_FILE_NAME };
const WRITE_INTERVAL = Duration.seconds(1);
const FILE_MODE = 0o600;
const SESSION_CLIENT_CACHE_LIMIT = 32;
const FOCUSED_PUBSUB_CAPACITY = 64;

const encodeSnapshot = Schema.encodeEffect(Schema.fromJsonString(ClientViewSnapshotSchema));
const encodeFocusedThreadSnapshot = Schema.encodeEffect(
  Schema.fromJsonString(FocusedThreadSnapshot),
);
const isMessageId = Schema.is(MessageId);
const isTurnItemId = Schema.is(TurnItemId);

export type ClientViewChangeEvent =
  | { readonly kind: "thread"; readonly threadId: ThreadId; readonly metadataChanged: boolean }
  | { readonly kind: "project"; readonly projectId: ProjectId };

/** What the export reads from the rest of the server. */
export class ClientViewSource extends Context.Service<
  ClientViewSource,
  {
    readonly environmentId: Effect.Effect<EnvironmentId>;
    /** Null when the thread is unknown or cannot be read. */
    readonly readThread: (
      threadId: ThreadId,
      itemIds: ReadonlyArray<string>,
    ) => Effect.Effect<ClientViewThreadData | null>;
    /** Server-owned orchestration metadata for one thread (no text); null when missing/deleted. */
    readonly readThreadSummary?: (threadId: ThreadId) => Effect.Effect<FocusedThreadSummary | null>;
    /** Unified live thread + project change stream (single underlying subscription). */
    readonly changes?: Stream.Stream<ClientViewChangeEvent>;
    /** Legacy per-thread change stream for unit tests that do not supply `changes`. */
    readonly threadChanges: Stream.Stream<ThreadId>;
    /** What the session's sign-in recorded about its client. */
    readonly sessionClient: (sessionId: AuthSessionId) => Effect.Effect<ViewSessionClient | null>;
    readonly hostName: Effect.Effect<string>;
    readonly serverPid?: Effect.Effect<number>;
  }
>()("t3/background/ClientViewExport/ClientViewSource") {}

/** Where a changed `client-view.json` snapshot goes. */
export class ClientViewSink extends Context.Service<
  ClientViewSink,
  { readonly write: (snapshot: ClientViewSnapshot) => Effect.Effect<void> }
>()("t3/background/ClientViewExport/ClientViewSink") {}

/** Where a changed `focused-thread.json` snapshot goes. */
export class FocusedThreadSink extends Context.Reference<{
  readonly write: (snapshot: FocusedThreadSnapshot) => Effect.Effect<void>;
}>("t3/background/ClientViewExport/FocusedThreadSink", {
  defaultValue: () => ({
    write: () => Effect.void,
  }),
}) {}

const defaultFocusedThreadSnapshot = Effect.map(Clock.currentTimeMillis, (nowMs) =>
  emptyFocusedThreadSnapshot({
    environmentId: null,
    serverPid: process.pid,
    nowMs,
  }),
);

/** Does nothing unless a layer provides the export; only an opted-in server builds one. */
export class ClientViewExport extends Context.Reference<{
  readonly enabled: boolean;
  readonly reportClientActivity: (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
    input: ClientActivityReportInput,
  ) => Effect.Effect<void>;
  readonly removeRpcClient: (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
  ) => Effect.Effect<void>;
  readonly setTandemListenState: (state: FocusedThreadTandemListen | null) => Effect.Effect<void>;
  readonly getFocusedThread: Effect.Effect<FocusedThreadSnapshot>;
  readonly streamFocusedThread: Stream.Stream<FocusedThreadSnapshot>;
}>("t3/background/ClientViewExport", {
  defaultValue: () => ({
    enabled: false,
    reportClientActivity: () => Effect.void,
    removeRpcClient: () => Effect.void,
    setTandemListenState: () => Effect.void,
    getFocusedThread: defaultFocusedThreadSnapshot,
    streamFocusedThread: Stream.fromEffect(defaultFocusedThreadSnapshot).pipe(
      Stream.concat(Stream.never),
    ),
  }),
}) {}

const makeSource = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessionClients = new Map<AuthSessionId, ViewSessionClient | null>();

  const readThread = Effect.fn("ClientViewSource.readThread")(
    function* (threadId: ThreadId, itemIds: ReadonlyArray<string>) {
      const shell = yield* orchestrator.getThreadShell(threadId);
      if (shell === null) return null;
      const project = Option.getOrNull(yield* projects.get(shell.projectId));

      // Each read is scoped to `threadId`, so an id from another thread resolves to nothing.
      const messages = new Map<string, OrchestrationV2ConversationMessage>(
        yield* orchestrator.getMessagesById(threadId, itemIds.filter(isMessageId)),
      );
      const turnItems = new Map<string, OrchestrationV2TurnItem>();
      for (const id of itemIds) {
        if (messages.has(id) || !isTurnItemId(id)) continue;
        const item = yield* orchestrator.getTurnItem({ threadId, itemId: id });
        if (item !== null) turnItems.set(id, item);
      }

      // A client that knows a plan only by its plan id reports that instead.
      const unresolved = new Set(itemIds.filter((id) => !messages.has(id) && !turnItems.has(id)));
      if (unresolved.size > 0) {
        const plans = yield* orchestrator.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["proposed_plan", "todo_list"],
        });
        for (const item of plans.turnItems) {
          if (
            (item.type === "proposed_plan" || item.type === "todo_list") &&
            unresolved.has(item.planId)
          ) {
            turnItems.set(item.planId, item);
          }
        }
      }

      // A stored message item can omit its text; the message it names always has it.
      const messageItems = [...turnItems].flatMap(([reportedId, item]) =>
        item.type === "user_message" || item.type === "assistant_message"
          ? [{ reportedId, messageId: item.messageId }]
          : [],
      );
      if (messageItems.length > 0) {
        const named = yield* orchestrator.getMessagesById(
          threadId,
          messageItems.map((entry) => entry.messageId),
        );
        for (const { reportedId, messageId } of messageItems) {
          const message = named.get(messageId);
          if (message === undefined) continue;
          messages.set(reportedId, message);
          turnItems.delete(reportedId);
        }
      }

      const pending = shell.pendingRuntimeRequest;
      const pendingRequestItem =
        pending === null
          ? null
          : ((yield* orchestrator.getThreadRecords(threadId, ["turnItems"], {
              turnItemRequestIds: [pending.id],
            })).turnItems.at(-1) ?? null);

      return {
        shell,
        project:
          project === null
            ? null
            : { id: shell.projectId, title: project.title, workspaceRoot: project.workspaceRoot },
        messages,
        turnItems,
        pendingRequestItem,
      } satisfies ClientViewThreadData;
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not read the viewed thread", cause).pipe(Effect.as(null)),
    ),
  );

  const readThreadSummary = Effect.fn("ClientViewSource.readThreadSummary")(
    function* (threadId: ThreadId) {
      const shell = yield* orchestrator.getThreadShell(threadId);
      if (shell === null || shell.deletedAt !== null) return null;
      const project = Option.getOrNull(yield* projects.get(shell.projectId));
      return {
        id: shell.id,
        projectId: shell.projectId,
        projectTitle: project?.title ?? null,
        title: shell.title,
        captain: shell.captain ?? null,
        lineage: {
          parentThreadId: shell.lineage.parentThreadId,
          relationshipToParent: shell.lineage.relationshipToParent,
        },
        deletedAt: shell.deletedAt,
      } satisfies FocusedThreadSummary;
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not read the focused thread summary", cause).pipe(Effect.as(null)),
    ),
  );

  return ClientViewSource.of({
    environmentId: serverEnvironment.getEnvironmentId,
    readThread,
    readThreadSummary,
    // Single live subscription covering both thread domain events and project metadata events.
    changes: Stream.unwrap(
      applicationEvents.latestApplicationSequence.pipe(
        Effect.map((afterSequence) =>
          applicationEvents.streamApplicationEvents({ afterSequence }).pipe(
            Stream.map((stored): ClientViewChangeEvent =>
              "aggregateKind" in stored
                ? { kind: "project", projectId: stored.aggregateId }
                : {
                    kind: "thread",
                    threadId: stored.event.threadId,
                    metadataChanged: stored.event.type.startsWith("thread."),
                  },
            ),
          ),
        ),
      ),
    ).pipe(
      Stream.catchCause((cause) =>
        Stream.fromEffect(Effect.logWarning("Viewed thread changes stopped", cause)).pipe(
          Stream.drain,
        ),
      ),
    ),
    threadChanges: Stream.empty,
    sessionClient: Effect.fn("ClientViewSource.sessionClient")(function* (sessionId) {
      if (sessionClients.has(sessionId)) return sessionClients.get(sessionId) ?? null;
      const sessions = yield* auth
        .listClientSessions(sessionId)
        .pipe(Effect.orElseSucceed(() => []));
      const client = sessions.find((session) => session.current)?.client ?? null;
      if (sessionClients.size >= SESSION_CLIENT_CACHE_LIMIT) {
        const oldest = sessionClients.keys().next().value;
        if (oldest !== undefined) sessionClients.delete(oldest);
      }
      sessionClients.set(sessionId, client);
      return client;
    }),
    hostName: Effect.sync(() => NodeOS.hostname()),
    serverPid: Effect.sync(() => process.pid),
  });
});

export const layerSource = Layer.effect(ClientViewSource, makeSource);

/** Owner-only, and replaced whole: a reader sees the old snapshot or the new one, never part of one. */
export const layerFileSink = Layer.effect(
  ClientViewSink,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const filePath = path.join(config.stateDir, CLIENT_VIEW_FILE_NAME);
    const write = Effect.fn("ClientViewSink.write")(
      function* (snapshot: ClientViewSnapshot) {
        // An atomic save keeps the mode of the file it replaces, so narrow that first.
        yield* fileSystem.chmod(filePath, FILE_MODE).pipe(Effect.ignore);
        yield* writeFileStringAtomically({
          filePath,
          contents: `${yield* encodeSnapshot(snapshot)}\n`,
        });
      },
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.catchCause((cause) => Effect.logWarning("Could not write the client view", cause)),
    );
    return ClientViewSink.of({ write });
  }),
);

/** Sibling owner-only atomic writer for `<stateDir>/focused-thread.json`. */
export const layerFocusedThreadFileSink = Layer.effect(
  FocusedThreadSink,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const filePath = path.join(config.stateDir, FOCUSED_THREAD_FILE_NAME);
    const write = Effect.fn("FocusedThreadSink.write")(
      function* (snapshot: FocusedThreadSnapshot) {
        yield* fileSystem.chmod(filePath, FILE_MODE).pipe(Effect.ignore);
        yield* writeFileStringAtomically({
          filePath,
          contents: `${yield* encodeFocusedThreadSnapshot(snapshot)}\n`,
        });
      },
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.catchCause((cause) => Effect.logWarning("Could not write the focused thread", cause)),
    );
    return FocusedThreadSink.of({ write });
  }),
);

const make = Effect.gen(function* () {
  const source = yield* ClientViewSource;
  const sink = yield* ClientViewSink;
  const focusedSink = yield* FocusedThreadSink;
  const config = yield* ServerConfig.ServerConfig;
  const localEnvironmentId = yield* source.environmentId;
  const serverPid = yield* source.serverPid ?? Effect.sync(() => process.pid);
  // macOS sets this for a process an app bundle launched; a server started any other way has none.
  const hostBundleId = yield* Config.String("__CFBundleIdentifier").pipe(
    Config.option,
    Effect.map(Option.getOrNull),
    Effect.orElseSucceed(() => null),
  );
  const registryRef = yield* Ref.make<ClientViewRegistry>(new Map());
  const viewedThreadRef = yield* Ref.make<ThreadId | null>(null);
  const viewedProjectRef = yield* Ref.make<ProjectId | null>(null);
  const watchedFocusedThreadsRef = yield* Ref.make<ReadonlySet<ThreadId>>(new Set());
  const watchedFocusedProjectsRef = yield* Ref.make<ReadonlySet<ProjectId>>(new Set());
  const tandemListenRef = yield* Ref.make<FocusedThreadTandemListen | null>(null);
  const dirty = yield* Queue.sliding<void>(1);
  const focusedDirty = yield* Queue.sliding<void>(1);
  const focusedSemaphore = yield* Semaphore.make(1);
  const focusedPubSub = yield* PubSub.sliding<{
    readonly revision: number;
    readonly snapshot: FocusedThreadSnapshot;
  }>(FOCUSED_PUBSUB_CAPACITY);
  const initialEmptyFocused = emptyFocusedThreadSnapshot({
    environmentId: localEnvironmentId,
    serverPid,
    nowMs: yield* Clock.currentTimeMillis,
  });
  const focusedStateRef = yield* Ref.make<{
    readonly revision: number;
    readonly snapshot: FocusedThreadSnapshot;
  }>({ revision: 0, snapshot: initialEmptyFocused });

  let lastWritten: string | null = null;
  let lastFocusedFileKey: string | null = null;
  let lastFocusedSemanticKey: string | null = null;
  let focusedDirtyVersion = 0;
  let focusedProcessedVersion = 0;
  let focusedExportClosed = false;

  const describeTrackedClient = Effect.fnUntraced(function* (tracked: TrackedClientView) {
    // A desktop app's own window, on this machine. A client that predates `connection` counts.
    const onThisHost =
      config.mode === "desktop" &&
      tracked.clientKind === "desktop-renderer" &&
      (tracked.identity?.connection ?? "local") === "local";
    const client = describeViewClient({
      tracked,
      session: yield* source.sessionClient(tracked.sessionId),
      hostName: onThisHost ? yield* source.hostName : null,
    });
    return { client, onThisHost };
  });

  const snapshotFor = Effect.fn("ClientViewExport.snapshotFor")(function* (
    winner: TrackedClientView | null,
    capturedAtMs: number,
  ) {
    if (winner === null) {
      yield* Ref.set(viewedProjectRef, null);
      return { version: 1, state: "none", capturedAtMs } as const;
    }
    const { view } = winner;
    const { client, onThisHost } = yield* describeTrackedClient(winner);
    if (view.environmentId !== localEnvironmentId) {
      yield* Ref.set(viewedProjectRef, null);
      return {
        version: 1,
        state: "other-environment",
        capturedAtMs,
        leaseExpiresAtMs: winner.expiresAtMs,
        ...client,
        windowId: view.windowId,
        environmentId: view.environmentId,
        threadId: view.threadId,
        threadUri: threadLinkHref(view),
      } as const;
    }
    const thread = yield* source.readThread(
      view.threadId,
      (view.items ?? []).map((item) => item.id),
    );
    if (thread === null) {
      yield* Ref.set(viewedProjectRef, null);
      return { version: 1, state: "none", capturedAtMs } as const;
    }
    yield* Ref.set(viewedProjectRef, thread.project?.id ?? null);
    return hydrateActiveClientView({
      tracked: winner,
      thread,
      client,
      appBundleId: onThisHost ? hostBundleId : null,
      capturedAtMs,
    });
  });

  const readThreadSummaryForFocused = (
    threadId: ThreadId,
  ): Effect.Effect<FocusedThreadSummary | null> =>
    source.readThreadSummary !== undefined
      ? source.readThreadSummary(threadId)
      : Effect.succeed(null);

  const syncFocusedThread = Effect.fn("ClientViewExport.syncFocusedThread")(function* (options?: {
    readonly forceWrite?: boolean;
    readonly publish?: boolean;
  }) {
    yield* focusedSemaphore.withPermits(1)(
      Effect.gen(function* () {
        if (focusedExportClosed) return;
        const targetVersion = focusedDirtyVersion;
        const nowMs = yield* Clock.currentTimeMillis;
        const currentRegistry = yield* Ref.updateAndGet(registryRef, (registry) =>
          pruneExpiredClientViews(registry, nowMs),
        );
        const rankedViews = rankedClientViews(currentRegistry, nowMs);
        const tandemListen = yield* Ref.get(tandemListenRef);
        const { snapshot, watchedThreadIds, watchedProjectIds } = yield* buildFocusedThreadSnapshot(
          {
            rankedViews,
            localEnvironmentId,
            serverPid,
            nowMs,
            ...(tandemListen === null ? {} : { tandemListen }),
            readThreadSummary: readThreadSummaryForFocused,
            describeClient: (tracked) =>
              describeTrackedClient(tracked).pipe(Effect.map(({ client }) => client)),
          },
        );
        yield* Ref.set(watchedFocusedThreadsRef, watchedThreadIds);
        yield* Ref.set(watchedFocusedProjectsRef, watchedProjectIds);

        const fileKey = focusedThreadFileKey(snapshot);
        const semanticKey = focusedThreadSemanticKey(snapshot);
        const forceWrite = options?.forceWrite === true;
        const shouldPublish = options?.publish !== false;

        if (forceWrite || fileKey !== lastFocusedFileKey) {
          yield* focusedSink.write(snapshot);
          lastFocusedFileKey = fileKey;
          const semanticChanged = semanticKey !== lastFocusedSemanticKey;
          if (semanticChanged) {
            lastFocusedSemanticKey = semanticKey;
          }
          const updated = yield* Ref.updateAndGet(focusedStateRef, (current) => ({
            revision: semanticChanged && shouldPublish ? current.revision + 1 : current.revision,
            snapshot,
          }));
          if (semanticChanged && shouldPublish) {
            yield* PubSub.publish(focusedPubSub, updated).pipe(Effect.asVoid);
          }
        }
        focusedProcessedVersion = Math.max(focusedProcessedVersion, targetVersion);
      }),
    );
  });

  const refresh = Effect.fn("ClientViewExport.refresh")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const winner = winningClientView(yield* Ref.get(registryRef), nowMs);
    yield* Ref.set(
      viewedThreadRef,
      winner !== null && winner.view.environmentId === localEnvironmentId
        ? winner.view.threadId
        : null,
    );
    const snapshot: ClientViewSnapshot = yield* snapshotFor(winner, nowMs);
    // Only a change is written; the capture time alone is not one.
    const comparable = yield* encodeSnapshot({ ...snapshot, capturedAtMs: 0 });
    if (comparable === lastWritten) return;
    yield* sink.write(snapshot);
    lastWritten = comparable;
  });

  const markDirty = Queue.offer(dirty, undefined).pipe(Effect.asVoid);
  const markFocusedDirty = Effect.sync(() => {
    focusedDirtyVersion += 1;
  }).pipe(Effect.andThen(Queue.offer(focusedDirty, undefined)), Effect.asVoid);

  // Write a valid empty schemaVersion: 1 focused-thread.json on startup before serving requests.
  yield* syncFocusedThread({ forceWrite: true, publish: false }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not write initial focused thread snapshot", cause),
    ),
  );

  // On clean shutdown, replace focused-thread.json with a clean empty snapshot.
  yield* Effect.addFinalizer(() =>
    focusedSemaphore
      .withPermits(1)(
        Effect.gen(function* () {
          focusedExportClosed = true;
          const empty = emptyFocusedThreadSnapshot({
            environmentId: localEnvironmentId,
            serverPid,
            nowMs: yield* Clock.currentTimeMillis,
          });
          yield* Ref.update(focusedStateRef, (current) => ({
            revision: current.revision + 1,
            snapshot: empty,
          }));
          yield* focusedSink.write(empty);
        }),
      )
      .pipe(Effect.ignore),
  );

  // Fiber 1: throttled client-view.json projection (1s cadence, unchanged v1 contract).
  yield* Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const expiry = nextClientViewExpiryMs(yield* Ref.get(registryRef), nowMs);
    yield* expiry === null
      ? Queue.take(dirty)
      : Queue.take(dirty).pipe(Effect.timeoutOption(Duration.millis(Math.max(0, expiry - nowMs))));
    yield* refresh().pipe(
      Effect.catchCause((cause) => Effect.logWarning("Could not refresh the client view", cause)),
    );
    yield* Effect.sleep(WRITE_INTERVAL);
  }).pipe(Effect.forever, Effect.forkScoped);

  // Fiber 2: unthrottled focused-thread.json + SSE projection on focus/thread/visibility/lease transitions.
  yield* Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const expiry = nextClientViewExpiryMs(yield* Ref.get(registryRef), nowMs);
    yield* expiry === null
      ? Queue.take(focusedDirty)
      : Queue.take(focusedDirty).pipe(
          Effect.timeoutOption(Duration.millis(Math.max(0, expiry - nowMs))),
        );
    yield* syncFocusedThread().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not refresh the focused thread snapshot", cause),
      ),
    );
  }).pipe(Effect.forever, Effect.forkScoped);

  // Per event, so untraced: a streaming reply emits many. Single subscription feeds both projections.
  const changeStream =
    source.changes ??
    source.threadChanges.pipe(
      Stream.map((threadId): ClientViewChangeEvent => ({
        kind: "thread",
        threadId,
        metadataChanged: true,
      })),
    );
  yield* changeStream.pipe(
    Stream.runForEach((change) =>
      Effect.gen(function* () {
        if (change.kind === "project") {
          if ((yield* Ref.get(viewedProjectRef)) === change.projectId) {
            yield* markDirty;
          }
          if ((yield* Ref.get(watchedFocusedProjectsRef)).has(change.projectId)) {
            yield* markFocusedDirty;
          }
          return;
        }
        if ((yield* Ref.get(viewedThreadRef)) === change.threadId) {
          yield* markDirty;
        }
        if (
          change.metadataChanged &&
          (yield* Ref.get(watchedFocusedThreadsRef)).has(change.threadId)
        ) {
          yield* markFocusedDirty;
        }
      }),
    ),
    Effect.forkScoped,
  );
  yield* markDirty;

  const updateRegistry = (update: (registry: ClientViewRegistry) => ClientViewRegistry) =>
    Ref.modify(registryRef, (registry) => {
      const next = update(registry);
      return [next !== registry, next] as const;
    }).pipe(
      Effect.flatMap((changed) =>
        changed ? Effect.all([markDirty, markFocusedDirty], { discard: true }) : Effect.void,
      ),
    );

  const getFocusedThread = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const registry = yield* Ref.get(registryRef);
    const expiry = nextClientViewExpiryMs(registry, nowMs);
    const hasExpired =
      registry.size > 0 &&
      (expiry === null || [...registry.values()].some((entry) => entry.expiresAtMs <= nowMs));
    if (focusedProcessedVersion < focusedDirtyVersion || hasExpired) {
      yield* syncFocusedThread().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not flush focused thread snapshot on read", cause),
        ),
      );
    }
    return (yield* Ref.get(focusedStateRef)).snapshot;
  });

  const streamFocusedThread: Stream.Stream<FocusedThreadSnapshot> = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(focusedPubSub);
      yield* getFocusedThread;
      const initial = yield* Ref.get(focusedStateRef);
      return Stream.concat(
        Stream.make(initial.snapshot),
        Stream.fromSubscription(subscription).pipe(
          Stream.filter((entry) => entry.revision > initial.revision),
          Stream.map((entry) => entry.snapshot),
        ),
      );
    }),
  );

  return ClientViewExport.of({
    enabled: true,
    reportClientActivity: Effect.fn("ClientViewExport.reportClientActivity")(
      function* (sessionId, rpcClientId, input) {
        const { view } = input;
        // A window that stops sending a view has left its thread.
        if (view === undefined) {
          return yield* updateRegistry((registry) =>
            removeRpcClientViews(registry, { sessionId, rpcClientId }),
          );
        }
        const nowMs = yield* Clock.currentTimeMillis;
        yield* updateRegistry((registry) =>
          upsertClientView(
            registry,
            {
              sessionId,
              rpcClientId,
              clientId: input.clientId,
              clientKind: input.clientKind,
              ...(input.identity === undefined ? {} : { identity: input.identity }),
              view,
              visible: input.visible,
              observedAtMs: DateTime.toEpochMillis(input.observedAt),
              ttlMs: resolveLeaseTtlMs(input.ttlMs),
            },
            nowMs,
          ),
        );
      },
    ),
    removeRpcClient: Effect.fn("ClientViewExport.removeRpcClient")(
      function* (sessionId, rpcClientId) {
        yield* updateRegistry((registry) =>
          removeRpcClientViews(registry, { sessionId, rpcClientId }),
        );
      },
    ),
    setTandemListenState: Effect.fn("ClientViewExport.setTandemListenState")(function* (state) {
      const changed = yield* Ref.modify(tandemListenRef, (current) => {
        const same =
          current?.active === state?.active &&
          current?.threadId === state?.threadId &&
          current?.startedAt === state?.startedAt &&
          (current === null) === (state === null);
        return [!same, state] as const;
      });
      if (changed) {
        yield* markFocusedDirty;
      }
    }),
    getFocusedThread,
    streamFocusedThread,
  });
});

/** Tracks nothing and writes nothing unless the server config turns the export on. */
export const layer = Layer.effect(
  ClientViewExport,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return config.exportClientView === true ? yield* make : ClientViewExport.defaultValue();
  }),
);
