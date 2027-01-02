import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type ClientActivityReportInput,
  type ClientView,
  FOCUSED_THREAD_MAX_RECENT,
  FOCUSED_THREAD_SCHEMA_VERSION,
  FOCUSED_THREAD_STALE_AFTER_SECONDS,
  FocusedThreadSnapshot,
} from "@t3tools/contracts/background";
import {
  AuthSessionId,
  EnvironmentId,
  ProjectId,
  RpcClientId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ClientViewExport from "./ClientViewExport.ts";
import { ClientViewSnapshot, type ClientViewThreadData } from "./clientViewHydration.ts";
import type { FocusedThreadSummary } from "./focusedThreadProjection.ts";

const LOCAL = EnvironmentId.make("environment-local");
const REMOTE = EnvironmentId.make("environment-remote");
const PROJECT = ProjectId.make("project-1");
const THREAD = ThreadId.make("thread-1");
const SESSION = AuthSessionId.make("session-1");
const decodeSnapshot = Schema.decodeUnknownEffect(Schema.fromJsonString(ClientViewSnapshot));
const decodeFocusedSnapshot = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FocusedThreadSnapshot),
);

const layerConfig = (overrides: Partial<ServerConfig.ServerConfig["Service"]>) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      return { ...(yield* ServerConfig.ServerConfig), ...overrides };
    }),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "client-view-export-" })),
    Layer.provideMerge(NodeServices.layer),
  );

function threadData(text: string): ClientViewThreadData {
  return {
    shell: {
      title: "Viewed thread",
      status: "running",
      providerInstanceId: "claude",
      modelSelection: { instanceId: "claude", model: "opus" },
      activityRunStartedAt: null,
      latestRunStartedAt: null,
      pendingRuntimeRequest: null,
    } as ClientViewThreadData["shell"],
    project: { title: "Project", workspaceRoot: "/work/project" },
    messages: new Map([["message-1", { role: "assistant", text, streaming: true }]]),
    turnItems: new Map(),
    pendingRequestItem: null,
  };
}

function report(view?: Partial<ClientView> & Pick<ClientView, "lastGestureAtMs">) {
  return {
    clientId: "client-1",
    clientKind: "desktop-renderer",
    visible: true,
    focused: true,
    recentlyInteracted: true,
    scopes: [],
    ttlMs: 45_000,
    observedAt: DateTime.makeUnsafe(0),
    ...(view === undefined
      ? {}
      : {
          view: {
            windowId: "window-1",
            seq: 0,
            focused: true,
            environmentId: LOCAL,
            threadId: THREAD,
            items: [{ id: "message-1", from: 0, to: 1 }],
            ...view,
          },
        }),
  } satisfies ClientActivityReportInput;
}

/** An opted-in export over in-memory records, with every write it makes on a queue. */
const withExport = <A, E>(
  body: (harness: {
    readonly views: ReturnType<typeof ClientViewExport.ClientViewExport.defaultValue>;
    readonly written: Queue.Queue<ClientViewSnapshot>;
    readonly threadChanges: Queue.Queue<ThreadId>;
    readonly threads: Map<ThreadId, ClientViewThreadData>;
    readonly nowMs: number;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const written = yield* Queue.unbounded<ClientViewSnapshot>();
    const threadChanges = yield* Queue.unbounded<ThreadId>();
    const threads = new Map([[THREAD, threadData("First draft of the reply.")]]);
    const layer = ClientViewExport.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            ClientViewExport.ClientViewSource,
            ClientViewExport.ClientViewSource.of({
              environmentId: Effect.succeed(LOCAL),
              readThread: (threadId) => Effect.sync(() => threads.get(threadId) ?? null),
              threadChanges: Stream.fromQueue(threadChanges),
              sessionClient: () =>
                Effect.succeed({ label: "Paired client", deviceType: "desktop", os: "macOS" }),
              hostName: Effect.succeed("mini.local"),
            }),
          ),
          Layer.succeed(
            ClientViewExport.ClientViewSink,
            ClientViewExport.ClientViewSink.of({
              write: (snapshot) => Queue.offer(written, snapshot).pipe(Effect.asVoid),
            }),
          ),
          layerConfig({ exportClientView: true, mode: "desktop" }),
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({ __CFBundleIdentifier: "com.example.desktop" }),
          ),
        ),
      ),
    );
    return yield* Effect.gen(function* () {
      const views = yield* ClientViewExport.ClientViewExport;
      // Off zero, so a gesture time in the past stays in the past.
      yield* TestClock.adjust("1 hour");
      assert.equal((yield* Queue.take(written)).state, "none");
      const nowMs = yield* Clock.currentTimeMillis;
      return yield* body({ views, written, threadChanges, threads, nowMs });
    }).pipe(Effect.provide(layer));
  });

describe("ClientViewExport", () => {
  it.effect("writes the thread in view, at most once a second", () =>
    withExport(({ views, written, nowMs }) =>
      Effect.gen(function* () {
        yield* views.reportClientActivity(
          SESSION,
          RpcClientId.make(1),
          report({ lastGestureAtMs: nowMs - 500 }),
        );
        const first = yield* Queue.take(written);
        assert.equal(first.state, "active");
        if (first.state !== "active") return;
        assert.equal(first.visibleText, "First draft of the reply.");
        assert.equal(first.threadId, THREAD);
        assert.equal(first.environmentId, LOCAL);
        // A desktop window that sends no identity is taken to be this machine's own app.
        assert.equal(first.deviceName, "mini.local");
        assert.equal(first.clientKind, "desktop");
        assert.equal(first.client.clientId, "client-1");
        assert.equal(first.appBundleId, "com.example.desktop");
        assert.equal(first.capturedAtMs, nowMs);
        assert.equal(first.leaseExpiresAtMs, nowMs + 45_000);
        assert.isTrue(first.streaming);

        for (const seq of [1, 2]) {
          yield* views.reportClientActivity(
            SESSION,
            RpcClientId.make(1),
            report({ lastGestureAtMs: nowMs - 500, seq, items: [] }),
          );
        }
        yield* TestClock.adjust("999 millis");
        assert.equal(yield* Queue.size(written), 0);
        yield* TestClock.adjust("1 millis");
        const second = yield* Queue.take(written);
        assert.equal(second.state === "active" ? second.seq : null, 2);
        assert.equal(second.state === "active" ? second.visibleText : null, "");
        assert.equal(yield* Queue.size(written), 0);
      }),
    ),
  );

  it.effect("keeps the window in use while another one streams", () =>
    withExport(({ views, written, threadChanges, threads, nowMs }) =>
      Effect.gen(function* () {
        const other = ThreadId.make("thread-streaming");
        threads.set(other, threadData("Streaming elsewhere."));
        yield* views.reportClientActivity(
          SESSION,
          RpcClientId.make(1),
          report({ lastGestureAtMs: nowMs - 100 }),
        );
        assert.equal((yield* Queue.take(written)).state, "active");

        for (let seq = 1; seq <= 5; seq += 1) {
          yield* views.reportClientActivity(
            SESSION,
            RpcClientId.make(2),
            report({
              windowId: "window-2",
              threadId: other,
              focused: false,
              lastGestureAtMs: nowMs - 100,
              seq,
            }),
          );
          yield* Queue.offer(threadChanges, other);
          yield* TestClock.adjust("1 second");
        }
        assert.equal(yield* Queue.size(written), 0);

        // The viewed thread's own reply growing is written, and moves no rank.
        threads.set(THREAD, threadData("First draft of the reply, now longer."));
        yield* Queue.offer(threadChanges, THREAD);
        yield* TestClock.adjust("1 second");
        const grown = yield* Queue.take(written);
        assert.equal(grown.state === "active" ? grown.threadId : null, THREAD);
        assert.equal(
          grown.state === "active" ? grown.visibleText : null,
          "First draft of the reply, now longer.",
        );
        assert.equal(grown.state === "active" ? grown.seq : null, 0);
        assert.equal(grown.state === "active" ? grown.lastGestureAtMs : null, nowMs - 100);
      }),
    ),
  );

  it.effect("names another environment's thread and carries none of its text", () =>
    withExport(({ views, written, nowMs }) =>
      Effect.gen(function* () {
        yield* views.reportClientActivity(SESSION, RpcClientId.make(1), {
          ...report({
            environmentId: REMOTE,
            lastGestureAtMs: nowMs - 100,
            selection: { text: "words selected on the other server" },
          }),
          clientKind: "mobile",
          identity: {
            formFactor: "tablet",
            os: "iPadOS",
            deviceName: "Studio iPad",
            connection: "relay",
          },
        });
        assert.deepStrictEqual(yield* Queue.take(written), {
          version: 1,
          state: "other-environment",
          capturedAtMs: nowMs,
          leaseExpiresAtMs: nowMs + 45_000,
          clientKind: "mobile",
          deviceName: "Studio iPad",
          client: {
            clientId: "client-1",
            formFactor: "tablet",
            os: "iPadOS",
            osVersion: null,
            deviceModel: null,
            browser: null,
            appName: null,
            appVersion: null,
            webDeployment: null,
            connection: "relay",
          },
          windowId: "window-1",
          environmentId: REMOTE,
          threadId: THREAD,
          threadUri: `t3-thread://v2/${REMOTE}/${THREAD}`,
        });
      }),
    ),
  );

  it.effect("names whichever client was used last, window by window", () =>
    withExport(({ views, written, nowMs }) =>
      Effect.gen(function* () {
        const who = Effect.map(Queue.take(written), (snapshot) =>
          snapshot.state === "none"
            ? null
            : [snapshot.clientKind, snapshot.client.formFactor, snapshot.windowId].join(" "),
        );
        const desktopWindow = (rpcClientId: number, view: Parameters<typeof report>[0]) =>
          views.reportClientActivity(SESSION, RpcClientId.make(rpcClientId), report(view));
        const phone = (lastGestureAtMs: number) =>
          views.reportClientActivity(AuthSessionId.make("session-phone"), RpcClientId.make(1), {
            ...report({ windowId: "launch-1", lastGestureAtMs }),
            clientId: "mobile-1",
            clientKind: "mobile",
            identity: { formFactor: "phone", os: "iOS", connection: "relay" },
          });

        yield* desktopWindow(1, { lastGestureAtMs: nowMs - 60_000 });
        assert.equal(yield* who, "desktop desktop window-1");

        // The desktop window stays open and focused while the phone is scrolled.
        yield* TestClock.adjust("1 second");
        yield* phone(nowMs);
        assert.equal(yield* who, "mobile phone launch-1");

        // A second window of the same desktop app shares its client id and connects on its own.
        yield* TestClock.adjust("1 second");
        yield* desktopWindow(2, { windowId: "window-2", lastGestureAtMs: nowMs + 1_500 });
        const second = yield* Queue.take(written);
        assert.equal(second.state === "none" ? null : second.windowId, "window-2");
        assert.equal(second.state === "none" ? null : second.client.clientId, "client-1");

        // Clicking back into the first window blurs the second.
        yield* TestClock.adjust("1 second");
        yield* desktopWindow(2, {
          windowId: "window-2",
          focused: false,
          lastGestureAtMs: nowMs + 1_500,
          seq: 1,
        });
        yield* desktopWindow(1, { lastGestureAtMs: nowMs + 500, seq: 1 });
        assert.equal(yield* who, "desktop desktop window-1");

        // Both windows close; the phone, silent since, holds the view until its lease lapses.
        yield* TestClock.adjust("1 second");
        yield* views.removeRpcClient(SESSION, RpcClientId.make(1));
        yield* views.removeRpcClient(SESSION, RpcClientId.make(2));
        assert.equal(yield* who, "mobile phone launch-1");
        yield* TestClock.adjust("45 seconds");
        assert.equal(yield* who, null);
      }),
    ),
  );

  it.effect("clears on disconnect, on leaving the thread, and when the lease lapses", () =>
    withExport(({ views, written, nowMs }) =>
      Effect.gen(function* () {
        const gesture = { lastGestureAtMs: nowMs - 100 };
        const expectState = (state: ClientViewSnapshot["state"]) =>
          Effect.map(Queue.take(written), (snapshot) => assert.equal(snapshot.state, state));

        yield* views.reportClientActivity(SESSION, RpcClientId.make(1), report(gesture));
        yield* expectState("active");
        yield* views.removeRpcClient(SESSION, RpcClientId.make(1));
        yield* TestClock.adjust("1 second");
        yield* expectState("none");

        yield* TestClock.adjust("1 second");
        yield* views.reportClientActivity(SESSION, RpcClientId.make(2), report(gesture));
        yield* expectState("active");
        yield* views.reportClientActivity(SESSION, RpcClientId.make(2), report());
        yield* TestClock.adjust("1 second");
        yield* expectState("none");

        yield* TestClock.adjust("1 second");
        yield* views.reportClientActivity(SESSION, RpcClientId.make(3), report(gesture));
        yield* expectState("active");
        yield* TestClock.adjust("44 seconds");
        assert.equal(yield* Queue.size(written), 0);
        yield* TestClock.adjust("1 second");
        yield* expectState("none");
      }),
    ),
  );

  it.effect("treats a thread this server does not hold as no view", () =>
    withExport(({ views, written, threads, nowMs }) =>
      Effect.gen(function* () {
        threads.clear();
        yield* views.reportClientActivity(
          SESSION,
          RpcClientId.make(1),
          report({ lastGestureAtMs: nowMs - 100 }),
        );
        yield* TestClock.adjust("5 seconds");
        assert.equal(yield* Queue.size(written), 0);
      }),
    ),
  );
});

describe("ClientViewExport file", () => {
  const filePath = Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return path.join(config.stateDir, ClientViewExport.CLIENT_VIEW_FILE_NAME);
  });

  it.effect("stays off unless the server config turns it on", () =>
    Effect.gen(function* () {
      const views = yield* ClientViewExport.ClientViewExport;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* views.reportClientActivity(
        SESSION,
        RpcClientId.make(1),
        report({ lastGestureAtMs: 0 }),
      );
      yield* TestClock.adjust("1 minute");
      assert.isFalse(yield* fileSystem.exists(yield* filePath));
    }).pipe(
      Effect.provide(
        ClientViewExport.layer.pipe(
          Layer.provide(
            Layer.succeed(
              ClientViewExport.ClientViewSource,
              ClientViewExport.ClientViewSource.of({
                environmentId: Effect.succeed(LOCAL),
                readThread: () => Effect.succeed(threadData("Never read.")),
                threadChanges: Stream.never,
                sessionClient: () => Effect.succeed(null),
                hostName: Effect.succeed("mini.local"),
              }),
            ),
          ),
          Layer.provide(ClientViewExport.layerFileSink),
          Layer.provideMerge(layerConfig({})),
        ),
      ),
    ),
  );

  it.effect("replaces the file whole and keeps it owner-only", () =>
    Effect.gen(function* () {
      const sink = yield* ClientViewExport.ClientViewSink;
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const target = yield* filePath;
      // As if an earlier owner had left it readable by everyone.
      yield* fileSystem.writeFileString(target, "stale");
      yield* fileSystem.chmod(target, 0o644);

      for (const capturedAtMs of [1, 2]) {
        yield* sink.write({ version: 1, state: "none", capturedAtMs });
        assert.deepStrictEqual(yield* decodeSnapshot(yield* fileSystem.readFileString(target)), {
          version: 1,
          state: "none",
          capturedAtMs,
        });
        assert.equal((yield* fileSystem.stat(target)).mode & 0o777, 0o600);
      }
      const leftovers = (yield* fileSystem.readDirectory(config.stateDir)).filter((entry) =>
        entry.startsWith("t3-write-"),
      );
      assert.deepStrictEqual(leftovers, []);
    }).pipe(
      Effect.provide(
        ClientViewExport.layerFileSink.pipe(
          Layer.provideMerge(layerConfig({ exportClientView: true })),
        ),
      ),
    ),
  );
});

function summary(
  id: ThreadId,
  overrides: Partial<FocusedThreadSummary> = {},
): FocusedThreadSummary {
  return {
    id,
    projectId: PROJECT,
    projectTitle: "t3code",
    title: `Thread ${id}`,
    captain: null,
    lineage: { parentThreadId: null, relationshipToParent: null },
    deletedAt: null,
    ...overrides,
  };
}

const withFocusedExport = <A, E>(
  body: (harness: {
    readonly views: ReturnType<typeof ClientViewExport.ClientViewExport.defaultValue>;
    readonly focusedWritten: Queue.Queue<FocusedThreadSnapshot>;
    readonly changes: Queue.Queue<ClientViewExport.ClientViewChangeEvent>;
    readonly summaries: Map<ThreadId, FocusedThreadSummary>;
    readonly nowMs: number;
  }) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const focusedWritten = yield* Queue.unbounded<FocusedThreadSnapshot>();
    const changes = yield* Queue.unbounded<ClientViewExport.ClientViewChangeEvent>();
    const summaries = new Map<ThreadId, FocusedThreadSummary>([
      [
        THREAD,
        summary(THREAD, {
          title: "captain t3",
          captain: { kind: "chief" },
        }),
      ],
    ]);
    const layer = ClientViewExport.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            ClientViewExport.ClientViewSource,
            ClientViewExport.ClientViewSource.of({
              environmentId: Effect.succeed(LOCAL),
              readThread: () => Effect.succeed(threadData("Reply text.")),
              readThreadSummary: (threadId) => Effect.sync(() => summaries.get(threadId) ?? null),
              changes: Stream.fromQueue(changes),
              threadChanges: Stream.never,
              sessionClient: () =>
                Effect.succeed({ label: "Paired client", deviceType: "desktop", os: "macOS" }),
              hostName: Effect.succeed("mini.local"),
              serverPid: Effect.succeed(4242),
            }),
          ),
          Layer.succeed(
            ClientViewExport.ClientViewSink,
            ClientViewExport.ClientViewSink.of({ write: () => Effect.void }),
          ),
          Layer.succeed(
            ClientViewExport.FocusedThreadSink,
            ClientViewExport.FocusedThreadSink.of({
              write: (snapshot) => Queue.offer(focusedWritten, snapshot).pipe(Effect.asVoid),
            }),
          ),
          layerConfig({ exportClientView: true, mode: "desktop" }),
        ),
      ),
    );
    return yield* Effect.gen(function* () {
      const views = yield* ClientViewExport.ClientViewExport;
      assert.isTrue(views.enabled);
      // Startup writes a clean empty schemaVersion: 1 snapshot immediately.
      const initial = yield* Queue.take(focusedWritten);
      assert.equal(initial.schemaVersion, FOCUSED_THREAD_SCHEMA_VERSION);
      assert.equal(initial.staleAfterSeconds, FOCUSED_THREAD_STALE_AFTER_SECONDS);
      assert.equal(initial.serverPid, 4242);
      assert.equal(initial.environmentId, LOCAL);
      assert.isNull(initial.focusedThreadId);
      assert.isFalse(initial.captain);
      assert.isFalse(initial.appActive);
      assert.isFalse(initial.visible);
      assert.deepStrictEqual(initial.recentFocused, []);

      yield* TestClock.adjust("1 hour");
      const nowMs = yield* Clock.currentTimeMillis;
      return yield* body({ views, focusedWritten, changes, summaries, nowMs });
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

describe("FocusedThread projection & stream", () => {
  it.effect(
    "emits unthrottled SSE on thread switch and Mac split-screen, and renews leases silently on disk without spamming SSE",
    () =>
      withFocusedExport(({ views, focusedWritten, summaries, nowMs }) =>
        Effect.gen(function* () {
          const secondThread = ThreadId.make("thread-2");
          summaries.set(secondThread, summary(secondThread, { title: "Regular chat" }));

          const sseEvents = yield* Queue.unbounded<FocusedThreadSnapshot>();
          const collector = yield* views.streamFocusedThread.pipe(
            Stream.runForEach((snapshot) => Queue.offer(sseEvents, snapshot).pipe(Effect.asVoid)),
            Effect.forkScoped,
          );
          yield* TestClock.adjust("0 millis");

          // Initial SSE event is the current empty snapshot.
          const firstSse = yield* Queue.take(sseEvents);
          assert.isNull(firstSse.focusedThreadId);

          // Opening a chief captain thread writes focused-thread.json and emits 1 SSE event with 0ms throttle.
          yield* views.reportClientActivity(SESSION, RpcClientId.make(1), {
            ...report({
              windowId: "mac-1",
              seq: 1,
              focused: true,
              visible: true,
              threadId: THREAD,
              lastGestureAtMs: nowMs - 2_000,
            }),
            observedAt: DateTime.makeUnsafe(nowMs),
          });
          yield* TestClock.adjust("0 millis");
          const disk1 = yield* Queue.take(focusedWritten);
          const sse1 = yield* Queue.take(sseEvents);
          assert.deepStrictEqual(sse1, disk1);
          assert.equal(disk1.focusedThreadId, THREAD);
          assert.equal(disk1.projectId, PROJECT);
          assert.equal(disk1.projectTitle, "t3code");
          assert.equal(disk1.title, "captain t3");
          assert.isTrue(disk1.captain);
          assert.equal(disk1.captainKind, "chief");
          assert.isNull(disk1.parentCaptainThreadId);
          assert.isNull(disk1.parentCaptainTitle);
          assert.isNull(disk1.parentCaptainKind);
          assert.equal(disk1.surface, "desktop");
          assert.isTrue(disk1.appActive);
          assert.isTrue(disk1.visible);

          // Lease-only renewal 20s later rewrites focused-thread.json with fresh updatedAt/leaseExpiresAt,
          // updates getFocusedThread, and emits ZERO redundant SSE events.
          yield* TestClock.adjust("20 seconds");
          const renewMs = yield* Clock.currentTimeMillis;
          yield* views.reportClientActivity(SESSION, RpcClientId.make(1), {
            ...report({
              windowId: "mac-1",
              seq: 1,
              focused: true,
              visible: true,
              threadId: THREAD,
              lastGestureAtMs: nowMs - 2_000,
            }),
            observedAt: DateTime.makeUnsafe(renewMs),
          });
          yield* TestClock.adjust("0 millis");
          const diskRenewed = yield* Queue.take(focusedWritten);
          assert.notEqual(diskRenewed.leaseExpiresAt, disk1.leaseExpiresAt);
          assert.notEqual(diskRenewed.updatedAt, disk1.updatedAt);
          assert.equal(diskRenewed.lastActiveAt, disk1.lastActiveAt);
          assert.equal((yield* views.getFocusedThread).leaseExpiresAt, diskRenewed.leaseExpiresAt);
          assert.equal(yield* Queue.size(sseEvents), 0);

          // Mac split-screen (Tandem frontmost, T3 still visible beside it): appActive=false, visible=true.
          yield* TestClock.adjust("100 millis");
          const splitMs = yield* Clock.currentTimeMillis;
          yield* views.reportClientActivity(SESSION, RpcClientId.make(1), {
            ...report({
              windowId: "mac-1",
              seq: 2,
              focused: false,
              visible: true,
              threadId: THREAD,
              lastGestureAtMs: nowMs - 2_000,
            }),
            focused: false,
            visible: true,
            observedAt: DateTime.makeUnsafe(splitMs),
          });
          yield* TestClock.adjust("0 millis");
          const splitSse = yield* Queue.take(sseEvents);
          assert.isFalse(splitSse.appActive);
          assert.isTrue(splitSse.visible);
          yield* Queue.take(focusedWritten);

          // Immediate thread switch (<1s later) is NOT held back by client-view's 1s throttle.
          yield* TestClock.adjust("100 millis");
          const switchMs = yield* Clock.currentTimeMillis;
          yield* views.reportClientActivity(SESSION, RpcClientId.make(1), {
            ...report({
              windowId: "mac-1",
              seq: 3,
              focused: true,
              visible: true,
              threadId: secondThread,
              lastGestureAtMs: switchMs,
            }),
            observedAt: DateTime.makeUnsafe(switchMs),
          });
          yield* TestClock.adjust("0 millis");
          const switchedSse = yield* Queue.take(sseEvents);
          assert.equal(switchedSse.focusedThreadId, secondThread);
          assert.equal(switchedSse.title, "Regular chat");
          assert.isFalse(switchedSse.captain);
          assert.isNull(switchedSse.captainKind);

          // Lease expiry clears focusedThreadId and emits one SSE event promptly.
          yield* TestClock.adjust("45 seconds");
          const expiredSse = yield* Queue.take(sseEvents);
          assert.isNull(expiredSse.focusedThreadId);
          assert.deepStrictEqual(expiredSse.recentFocused, []);
          yield* Fiber.interrupt(collector);
        }),
      ),
  );

  it.effect(
    "resolves server-derived parentCaptain* through nested delegated chains, guards cycles/depth, ignores forks, and reacts to parent captain metadata changes",
    () =>
      withFocusedExport(({ views, focusedWritten, changes, summaries, nowMs }) =>
        Effect.gen(function* () {
          const captainId = ThreadId.make("thread-captain-project");
          const childId = ThreadId.make("thread-worker-child");
          const grandchildId = ThreadId.make("thread-worker-grandchild");
          const forkId = ThreadId.make("thread-fork");
          const cycleA = ThreadId.make("thread-cycle-a");
          const cycleB = ThreadId.make("thread-cycle-b");
          const selfCycle = ThreadId.make("thread-cycle-self");

          summaries.set(
            captainId,
            summary(captainId, { title: "captain silvia", captain: { kind: "project" } }),
          );
          summaries.set(
            childId,
            summary(childId, {
              title: "implement feature",
              lineage: { parentThreadId: captainId, relationshipToParent: "subagent" },
            }),
          );
          summaries.set(
            grandchildId,
            summary(grandchildId, {
              title: "nested verifier",
              lineage: { parentThreadId: childId, relationshipToParent: "subagent" },
            }),
          );
          summaries.set(
            forkId,
            summary(forkId, {
              title: "independent fork",
              lineage: { parentThreadId: captainId, relationshipToParent: "fork" },
            }),
          );
          summaries.set(
            cycleA,
            summary(cycleA, {
              title: "cycle A",
              lineage: { parentThreadId: cycleB, relationshipToParent: "subagent" },
            }),
          );
          summaries.set(
            cycleB,
            summary(cycleB, {
              title: "cycle B",
              lineage: { parentThreadId: cycleA, relationshipToParent: "subagent" },
            }),
          );
          summaries.set(
            selfCycle,
            summary(selfCycle, {
              title: "self cycle",
              lineage: { parentThreadId: selfCycle, relationshipToParent: "subagent" },
            }),
          );

          // Deep chain exceeding MAX_PARENT_CAPTAIN_DEPTH (20 hops to a captain).
          let prevId = captainId;
          for (let i = 0; i < 20; i += 1) {
            const hopId = ThreadId.make(`thread-deep-${i}`);
            summaries.set(
              hopId,
              summary(hopId, {
                title: `deep ${i}`,
                lineage: { parentThreadId: prevId, relationshipToParent: "subagent" },
              }),
            );
            prevId = hopId;
          }
          const deepLeafId = prevId;

          const focusThread = (threadId: ThreadId, seq: number) =>
            views
              .reportClientActivity(SESSION, RpcClientId.make(1), {
                ...report({ windowId: "w-1", seq, threadId, lastGestureAtMs: nowMs }),
                observedAt: DateTime.makeUnsafe(nowMs),
              })
              .pipe(Effect.andThen(views.getFocusedThread));

          // Direct delegated child resolves its owning captain.
          const onChild = yield* focusThread(childId, 1);
          assert.isFalse(onChild.captain);
          assert.isNull(onChild.captainKind);
          assert.equal(onChild.parentCaptainThreadId, captainId);
          assert.equal(onChild.parentCaptainTitle, "captain silvia");
          assert.equal(onChild.parentCaptainKind, "project");

          // Nested grandchild resolves through child -> captain.
          const onGrandchild = yield* focusThread(grandchildId, 2);
          assert.equal(onGrandchild.parentCaptainThreadId, captainId);
          assert.equal(onGrandchild.parentCaptainTitle, "captain silvia");
          assert.equal(onGrandchild.parentCaptainKind, "project");

          // Renaming/promoting the parent captain refreshes the focused worker snapshot immediately.
          yield* Queue.takeAll(focusedWritten);
          summaries.set(
            captainId,
            summary(captainId, { title: "captain chief", captain: { kind: "chief" } }),
          );
          yield* Queue.offer(changes, {
            kind: "thread",
            threadId: captainId,
            metadataChanged: true,
          });
          yield* TestClock.adjust("0 millis");
          const updatedAfterCaptainChange = yield* Queue.take(focusedWritten);
          assert.equal(updatedAfterCaptainChange.focusedThreadId, grandchildId);
          assert.equal(updatedAfterCaptainChange.parentCaptainTitle, "captain chief");
          assert.equal(updatedAfterCaptainChange.parentCaptainKind, "chief");

          // Renaming the owning project refreshes projectTitle immediately without waiting for a heartbeat.
          summaries.set(
            grandchildId,
            summary(grandchildId, {
              title: "nested verifier",
              projectTitle: "renamed-project",
              lineage: { parentThreadId: childId, relationshipToParent: "subagent" },
            }),
          );
          yield* Queue.offer(changes, { kind: "project", projectId: PROJECT });
          yield* TestClock.adjust("0 millis");
          const updatedAfterProjectRename = yield* Queue.take(focusedWritten);
          assert.equal(updatedAfterProjectRename.focusedThreadId, grandchildId);
          assert.equal(updatedAfterProjectRename.projectTitle, "renamed-project");

          // Independent fork of a captain has parentCaptain* = null.
          const onFork = yield* focusThread(forkId, 3);
          assert.isNull(onFork.parentCaptainThreadId);
          assert.isNull(onFork.parentCaptainTitle);
          assert.isNull(onFork.parentCaptainKind);

          // Cycles and >depth-cap chains terminate safely with parentCaptain* = null.
          for (const [idx, threadId] of [cycleA, selfCycle, deepLeafId].entries()) {
            const snap = yield* focusThread(threadId, 4 + idx);
            assert.equal(snap.focusedThreadId, threadId);
            assert.isNull(snap.parentCaptainThreadId);
          }

          // Unknown local thread is never emitted yet, but is still watched so thread.created refreshes immediately.
          const pendingId = ThreadId.make("thread-created-later");
          const onUnknown = yield* focusThread(pendingId, 10);
          assert.isNull(onUnknown.focusedThreadId);
          assert.deepStrictEqual(onUnknown.recentFocused, []);
          yield* Queue.takeAll(focusedWritten);
          summaries.set(pendingId, summary(pendingId, { title: "Just created" }));
          yield* Queue.offer(changes, {
            kind: "thread",
            threadId: pendingId,
            metadataChanged: true,
          });
          yield* TestClock.adjust("0 millis");
          const createdSnapshot = yield* Queue.take(focusedWritten);
          assert.equal(createdSnapshot.focusedThreadId, pendingId);
          assert.equal(createdSnapshot.title, "Just created");
        }),
      ),
  );

  it.effect("caps recentFocused at 8 ranked live views across connected clients", () =>
    withFocusedExport(({ views, summaries, nowMs }) =>
      Effect.gen(function* () {
        for (let i = 1; i <= 10; i += 1) {
          const threadId = ThreadId.make(`thread-multi-${i}`);
          summaries.set(threadId, summary(threadId, { title: `Chat ${i}` }));
          yield* views.reportClientActivity(
            AuthSessionId.make(`session-${i}`),
            RpcClientId.make(i),
            {
              ...report({
                windowId: `win-${i}`,
                threadId,
                focused: i === 10,
                visible: i >= 5,
                lastGestureAtMs: nowMs - (20 - i) * 1_000,
              }),
              clientId: `client-${i}`,
              clientKind: i % 2 === 0 ? "mobile" : "desktop-renderer",
              visible: i >= 5,
              focused: i === 10,
              observedAt: DateTime.makeUnsafe(nowMs),
            },
          );
        }
        const snap = yield* views.getFocusedThread;
        assert.equal(snap.recentFocused.length, FOCUSED_THREAD_MAX_RECENT);
        assert.equal(snap.focusedThreadId, "thread-multi-10");
        assert.equal(snap.recentFocused[0]?.windowId, "win-10");
        assert.equal(snap.recentFocused[1]?.windowId, "win-9");
      }),
    ),
  );

  it.effect(
    "writes focused-thread.json atomically with mode 0600 and stays off when disabled",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const target = path.join(config.stateDir, ClientViewExport.FOCUSED_THREAD_FILE_NAME);

        yield* fileSystem.writeFileString(target, "stale");
        yield* fileSystem.chmod(target, 0o644);

        const sink = yield* ClientViewExport.FocusedThreadSink;
        const sample: FocusedThreadSnapshot = {
          schemaVersion: FOCUSED_THREAD_SCHEMA_VERSION,
          updatedAt: "2027-01-02T05:22:39.047Z",
          staleAfterSeconds: FOCUSED_THREAD_STALE_AFTER_SECONDS,
          serverPid: 4242,
          environmentId: LOCAL,
          focusedThreadId: null,
          threadUri: null,
          projectId: null,
          projectTitle: null,
          title: null,
          captain: false,
          captainKind: null,
          parentCaptainThreadId: null,
          parentCaptainTitle: null,
          parentCaptainKind: null,
          surface: null,
          appActive: false,
          visible: false,
          lastActiveAt: null,
          leaseExpiresAt: null,
          device: null,
          recentFocused: [],
        };
        yield* sink.write(sample);
        assert.deepStrictEqual(
          yield* decodeFocusedSnapshot(yield* fileSystem.readFileString(target)),
          sample,
        );
        assert.equal((yield* fileSystem.stat(target)).mode & 0o777, 0o600);
      }).pipe(
        Effect.provide(
          ClientViewExport.layerFocusedThreadFileSink.pipe(
            Layer.provideMerge(layerConfig({ exportClientView: true })),
          ),
        ),
      ),
  );

  it.effect(
    "publishes tandemListen state into focused-thread.json and SSE events immediately",
    () =>
      withFocusedExport(({ views, focusedWritten, summaries }) =>
        Effect.gen(function* () {
          summaries.set(THREAD, {
            id: THREAD,
            projectId: PROJECT,
            projectTitle: "t3code",
            title: "captain t3",
            captain: { kind: "chief" },
            lineage: { parentThreadId: null, relationshipToParent: null },
            deletedAt: null,
          });

          const sseEvents = yield* Queue.unbounded<FocusedThreadSnapshot>();
          const collector = yield* views.streamFocusedThread.pipe(
            Stream.runForEach((snapshot) => Queue.offer(sseEvents, snapshot).pipe(Effect.asVoid)),
            Effect.forkScoped,
          );
          yield* TestClock.adjust("0 millis");
          const initial = yield* Queue.take(sseEvents);
          assert.isUndefined(initial.tandemListen);

          yield* views.setTandemListenState({
            active: true,
            threadId: THREAD,
            startedAt: "2027-01-02T05:43:30.000Z",
          });
          yield* TestClock.adjust("0 millis");
          const activeDisk = yield* Queue.take(focusedWritten);
          const activeSse = yield* Queue.take(sseEvents);
          assert.deepStrictEqual(activeDisk.tandemListen, {
            active: true,
            threadId: THREAD,
            startedAt: "2027-01-02T05:43:30.000Z",
          });
          assert.deepStrictEqual(activeSse.tandemListen, activeDisk.tandemListen);

          yield* views.setTandemListenState({
            active: false,
            threadId: null,
            startedAt: null,
          });
          yield* TestClock.adjust("0 millis");
          const inactiveDisk = yield* Queue.take(focusedWritten);
          const inactiveSse = yield* Queue.take(sseEvents);
          assert.deepStrictEqual(inactiveDisk.tandemListen, {
            active: false,
            threadId: null,
            startedAt: null,
          });
          assert.deepStrictEqual(inactiveSse.tandemListen, inactiveDisk.tandemListen);
          yield* Fiber.interrupt(collector);
        }),
      ),
  );
});
